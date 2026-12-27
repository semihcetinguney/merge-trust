// Posts the result of a check as a comment on the pull request. Only used by action.yml.
// Node runs this file directly, without a build or installed packages, so it may only import types from the other files.
import { appendFile, readFile } from "node:fs/promises";
import type { AICall, CheckResult, ClaimResult, TestTry } from "../check-result.js";
import type { SideEffects } from "../side-effects.js";
import type { Verdict } from "../verdict.js";

// Hidden in the comment, to find it again after the next push.
const MARKER = "<!-- mergetrust -->";
const BOT = "github-actions[bot]";

// GitHub refuses comments above 65,536 characters.
const MAX_TEXT = 2_000;
const MAX_CODE = 14_000; // for each of at most 4 tests
const MAX_ALL_CODE = 40_000; // with several claims there can be more tests than that
const MAX_TITLE = 300;

const API_TIMEOUT_MS = 30_000;
const PAGE_SIZE = 100;

const ICONS: Record<Verdict["result"], string> = {
  proven: "✅",
  "works as claimed": "🆕",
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
    `**${result.claims ? "Pull request" : "Claim"}:** ${plain(result.claim)}`,
    plain(verdict.reason),
  ];

  if (result.claims) {
    const maxCode = Math.floor(MAX_ALL_CODE / result.claims.length);
    for (const [i, item] of result.claims.entries()) {
      const { result: outcome, reason } = item.verdict ?? { result: "couldn't test" as const, reason: "The check stopped before this claim." };
      parts.push(`#### ${ICONS[outcome]} Claim ${i + 1}: ${outcome}`, plain(item.claim), plain(reason), ...formatTest(item, result, maxCode));
    }
  } else {
    parts.push(...formatTest(result, result));
  }
  if (result.notChecked?.length) parts.push(`**Not checked:** ${result.notChecked.map(plain).join(" · ")}`);
  if (result.sideEffects) parts.push(...formatSideEffects(result.sideEffects, result));

  const cost = result.calls.length > 0 ? ` · ${formatCost(result.calls)}` : "";
  const tests = [result, ...(result.claims ?? [])].filter((item) => item.tries.at(-1)?.test).length + (result.sideEffects?.tries.length ?? 0);
  const warning = tests > 0 ? ` · An AI wrote ${tests > 1 ? "these tests, so they" : "this test, so it"} can be wrong.` : "";
  parts.push(`<sub>Commit ${headSha.slice(0, 7)}${cost} · <a href="${runUrl}">Full log</a>${warning}</sub>`);
  return `${parts.join("\n\n")}\n`;
}

// Earlier tries were unusable, so only the last one decided the verdict.
function formatTest({ tries, review, verdict }: ClaimResult, result: CheckResult, maxCode = MAX_CODE): string[] {
  const last = tries.at(-1);
  const parts: string[] = [];
  if (last?.base && last.head) {
    parts.push(`| | Before this PR | With this PR |\n| --- | --- | --- |\n| New test | ${last.base} | ${last.head} |`);
  }
  if (verdict?.result === "works as claimed") parts.push("This is about something new. It is weaker than `proven`, because no test could fail before this PR.");
  if (review) parts.push(`**Reviewer:** ${plain(review.reason)}`);
  if (last) parts.push(formatTry(last, result, maxCode));
  return parts;
}

function formatTry({ test, explanation }: TestTry, result: CheckResult, maxCode: number): string {
  const why = explanation ? plain(explanation) : "";
  return test ? formatCode("The test", why, test, result, maxCode) : why;
}

// Side effects do not change the verdict, so they come after it.
function formatSideEffects({ tries, problem }: SideEffects, result: CheckResult): string[] {
  const found = tries.filter((item) => item.outcome === "found");
  if (found.length === 0) return [`**Side effects:** ${problem ? `not checked. ${plain(problem)}` : "none found. That does not prove that there are none."}`];
  return [
    `**⚠️ Side effects:** ${found.length} found. This worked before the change, and the claim does not mention it.`,
    ...found.map(({ behaviour, reason, test }) => formatCode(escapeHtml(behaviour ?? test.testName), plain(reason), test, result)),
    ...(problem ? [`The search was not finished. ${plain(problem)}`] : []),
  ];
}

function formatCode(title: string, why: string, test: NonNullable<TestTry["test"]>, { language }: CheckResult, maxCode = MAX_CODE): string {
  const name = language ? { "C#": "csharp", TypeScript: "typescript", Python: "python" }[language] : test.className === undefined ? "typescript" : "csharp";
  const code = test.code.length > maxCode ? `${test.code.slice(0, maxCode)}\n${language === "Python" ? "#" : "//"} Shortened. The full log has the rest.` : test.code.trimEnd();
  // Longer than any row of backticks in the code, so the code cannot end the block.
  const longest = Math.max(0, ...[...code.matchAll(/`+/g)].map(([ticks]) => ticks.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return [`<details><summary>${title}</summary>`, why, `${fence}${name}\n${code}\n${fence}`, "</details>"].filter(Boolean).join("\n\n");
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

// For text inside an HTML tag, where Markdown does not count.
function escapeHtml(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("@", "@\u200b");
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
