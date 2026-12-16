import { randomUUID } from "node:crypto";
import { open, unlink, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type TranscriptRow = {
  seq: number; segment: number; line: number; elapsedMs: number; text: string; native?: string;
};

async function privateFile() {
  const path = join(tmpdir(), "paseo-minutes-" + randomUUID() + ".jsonl");
  const file = await open(path, "wx+", 0o600);
  try {
    await unlink(path);
    return file;
  } catch (error) {
    await file.close();
    await unlink(path).catch(() => undefined);
    throw error;
  }
}

const pageBytes = 48 * 1024;
const writeBytes = 128 * 1024;

export function createTranscript(openFile: () => Promise<FileHandle> = privateFile) {
  let file: FileHandle | undefined;
  let closed = false;
  let failed = false;
  let count = 0;
  let chars = 0;
  const recent: TranscriptRow[] = [];
  // One byte position per sequence number. Reads use explicit positions and never move the writer.
  const offsets = [0];

  async function release() {
    const handle = file;
    file = undefined;
    offsets.length = 0;
    await handle?.close().catch(() => { failed = true; });
  }

  // The meeting's capture queue awaits each append before polling the next page.
  async function append(rows: TranscriptRow[]) {
    if (closed || !rows.length) return;
    if (!failed) {
      try {
        file ??= await openFile();
        if (closed) return await release();
        let chunk = "";
        let size = 0;
        for (const row of rows) {
          const line = JSON.stringify(row) + "\n";
          const length = Buffer.byteLength(line);
          if (size && size + length > writeBytes) {
            await file.writeFile(chunk);
            chunk = "";
            size = 0;
          }
          chunk += line;
          size += length;
          offsets.push(offsets.at(-1)! + length);
        }
        await file.writeFile(chunk);
      } catch {
        failed = true;
        await release();
      }
    }
    if (closed) return;
    for (const { native: _, ...row } of rows) {
      recent.push(row);
      chars += row.text.length;
      while (recent.length > 500 || (recent.length > 1 && chars > 32000)) {
        const removed = recent.shift()!;
        chars -= removed.text.length;
      }
    }
    count = rows.at(-1)!.seq;
  }

  function availableFrom() {
    return failed ? recent[0]?.seq ?? 1 : 1;
  }

  async function page(after: number, limit: number, before?: number, fromFile = false): Promise<TranscriptRow[]> {
    if (closed || !count) return [];
    const first = recent[0].seq;
    const end = before === undefined ? Math.min(count, after + limit) : Math.min(count, before - 1);
    let start = before === undefined ? after : Math.max(0, end - limit);
    if (end <= start) return [];
    if (file && !failed) {
      // Allow one oversized final utterance, bounded by the Minutes event schema.
      let stop = end;
      while (stop - start > 1 && offsets[stop] - offsets[start] > pageBytes) {
        if (before === undefined) stop--;
        else start++;
      }
      if (!fromFile && start >= first - 1) return recent.slice(start - first + 1, stop - first + 1);
      try {
        const position = offsets[start];
        const bytes = Buffer.allocUnsafe(offsets[stop] - position);
        let filled = 0;
        while (filled < bytes.length) {
          const { bytesRead } = await file.read(bytes, filled, bytes.length - filled, position + filled);
          if (!bytesRead) throw new Error("Incomplete transcript");
          filled += bytesRead;
        }
        const lines = bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line) as TranscriptRow);
        if (lines.length !== stop - start || lines.some((row, i) => row.seq !== start + i + 1)) throw new Error("Invalid transcript");
        return lines;
      } catch {
        if (closed) return [];
        failed = true;
        await release();
      }
    }
    if (fromFile) return [];
    const offset = recent[0]?.seq ?? 1;
    const rows = before === undefined ? recent.slice(Math.max(0, after + 1 - offset), Math.max(0, after + 1 - offset) + limit)
      : recent.slice(Math.max(0, start + 1 - offset), Math.max(0, end + 1 - offset));
    let bytes = 0;
    for (let i = 0; i < rows.length; i++) {
      bytes += Buffer.byteLength(JSON.stringify(rows[before === undefined ? i : rows.length - 1 - i])) + 1;
      if (i && bytes > pageBytes) return before === undefined ? rows.slice(0, i) : rows.slice(-i);
    }
    return rows;
  }

  async function close() {
    closed = true;
    recent.length = 0;
    await release();
  }

  return { append, page, close, get count() { return count; }, get last() { return recent.at(-1); },
    get availableFrom() { return availableFrom(); }, get failed() { return failed; } };
}
