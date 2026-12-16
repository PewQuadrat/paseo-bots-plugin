import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, open, writeFile, readFile, rename, rm, unlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createTranscript } from "../server/meeting-transcript.ts";
import { bindOriginal } from "../server/minutes-original.ts";

const event = (line, text = "會議原文") => ({ line, ts: "2026-12-16T10:00:00.123456789+08:00",
  duration_ms: 700, offset_ms: line * 800, speaker: null, text });
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "minutes-original-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "live-transcript.jsonl");
  const row = event(1);
  await writeFile(path, JSON.stringify(row) + "\n");
  const source = await bindOriginal(path);
  t.after(() => source.close());
  return { path, source, row };
}

for (const fault of ["missing", "replacement", "reuse", "offset", "duration", "truncated"]) {
  test("native JSONL rejects " + fault + " before snapshotting foreign text", async t => {
    const { path, source, row } = await fixture(t);
    if (fault === "missing") await unlink(path);
    if (fault === "replacement") {
      await rename(path, path + ".old");
      await writeFile(path, JSON.stringify(row) + "\n");
    }
    if (fault === "reuse") await writeFile(path, JSON.stringify(event(1, "別場會議")) + "\n");
    if (fault === "offset") row.offset_ms++;
    if (fault === "duration") row.duration_ms++;
    if (fault === "truncated") await writeFile(path, '{"line":1');
    assert.deepEqual(await source.snapshot([row], true), []);
    assert.equal(source.failed, true);
  });
}

test("snapshot is taken from the actual file and an unmatched trailing line is flagged", async t => {
  const { path, source, row } = await fixture(t);
  const original = JSON.stringify(row) + "\n" + JSON.stringify(event(2)) + "\n";
  await writeFile(path, original);
  const { ts, ...identity } = row;
  const [raw] = await source.snapshot([identity], true);
  assert.equal(JSON.parse(raw).ts, ts);
  assert.equal(source.failed, true);
  assert.equal(await readFile(path, "utf8"), original);
});

test("unlinked file uses one handle, bounded pages, concurrent readers and closes on release", async t => {
  const { path } = await fixture(t);
  let handle, opened = 0;
  const log = createTranscript(async () => {
    opened++;
    handle = await open(path + ".log", "wx+", 0o600);
    await unlink(path + ".log");
    return handle;
  });
  t.after(() => log.close());
  const batch = start => Array.from({ length: 100 }, (_, i) => ({
    seq: start + i, segment: 1, line: start + i, elapsedMs: i, text: "文字".repeat(200),
  }));
  for (let i = 1; i < 2000; i += 100) await log.append(batch(i));
  const [early, later] = await Promise.all([log.page(0, 100), log.page(1700, 50), log.append(batch(2001))]);
  assert.equal(early[0].seq, 1);
  assert.ok(Buffer.byteLength(JSON.stringify(early)) < 50 * 1024);
  assert.equal(later[0].seq, 1701);
  const previous = await log.page(0, 100, later[0].seq);
  assert.equal(previous.at(-1).seq, 1700);
  assert.equal(log.failed, false);
  assert.equal(opened, 1);
  assert.equal((await handle.stat()).nlink, 0);
  await log.close();
  assert.equal(handle.fd, -1);
  assert.deepEqual(await log.page(0, 5), []);
});

test("disk failure exposes only available live coverage and never substitutes display text for originals", async () => {
  const log = createTranscript(async () => { throw new Error("ENOSPC"); });
  await log.append(Array.from({ length: 600 }, (_, i) => ({
    seq: i + 1, line: i + 1, segment: 1, elapsedMs: i, text: "会议",
  })));
  assert.equal(log.failed, true);
  assert.equal(log.availableFrom, 101);
  assert.equal((await log.page(0, 50))[0].seq, 101);
  assert.deepEqual(await log.page(0, 50, undefined, true), []);
  await log.append([601, 602, 603].map(seq => ({ seq, line: seq, elapsedMs: 0, segment: 1, text: "会".repeat(10000) })));
  assert.deepEqual((await log.page(600, 50)).map(row => row.seq), [601]);
  assert.deepEqual((await log.page(0, 50, 604)).map(row => row.seq), [603]);
  await log.close();
});

test("final verification detects same-size edits to already streamed native bytes", async t => {
  const { path, source, row } = await fixture(t);
  await source.snapshot([row], false);
  await source.close();
  await writeFile(path, JSON.stringify(event(1, "其他內容")) + "\n");
  await source.snapshot([], true);
  assert.equal(source.failed, true);
});

for (const nativeGap of [false, true]) {
  test("verified rows on both sides of a missing event, native gap " + nativeGap, async t => {
    const { path, source } = await fixture(t);
    const rows = [1, 2, 3, 4, 5].map(n => event(n, "原文" + n));
    await writeFile(path, rows.filter(r => !nativeGap || r.line !== 3).map(r => JSON.stringify(r) + "\n").join(""));
    const accepted = [];
    for (const batch of [[1], [2, 4], [5]]) {
      const raw = await source.snapshot(batch.map(n => rows[n - 1]), batch[0] === 5);
      accepted.push(...raw.map(value => JSON.parse(value).line));
    }
    assert.deepEqual(accepted, [1, 2, 4, 5]);
    assert.equal(source.failed, true);
  });
}

for (const fault of ["missing", "truncated", "replaced"]) {
  test("final pass rejects already staged records when the original is " + fault, async t => {
    const { path, row, source } = await fixture(t);
    await source.snapshot([row], false);
    await source.close();
    if (fault === "missing") await unlink(path);
    if (fault === "truncated") await writeFile(path, "");
    if (fault === "replaced") {
      await rename(path, path + ".saved");
      await writeFile(path, JSON.stringify(row) + "\n");
    }
    await source.snapshot([], true);
    assert.equal(source.failed, true);
    assert.equal(source.confirmed, false);
  });
}
