import type { PaseoAgentTimelineHandle } from "@getpaseo/client";

export async function* canonicalTimelineItems(
  timeline: Pick<PaseoAgentTimelineHandle, "refetch">, requireCursor = false,
) {
  let page = await timeline.refetch({ direction: "tail", projection: "canonical" });
  for (;;) {
    if (page.error) throw new Error(page.error);
    for (let index = page.entries.length - 1; index >= 0; index--) yield page.entries[index].item;
    if (!page.hasOlder) break;
    if (!page.startCursor) {
      if (requireCursor) throw new Error("Missing timeline cursor");
      break;
    }
    page = await timeline.refetch({ direction: "before", cursor: page.startCursor, projection: "canonical" });
  }
}

export async function missingTimelineItems<T extends { id: string }>(
  timeline: Pick<PaseoAgentTimelineHandle, "refetch">, kind: string, rows: T[],
  matches?: (saved: T, data: unknown) => boolean,
) {
  const missing = new Map(rows.map((row) => [row.id, row]));
  if (!missing.size) return [];
  for await (const item of canonicalTimelineItems(timeline)) {
    if (item.type !== "plugin" || item.kind !== kind) continue;
    const saved = missing.get(item.id);
    if (saved && (!matches || matches(saved, item.data))) missing.delete(item.id);
    if (!missing.size) break;
  }
  return [...missing.values()];
}
