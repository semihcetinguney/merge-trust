import { rmSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { git } from "./git.js";

export interface PullRequest {
  repository: string; // such as "owner/name"
  number: number;
  title: string;
  author: string;
  baseSha: string; // a commit on the target branch, not yet the point where the pull request branched off
  headSha: string; // the last commit of the pull request
}

const API_TIMEOUT_MS = 30_000;

// The hashes go to git as arguments, so anything that is not a hash is refused.
const commitHash = z.string().regex(/^[0-9a-f]{40,64}$/);

// The few fields we use from GitHub's answer.
const ApiAnswer = z.object({
  title: z.string(),
  user: z.object({ login: z.string() }).nullable(), // null when the account was deleted
  base: z.object({ sha: commitHash }),
  head: z.object({ sha: commitHash }),
});

// Accepts the address of any page of a pull request, such as .../pull/12 or .../pull/12/files.
export function parsePullRequestUrl(text: string): { repository: string; number: number } {
  const match = /^https:\/\/(?:www\.)?github\.com\/([\w-]+)\/([\w.-]+)\/pull\/([1-9]\d*)(?:[/?#].*)?$/i.exec(text.trim());
  if (!match) {
    throw new Error(`"${text}" is not a GitHub pull request link. Expected https://github.com/owner/name/pull/12.`);
  }
  return { repository: `${match[1]}/${match[2]}`, number: Number(match[3]) };
}

// Asks GitHub for the pull request. This works without a token, but only for public repositories.
export async function readPullRequest(url: string): Promise<PullRequest> {
  const { repository, number } = parsePullRequestUrl(url);
  const name = `${repository}#${number}`;

  let response: Response;
  try {
    response = await fetch(`https://api.github.com/repos/${repository}/pulls/${number}`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "mergetrust" },
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
  } catch (error) {
    throw new Error(`Could not reach GitHub to read ${name}: ${(error as Error).message}`);
  }
  if (response.status === 404) {
    throw new Error(`GitHub has no public pull request ${name}. Private repositories are not supported yet.`);
  }
  if (response.status === 403 || response.status === 429) {
    throw new Error(`GitHub refused to show ${name}. Without a token it allows about 60 requests per hour, so try again later.`);
  }
  if (!response.ok) throw new Error(`GitHub answered with status ${response.status} for ${name}.`);

  const answer = ApiAnswer.safeParse(await response.json());
  if (!answer.success) throw new Error(`GitHub's answer for ${name} was not in the expected form.`);
  const { title, user, base, head } = answer.data;
  return { repository, number, title, author: user?.login ?? "unknown", baseSha: base.sha, headSha: head.sha };
}

// Downloads the pull request into a temporary repository, runs `work` with it,
// and always removes it afterwards: on success, on an error, and on Ctrl+C.
export async function withPullRequest<T>(
  pullRequest: PullRequest,
  work: (repo: string, refs: { base: string; head: string }) => Promise<T>,
): Promise<T> {
  const repo = await mkdtemp(join(tmpdir(), "mergetrust-pr-"));

  // withWorktrees has its own Ctrl+C handler, which ends the program. "exit" still runs after that.
  // setImmediate lets that handler go first, because it needs this repository to remove its worktrees.
  const onExit = () => {
    try {
      removeFolder(repo);
    } catch {
      console.error(`Could not remove the temporary folder ${repo}. You can delete it yourself.`);
    }
  };
  const onSignal = () => setImmediate(() => process.exit(130));
  process.once("exit", onExit);
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  try {
    await git(repo, ["init", "--quiet"]);
    // GitHub also keeps the commits of a fork's pull request in the target repository, so one address is enough.
    const address = `https://github.com/${pullRequest.repository}.git`;
    await git(repo, ["fetch", "--quiet", "--no-tags", address, pullRequest.baseSha, pullRequest.headSha]);

    // The target branch may have moved on since. Comparing with where the pull request
    // branched off keeps other people's changes out of the check.
    const base = await git(repo, ["merge-base", pullRequest.baseSha, pullRequest.headSha]);

    // Names for the two commits, so the output shows more than a hash.
    await git(repo, ["update-ref", "refs/heads/pr-base", base]);
    await git(repo, ["update-ref", "refs/heads/pr-head", pullRequest.headSha]);
    return await work(repo, { base: "pr-base", head: "pr-head" });
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    process.off("exit", onExit);
    removeFolder(repo);
  }
}

// Windows refuses to remove a folder while a git command that was just stopped still uses it,
// and the retry option of rmSync does not cover that error. So wait and try again, for up to 2 seconds.
// Synchronous on purpose, so it can also run while the program exits.
function removeFolder(dir: string): void {
  for (let triesLeft = 10; ; triesLeft--) {
    try {
      return rmSync(dir, { recursive: true, force: true });
    } catch (error) {
      if (triesLeft === 0) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    }
  }
}
