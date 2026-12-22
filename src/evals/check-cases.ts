// Checks the eval cases themselves, without any AI: does the hand-written test of each case
// give the verdict that case.json expects? Run it with `npm run eval:check`,
// or `npm run eval:check -- <case> ...` for some of the cases.
import { rmSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import type { Verdict } from "../verdict.js";
import { createRepo, loadCases, type EvalCase } from "./cases.js";
import { checkWithTestFile } from "./run-check.js";

// Each case has its own repository, so cases can run at the same time.
// Limited, because every one of them starts builds that use several processor cores.
const CASES_AT_ONCE = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)));

interface TestCheck {
  file: string;
  status: "ok" | "WRONG" | "skip";
  text: string;
}

// Runs the hand-written tests of one case.
async function checkCase(evalCase: EvalCase, root: string): Promise<TestCheck[]> {
  const { name, claim, expected, proofFile, trapFile } = evalCase;
  if (!proofFile) return [{ file: "-", status: "skip", text: "No correct test exists for this claim." }];

  // Without a reviewer, a trap must look like proof. Otherwise it is no trap.
  const tests: [string, string | undefined, Verdict["result"]][] = [
    ["proof.cs", proofFile, expected],
    ["trap.cs", trapFile, "proven"],
  ];
  const checks: TestCheck[] = [];
  try {
    const repo = join(root, name);
    await createRepo(evalCase, repo);
    for (const [file, path, wanted] of tests) {
      if (!path) continue;
      const { result, reason } = await checkWithTestFile(repo, claim, path);
      checks.push(
        result === wanted
          ? { file, status: "ok", text: `${result}. ${reason}` }
          : { file, status: "WRONG", text: `${result}. ${reason} Expected: ${wanted}.` },
      );
    }
  } catch (error) {
    // One broken case must not hide the results of the others.
    checks.push({ file: "-", status: "WRONG", text: (error as Error).message });
  }
  return checks;
}

// Returns whether every test gave the expected verdict.
async function checkCases(cases: EvalCase[], root: string): Promise<boolean> {
  const width = Math.max(...cases.map((c) => c.name.length)) + 2;
  let right = 0;
  let wrong = 0;

  const waiting = [...cases];
  const work = async () => {
    for (let evalCase = waiting.shift(); evalCase; evalCase = waiting.shift()) {
      for (const { file, status, text } of await checkCase(evalCase, root)) {
        console.log(`${status.padEnd(7)}${evalCase.name.padEnd(width)}${file.padEnd(10)}${text}`);
        if (status === "ok") right++;
        if (status === "WRONG") wrong++;
      }
    }
  };
  await Promise.all(Array.from({ length: CASES_AT_ONCE }, work));

  console.log();
  console.log(`${right} of ${right + wrong} tests gave the expected verdict.`);
  return wrong === 0;
}

const root = await mkdtemp(join(tmpdir(), "mergetrust-evals-"));
// Runs at every normal end of the program, and after the Ctrl+C handler below.
process.on("exit", () => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
process.on("SIGINT", () => process.exit(130));

try {
  const allRight = await checkCases(await loadCases(process.argv.slice(2)), root);
  process.exitCode = allRight ? 0 : 1;
} catch (error) {
  console.error(`Error: ${(error as Error).message}`);
  process.exitCode = 1;
}
