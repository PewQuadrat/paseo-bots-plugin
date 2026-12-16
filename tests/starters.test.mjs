import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createStarters, deliverStarter, ensureIntro } from "../server/starters.ts";

const bot = "bot:a", team = "team:a";
const first = { name: " Morning ", content: " Check my calendar. " };
const other = { name: "", content: "Check mail" };
async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), "starters-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { store: createStarters(root), root };
}
test("manual edits enforce three entries, unique labels and content, revision and owner", async t => {
  const { store, root } = await setup(t);
  for (const [items, reason] of [
    [[{ name: "Title", content: "  " }], /starterRequired/],
    [[first, { ...first, name: "Second" }], /starterDuplicate/],
    [[first, { name: "", content: "Morning" }], /starterNameTaken/],
    [[first, other, { content: "3" }, { content: "4" }], /starterFull/],
  ]) await assert.rejects(store.save(bot, 0, items), reason);
  const saved = await store.save(bot, 0, [first, other, { content: "3" }]);
  assert.equal(saved.items[0].content, "Check my calendar.");
  assert.equal(saved.items[0].name, "Morning");
  assert.equal(saved.items[2].name, "");
  assert.deepEqual(await createStarters(root).get(bot), saved);
  assert.equal((await store.get(team)).items.length, 0);
  await assert.rejects(store.save(bot, 0, []), /starterStale/);
  const races = await Promise.allSettled([store.save(bot, 1, []), store.save(bot, 1, [other])]);
  assert.equal(races.filter(x => x.status === "fulfilled").length, 1);
  await store.remove(bot);
  assert.equal((await store.get(bot)).items.length, 0);
});
test("a proposal is bound to one chat, cannot clobber a concurrent edit, and is never auto-applied", async t => {
  const { store } = await setup(t);
  const saved = await store.save(team, 0, [other, first]);
  const target = saved.items[1];
  const draft = await store.propose(team, "main", { content: "New", name: "New" }, target.id);
  assert.deepEqual(await store.get(team), saved);
  await assert.rejects(store.review(team, "child", draft.id), /starterUnavailable/);
  await assert.rejects(store.review(bot, "main", draft.id), /starterUnavailable/);
  await store.save(team, 1, [{ ...target, content: "Changed" }]);
  await assert.rejects(store.review(team, "main", draft.id, "confirm", 1, 1), /starterStale/);
  const updated = await store.review(team, "main", draft.id, "revise", 1, 2, { name: "", content: "Approved" });
  assert.equal(updated.draft.before.content, "Changed");
  assert.equal((await store.get(team)).items[0].content, "Changed");
  await assert.rejects(store.review(team, "main", draft.id, "confirm", 1, 2), /starterStale/);
  const result = await store.review(team, "main", draft.id, "confirm", 2, 2);
  assert.equal(result.draft.status, "applied");
  assert.deepEqual(result.config.items, [{ id: target.id, name: "", content: "Approved" }]);
  await assert.rejects(store.review(team, "main", draft.id, "confirm", 2, 2), /starterStale/);
});
test("a full list blocks additions, discarded and deleted targets cannot be applied", async t => {
  const { store } = await setup(t);
  const list = await store.save(bot, 0, [first, other, { content: "3" }]);
  const add = await store.propose(bot, "a", { content: "More" });
  await assert.rejects(store.review(bot, "a", add.id, "confirm", 1, 1), /starterFull/);
  await store.review(bot, "a", add.id, "discard", 1);
  await assert.rejects(store.review(bot, "a", add.id, "confirm", 1, 1), /starterStale/);
  const edit = await store.propose(bot, "a", { content: "More" }, list.items[1].id);
  await store.save(bot, 1, [list.items[0], list.items[2]]);
  await assert.rejects(store.review(bot, "a", edit.id, "confirm", 1, 2), /starterStale/);
});
for (const provider of ["claude", "future-provider"]) test(provider + " uses native user messages and skips occupied chats", async t => {
  const { store } = await setup(t);
  const list = await store.save(bot, 0, [first]);
  const entries = [], sent = [];
  const agent = { id: "a", provider, timeline: {
    refetch: async () => ({ entries }), append: async item => entries.push({ item }),
  }, send: async (text, opts) => { sent.push([text, opts]); entries.push({ item: { type: "user_message", text } }); } };
  await ensureIntro(agent, bot);
  await ensureIntro(agent, bot);
  assert.equal(entries.length, 1);
  await assert.rejects(deliverStarter(agent, list, 0, list.items[0].id), /starterStale/);
  await assert.rejects(deliverStarter({ ...agent, send: undefined }, list, 1, list.items[0].id), /starterUnsupported/);
  await deliverStarter(agent, list, 1, list.items[0].id);
  await assert.rejects(deliverStarter(agent, list, 1, list.items[0].id), /starterStarted/);
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], "Check my calendar.");
  assert.equal(sent[0][1].sourceAgentId, undefined);
  assert.equal(sent[0][1].activeTurnBehavior, "queue");
  await ensureIntro(agent, bot);
  assert.equal(entries.length, 2);
});
test("draft publication waits for the reply, recovers after restart and skips already published cards", async t => {
  const { store, root } = await setup(t);
  const draft = await store.propose(bot, "a", first);
  const pending = await createStarters(root).unpublished("a");
  assert.deepEqual(pending.map(x => x.id), [draft.id]);
  assert.equal((await store.unpublished("b")).length, 0);
  await store.published(draft.id);
  assert.equal((await createStarters(root).unpublished("a")).length, 0);
});
test("a retry cannot send a changed command and review edits keep the original two revisions", async t => {
  const { retryStarter, reviewEditProblem } = await import("../shared/starters.ts");
  const { store } = await setup(t);
  const config = await store.save(bot, 0, [first]);
  const item = config.items[0];
  const draft = await store.propose(bot, "main", other, item.id);
  const attempt = { revision: config.revision, id: item.id };
  const edit = { revision: config.revision, version: draft.version, item: other };
  assert.deepEqual(retryStarter(config, attempt), item);
  assert.equal(reviewEditProblem(config, draft, edit), undefined);
  const { draft: revised } = await store.review(bot, "main", draft.id, "revise", 1, 1, { name: "", content: "New" });
  assert.equal(reviewEditProblem(config, revised, edit), "starterStale");
  const changed = await store.save(bot, 1, [{ ...item, content: "Other action" }]);
  assert.equal(retryStarter(changed, attempt), undefined);
  assert.equal(reviewEditProblem(changed, draft, edit), "starterStale");
  const deleted = await store.save(bot, 2, []);
  assert.equal(reviewEditProblem(deleted, draft, edit), "starterDeleted");
});
