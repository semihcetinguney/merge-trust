// Posts the result of a check as a comment on the pull request. Only used by action.yml.
// Node runs this file directly, without a build or installed packages, so it may only import types from the other files.
import { appendFile, readFile } from "node:fs/promises";
import type { AICall, CheckResult, TestTry } from "../check-result.js";
import type { Verdict } from "../verdict.js";

// Hidden in the comment, to find it again after the next push.
const MARKER = "<!-- mergetrust -->";
const BOT = "github-actions[bot]";

// GitHub refuses comments above 65,536 characters.
const MAX_TEXT = 2_000;
const MAX_CODE = 30_000;

const API_TIMEOUT_MS = 30_000;
const PAGE_SIZE = 100;

const ICONS: Record<Verdict["result"], string> = {
  proven: "✅",
  "not proven": "❌",
  "couldn't test": "⚠️",
};

interface Comment {
  id: number;
  body?: string;
  user: { login: string } | null;
}

function formatComment(result: CheckResult, verdict: Verdict, headSha: string, runUrl: string): string {
  const parts = [
    MARKER,
    `### ${ICONS[verdict.result]} MergeTrust: ${verdict.result}`,
    `**Claim:** ${plain(result.claim)}`,
    plain(verdict.reason),
  ];

  // Earlier tries were unusable, so only the last one decided the verdict.
  const last = result.tries.at(-1);
  if (last?.base && last.head) {
    parts.push(`| | Before this PR | With this PR |\n| --- | --- | --- |\n| New test | ${last.base} | ${last.head} |`);
  }
  if (result.review) parts.push(`**Reviewer:** ${plain(result.review.reason)}`);
  if (last) parts.push(formatTry(last));

  const cost = result.calls.length > 0 ? ` · ${formatCost(result.calls)}` : "";
  const warning = last?.test ? " · An AI wrote this test, so it can be wrong." : "";
  parts.push(`<sub>Commit ${headSha.slice(0, 7)}${cost} · <a href="${runUrl}">Full log</a>${warning}</sub>`);
  return `${parts.join("\n\n")}\n`;
}

function formatTry({ test, explanation }: TestTry): string {
  const why = explanation ? plain(explanation) : "";
  if (!test) return why;
  const code = test.code.length > MAX_CODE ? `${test.code.slice(0, MAX_CODE)}\n// Shortened. The full log has the rest.` : test.code.trimEnd();
  // Longer than any row of backticks in the code, so the code cannot end the block.
  const longest = Math.max(0, ...[...code.matchAll(/`+/g)].map(([ticks]) => ticks.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return ["<details><summary>The test</summary>", why, `${fence}${test.className === undefined ? "typescript" : "csharp"}\n${code}\n${fence}`, "</details>"].filter(Boolean).join("\n\n");
}

function formatCost(calls: AICall[]): string {
  const count = `${calls.length} AI ${calls.length === 1 ? "call" : "calls"}`;
  let total = 0;
  for (const { costUsd } of calls) {
    // JSON leaves out a cost that is not known.
    if (costUsd === undefined) return `${count}, cost unknown`;
    total += costUsd;
  }
  return `${count}, about $${total.toFixed(4)}`;
}

// Shows text from the pull request or the AI as it is: one line, no Markdown or HTML, and no @mention that notifies people.
function plain(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  const short = line.length > MAX_TEXT ? `${line.slice(0, MAX_TEXT)}...` : line;
  return short.replace(/[\\`*_{}[\]()<>#+\-!|~&:.]/g, "\\$&").replaceAll("@", "@\u200b");
}

// Changes the comment of an earlier run, or adds the first one.
async function postComment(body: string, repository: string, pullRequest: string): Promise<void> {
  const comments = `/repos/${repository}/issues/${pullRequest}/comments`;
  for (let page = 1; ; page++) {
    const found = (await github("GET", `${comments}?per_page=${PAGE_SIZE}&page=${page}`)) as Comment[];
    // The author is checked too, because anyone can write the marker in a comment.
    const earlier = found.find((comment) => comment.user?.login === BOT && comment.body?.startsWith(MARKER));
    if (earlier) {
      await github("PATCH", `/repos/${repository}/issues/comments/${earlier.id}`, { body });
      return;
    }
    if (found.length < PAGE_SIZE) break;
  }
  await github("POST", comments, { body });
}

async function github(method: string, path: string, body?: object): Promise<unknown> {
  const response = await fetch(`${env("GITHUB_API_URL")}${path}`, {
    method,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${env("GITHUB_TOKEN")}`,
      "User-Agent": "mergetrust",
    },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
  if (response.status === 403 || response.status === 404) {
    throw new Error(`GitHub refused the comment (status ${response.status}). The workflow needs "pull-requests: write" under "permissions".`);
  }
  if (!response.ok) throw new Error(`GitHub answered with status ${response.status} to the comment.`);
  return response.json();
}

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. This script only runs inside the GitHub Action.`);
  return value;
}

try {
  const result = JSON.parse(await readFile(process.argv[2], "utf8")) as CheckResult;
  // An error, such as a wrong API key, counts as "couldn't test", as in the exit code of the program.
  const verdict = result.verdict ?? { result: "couldn't test", reason: result.error ?? "The check stopped before it had a verdict." };

  const repository = env("GITHUB_REPOSITORY");
  const runUrl = `${env("GITHUB_SERVER_URL")}/${repository}/actions/runs/${env("GITHUB_RUN_ID")}`;
  const body = formatComment(result, verdict, env("HEAD_SHA"), runUrl);

  // First, so the verdict is still on the page of the run when the comment is refused.
  await appendFile(env("GITHUB_OUTPUT"), `verdict=${verdict.result}\n`);
  await appendFile(env("GITHUB_STEP_SUMMARY"), body);
  await postComment(body, repository, env("PR_NUMBER"));
  console.log(`Posted on the pull request: ${verdict.result}.`);
} catch (error) {
  // GitHub shows a line that starts with ::error:: on the page of the run. It must stay one line.
  console.log(`::error::${(error as Error).message.replace(/\s+/g, " ")}`);
  process.exitCode = 1;
}
