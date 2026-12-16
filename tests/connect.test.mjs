import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConnect } from "../server/connect.ts";

test("authorization is only initiated by begin, and disconnect denies old callers", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "connect-test-"));
  const lifetime = new AbortController();
  t.after(async () => { lifetime.abort(); await rm(root, { recursive: true, force: true }); });
  let launches = 0;
  let finish;
  const adapter = {
    inspect: async () => "ready",
    authorize: async (_app, context) => {
      launches++;
      context.onUrl("https://example.test/authorize");
      const credential = await new Promise((resolve) => { finish = resolve; });
      await context.commit(credential);
    },
    tools: async () => [
      { name: "notion-fetch", inputSchema: { type: "object" } },
      { name: "notion-delete", inputSchema: { type: "object" } },
    ],
    read: async () => ({ source: "https://example.test/doc" }),
  };
  const connect = createConnect(root, lifetime.signal, { "remote-mcp": adapter, composio: adapter, "lark-cli": adapter, "apple-apps": adapter, obsidian: adapter });
  assert.equal((await connect.state("notion")).kind, "connect");
  assert.equal(launches, 0);
  assert.equal((await connect.begin("notion", "en")).kind, "waiting");
  const waiting = await connect.state("notion");
  assert.equal(waiting.kind, "waiting");
  await connect.cancel("notion");
  finish({ kind: "oauth", account: "First", accessToken: "private-token", clientId: "client" });
  assert.equal((await connect.state("notion")).kind, "cancelled");
  await connect.begin("notion", "en");
  finish({ kind: "oauth", account: "Test", accessToken: "private-token", clientId: "client" });
  for (let i = 0; i < 100 && (await connect.state("notion")).kind === "waiting"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const state = await connect.state("notion");
  assert.equal(state.kind, "connected");
  assert.equal(state.account, "Test");
  assert.doesNotMatch(JSON.stringify(state), /private-token/);
  assert.deepEqual((await connect.tools("notion")).map(({ name }) => name), ["notion-fetch", "notion-delete"]);
  assert.deepEqual(await connect.read("notion", "notion-fetch", {}), { source: "https://example.test/doc" });
  await connect.disconnect("notion");
  await assert.rejects(connect.read("notion", "notion-fetch", {}), /CONNECT_UNAVAILABLE/);
});

test("the catalog lists current apps without probing provider prerequisites", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "connect-prerequisite-"));
  const lifetime = new AbortController();
  t.after(async () => { lifetime.abort(); await rm(root, { recursive: true, force: true }); });

  let larkInstalled = false;
  const checks = [];
  const adapter = {
    inspect: async ({ name }) => {
      checks.push(name);
      return larkInstalled ? "ready" : "install_required";
    },
    authorize: () => assert.fail("These requests must not start authorization"),
  };
  const connect = createConnect(root, lifetime.signal, { "remote-mcp": adapter, composio: adapter, "lark-cli": adapter, "apple-apps": adapter, obsidian: adapter });

  assert.deepEqual(await connect.list(), {
    minutes: { kind: "connect" }, composio: { kind: "connect" }, "feishu-docs": { kind: "connect" }, "apple-apps": { kind: "connect" }, obsidian: { kind: "connect" },
  });
  assert.deepEqual(checks, []);

  assert.equal((await connect.begin("feishu-docs", "en")).kind, "install_required");
  assert.deepEqual(checks, ["Feishu Docs"]);

  larkInstalled = true;
  assert.equal((await connect.list())["feishu-docs"].kind, "install_required");
  assert.deepEqual(checks, ["Feishu Docs"]);

  assert.equal((await connect.recheck("feishu-docs")).kind, "connect");
  assert.equal((await connect.state("feishu-docs")).kind, "connect");
  assert.deepEqual(checks, ["Feishu Docs", "Feishu Docs"]);
});

test("Minutes defaults to English and remembers explicit language choices across restarts", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "connect-minutes-language-"));
  const lifetime = new AbortController();
  t.after(async () => { lifetime.abort(); await rm(root, { recursive: true, force: true }); });
  const adapter = {
    inspect: async () => "ready",
    authorize: async (_app, { commit }) => commit({ kind: "minutes", account: "minutes 0.43.1" }),
  };
  const providers = { minutes: adapter };
  const connect = createConnect(root, lifetime.signal, providers);
  assert.equal((await connect.state("minutes")).kind, "connect");
  await connect.begin("minutes", "en");
  let connected;
  for (let attempt = 0; attempt < 20; attempt++) {
    connected = await connect.state("minutes");
    if (connected.kind === "connected") break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(connected.kind, "connected");
  assert.deepEqual(connected.minutesLanguage, { recognition: "en", output: "english" });
  const saved = await connect.updateMinutesLanguage({ recognition: "zh", output: "traditional" });
  assert.equal(saved.revision, connected.revision);
  const restarted = createConnect(root, lifetime.signal, providers);
  assert.deepEqual((await restarted.state("minutes")).minutesLanguage, { recognition: "zh", output: "traditional" });
  await restarted.updateMinutesLanguage({ recognition: "auto", output: "original" });
  assert.deepEqual((await connect.state("minutes")).minutesLanguage, { recognition: "auto", output: "original" });
});
