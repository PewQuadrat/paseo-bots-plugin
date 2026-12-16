import type { MeetingNotes } from "../shared/meetings";

function escapeText(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

export function meetingDocument(notes: MeetingNotes, times: string[], fontSize: number,
  colors: { foreground: string; foregroundMuted: string; border: string; surface1: string }) {
  let index = 0;
  return `<style>
*{box-sizing:border-box}
body{margin:0;background:transparent;color:${colors.foreground};font:${fontSize}px/1.55 system-ui,sans-serif;overflow-wrap:anywhere}
section+section{border-top:1px solid ${colors.border};padding-top:14px;margin-top:14px}
h2{font-size:1.06em;margin:0 0 8px;font-weight:600}
p{margin:0}p+p{margin-top:10px}
b{font-size:.9em;font-weight:600;background:${colors.surface1};padding:2px 6px;border-radius:5px;margin-right:6px}
time{display:inline-block;margin-left:8px;color:${colors.foregroundMuted};font-size:.85em;font-variant-numeric:tabular-nums}
</style><main>${notes.topics.map(topic => `<section><h2>${escapeText(topic.heading)}</h2>${topic.items.map(item =>
    `<p><b>${escapeText(item.label)}</b>${escapeText(item.text)}<time>${escapeText(times[index++] ?? "")}</time></p>`).join("")}</section>`).join("")}</main>`;
}
