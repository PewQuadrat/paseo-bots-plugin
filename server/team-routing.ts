import { randomUUID } from "node:crypto";
import { MIN_TEAM_MEMBERS, type Face, type Post, type Progress, type Task } from "../shared/teams.ts";

type Delivery = {
  id: string;
  taskId: string;
  to: string;
  at?: number;
  postId?: string;
  from?: string;
  text: string;
  state: "pending" | "sending" | "accepted" | "done" | "unknown" | "stopped";
  turn?: string;
  question?: string;
};
type Wake = { id: string; keys: string[]; post?: string; state: Delivery["state"]; text?: string; turn?: string };
export type Discussion = Progress & {
  posts: Post[];
  queue: Delivery[];
  wakes: Wake[];
  batch: number;
  blocked?: string;
  closed?: boolean;
  intro?: boolean;
  seen: Record<string, number>;
  reading: Record<string, number>;
  turns: Record<string, string>;
  finished: string[];
  questions: Record<string, string>;
  displayed: string[];
  paused?: boolean;
};
export function discussion(team: string, main: string): Discussion {
  return {
    team,
    main,
    children: {},
    tasks: [],
    batch: 0,
    posts: [],
    queue: [],
    wakes: [],
    seen: {},
    reading: {},
    turns: {},
    finished: [],
    questions: {},
    displayed: [],
    approvals: {},
    running: false,
  };
}
export function enqueue(d: Discussion, t: Task, to: string, text: string, from?: string, question?: string) {
  d.queue.push({ id: randomUUID(), at: Date.now(), taskId: t.id, to, from, text, question, state: "pending" });
}
export function historyOffset(d: Discussion, id: string) {
  const offset = d.reading[id] ?? d.seen[id] ?? 0;
  for (let i = d.posts.length - 1; i >= offset; i--) {
    if (d.posts[i].agentId !== id) return offset;
  }
  // A handoff or decision can change task state without advancing this agent's cursor.
  if (d.reading[id] !== undefined) return;
  const active = (item: Delivery | Wake) => item.state === "sending" || item.state === "accepted";
  const notified = id === d.main
    ? d.wakes.some(active)
    : d.queue.some(q => q.from && d.children[q.to] === id && active(q));
  if (notified) return offset;
}
// Paseo folds timeline items added during a main turn into the tool transcript.
export function pendingRows(d: Discussion) {
  if (d.turns[d.main]) return [];
  const displayed = new Set(d.displayed);
  return [
    ...d.queue.flatMap(({ id, at }) => at && !displayed.has(id) ? [{ id, at, kind: "member" as const }] : []),
    ...d.posts.filter(p => !p.sent).map(({ id, at }) => ({ id, at, kind: "post" as const })),
  ].sort((a, b) => a.at - b.at);
}
export function dispatch(d: Discussion, items: { member: string; task: string; role?: string }[], members: Face[]) {
  if (members.length < MIN_TEAM_MEMBERS) throw Error("teamMembersRequired");
  if (d.closed || !items.length || items.some((i) => !members.some((m) => m.id === i.member) || !i.task.trim()))
    throw Error("teamInvalid");
  d.batch++;
  d.paused = false;
  const tasks = items.map(({ member, task, role }) => {
    const t: Task = {
      id: randomUUID(),
      batch: d.batch,
      owner: member,
      task,
      role,
      state: "working",
      requests: [],
      count: 0,
      revision: 0,
    };
    d.tasks.push(t);
    enqueue(d, t, member, task);
    return t;
  });
  return tasks;
}
export function decide(d: Discussion, post?: Post) {
  if (d.closed || d.paused) return;
  const keys: string[] = [];
  for (const t of d.tasks) {
    if (!["working", "complete", "stopped"].includes(t.state))
      keys.push(t.batch + ":" + t.id + ":" + t.state + ":" + t.revision);
  }
  for (const batch of new Set(d.tasks.map((t) => t.batch))) {
    const tasks = d.tasks.filter((t) => t.batch === batch);
    if (tasks.every((t) => t.state === "complete" && !Object.values(d.questions).includes(t.id)))
      keys.push(batch + ":summary");
  }
  for (const wake of d.wakes) {
    if (wake.state !== "pending") continue;
    wake.keys = wake.keys.filter((key) => keys.includes(key));
    if (!wake.keys.length) wake.state = "stopped";
  }
  const fresh = keys.filter((key) => !d.wakes.some((w) => w.keys.includes(key)));
  if (!fresh.length) return;
  const pending = d.wakes.find((w) => w.state === "pending");
  if (pending) pending.keys.push(...fresh);
  else {
    const id = randomUUID();

    d.wakes.push({ id, keys: fresh, state: "pending", post: post?.id });
  }
}
export function pause(d: Discussion, t: Task, state: Task["state"], reason: string) {
  t.state = state;
  t.reason = reason;
  t.revision++;
  if (state !== "uncertain") {
    for (const q of d.queue) if (q.taskId === t.id && q.state === "pending") q.state = "stopped";
    for (const [id, task] of Object.entries(d.questions)) if (task === t.id) delete d.questions[id];
  }
  decide(d);
}
export function unavailable(d: Discussion, bot: string, state: "failed" | "lost" = "failed") {
  for (const item of d.queue) if (item.to === bot && item.state !== "done") item.state = "stopped";
  delete d.approvals[d.children[bot]];
  for (const task of d.tasks) {
    if (state === "lost" && task.owner === bot && task.state === "failed" && task.reason === "teamUnfinished")
      pause(d, task, "lost", "teamInvalid");
    if (task.state !== "working") continue;
    const waiting = d.posts.some((p) => p.taskId === task.id && p.target?.id === bot && d.questions[p.id]);
    if (task.owner === bot || waiting) pause(d, task, task.owner === bot ? state : "failed", "teamInvalid");
  }
}
export type Action = {
  action: "ask" | "reply" | "comment" | "handoff" | "complete" | "escalate";
  text: string;
  taskId: string;
  reference?: string;
  target?: string;
};
export function publish(d: Discussion, members: Face[], from: string, turn: string, input: Action) {
  const { action, text, taskId, reference } = input;
  const author = members.find((m) => m.id === from);
  const question =
    action === "reply"
      ? d.posts.find((p) => p.id === reference && p.target?.id === from && Object.hasOwn(d.questions, p.id))
      : undefined;
  const t = d.tasks.find((t) => t.id === (question?.taskId ?? taskId));
  if (
    !author ||
    d.closed ||
    d.paused ||
    !text.trim() ||
    !t ||
    t.state !== "working" ||
    (action === "reply" ? !question : t.owner !== from)
  )
    throw Error("teamInvalid");
  const target = members.find((m) => m.id === (question?.author.id ?? input.target));
  if (action === "comment") {
    const duplicate = d.posts.find(
      (x) => x.turn === turn && x.author.id === from && x.taskId === taskId && x.action === action && x.text === text,
    );
    if (duplicate) return duplicate;
  }
  const post: Post = {
    id: randomUUID(),
    seq: d.posts.length + 1,
    turn,
    author,
    agentId: d.children[from],
    at: Date.now(),
    action,
    taskId: t.id,
    role: t.role || t.task,
    text,
    reference: question?.id,
  };
  if (action === "ask" || action === "handoff") {
    if (!target || target.id === from) throw Error("teamInvalid");
    const repeated = d.posts.find(
      (x) =>
        x.turn === turn &&
        x.author.id === from &&
        x.taskId === taskId &&
        x.action === action &&
        x.target?.id === target.id &&
        x.text === text,
    );
    if (action === "ask" && repeated) return repeated;
    if (action === "handoff" && Object.values(d.questions).includes(t.id)) throw Error("teamPending");
    const pair = [from, target.id].sort().join("/");
    t.requests = t.requests.filter((at) => at > Date.now() - 86400000);
    if (t.requests.length >= 20 || (pair === t.pair && t.count >= 3)) {
      pause(d, t, "limit", text);
      post.action = "escalate";
    } else {
      t.requests.push(Date.now());
      t.count = t.pair === pair ? t.count + 1 : 1;
      t.pair = pair;
      post.target = target;
      if (action === "ask") d.questions[post.id] = t.id;
      enqueue(d, t, target.id, action + " " + post.id + " " + text, from, action === "ask" ? post.id : undefined);
      if (action === "handoff") t.owner = target.id;
    }
  } else if (action === "reply" && question && target) {
    delete d.questions[question.id];
    for (const delivery of d.queue)
      if (delivery.question === question.id && delivery.state === "pending") delivery.state = "stopped";
    post.target = target;
    enqueue(d, t, target.id, "reply " + question.id + " " + text, from);
  } else if (action === "complete") {
    if (Object.values(d.questions).includes(t.id)) throw Error("teamPending");
    t.state = "complete";
    for (const q of d.queue) if (q.taskId === t.id && q.state === "pending") q.state = "stopped";
  } else if (action === "escalate") {
    pause(d, t, "decision", text);
  }
  const delivery = d.queue.find(q => q.at && !q.postId && q.to === from && q.taskId === t.id &&
    q.question === question?.id && ["sending", "accepted", "unknown"].includes(q.state));
  if (delivery) {
    delivery.postId = post.id;
    post.sent = true;
  }
  d.posts.push(post);
  d.latest = d.unread = post.id;
  decide(d, post);
  return post;
}
export function stop(d: Discussion) {
  d.paused = true;
  d.blocked = d.turns[d.main];
  for (const item of [...d.queue, ...d.wakes]) if (item.state !== "done") item.state = "stopped";
  for (const t of d.tasks) if (t.state !== "complete") t.state = "stopped";
  d.questions = {};
  d.approvals = {};
}

