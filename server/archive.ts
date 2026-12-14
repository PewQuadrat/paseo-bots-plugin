import type { createStore } from "./store.ts";

export type ArchivedTask = { kind: "schedule" | "event"; id: string };
export type BotAutomations = {
  active(): Promise<ArchivedTask[]>;
  pause(task: ArchivedTask): Promise<unknown>;
  resume(task: ArchivedTask): Promise<unknown>;
};
type Store = Pick<ReturnType<typeof createStore>, "get" | "archive" | "restore">;

/** Pauses the Bot's active tasks, records them for restoring, and returns how many it paused. */
export async function archiveBot(store: Store, botId: string, automations: BotAutomations) {
  if ((await store.get(botId)).archivedAt) return 0;
  const tasks = await automations.active();
  // Record the tasks first so an interrupted archive can still resume them.
  await store.archive(botId, tasks);
  const attempted: ArchivedTask[] = [];
  try {
    for (const task of tasks) {
      attempted.push(task);
      await automations.pause(task);
    }
  } catch (error) {
    await resumeTasks(attempted, automations);
    await store.restore(botId);
    throw error;
  }
  return tasks.length;
}

/** Resumes the tasks paused by archiving and returns how many could not resume. */
export async function restoreBot(store: Store, botId: string, automations: BotAutomations) {
  const bot = await store.get(botId);
  if (!bot.archivedAt) return 0;
  const failed = await resumeTasks(bot.archivedTasks ?? [], automations);
  await store.restore(botId);
  return failed;
}

async function resumeTasks(tasks: readonly ArchivedTask[], automations: BotAutomations) {
  let failed = 0;
  for (const task of tasks) {
    try {
      await automations.resume(task);
    } catch (error) {
      failed++;
      console.warn("Could not resume Bot task", task.kind, task.id, error);
    }
  }
  return failed;
}
