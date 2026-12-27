import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { git } from "../src/git.ts";
import { NO_KEYS } from "../src/process.ts";
import { createTestRepo } from "./helpers.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

// Runs the program without any API key, so it can never cost anything.
function check(...args: string[]) {
  const { status, stdout, stderr } = spawnSync(process.execPath, ["--import", "tsx", join(ROOT, "src", "cli.ts"), "check", ...args], {
    cwd: ROOT,
    env: { ...process.env, ...NO_KEYS },
    encoding: "utf8",
  });
  return { status, output: stdout + stderr };
}

const AI = ["--dry-run", "--provider", "anthropic", "--model", "some-model"];

test("an empty claim is refused", () => {
  for (const claim of ["", "   "]) {
    const { status, output } = check("--repo", ".", "--base", "main", `--claim=${claim}`, ...AI);
    assert.equal(status, 2);
    assert.match(output, /--claim is empty/);
  }
});

test("missing options and keys are refused before anything else happens", () => {
  assert.match(check("--repo", ".").output, /Missing --base, --claim/);
  const { status, output } = check("--repo", ".", "--base", "main", "--claim", "x", "--provider", "anthropic", "--model", "m");
  assert.equal(status, 2);
  assert.match(output, /ANTHROPIC_API_KEY is not set/);
});

// The change has no code, so the check ends before it builds anything.
test("it warns about uncommitted work and a base that moved on", async (t) => {
  const repo = await createTestRepo(t);
  await repo.commit("a.txt", "1");
  await git(repo.dir, ["checkout", "--quiet", "-b", "fix"]);
  await repo.commit("a.txt", "2");
  const clean = check("--repo", repo.dir, "--base", "main", "--claim", "x", ...AI);
  assert.equal(clean.status, 2);
  assert.match(clean.output, /Verdict: couldn't test\..*touches no C#, TypeScript or Python code/);
  assert.doesNotMatch(clean.output, /not committed|newer commits/);

  await git(repo.dir, ["checkout", "--quiet", "main"]);
  await repo.commit("b.txt", "1");
  await git(repo.dir, ["checkout", "--quiet", "fix"]);
  await repo.write("a.txt", "3");
  const { output } = check("--repo", repo.dir, "--base", "main", "--claim", "x", ...AI);
  assert.match(output, /"main" has newer commits/);
  assert.equal(output.match(/1 file has changes that are not committed/g)?.length, 2);
});
