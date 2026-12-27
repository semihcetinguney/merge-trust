import { execFileSync } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git, LONG_PATHS } from "./git.js";
import { stopPrograms } from "./process.js";
import { removeFolder, removeLinks } from "./remove-folder.js";

// One version of the repository, checked out in its own temporary folder.
export interface Checkout {
  name: string; // "base" or "head"
  ref: string; // what the user typed, such as HEAD~1
  sha: string; // the full commit hash that ref pointed to
  // The temporary folder with that commit checked out. It is always called "repo" and has a parent folder
  // of its own, so that files next to it can point to it in the same way for base and head.
  dir: string;
}

// Checks out `base` and `head` in two temporary folders, runs `work` with them,
// and always removes both folders afterwards: on success, on an error, and on Ctrl+C.
// Without `links`, a symbolic link becomes a small text file. A link in code that is not trusted could
// point to any file on this computer, and MergeTrust sends files of the change to the AI.
export async function withWorktrees<T>(
  repo: string,
  refs: { base: string; head: string },
  { links }: { links: boolean },
  work: (base: Checkout, head: Checkout) => Promise<T>,
): Promise<T> {
  const root = await mkdtemp(join(tmpdir(), "mergetrust-"));
  const added: string[] = [];

  // Synchronous on purpose, so it can also run inside a Ctrl+C handler.
  const cleanup = () => {
    removeLinks(root);
    for (const dir of added) {
      try {
        execFileSync("git", [...LONG_PATHS, "-C", repo, "worktree", "remove", "--force", dir], { stdio: "ignore" });
      } catch {
        // The folder may be locked or already gone. removeFolder and prune below handle it.
      }
    }
    try {
      removeFolder(root);
    } catch {
      // The verdict still counts.
      console.error(`Could not remove the temporary folder ${root}. You can delete it yourself.`);
    }
    try {
      // Forget any worktree whose folder no longer exists.
      execFileSync("git", ["-C", repo, "worktree", "prune"], { stdio: "ignore" });
    } catch {
      // Nothing more to do.
    }
  };

  // Ctrl+C ends the program without running `finally`, so clean up here too.
  const onSignal = () => {
    stopPrograms(); // first, because it still writes files in these folders
    cleanup();
    process.exit(130);
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  try {
    const base = await checkout(repo, root, "base", refs.base, links, added);
    const head = await checkout(repo, root, "head", refs.head, links, added);
    return await work(base, head);
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    cleanup();
  }
}

// The point where head branched off from base. Base can have moved on since then. Compared with its newest commit,
// the work of others would look like part of the change, only the other way round.
export async function findStart(repo: string, refs: { base: string; head: string }): Promise<{ sha: string; baseMovedOn: boolean }> {
  const base = await findCommit(repo, "base", refs.base);
  const head = await findCommit(repo, "head", refs.head);
  let sha: string;
  try {
    sha = await git(repo, ["merge-base", base, head]);
  } catch {
    throw new Error(`"${refs.base}" and "${refs.head}" have no commit in common. If this is a shallow clone, run "git fetch --unshallow" first.`);
  }
  if (sha === head) {
    throw new Error(`"${refs.head}" has no commits that "${refs.base}" does not have, so there is no change to check. Commit your work first, or give an older commit as --base.`);
  }
  return { sha, baseMovedOn: sha !== base };
}

// How many files have changes that are not in the commit that is checked. Always 0 when that is not the commit
// the user is working on, because those changes then belong to something else.
export async function countUncommitted(repo: string, head: string): Promise<number> {
  if ((await findCommit(repo, "head", head)) !== (await findCommit(repo, "head", "HEAD"))) return 0;
  const status = await git(repo, ["status", "--porcelain", "--no-renames"]);
  return status === "" ? 0 : status.split("\n").length;
}

async function findCommit(repo: string, name: string, ref: string): Promise<string> {
  try {
    // ^{commit} makes git accept only refs that point to a commit.
    return await git(repo, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  } catch {
    throw new Error(`--${name} "${ref}" is not a commit in ${repo}`);
  }
}

async function checkout(repo: string, root: string, name: string, ref: string, links: boolean, added: string[]): Promise<Checkout> {
  const sha = await findCommit(repo, name, ref);

  const dir = join(root, name, "repo");
  // --detach checks out the commit itself, without creating or moving a branch.
  await git(repo, [...(links ? [] : ["-c", "core.symlinks=false"]), "worktree", "add", "--detach", dir, sha]);
  added.push(dir);
  return { name, ref, sha, dir };
}