export function reconcile(d: Discussion, id: string, receipt: "queued" | "missing" | "finished", turn?: string) {
  const q = [...d.queue, ...d.wakes].find((x) => x.id === id);
  if (!q || q.state === "done" || q.state === "stopped" || d.paused) return;
  if (receipt !== "missing" && q.state === "unknown" && "to" in q) {
    const task = d.tasks.find((t) => t.id === q.taskId);
    if (
      task?.state === "uncertain" &&
      !d.queue.some((row) => row !== q && row.taskId === task.id && row.state === "unknown")
    ) {
      task.state = "working";
      delete task.reason;
      decide(d);
    }
  }
  if (receipt === "queued") {
    q.state = "accepted";
    return;
  }
  q.state = receipt === "missing" ? "unknown" : "done";
  if (!("to" in q)) return;
  const task = d.tasks.find((t) => t.id === q.taskId);
  if (task?.state !== "working") return;
  if (receipt === "missing") pause(d, task, "uncertain", "teamUnknown");
  else if (
    !(q.question && !d.questions[q.question]) &&
    !d.posts.some(
      (x) =>
        x.turn === (turn ?? q.turn) && x.agentId === d.children[q.to] && x.taskId === q.taskId && x.action !== "comment",
    )
  )
    pause(d, task, "decision", "teamUnfinished");
}

export function finishDelivery(d: Discussion, id: string, turn: string, receipts: string[]) {
  const row =
    id === d.main
      ? d.wakes.find((w) => receipts.includes(w.id))
      : d.queue.find((q) => d.children[q.to] === id && receipts.includes(q.id));
  if (!row || row.state === "stopped" || row.state === "done" || row.state === "pending") return;
  if (row.state === "unknown") reconcile(d, row.id, "queued");
  row.turn = turn;
  row.state = "done";
  return row;
}

export function permission(d: Discussion, id: string, requestId: string, title?: string) {
  if (d.closed || d.paused) return;
  const requests = (d.approvals[id] ??= {});
  if (title) requests[requestId] = title;
  else delete requests[requestId];
  if (!Object.keys(requests).length) delete d.approvals[id];
}
