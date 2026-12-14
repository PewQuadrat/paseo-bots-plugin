import { strict as assert } from "node:assert";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), "paseo-bots-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { createStore } = await import("../server/store.ts");
  const store = createStore(root);
  const bot = await store.create({ name: "Event helper" });
  return { root, createStore, store, bot };
}

// The weekly task was already paused by the user before archiving.
function automations(overrides = {}) {
  const state = new Map([["daily", true], ["weekly", false], ["mail", true]]);
  const kind = (id) => id === "mail" ? "event" : "schedule";
  return {
    state,
    active: async () => [...state].filter(([, enabled]) => enabled).map(([id]) => ({ kind: kind(id), id })),
    pause: async ({ id }) => { state.set(id, false); },
    resume: async ({ id }) => { state.set(id, true); },
    ...overrides,
  };
}

test("archiving pauses active tasks and restoring resumes only those tasks after a restart", async (t) => {
  const { root, createStore, store, bot } = await setup(t);
  const { archiveBot, restoreBot } = await import("../server/archive.ts");
  const tasks = automations();
  assert.equal(await archiveBot(store, bot.id, tasks), 2);
  assert.deepEqual([...tasks.state.values()], [false, false, false]);

  const reopened = createStore(root);
  assert.ok((await reopened.get(bot.id)).archivedAt);
  assert.equal(await restoreBot(reopened, bot.id, tasks), 0);
  assert.deepEqual(Object.fromEntries(tasks.state), { daily: true, weekly: false, mail: true });
  const restored = await reopened.get(bot.id);
  assert.equal(restored.archivedAt, undefined);
  assert.equal(restored.archivedTasks, undefined);
});

test("archiving twice keeps the original list of tasks to resume", async (t) => {
  const { store, bot } = await setup(t);
  const { archiveBot } = await import("../server/archive.ts");
  const tasks = automations();
  await archiveBot(store, bot.id, tasks);
  const first = await store.get(bot.id);
  assert.equal(await archiveBot(store, bot.id, tasks), 0);
  assert.deepEqual(await store.get(bot.id), first);
  assert.equal(first.archivedTasks.length, 2);
});

test("a task that cannot be paused leaves the Bot active with its tasks running", async (t) => {
  const { store, bot } = await setup(t);
  const { archiveBot } = await import("../server/archive.ts");
  const tasks = automations();
  const pause = tasks.pause;
  tasks.pause = async (task) => {
    await pause(task);
    if (task.id === "mail") throw new Error("TASK_OPERATION_FAILED");
  };
  await assert.rejects(archiveBot(store, bot.id, tasks), /TASK_OPERATION_FAILED/);
  assert.equal((await store.get(bot.id)).archivedAt, undefined);
  assert.deepEqual(Object.fromEntries(tasks.state), { daily: true, weekly: false, mail: true });
});

test("restoring brings the Bot back and counts the tasks that could not resume", async (t) => {
  const { store, bot } = await setup(t);
  const { archiveBot, restoreBot } = await import("../server/archive.ts");
  const tasks = automations();
  await archiveBot(store, bot.id, tasks);
  const { resume } = tasks;
  tasks.resume = async (task) => {
    if (task.id === "mail") throw new Error("MAIL_REAUTHORIZE");
    await resume(task);
  };
  t.mock.method(console, "warn", () => {});
  assert.equal(await restoreBot(store, bot.id, tasks), 1);
  assert.equal((await store.get(bot.id)).archivedAt, undefined);
  assert.equal(tasks.state.get("daily"), true);
});

test("schedule helpers ignore other owners, deleted schedules, and schedules that already run", async () => {
  const { activeTaskIds, resumePausedTask } = await import("../server/schedules.ts");
  const schedule = (id, agentId, status) => ({ id, status, target: { type: "agent", agentId } });
  const schedules = [schedule("on", "a", "active"), schedule("off", "a", "paused"),
    schedule("done", "a", "completed"), schedule("foreign", "b", "active")];
  const resumed = [];
  const daemon = {
    scheduleList: async () => ({ schedules }),
    scheduleResume: async ({ id }) => { resumed.push(id); return {}; },
  };
  const owner = { agentIds: ["a"] };
  assert.deepEqual(await activeTaskIds(daemon, owner), ["on"]);
  for (const id of ["on", "off", "done", "foreign", "deleted"]) await resumePausedTask(daemon, owner, id);
  assert.deepEqual(resumed, ["off"]);
});
