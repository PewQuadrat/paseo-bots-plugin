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

for (const contents of ["{", '{"receipts": []}']) {
  test("damaged review file recovers the complete host group before writing " + contents, async (t) => {
    const { createReviewTimeline } = await import("../server/review-timeline.ts");
    const { REVIEW_KIND } = await import("../shared/bots.ts");
    const root = await mkdtemp(join(tmpdir(), "bot-review-damaged-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const directory = join(root, "review-timeline");
    const file = join(directory, createHash("sha256").update("origin").digest("hex") + ".json");
    await mkdir(directory);
    await writeFile(file, contents);

    const old = { id: "first", name: "First", state: "confirmed" };
    const receipt = { id: "second", name: "Second", state: "discarded" };
    const anchor = { id: "queue", name: "", state: "anchor", receipts: [old] };
    const first = { ...old, anchorId: "queue" };
    const item = (data) => ({ item: { type: "plugin", id: data.id, kind: REVIEW_KIND, version: 1, data } });
    const sent = [];
    let hostError = true;
    const chat = { id: "origin", timeline: {
      async append({ data }) { sent.push(data); },
      async refetch({ direction, cursor, projection }) {
        assert.equal(projection, "canonical");
        if (hostError) return { entries: [], error: "Timeline unavailable" };
        if (direction === "tail") return { entries: [item(first), ...sent.map(item)], hasOlder: true, startCursor: "next" };
        assert.equal(cursor, "next");
        return { entries: [item(anchor)], hasOlder: false };
      },
    } };
    const reviews = createReviewTimeline(Promise.resolve(root));
    await reviews.publish(chat, { id: "pending", name: "Pending", state: "pending" });
    const pending = { id: "pending", name: "Pending", state: "pending" };
    assert.deepEqual(sent, [pending]);
    assert.equal(await readFile(file, "utf8"), contents);

    hostError = false;
    await reviews.resolve(chat, "queue", receipt);
    const nextAnchor = { ...anchor, receipts: [old, receipt] };
    const second = { ...receipt, anchorId: "queue" };
    assert.deepEqual(sent, [pending, nextAnchor, second]);
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")).sort((a, b) => a.id.localeCompare(b.id)), [first, pending, nextAnchor, second]);
  });
}

test("restore never replaces a newer host anchor with a partial saved group", async (t) => {
  const { createReviewTimeline } = await import("../server/review-timeline.ts");
  const { REVIEW_KIND } = await import("../shared/bots.ts");
  const root = await mkdtemp(join(tmpdir(), "bot-review-partial-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const first = { id: "first", name: "First", state: "confirmed" };
  const second = { id: "second", name: "Second", state: "discarded" };
  const saved = { id: "queue", name: "", state: "anchor", receipts: [first] };
  const live = { ...saved, receipts: [first, second] };
  const sent = [];
  const chat = { id: "origin", timeline: {
    async append({ data }) { sent.push(data); },
    async refetch() { return { entries: [{ item: { type: "plugin", id: live.id, kind: REVIEW_KIND, version: 1, data: live } }] }; },
  } };
  const reviews = createReviewTimeline(Promise.resolve(root));
  await reviews.publish(chat, saved);
  sent.length = 0;
  await reviews.restore(chat);
  assert.deepEqual(sent, []);
});

test("a temporarily unreadable file uses the live group and saves deferred receipts when readable", async (t) => {
  const { createReviewTimeline } = await import("../server/review-timeline.ts");
  const { REVIEW_KIND } = await import("../shared/bots.ts");
  const root = await mkdtemp(join(tmpdir(), "bot-review-unreadable-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "review-timeline");
  const file = join(directory, createHash("sha256").update("origin").digest("hex") + ".json");
  const first = { id: "queue", name: "First", state: "confirmed" };
  const second = { id: "second", name: "Second", state: "discarded" };
  const third = { id: "third", name: "Third", state: "confirmed" };
  const anchor = { id: "queue", name: "", state: "anchor", receipts: [first] };
  const original = JSON.stringify([anchor]);
  await mkdir(file, { recursive: true });
  await writeFile(join(file, "original"), original);

  const items = new Map([[anchor.id, anchor]]);
  const sent = [];
  let hostError = true;
  let hostReads = 0;
  const chat = { id: "origin", timeline: {
    async append({ data }) { items.set(data.id, data); sent.push(data); },
    async refetch() {
      hostReads++;
      if (hostError) return { error: "Timeline unavailable" };
      return { entries: [...items.values()].map((data) => ({ item: { type: "plugin", id: data.id, kind: REVIEW_KIND, version: 1, data } })) };
    },
  } };
  const reviews = createReviewTimeline(Promise.resolve(root));
  await reviews.resolve(chat, "queue", second);
  assert.deepEqual(sent, []);

  hostError = false;
  await reviews.restore(chat);
  assert.deepEqual(sent, [{ ...anchor, receipts: [first, second] }, { ...second, anchorId: "queue" }]);
  assert.equal(await readFile(join(file, "original"), "utf8"), original);

  await rm(file, { recursive: true });
  await writeFile(file, original);
  await reviews.restore(chat);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")).find(({ id }) => id === "queue").receipts, [first, second]);
  assert.equal(sent.length, 2, "recovering persistence does not replay delivered rows");
  const reads = hostReads;
  await reviews.resolve(chat, "queue", third);
  assert.equal(hostReads, reads);
  assert.deepEqual(items.get("queue").receipts, [first, second, third]);
});

test("normal resolution persists with a writable file even when host reads and appends fail", async (t) => {
  const { createReviewTimeline } = await import("../server/review-timeline.ts");
  const root = await mkdtemp(join(tmpdir(), "bot-review-offline-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const original = new Map();
  let offline = false;
  const chat = { id: "origin", timeline: {
    async append({ id, data }) {
      if (offline) throw new Error("offline");
      original.set(id, data);
    },
    async refetch() {
      if (offline) return { error: "Timeline unavailable" };
      return { entries: [] };
    },
  } };
  const timeline = createReviewTimeline(Promise.resolve(root));
  await timeline.publish(chat, { id: "draft", name: "Draft", state: "pending" });
  offline = true;
  const receipt = { id: "draft", name: "Draft", state: "confirmed" };
  await timeline.resolve(chat, "draft", receipt);
  offline = false;
  await createReviewTimeline(Promise.resolve(root)).restore(chat);
  assert.deepEqual(original.get("draft").receipts, [receipt]);
});

test("after a failed local write, restore persists the complete group delivered to the host", async (t) => {
  const { createReviewTimeline } = await import("../server/review-timeline.ts");
  const { REVIEW_KIND } = await import("../shared/bots.ts");
  const root = await mkdtemp(join(tmpdir(), "bot-review-failed-write-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "review-timeline", createHash("sha256").update("origin").digest("hex") + ".json");
  const items = new Map();
  const sent = [];
  const chat = { id: "origin", timeline: {
    async append(item) { items.set(item.id, item); sent.push(item); },
    async refetch() { return { entries: [...items.values()].map((item) => ({ item })) }; },
  } };
  const first = { id: "queue", name: "First", state: "confirmed" };
  const second = { id: "second", name: "Second", state: "confirmed" };
  const review = createReviewTimeline(Promise.resolve(root));
  await review.resolve(chat, "queue", first);
  await mkdir(file + ".tmp");
  await review.resolve(chat, "queue", second);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8"))[0].receipts, [first]);
  assert.deepEqual(items.get("queue").data.receipts, [first, second]);
  await rm(file + ".tmp", { recursive: true });

  const restarted = createReviewTimeline(Promise.resolve(root));
  const appendCount = sent.length;
  await restarted.restore(chat);
  assert.equal(sent.length, appendCount);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8"))[0].receipts, [first, second]);

  items.delete("queue");
  await createReviewTimeline(Promise.resolve(root)).restore(chat);
  assert.equal(items.get("queue").kind, REVIEW_KIND);
  assert.deepEqual(items.get("queue").data.receipts, [first, second]);
});

test("deferred resolutions persist after disk recovery while the host remains unreadable", async (t) => {
  const { createReviewTimeline } = await import("../server/review-timeline.ts");
  const root = await mkdtemp(join(tmpdir(), "bot-review-disk-recovered-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "review-timeline", createHash("sha256").update("origin").digest("hex") + ".json");
  const first = { id: "queue", name: "First", state: "confirmed" };
  const second = { id: "second", name: "Second", state: "discarded" };
  const third = { id: "third", name: "Third", state: "confirmed" };
  const saved = { id: "queue", name: "", state: "anchor", receipts: [first] };
  const sent = [];
  const chat = { id: "origin", timeline: {
    async append({ data }) { sent.push(data); },
    async refetch() { return { error: "Timeline unavailable" }; },
  } };
  await mkdir(file, { recursive: true });
  const reviews = createReviewTimeline(Promise.resolve(root));
  await reviews.resolve(chat, "queue", second);
  await rm(file, { recursive: true });
  await writeFile(file, JSON.stringify([saved]));
  await reviews.resolve(chat, "queue", third);
  assert.deepEqual(sent, []);
  const persisted = JSON.parse(await readFile(file, "utf8"));
  assert.deepEqual(persisted.find(({ id }) => id === "queue").receipts, [first, second, third]);

  chat.timeline.refetch = async () => ({ entries: [] });
  await createReviewTimeline(Promise.resolve(root)).restore(chat);
  assert.deepEqual(sent.find(({ id }) => id === "queue").receipts, [first, second, third]);
});

test("restore follows a moved child to its host anchor and persists the full group", async (t) => {
  const { createReviewTimeline } = await import("../server/review-timeline.ts");
  const { REVIEW_KIND } = await import("../shared/bots.ts");
  const root = await mkdtemp(join(tmpdir(), "bot-review-moved-child-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "review-timeline", createHash("sha256").update("origin").digest("hex") + ".json");
  const first = { id: "first", name: "First", state: "confirmed" };
  const second = { id: "second", name: "Second", state: "discarded" };
  const saved = { ...first, anchorId: "old-queue" };
  const child = { ...first, anchorId: "new-queue" };
  const anchor = { id: "new-queue", name: "", state: "anchor", receipts: [first, second] };
  await mkdir(join(root, "review-timeline"));
  await writeFile(file, JSON.stringify([saved]));
  const item = (data) => ({ item: { type: "plugin", id: data.id, kind: REVIEW_KIND, version: 1, data } });
  const sent = [];
  let anchorVisible = true;
  const chat = { id: "origin", timeline: {
    async append({ data }) { sent.push(data); },
    async refetch({ direction }) {
      if (direction === "tail") return { entries: [item(child)], hasOlder: anchorVisible, startCursor: "previous" };
      return { entries: [item(anchor)], hasOlder: false };
    },
  } };
  await createReviewTimeline(Promise.resolve(root)).restore(chat);
  assert.deepEqual(sent, []);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), [child, anchor]);

  anchorVisible = false;
  await createReviewTimeline(Promise.resolve(root)).restore(chat);
  assert.deepEqual(sent, [anchor]);
});
