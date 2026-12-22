import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "./git.js";

// One version of the repository, checked out in its own temporary folder.
export interface Checkout {
  name: string; // "base" or "head"
  ref: string; // what the user typed, such as HEAD~1
  sha: string; // the full commit hash that ref pointed to
  dir: string; // the temporary folder with that commit checked out
}

// Checks out `base` and `head` in two temporary folders, runs `work` with them,
// and always removes both folders afterwards: on success, on an error, and on Ctrl+C.
export async function withWorktrees<T>(
  repo: string,
  refs: { base: string; head: string },
  work: (base: Checkout, head: Checkout) => Promise<T>,
): Promise<T> {
  const root = await mkdtemp(join(tmpdir(), "mergetrust-"));
  const added: string[] = [];

  // Synchronous on purpose, so it can also run inside a Ctrl+C handler.
  const cleanup = () => {
    for (const dir of added) {
      try {
        execFileSync("git", ["-C", repo, "worktree", "remove", "--force", dir], { stdio: "ignore" });
      } catch {
        // The folder may be locked or already gone. rmSync and prune below handle it.
      }
    }
    rmSync(root, { recursive: true, force: true });
    try {
      // Forget any worktree whose folder no longer exists.
      execFileSync("git", ["-C", repo, "worktree", "prune"], { stdio: "ignore" });
    } catch {
      // Nothing more to do.
    }
  };

  // Ctrl+C ends the program without running `finally`, so clean up here too.
  const onSignal = () => {
    cleanup();
    process.exit(130);
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  try {
    const base = await checkout(repo, root, "base", refs.base, added);
    const head = await checkout(repo, root, "head", refs.head, added);
    return await work(base, head);
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    cleanup();
  }
}

async function checkout(repo: string, root: string, name: string, ref: string, added: string[]): Promise<Checkout> {
  let sha: string;
  try {
    // ^{commit} makes git accept only refs that point to a commit.
    sha = await git(repo, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  } catch {
    throw new Error(`--${name} "${ref}" is not a commit in ${repo}`);
  }

  const dir = join(root, name);
  // --detach checks out the commit itself, without creating or moving a branch.
  await git(repo, ["worktree", "add", "--detach", dir, sha]);
  added.push(dir);
  return { name, ref, sha, dir };
}
