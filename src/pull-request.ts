import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { visibleText } from "./claims.js";
import { git } from "./git.js";
import { removeFolder } from "./remove-folder.js";

export interface PullRequest {
  repository: string; // such as "owner/name"
  number: number;
  title: string;
  author: string;
  description: string; // what the author wrote, without hidden comments; can be empty
  baseSha: string; // a commit on the target branch, not yet the point where the pull request branched off
  headSha: string; // the last commit of the pull request
}

const API_TIMEOUT_MS = 30_000;

// An issue that the pull request says it fixes.
export interface Issue {
  number: number;
  title: string;
  description: string;
}

const MAX_ISSUES = 3;

// The environment variable with the user's token. It has a name of its own, because other tools use GITHUB_TOKEN,
// and MergeTrust keeps this variable away from the code that it builds and tests.
export const GITHUB_TOKEN_NAME = "MERGETRUST_GITHUB_TOKEN";

// Undefined when there is no token, or when it is empty.
function githubToken(): string | undefined {
  return process.env[GITHUB_TOKEN_NAME]?.trim() || undefined;
}

// The hashes go to git as arguments, so anything that is not a hash is refused.
const commitHash = z.string().regex(/^[0-9a-f]{40,64}$/);

// The few fields we use from GitHub's answer.
const ApiAnswer = z.object({
  title: z.string(),
  body: z.string().nullish(),
  user: z.object({ login: z.string() }).nullable(), // null when the account was deleted
  base: z.object({ sha: commitHash }),
  head: z.object({ sha: commitHash }),
});

const IssueAnswer = z.object({
  title: z.string(),
  body: z.string().nullish(),
  pull_request: z.unknown().optional(), // GitHub also gives pull requests here
});

// Accepts the address of any page of a pull request, such as .../pull/12 or .../pull/12/files.
export function parsePullRequestUrl(text: string): { repository: string; number: number } {
  const match = /^https:\/\/(?:www\.)?github\.com\/([\w-]+)\/([\w.-]+)\/pull\/([1-9]\d*)(?:[/?#].*)?$/i.exec(text.trim());
  if (!match) {
    throw new Error(`"${text}" is not a GitHub pull request link. Expected https://github.com/owner/name/pull/12.`);
  }
  return { repository: `${match[1]}/${match[2]}`, number: Number(match[3]) };
}

// Asks GitHub for the pull request. Without a token this only works for public repositories.
export async function readPullRequest(url: string): Promise<PullRequest> {
  const { repository, number } = parsePullRequestUrl(url);
  const name = `${repository}#${number}`;
  const token = githubToken();

  let response: Response;
  try {
    response = await askGitHub(`${repository}/pulls/${number}`);
  } catch (error) {
    throw new Error(`Could not reach GitHub to read ${name}: ${(error as Error).message}`);
  }
  if (response.status === 401) throw new Error(`GitHub did not accept the token in ${GITHUB_TOKEN_NAME}. It may be wrong or expired.`);
  if (response.status === 404) {
    // GitHub does not say that a private repository exists.
    throw new Error(
      token
        ? `GitHub shows no pull request ${name} to the token in ${GITHUB_TOKEN_NAME}. For a private repository, the token needs read access to its contents and pull requests.`
        : `GitHub has no public pull request ${name}. For a private repository, set a token as ${GITHUB_TOKEN_NAME}.`,
    );
  }
  if (response.status === 403 || response.status === 429) {
    if (!token) {
      throw new Error(`GitHub refused to show ${name}. Without a token it allows about 60 requests per hour, so try again later or set one as ${GITHUB_TOKEN_NAME}.`);
    }
    const limitReached = response.status === 429 || response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after");
    throw new Error(
      `GitHub refused to show ${name}. ${limitReached ? "The request limit of your token was reached, so try again later." : `The token in ${GITHUB_TOKEN_NAME} may not be allowed to read this repository.`}`,
    );
  }
  if (!response.ok) throw new Error(`GitHub answered with status ${response.status} for ${name}.`);

  const answer = ApiAnswer.safeParse(await response.json());
  if (!answer.success) throw new Error(`GitHub's answer for ${name} was not in the expected form.`);
  const { title, body, user, base, head } = answer.data;
  return { repository, number, title, author: user?.login ?? "unknown", description: visibleText(body ?? ""), baseSha: base.sha, headSha: head.sha };
}

function askGitHub(path: string): Promise<Response> {
  const token = githubToken();
  return fetch(`https://api.github.com/repos/${path}`, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "mergetrust", ...(token && { Authorization: `Bearer ${token}` }) },
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
}

// The issues that GitHub closes together with the pull request: https://docs.github.com/en/issues/tracking-your-work-with-issues/linking-a-pull-request-to-an-issue
// Only issues of the same repository. Otherwise a stranger could write a link to a private repository of the user,
// and the user's token would then fetch that issue for the AI.
export function linkedIssues(text: string, repository: string): number[] {
  const pattern = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+(?:https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/issues\/|([\w-]+\/[\w.-]+)?#)([1-9]\d*)\b/gi;
  const numbers = [...text.matchAll(pattern)]
    .filter(([, inLink, inName]) => (inLink ?? inName ?? repository).toLowerCase() === repository.toLowerCase())
    .map((match) => Number(match[3]));
  return [...new Set(numbers)].slice(0, MAX_ISSUES);
}

// Reads the linked issues. The check can go on without one, so a problem is only a warning.
export async function readIssues({ repository, title, description }: PullRequest, warn: (message: string) => void): Promise<Issue[]> {
  const issues: Issue[] = [];
  for (const number of linkedIssues(`${title}\n${description}`, repository)) {
    try {
      const response = await askGitHub(`${repository}/issues/${number}`);
      if (!response.ok) throw new Error(`GitHub answered with status ${response.status}`);
      const issue = IssueAnswer.parse(await response.json());
      if (issue.pull_request === undefined) issues.push({ number, title: issue.title, description: visibleText(issue.body ?? "") });
    } catch (error) {
      warn(`Warning: issue #${number} could not be read, so it is not used: ${(error as Error).message}`);
    }
  }
  return issues;
}

// The description and the issues as one text, for --description and for the AI.
export function describePullRequest({ description }: PullRequest, issues: Issue[]): string {
  return [description, ...issues.map((issue) => `Linked issue #${issue.number}: ${issue.title}\n\n${issue.description}`)]
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .join("\n\n");
}

// Lets git use the token for GitHub only. Given as environment variables, because arguments are visible to
// other programs, and a setting in the repository would stay on the disk.
function gitLogin(): Record<string, string> {
  const token = githubToken();
  if (!token) return {};
  // Added after the settings that the user's own environment may already pass in this way.
  const count = Number.parseInt(process.env.GIT_CONFIG_COUNT ?? "0", 10) || 0;
  return {
    GIT_CONFIG_COUNT: String(count + 1),
    [`GIT_CONFIG_KEY_${count}`]: "http.https://github.com/.extraHeader",
    [`GIT_CONFIG_VALUE_${count}`]: `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`,
    GIT_TERMINAL_PROMPT: "0", // an error is clearer than a question for a password
  };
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
    await git(repo, ["fetch", "--quiet", "--no-tags", address, pullRequest.baseSha, pullRequest.headSha], gitLogin());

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
