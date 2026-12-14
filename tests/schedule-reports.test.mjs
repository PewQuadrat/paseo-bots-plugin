import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { appendScheduleReport, createScheduleReportStore, readScheduleReportText, restoreScheduleTimeline } from "../server/schedule-reports.ts";

const assistant = (text, turnId = "run") => ({ turnId, item: { type: "assistant_message", text } });
const tool = { turnId: "run", item: { type: "tool_call" } };
const timelineWith = (...entries) => ({
  refetch: async () => ({ entries: entries.map((entry, index) => ({ seqEnd: index + 1, ...entry })) }),
});

test("reports only the last nonempty reply from the scheduled turn and preserves its Markdown", async () => {
  const result = "  已完成 **PART6 自测**。\n\n---\n\n- 登记 8 小时\n- 已回查\n";
  const timeline = timelineWith(
    assistant("旧任务结果", "older"),
    assistant("我会检查任务。"), tool,
    assistant("任务列表返回了 502。我正在重试。"), tool,
    assistant("已处理。"), assistant(result), assistant(" \n"),
    { item: { type: "assistant_message", text: "无 turn 归属的历史文本" } },
    assistant("稍后的聊天回复", "later"),
  );
  assert.equal(await readScheduleReportText(timeline, "run"), result);
});

test("keeps a short reply and leaves a turn ending in tool activity without result text", async () => {
  assert.equal(await readScheduleReportText(timelineWith(tool, assistant("好。")), "run"), "好。");
  assert.equal(await readScheduleReportText(timelineWith(
    assistant("其他任务结果", "older"), assistant("我正在检查。"), tool, assistant(" "),
  ), "run"), "");
});

test("uses the end of projected tool activity and ignores other execution-only items", async () => {
  const progress = assistant("我正在检查。");
  assert.equal(await readScheduleReportText(timelineWith({ ...tool, seqEnd: 3 }, progress), "run"), "");
  for (const type of ["reasoning", "todo"]) {
    assert.equal(await readScheduleReportText(timelineWith(progress, { turnId: "run", item: { type } }), "run"), "");
  }
});

test("does not use the latest chat reply when the completion hook has no turn id", async () => {
  assert.equal(await readScheduleReportText(timelineWith(assistant("其他会话的回复")), null), "");
});

test("distinguishes a missing event turn from a visible turn with no final reply", async () => {
  const missing = timelineWith(assistant("Later reply", "later"));
  await assert.rejects(readScheduleReportText(missing, "run", { requireTurn: true }), /not visible/);
  assert.equal(await readScheduleReportText(timelineWith(tool), "run", { requireTurn: true }), "");
});

test("recovers the original run without using a later turn", async () => {
  const startCursor = { seq: 10, epoch: "current" };
  const timeline = {
    async refetch(options) {
      assert.equal(options.wholeTurns, true);
      if (options.direction === "tail") return {
        entries: [{ ...assistant("稍后的聊天回复", "later"), timestamp: "2026-12-04T07:01:00.000Z" }],
        hasOlder: true, startCursor,
      };
      assert.deepEqual(options.cursor, startCursor);
      return { entries: [{ ...assistant("原任务结果"), timestamp: "2026-12-04T06:00:15.000Z" }] };
    },
  };
  assert.equal(await readScheduleReportText(timeline, null, {
    startedAt: "2026-12-04T06:00:00.000Z", endedAt: "2026-12-04T06:00:20.000Z",
  }), "原任务结果");
});

test("saved reports survive a new plugin instance and only missing timeline rows are restored", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "paseo-schedule-reports-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const botId = "primary";
  const reports = [
    { id: "schedule:first", agentId: "chat", at: "2026-11-30T01:00:00Z", data: { name: "周报", state: "completed", text: "First report" } },
    { id: "schedule:second", agentId: "chat", at: "2026-11-30T02:00:00Z", data: { name: "周报", state: "completed", text: "# Second report\n\n正文" } },
  ];
  await createScheduleReportStore(root).write(botId, reports);
  const saved = await createScheduleReportStore(root).read(botId);
  assert.deepEqual(saved, reports);
  assert.deepEqual(await createScheduleReportStore(root).read("another-bot"), []);

  const current = [];
  const older = [{ item: { type: "plugin", kind: "bot-schedule-result", id: "schedule:first", data: reports[0].data } }];
  const timeline = {
    async refetch({ direction }) {
      return direction === "before"
        ? { entries: older, hasOlder: false }
        : { entries: current, hasOlder: true, startCursor: { seq: 10, epoch: "current" } };
    },
    async append(item) { current.push({ item }); },
  };
  await restoreScheduleTimeline({ timeline }, saved);
  await restoreScheduleTimeline({ timeline }, saved);
  assert.deepEqual(current, [{
    item: { type: "plugin", kind: "bot-schedule-result", version: 1, id: "schedule:second", data: reports[1].data },
  }]);
});

for (const provider of ["opencode", "unknown-provider"]) {
  test("restores a saved report once when the target runtime is unloaded: " + provider, async () => {
    const report = { id: "schedule:run", agentId: "chat", at: "2026-12-14T01:00:00Z",
      data: { name: "Weekly", state: "completed", text: "Done" } };
    const entries = [];
    let loaded = false;
    const timeline = {
      async refetch() { return { entries }; },
      async append(item) {
        if (!loaded) throw new Error("Request failed: Unknown agent 'chat' requestType=agent.timeline.append.request code=handler_error");
        entries.push({ item });
      },
    };
    const agent = {
      id: "chat", timeline,
      async refresh() { return { agent: { id: "chat", provider, archivedAt: null } }; },
      async commands() { loaded = true; return { commands: [] }; },
    };
    await restoreScheduleTimeline(agent, [report]);
    await restoreScheduleTimeline(agent, [report]);
    assert.deepEqual(entries.map(({ item }) => item.id), [report.id]);
  });
}

test("a report delivered during runtime recovery is not appended twice", async () => {
  const report = { id: "schedule:run", agentId: "chat", data: { state: "completed", text: "Done" } };
  const entries = [];
  await appendScheduleReport({
    id: "chat",
    timeline: {
      async append(item) {
        if (!entries.length) throw new Error("Unknown agent 'chat'");
        entries.push({ item });
      },
      async refetch() { return { entries }; },
    },
    async refresh() { return { agent: { id: "chat" } }; },
    async commands() { entries.push({ item: { type: "plugin", kind: "bot-schedule-result", ...report } }); },
  }, report);
  assert.equal(entries.length, 1);
});

test("archived targets and unrelated append failures keep the original error", async () => {
  for (const [archivedAt, message] of [["2026-12-12", "Unknown agent 'chat'"], [null, "Permission denied"]]) {
    const error = new Error(message);
    const agent = {
      id: "chat",
      timeline: { async append() { throw error; } },
      async refresh() { return { agent: { id: "chat", archivedAt } }; },
      async commands() { throw new Error("Unexpected command discovery"); },
    };
    await assert.rejects(appendScheduleReport(agent, { id: "schedule:run", agentId: "chat" }), error);
  }
});
