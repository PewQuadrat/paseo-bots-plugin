import { createHash } from "node:crypto";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import type { PaseoAgentTimelineHandle } from "@getpaseo/client";
import { z } from "zod";
import { REVIEW_KIND, reviewRow, type ReviewReceipt, type ReviewRow } from "../shared/bots.ts";
import { createSerialQueue } from "./serial-queue.ts";
import { canonicalTimelineItems } from "./timeline.ts";
import { readJson, writeJson } from "./json-file.ts";

type Chat = { id: string; timeline: Pick<PaseoAgentTimelineHandle, "append" | "refetch"> };
const receipts = z.array(reviewRow);
type Update = { row: ReviewRow } | { anchorId: string; receipt: ReviewReceipt };

export function createReviewTimeline(root: Promise<string>) {
  const serialize = createSerialQueue();
  const deferred = new Map<string, Update[]>();

  async function file(agentId: string) {
    const id = createHash("sha256").update(agentId).digest("hex");
    return join(await root, "review-timeline", id + ".json");
  }

  const read = async (path: string) => receipts.parse(await readJson<unknown>(path, []));

  function append(chat: Chat, data: ReviewRow) {
    return chat.timeline.append({ type: "plugin", id: data.id, kind: REVIEW_KIND, version: 1, data });
  }

  async function hostRows(chat: Chat, ids?: Set<string>) {
    const rows = new Map<string, ReviewRow>();
    if (ids?.size === 0) return rows;
    for await (const item of canonicalTimelineItems(chat.timeline, true)) {
      if (item.type !== "plugin" || item.kind !== REVIEW_KIND || item.version !== 1 ||
          rows.has(item.id) || (ids && !ids.has(item.id))) continue;
      const { data } = reviewRow.safeParse(item.data);
      if (!data || data.id !== item.id) continue;
      rows.set(item.id, data);
      if (rows.size === ids?.size) break;
    }
    return rows;
  }

  function terminalReceipt(row: ReviewRow): ReviewReceipt | undefined {
    const { state, anchorId, receipts, conflict, ...data } = row;
    if (state !== "anchor" && state !== "pending") return { ...data, state };
  }

  function anchorReceipts(row?: ReviewRow) {
    if (!row || row.anchorId) return [];
    if (row.receipts) return row.receipts;
    const receipt = terminalReceipt(row);
    return receipt ? [receipt] : [];
  }

  function groupReceipts(live: ReviewReceipt[], saved: ReviewReceipt[]) {
    const receipts = new Map(live.map((receipt) => [receipt.id, receipt]));
    for (const receipt of saved) {
      if (!receipts.has(receipt.id)) receipts.set(receipt.id, receipt);
    }
    return [...receipts.values()];
  }

  async function appendWithRetry(chat: Chat, row: ReviewRow) {
    try {
      await append(chat, row);
    } catch {
      await delay(250);
      await append(chat, row).catch((error) => console.warn("Review timeline update failed", error));
    }
  }

  async function write(chat: Chat, update?: Update) {
    const waiting = deferred.get(chat.id);
    const updates = update ? [...(waiting ?? []), update] : waiting;
    if (!updates?.length) return;
    deferred.set(chat.id, updates);

    const path = await file(chat.id);
    let saved: ReviewRow[] = [];
    let readable = true;
    let canWrite = true;
    try {
      saved = await read(path);
    } catch (error) {
      console.warn("Could not read saved review receipts", error);
      readable = false;
      canWrite = error instanceof SyntaxError || error instanceof z.ZodError;
    }

    let live = new Map<string, ReviewRow>();
    let hostReadable = true;
    if (!readable || waiting) {
      const ids = readable ? new Set(updates.flatMap((change) =>
        "row" in change ? [change.row.id] : [change.anchorId, change.receipt.id])) : undefined;
      try {
        live = await hostRows(chat, ids);
      } catch (error) {
        console.warn("Could not read review receipts from the host", error);
        // A newly allocated draft ID cannot overwrite an existing anchor.
        if (update && "row" in update && update.row.state === "pending") await appendWithRetry(chat, update.row);
        if (!readable) return;
        hostReadable = false;
      }
    }

    const rows = new Map(saved.map((row) => [row.id, row]));
    for (const row of live.values()) {
      const previous = rows.get(row.id);
      rows.set(row.id, previous ? mergeRow(previous, row) : row);
    }
    const changes = new Map<string, ReviewRow>();
    let result: ReviewRow | undefined;
    for (const change of updates) {
      if ("row" in change) {
        result = mergeRow(change.row, rows.get(change.row.id));
      } else {
        const { anchorId, receipt } = change;
        const children = [...rows.values()].filter((row) => row.anchorId === anchorId)
          .flatMap((row) => terminalReceipt(row) ?? []);
        const group = new Map(groupReceipts(anchorReceipts(rows.get(anchorId)), children).map((item) => [item.id, item]));
        group.set(receipt.id, receipt);
        result = { id: anchorId, name: "", state: "anchor", receipts: [...group.values()] };
        if (receipt.id !== anchorId) {
          const child = { ...receipt, anchorId };
          changes.set(child.id, child);
          rows.set(child.id, child);
        }
      }
      changes.set(result.id, result);
      rows.set(result.id, result);
    }

    if (canWrite) {
      try {
        await writeJson(path, [...rows.values()]);
        deferred.delete(chat.id);
      } catch (error) {
        console.warn("Could not save review receipt", error);
      }
    }
    if (!hostReadable) return;
    // Publish anchors first so projected child rows always have a group.
    const changed = [...changes.values()];
    for (const row of [...changed.filter(({ anchorId }) => !anchorId), ...changed.filter(({ anchorId }) => anchorId)]) {
      if (!isDeepStrictEqual(live.get(row.id), row)) await appendWithRetry(chat, row);
    }
    return result;
  }

  function mergeRow(saved: ReviewRow, live?: ReviewRow): ReviewRow {
    if (live?.anchorId && live.anchorId !== saved.anchorId && saved.state !== "anchor") return live;
    if (live?.state === "anchor" || (live && saved.state === "anchor")) {
      const anchor = live.state === "anchor" ? live : saved;
      const receipts = groupReceipts(anchorReceipts(live), anchorReceipts(saved));
      return receipts.length ? { ...anchor, receipts } : anchor;
    }
    return live && saved.state === "pending" && live.state !== "pending" ? live : saved;
  }

  return {
    publish: (chat: Chat, row: ReviewRow) => serialize(() => write(chat, { row })),
    resolve: (chat: Chat, anchorId: string, receipt: ReviewReceipt) =>
      serialize(() => write(chat, { anchorId, receipt })),
    restore: (chat: Chat) => serialize(async () => {
      await write(chat);
      const path = await file(chat.id);
      const saved = await read(path);
      const ids = new Set(saved.map(({ id }) => id));
      const live = await hostRows(chat, ids);
      const movedAnchors = new Set([...live.values()].flatMap(({ anchorId }) =>
        anchorId && !ids.has(anchorId) ? [anchorId] : []));
      const anchors = await hostRows(chat, movedAnchors);
      const reconciled = [...saved.map((row) => mergeRow(row, live.get(row.id))), ...anchors.values()];
      if (!isDeepStrictEqual(saved, reconciled)) {
        await writeJson(path, reconciled)
          .catch((error) => console.warn("Could not save reconciled review receipts", error));
      }
      for (const row of reconciled) {
        if (!isDeepStrictEqual(live.get(row.id) ?? anchors.get(row.id), row)) await append(chat, row);
      }
    }).catch((error) => console.warn("Could not restore review timeline", chat.id, error)),
  };
}
