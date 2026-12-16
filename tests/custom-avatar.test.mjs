import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore } from "../server/store.ts";
import { parseAvatar } from "../shared/avatar.ts";

const face = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const range = [-10, 10];
const rig = {
  head: { x: .5, y: .5, rx: .4, ry: .4, depth: .1 },
  rest: { yaw: 0, pitch: 0 }, idle: { yaw: 0, pitch: 0 },
  headYaw: range, headPitch: range, gazeYaw: range, gazePitch: range, reach: 1, overflow: .1,
};
const pack = { format: "bot-avatar-pack", version: 1, rig, layers: { face, hair: face, back: face } };
const file = { name: "cat.json", json: JSON.stringify(pack) };

test("avatar accepts layered and single-face packs and rejects unsafe input", () => {
  assert.deepEqual(parseAvatar(file.json), pack);
  assert.deepEqual(parseAvatar(JSON.stringify({ ...pack, layers: { face } })).layers, { face });
  for (const patch of [{ version: 2 }, { layers: {} }, { layers: { face, eyes: "https://example.com" } },
    { layers: { face: "data:image/svg+xml;base64,AAAA" } }, { layers: { face: face.slice(0, -8) } },
    { rig: { ...rig, zoom: 10000 } }, { rig: { ...rig, locks: {} } }, { rig: { ...rig, eyes: { mode: "bad" } } },
    { meta: { constructor: "bad" } }]) {
    assert.throws(() => parseAvatar(JSON.stringify({ ...pack, ...patch })));
  }
  assert.throws(() => parseAvatar(" ".repeat(2097153)));
});

test("avatar lifecycle isolates Bot files, checks revisions, preserves profile on failure and cleans up", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bots-avatar-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = createStore(root);
  const bot = await store.create({ name: "Kit" }, { avatar: { expected: null, file } });
  const expected = bot.avatar.revision;
  assert.equal(await createStore(root).readAvatar(bot.id, expected), file.json);
  assert.doesNotMatch(await readFile(join(root, "assistants.json"), "utf8"), /base64/);
  await assert.rejects(store.readAvatar("primary", expected));
  await assert.rejects(store.update(bot.id, { name: "Bad" }, { expected, file: { ...file, json: "{}" } }));
  assert.equal((await store.get(bot.id)).name, "Kit");
  await store.archive(bot.id, []);
  await store.restore(bot.id);
  const next = await store.update(bot.id, {}, { expected, file: { ...file, name: "new.json" } });
  await assert.rejects(store.update(bot.id, {}, { expected, file: null }), /AVATAR_CONFLICT/);
  assert.deepEqual(await readdir(join(root, "avatars")), [next.avatar.revision + ".json"]);
  await store.update(bot.id, {}, { expected: next.avatar.revision, file: null });
  assert.equal((await store.get(bot.id)).avatar, undefined);
  await store.update(bot.id, {}, { expected: null, file });
  await store.remove(bot.id);
  assert.deepEqual(await readdir(join(root, "avatars")), []);
});

test("optional idle pose, lock parameters, data limits and animation checks", () => {
  const json = (changes) => JSON.stringify({ ...pack, rig: { ...rig, ...changes } });
  assert.deepEqual(parseAvatar(json({ idle: undefined })).rig.rest, rig.rest);
  assert.throws(() => parseAvatar(json({ locks: { root: .5, full: .7, x: [.4, .6] } })));
  assert.throws(() => parseAvatar(json({ bumps: Array(65).fill({ x: .5, y: .5, r: .1, depth: .1 }) })));
  const png = Buffer.from(face.split(",")[1], "base64");
  png.writeUInt32BE(8192, 16);
  assert.throws(() => parseAvatar(JSON.stringify({ ...pack, layers: { face: "data:image/png;base64," + png.toString("base64") } })));
  assert.throws(() => parseAvatar(JSON.stringify({ ...pack, meta: JSON.parse("[".repeat(17) + "]".repeat(17)) })));
});

test("a damaged optional layer cannot replace a valid avatar, and a stale preset edit conflicts", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bots-avatar-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = createStore(root);
  const bot = await store.update("primary", {}, { expected: null, file });
  const expected = bot.avatar.revision;
  const png = Buffer.from(face.split(",")[1], "base64");
  png.fill(0, 41, 52);
  const hair = "data:image/png;base64," + png.toString("base64");
  const json = JSON.stringify({ ...pack, layers: { face, hair } });
  await assert.rejects(store.update("primary", {}, { expected, file: { ...file, json } }));
  await assert.rejects(store.update("primary", { portrait: "bean" }, { expected: null, file: null }), /AVATAR_CONFLICT/);
  assert.equal(await store.readAvatar("primary", expected), file.json);
});

test("static avatars use the supplied composite or preserve back-to-front layer order", async () => {
  const { staticLayers } = await import("../shared/avatar.ts");
  assert.deepEqual(staticLayers({ face, flat: "flat" }), ["flat"]);
  assert.deepEqual(staticLayers({ face, hair: "hair", eyes: "eyes", back: "back" }), ["back", face, "eyes", "hair"]);
});
