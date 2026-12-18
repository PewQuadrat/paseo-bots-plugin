import { createHash } from "node:crypto";
import { constants, lstat, readdir, open, type FileHandle } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";

const nativeLine = z.strictObject({
  line: z.int().positive(), ts: z.iso.datetime({ offset: true }), offset_ms: z.int().nonnegative(),
  duration_ms: z.int().nonnegative(), text: z.string().max(32_000), speaker: z.string().max(1024).nullable(),
});

type FinalEvent = {
  line: number; text: string; offset_ms: number; duration_ms?: number; speaker?: string | null;
};

// Minutes 0.43.1 flushes the line before publishing its session-scoped final event.
export async function bindOriginal(path: string) {
  const identity = await lstat(path, { bigint: true });
  if (!identity.isFile()) throw new Error("binding");
  let handle: FileHandle | undefined;
  let position = 0;
  let nextLine = 1;
  const streamed = createHash("sha256");
  let failed = false;
  let invalid = false;
  let confirmed = false;
  let archive: string | undefined;

  async function locateArchive() {
    const directory = join(dirname(path), "live-sessions");
    const files = await readdir(directory).catch(() => []);
    for (const name of files.sort().reverse()) {
      if (!/^live-transcript-\d{8}-\d{9}\.jsonl$/u.test(name)) continue;
      const candidate = join(directory, name);
      const info = await lstat(candidate, { bigint: true }).catch(() => undefined);
      if (info?.dev === identity.dev && info.ino === identity.ino && info.birthtimeNs === identity.birthtimeNs && info.isFile()) {
        archive = path = candidate;
        return;
      }
    }
  }

  async function close() {
    const file = handle;
    handle = undefined;
    await file?.close();
  }

  async function check() {
    const current = await lstat(path, { bigint: true });
    if (current.dev !== identity.dev || current.ino !== identity.ino || !current.isFile() ||
        current.birthtimeNs !== identity.birthtimeNs || current.size < position) throw new Error("binding");
    return current;
  }

  async function reader() {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat({ bigint: true });
      if (!info.isFile() || info.dev !== identity.dev || info.ino !== identity.ino ||
          info.birthtimeNs !== identity.birthtimeNs) throw new Error("binding");
      return file;
    } catch (error) {
      await file.close();
      throw error;
    }
  }

  // The next segment truncates this path. Seal the staged original bytes before releasing the host.
  async function confirm() {
    await close();
    const before = await check();
    handle = await reader();
    const final = createHash("sha256");
    const buffer = Buffer.allocUnsafe(128 * 1024);
    let offset = 0;
    while (offset < before.size) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
      if (!bytesRead) throw new Error("truncated");
      if (offset < position) final.update(buffer.subarray(0, Math.min(bytesRead, position - offset)));
      offset += bytesRead;
    }
    const after = await check();
    if (before.size !== after.size || before.ctimeNs !== after.ctimeNs || before.mtimeNs !== after.mtimeNs ||
        BigInt(offset) !== after.size || !final.digest().equals(streamed.digest())) throw new Error("changed");
    if (offset !== position) failed = true;
    confirmed = true;
  }

  async function snapshot(events: FinalEvent[], final: boolean) {
    if (final) await locateArchive();
    const verified: string[] = [];
    if (invalid || confirmed || (!events.length && !final)) return verified;
    try {
      await check();
      if (events.length) handle ??= await reader();
      let bytes = Buffer.alloc(0);
      let offset = position;
      for (const event of events) {
        if (event.line !== nextLine) failed = true;
        while (true) {
          let end = bytes.indexOf(10);
          while (end < 0) {
            if (bytes.length >= 256 * 1024) throw new Error("binding");
            const buffer = Buffer.allocUnsafe(64 * 1024);
            const { bytesRead } = await handle!.read(buffer, 0, buffer.length, offset);
            if (!bytesRead) throw new Error("binding");
            offset += bytesRead;
            bytes = Buffer.concat([bytes, buffer.subarray(0, bytesRead)]);
            end = bytes.indexOf(10);
          }
          const raw = bytes.toString("utf8", 0, end);
          const row = nativeLine.parse(JSON.parse(raw));
          if (row.line < nextLine || row.line > event.line) throw new Error("binding");
          streamed.update(bytes.subarray(0, end + 1));
          bytes = bytes.subarray(end + 1);
          position += end + 1;
          nextLine = row.line + 1;
          if (row.line < event.line) continue;
          if (row.text !== event.text || row.offset_ms !== event.offset_ms ||
              row.duration_ms !== event.duration_ms || row.speaker !== (event.speaker ?? null)) throw new Error("binding");
          verified.push(raw);
          break;
        }
      }
      if (final) await confirm();
      else await check();
      return verified;
    } catch {
      invalid = failed = true;
      return [];
    } finally {
      if (final || invalid) await close();
    }
  }

  return { snapshot, close, get archive() { return archive; }, get failed() { return failed; }, get confirmed() { return confirmed; } };
}
