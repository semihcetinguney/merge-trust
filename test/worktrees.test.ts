import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../src/git.ts";
import { countUncommitted, findStart, withWorktrees } from "../src/worktrees.ts";
import { createTestRepo } from "./helpers.ts";

test("a change starts where its branch left base, also when base moved on", async (t) => {
  const repo = await createTestRepo(t);
  const start = await repo.commit("a.txt", "1");
  await git(repo.dir, ["checkout", "--quiet", "-b", "fix"]);
  await repo.commit("a.txt", "2");
  assert.deepEqual(await findStart(repo.dir, { base: "main", head: "fix" }), { sha: start, baseMovedOn: false });

  await git(repo.dir, ["checkout", "--quiet", "main"]);
  await repo.commit("b.txt", "work of someone else");
  assert.deepEqual(await findStart(repo.dir, { base: "main", head: "fix" }), { sha: start, baseMovedOn: true });
});

test("a head without new commits is refused", async (t) => {
  const repo = await createTestRepo(t);
  await repo.commit("a.txt", "1");
  await repo.commit("a.txt", "2");
  await assert.rejects(findStart(repo.dir, { base: "main", head: "HEAD" }), /no change to check/);
  await assert.rejects(findStart(repo.dir, { base: "main", head: "HEAD~1" }), /no change to check/);
});

test("refs without a common commit, or that do not exist, are refused", async (t) => {
  const repo = await createTestRepo(t);
  await repo.commit("a.txt", "1");
  await git(repo.dir, ["checkout", "--quiet", "--orphan", "other"]);
  await repo.commit("a.txt", "2");
  await assert.rejects(findStart(repo.dir, { base: "main", head: "other" }), /no commit in common/);
  await assert.rejects(findStart(repo.dir, { base: "nothing", head: "main" }), /--base "nothing" is not a commit/);
});

test("uncommitted files are counted only for the commit that is checked out", async (t) => {
  const repo = await createTestRepo(t);
  await repo.commit("a.txt", "1");
  await repo.commit("a.txt", "2");
  assert.equal(await countUncommitted(repo.dir, "HEAD"), 0);
  await repo.write("a.txt", "3");
  await repo.write("new.txt", "new");
  assert.equal(await countUncommitted(repo.dir, "HEAD"), 2);
  assert.equal(await countUncommitted(repo.dir, "main"), 2);
  assert.equal(await countUncommitted(repo.dir, "HEAD~1"), 0);
});

test("both versions are checked out, and removed after an error too", async (t) => {
  const repo = await createTestRepo(t);
  await repo.commit("a.txt", "old");
  await repo.commit("a.txt", "new");
  const dirs: string[] = [];
  const check = withWorktrees(repo.dir, { base: "HEAD~1", head: "HEAD" }, { links: true }, async (base, head) => {
    dirs.push(base.dir, head.dir);
    assert.equal(await readFile(join(base.dir, "a.txt"), "utf8"), "old");
    assert.equal(await readFile(join(head.dir, "a.txt"), "utf8"), "new");
    throw new Error("stop");
  });
  await assert.rejects(check, /^Error: stop$/);
  assert.equal(dirs.length, 2);
  assert.ok(dirs.every((dir) => !existsSync(dir)));
  assert.equal((await git(repo.dir, ["worktree", "list"])).split("\n").length, 1);
});
