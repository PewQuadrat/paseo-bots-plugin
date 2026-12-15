import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export async function mockSkillGit(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "paseo-skill-git-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const script = join(root, "git.cjs");
  await writeFile(script, `
    const assert = require("node:assert/strict");
    const fs = require("node:fs");
    assert.equal(fs.statSync(process.env.GIT_CONFIG_GLOBAL).isFile(), true);
    assert.equal(fs.readFileSync(process.env.GIT_CONFIG_GLOBAL, "utf8"), "");
    assert.equal(process.env.GIT_CONFIG_NOSYSTEM, "1");
    assert.equal(process.env.GIT_TERMINAL_PROMPT, "0");
    const args = process.argv.slice(2);
    if (args.includes("init")) fs.mkdirSync(args.at(-1));
    if (args.includes("checkout")) fs.writeFileSync("SKILL.md", "---\\nname: weekly\\n---\\nWeekly report\\n");
    if (args.includes("rev-parse")) console.log("a".repeat(40));
  `);
  if (process.platform === "win32") {
    await writeFile(join(root, "git.cmd"), `@"${process.execPath}" "${script}" %*\r\n`);
  } else {
    await writeFile(join(root, "git"), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o700 });
  }
  const originalPath = process.env.PATH;
  t.after(() => {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
  });
  process.env.PATH = root;
  return root;
}
