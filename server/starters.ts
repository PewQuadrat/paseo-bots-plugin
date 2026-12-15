import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import type { PaseoAgentHandle } from "@getpaseo/client";
import {
  STARTER_ROW, problem, replaceStarter, staleDraft, starterFields,
  type Command, type StarterConfig, type StarterDraft,
} from "../shared/starters.ts";
import { createJsonStore } from "./json-file.ts";

type State = { configs: Record<string, StarterConfig>; drafts: (StarterDraft & { published?: boolean })[] };
function read(s: State, owner: string): StarterConfig {
  return s.configs[owner] ?? { revision: 0, items: [] };
}
function save(s: State, owner: string, revision: number, items: Command[]) {
  const config = read(s, owner);
  if (config.revision !== revision) throw Error("starterStale");
  const ids = new Set(config.items.map(x => x.id));
  const next = items.map(item => {
    if (item.id && !ids.delete(item.id)) throw Error("starterStale");
    return { ...starterFields.parse(item), id: item.id ?? randomUUID() };
  });
  const error = problem(next);
  if (error) throw Error(error);
  return s.configs[owner] = { items: next, revision: revision + 1 };
}
export function createStarters(root: string) {
  const db = createJsonStore<State>(join(root, "starters.json"), () => ({ configs: {}, drafts: [] }));
  return {
    get: async (owner: string) => read(await db.read(), owner),
    save: async (owner: string, revision: number, items: Command[]) => (await db.mutate(s => save(s, owner, revision, items)))!,
    remove: (owner: string) => db.mutate(s => {
      delete s.configs[owner];
      s.drafts = s.drafts.filter(d => d.owner !== owner);
      return true;
    }),
    async unpublished(agentId?: string) {
      return (await db.read()).drafts.filter(d => d.status === "pending" && !d.published && (!agentId || d.agentId === agentId));
    },
    published: (id: string) => db.mutate(s => {
      const draft = s.drafts.find(d => d.id === id);
      if (draft) return draft.published = true;
    }),
    async propose(owner: string, agentId: string, item: Command, id?: string) {
      return (await db.mutate(s => {
        const before = id ? read(s, owner).items.find(x => x.id === id) : undefined;
        if (id && !before) throw Error("starterStale");
        const after = starterFields.parse(item);
        if (!after.content) throw Error("starterRequired");
        const draft: StarterDraft = { id: randomUUID(), owner, agentId, before, after, version: 1, status: "pending" };
        s.drafts.push(draft);
        return draft;
      }))!;
    },
    async review(owner: string, agentId: string, id: string, op: "review" | "discard" | "revise" | "confirm" = "review",
      version?: number, revision?: number, item?: Command) {
      function inspect(s: State) {
        const draft = s.drafts.find(d => d.owner === owner && d.agentId === agentId && d.id === id);
        if (!draft) throw Error("starterUnavailable");
        return { draft, config: read(s, owner) };
      }
      if (op === "review") return inspect(await db.read());
      return (await db.mutate(s => {
        const { draft, config } = inspect(s);
        if (draft.status !== "pending" || version !== draft.version) throw Error("starterStale");
        if (op === "discard") draft.status = "discarded";
        else {
          if (config.revision !== revision) throw Error("starterStale");
          const items = replaceStarter(config.items, item ?? draft.after, draft.before?.id);
          if (op === "revise" && item) {
            if (!item.content.trim()) throw Error("starterRequired");
            if (draft.before) draft.before = config.items.find(x => x.id === draft.before!.id);
            draft.after = starterFields.parse(item);
          } else {
            if (staleDraft(config, draft)) throw Error("starterStale");
            save(s, owner, revision, items);
            draft.status = "applied";
          }
        }
        draft.version++;
        return inspect(s);
      }))!;
    },
  };
}

async function initialPage(agent: PaseoAgentHandle) {
  const page = await agent.timeline.refetch({ direction: "tail", projection: "canonical", limit: 20 });
  if (page.error) throw Error("starterUnavailable");
  if (page.hasOlder || page.entries.some(({ item, turnId }) => turnId || item.type === "user_message" || item.type === "assistant_message")) return;
  return page;
}
export async function ensureIntro(agent: PaseoAgentHandle, owner: string) {
  const page = await initialPage(agent);
  if (!page || page.entries.some(({ item }) => item.type === "plugin" && item.kind === STARTER_ROW)) return;
  await agent.timeline.append({ type: "plugin", kind: STARTER_ROW, version: 1, id: agent.id, data: { owner } });
}
export async function started(agent: PaseoAgentHandle) {
  return !(await initialPage(agent));
}
export async function deliverStarter(agent: PaseoAgentHandle, config: StarterConfig, revision: number, id: string) {
  const command = config.items.find(item => item.id === id);
  if (revision !== config.revision || !command) throw Error("starterStale");
  if (typeof agent.send !== "function") throw Error("starterUnsupported");
  if (await started(agent)) throw Error("starterStarted");
  const hash = createHash("sha256").update([agent.id, revision, id].join(":")).digest("hex");
  const messageId = [hash.slice(0, 8), hash.slice(8, 12), "4" + hash.slice(13, 16), "a" + hash.slice(17, 20), hash.slice(20, 32)].join("-");
  await agent.send(command.content, { messageId, activeTurnBehavior: "queue" });
}
