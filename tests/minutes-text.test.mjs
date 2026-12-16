import assert from "node:assert/strict";
import { test } from "node:test";
import { simplifyTranscript } from "../server/minutes-text.ts";

test("normalizes spoken Chinese without rewriting code, paths or URLs", () => {
  assert.equal(
    simplifyTranscript("請檢查會議錄音與麥克風。繁體範例：`const 設定 = '錄音'`、/會議/錄音.md、https://example.test/會議?q=範例。"),
    "请检查会议录音与麦克风。繁体范例：`const 設定 = '錄音'`、/會議/錄音.md、https://example.test/會議?q=範例。",
  );
  assert.equal(
    simplifyTranscript("檔案 \"/會議/每週 錄音.md\"、../錄音/會議.md、C:\\會議\\錄音.md。\n```js\nconst 音訊 = '繁體';\n```\n會議結束。"),
    "档案 \"/會議/每週 錄音.md\"、../錄音/會議.md、C:\\會議\\錄音.md。\n```js\nconst 音訊 = '繁體';\n```\n会议结束。",
  );
  assert.equal(simplifyTranscript("我们已经确认会议范围。"), "我们已经确认会议范围。");
});

test("English and source output keep the original; Traditional converts only the displayed script", async () => {
  const { transcriptForOutput } = await import("../server/minutes-text.ts");
  const input = "會議錄音。";
  assert.equal(transcriptForOutput(input, "english"), input);
  assert.equal(transcriptForOutput(input, "original"), input);
  assert.equal(transcriptForOutput(input, "simplified"), "会议录音。");
  assert.equal(transcriptForOutput("会议录音。", "traditional"), input);
});

test("continuous Chinese text stays bounded at the maximum event size", { timeout: 1_000 }, () => {
  const input = "會".repeat(32_000);
  const start = performance.now();
  assert.equal(simplifyTranscript(input), "会".repeat(32_000));
  assert.ok(performance.now() - start < 1_000);
});
