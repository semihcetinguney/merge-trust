import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { CheckResult } from "../check-result.js";
import { NO_KEYS } from "../process.js";
import type { Verdict } from "../verdict.js";

const ROOT_DIR = fileURLToPath(new URL("../../", import.meta.url));
const CLI_FILE = fileURLToPath(new URL("../cli.ts", import.meta.url));

// Runs `mergetrust check` on an eval repository with a test from a file, just as a user would.
// It gets no API key, so it can never cost anything.
export async function checkWithTestFile(repo: string, claim: string, testFile: string, moreArgs: string[]): Promise<Verdict & { sideEffects: number }> {
  const output = await runCheck(repo, claim, ["--test-file", testFile, ...moreArgs], { ...process.env, ...NO_KEYS });

  // Read from the text, because exit code 2 can mean "couldn't test" but also an error.
  const match = output.match(/^Verdict: (proven|works as claimed|not proven|couldn't test)\. (.*)$/m);
  if (!match) throw new Error(`mergetrust check gave no verdict:\n${output.trimEnd()}`);
  const sideEffects = Number(output.match(/^Side effects: (\d+) found\.$/m)?.[1] ?? 0);
  return { result: match[1] as Verdict["result"], reason: match[2].trim(), sideEffects };
}

// Runs `mergetrust check` on an eval repository with an AI, chosen by `aiArgs`. This costs money.
// The result has a verdict or an error, and the calls that were paid for in both cases.
export async function checkWithAI(repo: string, claim: string, aiArgs: string[], jsonFile: string): Promise<CheckResult> {
  const output = await runCheck(repo, claim, [...aiArgs, "--json", jsonFile], process.env);
  let result: CheckResult;
  try {
    result = JSON.parse(await readFile(jsonFile, "utf8")) as CheckResult;
  } catch {
    throw new Error(`mergetrust check saved no result:\n${output.trimEnd()}`);
  }
  if (result.verdict || result.error) return result;
  return { ...result, error: `mergetrust check stopped early:\n${output.trimEnd()}` };
}

function runCheck(repo: string, claim: string, moreArgs: string[], env: NodeJS.ProcessEnv): Promise<string> {
  const args = ["check", "--repo", repo, "--base", "HEAD~1", "--claim", claim, ...moreArgs];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", CLI_FILE, ...args], {
      cwd: ROOT_DIR, // where Node finds tsx
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("error", reject);
    child.on("close", () => resolve(output));
  });
}
