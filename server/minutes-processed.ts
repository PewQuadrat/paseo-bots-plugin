import { constants, open, lstat, rename, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parse } from "yaml";
import { z } from "zod";

const processedEvent = z.object({
  event_type: z.literal("AudioProcessed"), seq: z.int().positive(), source_path: z.string(),
  content_type: z.literal("meeting"), path: z.string(), title: z.string(),
});

async function document(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > 16 * 1024 * 1024 || info.nlink !== 1) throw new Error("binding");
    return { info, text: await file.readFile("utf8") };
  } finally {
    await file.close();
  }
}

export async function processedTranscript(options: {
  events(): Promise<unknown>; cursor: number; wav?: string; pid: number; root: string; output: string;
  started: number; title: string; signal: AbortSignal;
}) {
  const { root, output, pid, signal, started, wav } = options;
  const deadline = Date.now() + 5 * 60_000;
  while (!signal.aborted && Date.now() < deadline) {
    const events = z.array(z.unknown()).parse(await options.events());
    for (const raw of events) {
      const result = processedEvent.safeParse(raw);
      if (!result.success || result.data.seq <= options.cursor) continue;
      const { source_path, path, title } = result.data;
      const job = dirname(source_path) === join(root, "jobs") &&
        new RegExp("^job-[0-9]{17}-" + pid + "-[0-9]+\\.wav$").test(source_path.slice(source_path.lastIndexOf("/") + 1));
      if ((!wav || source_path !== wav) && !job) continue;
      if (dirname(path) !== output || !path.endsWith(".md")) return;
      let { text, info } = await document(path);
      if (info.mtimeMs < started || !text.startsWith("---\n")) return;
      const end = text.indexOf("\n---\n", 4);
      if (end < 0) return;
      const header = text.slice(0, end);
      const metadata = z.object({ type: z.literal("meeting"), title: z.string() }).parse(parse(header));
      if (metadata.title !== title) return;
      const date = Date.parse(/^date: (.+)$/mu.exec(header)?.[1] ?? "");
      if (!Number.isFinite(date) || date < started - 2000 || date > Date.now() + 2000) return;
      const body = text.slice(end + 5).split(/^## Transcript\s*$/mu)[1]?.split(/^## /mu)[0] ?? "";
      const lines = Array.from(body.matchAll(/^\[(?:(\d+):)?(\d+):(\d{2})\][ \t]+(.+)$/gmu), match => ({
        offsetMs: (Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3])) * 1000,
        text: match[4].trim(),
      })).filter(row => row.text && row.text.length <= 32000);
      async function setTitle(value: string) {
        if (signal.aborted || !/^title: .+$/mu.test(header)) return false;
        const next = text.replace(/^title: .+$/mu, () => "title: " + JSON.stringify(value));
        const temp = join(output, "." + randomUUID() + ".tmp");
        try {
          await writeFile(temp, next, { flag: "wx", mode: info.mode & 0o777 });
          const current = await lstat(path);
          if (signal.aborted || current.ino !== info.ino || current.ctimeMs !== info.ctimeMs) return false;
          await rename(temp, path);
          info = await lstat(path);
          text = next;
          return true;
        } finally {
          await unlink(temp).catch(() => undefined);
        }
      }
      const named = title === options.title || await setTitle(options.title).catch(() => false);
      return { lines, named, setTitle };
    }
    await delay(2000, undefined, { signal, ref: false });
  }
}
