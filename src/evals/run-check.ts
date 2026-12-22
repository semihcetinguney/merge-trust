import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { PROVIDERS } from "../providers.js";
import type { Verdict } from "../verdict.js";

const ROOT_DIR = fileURLToPath(new URL("../../", import.meta.url));
const CLI_FILE = fileURLToPath(new URL("../cli.ts", import.meta.url));

const NO_API_KEYS = Object.fromEntries(Object.values(PROVIDERS).map((provider) => [provider.apiKeyName, undefined]));

// Runs `mergetrust check` on an eval repository with a test from a file, just as a user would.
// It gets no API key, so it can never cost anything.
export async function checkWithTestFile(repo: string, claim: string, testFile: string): Promise<Verdict> {
  const args = ["check", "--repo", repo, "--base", "HEAD~1", "--claim", claim, "--test-file", testFile];
  const output = await runCli(args);

  // Read from the text, because exit code 2 can mean "couldn't test" but also an error.
  const match = output.match(/^Verdict: (proven|not proven|couldn't test)\. (.*)$/m);
  if (!match) throw new Error(`mergetrust check gave no verdict:\n${output.trimEnd()}`);
  return { result: match[1] as Verdict["result"], reason: match[2].trim() };
}

function runCli(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", CLI_FILE, ...args], {
      cwd: ROOT_DIR, // where Node finds tsx
      env: { ...process.env, ...NO_API_KEYS },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("error", reject);
    child.on("close", () => resolve(output));
  });
}
