import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("reopening a chat retries only its undelivered, latest review row", async (t) => {
  const { createReviewTimeline } = await import("../server/review-timeline.ts");
  const root = await mkdtemp(join(tmpdir(), "bot-review-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const timeline = createReviewTimeline(Promise.resolve(root));
  const sent = [];
  const origin = { id: "origin", timeline: { async append(item) {
    if (item.id === "draft" && sent.length === 0) throw new Error("offline");
    sent.push(item);
  }, async refetch() { return { entries: sent.filter((item) => typeof item === "object").map((item) => ({ item })) }; } } };
  const other = { id: "other", timeline: { async append() { assert.fail("wrong conversation"); } } };
  await timeline.publish(origin, { id: "draft", name: "Revision", state: "pending" });
  await timeline.publish(origin, { id: "draft", name: "Revision", state: "confirmed" });
  await timeline.restore(other);
  assert.deepEqual(sent, []);
  sent.push("ready");
  const restarted = createReviewTimeline(Promise.resolve(root));
  await restarted.restore(origin);
  await restarted.restore(origin);
  assert.deepEqual(sent.slice(1).map(({ id, data }) => ({ id, state: data.state })), [
    { id: "draft", state: "confirmed" },
  ]);
});

test("resolved reviews stay together at the visible queue anchor across reopening", async (t) => {
  const { createReviewTimeline } = await import("../server/review-timeline.ts");
  const root = await mkdtemp(join(tmpdir(), "bot-review-anchor-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const timeline = createReviewTimeline(Promise.resolve(root));
  const items = new Map();
  const chat = { id: "origin", timeline: {
    async append(item) { items.set(item.id, item); },
    async refetch() { return { entries: [...items.values()].map((item) => ({ item })) }; },
  } };
  await timeline.publish(chat, { id: "short", name: "Short draft", state: "pending" });
  await timeline.publish(chat, { id: "long", name: "Long draft", state: "pending" });
  await timeline.publish(chat, { id: "revealed", name: "Original", state: "replaced" });
  await timeline.resolve(chat, "revealed", { id: "short", name: "Short draft", state: "confirmed", created: true });
  await timeline.resolve(chat, "revealed", { id: "long", name: "Long draft", state: "discarded" });
  items.delete("revealed");
  await createReviewTimeline(Promise.resolve(root)).restore(chat);
  assert.deepEqual(items.get("revealed").data.receipts, [
    { id: "revealed", name: "Original", state: "replaced" },
    { id: "short", name: "Short draft", state: "confirmed", created: true },
    { id: "long", name: "Long draft", state: "discarded" },
  ]);
  assert.equal(items.get("short").data.anchorId, "revealed");
  assert.equal(items.get("long").data.anchorId, "revealed");
});

test("restore looks past unrelated timeline rows and replaces a stale review", async (t) => {
  const { createReviewTimeline } = await import("../server/review-timeline.ts");
  const root = await mkdtemp(join(tmpdir(), "bot-review-stale-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const reviews = createReviewTimeline(Promise.resolve(root));
  const sent = [];
  const chat = { id: "origin", timeline: {
    async append(item) { sent.push(item); },
    async refetch({ direction, cursor }) {
      if (direction === "tail") return { entries: [{ item: { ...sent[0], kind: "other" } }], hasOlder: true, startCursor: "older" };
      assert.equal(cursor, "older");
      return { entries: [{ item: { ...sent[0], data: { ...sent[0].data, state: "pending" } } }, { item: sent[1] }] };
    },
  } };
  await reviews.publish(chat, { id: "a", name: "A", state: "confirmed" });
  await reviews.publish(chat, { id: "b", name: "B", state: "pending" });
  await reviews.restore(chat);
  assert.deepEqual(sent.slice(2), [sent[0]]);
});

test("a damaged receipt file preserves live delivery and independent storage in another chat", async (t) => {
  const { createReviewTimeline } = await import("../server/review-timeline.ts");
  const root = await mkdtemp(join(tmpdir(), "bot-review-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "review-timeline");
  const file = (id) => join(directory, createHash("sha256").update(id).digest("hex") + ".json");
  await mkdir(directory);
  const damaged = '[{"id":';
  await writeFile(file("current"), damaged);

  const reviews = createReviewTimeline(Promise.resolve(root));
  const current = { id: "first", name: "First", state: "confirmed" };
  const other = { id: "second", name: "Second", state: "discarded" };
  const delivered = [];
  const chat = (id) => ({ id, timeline: { async append({ data }) { delivered.push([id, data.receipts]); } } });
  await reviews.resolve(chat("current"), current.id, current);
  await reviews.resolve(chat("other"), other.id, other);

  assert.deepEqual(delivered, [["current", [current]], ["other", [other]]]);
  assert.equal(await readFile(file("current"), "utf8"), damaged);
  assert.deepEqual(JSON.parse(await readFile(file("other"), "utf8")), [
    { id: "second", name: "", state: "anchor", receipts: [other] },
  ]);
});
