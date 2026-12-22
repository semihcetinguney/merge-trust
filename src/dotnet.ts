import { spawn, spawnSync } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { PROVIDERS } from "./providers.js";

interface TestResult {
  name: string;
  outcome: string; // as written in the TRX report, such as Passed, Failed or NotExecuted
  message: string; // why the test failed, otherwise empty
}

// The result of building and testing one version of the code.
export interface TestRun {
  built: boolean; // false when `dotnet build` failed; no tests ran, so the counts are 0
  passed: number;
  failed: number;
  skipped: number;
  failedTests: string[];
  seconds: number; // build and tests together
  buildOutput: string; // the last lines of the build output when it failed, otherwise empty
}

// The result of running one chosen test on one version of the code.
export interface SingleTestRun {
  // "failed" means that an assertion failed. Any other exception is "crashed".
  result: "passed" | "failed" | "crashed" | "timed out" | "did not build" | "did not run";
  details: string; // the failure message or the last lines of dotnet's output; empty when it passed
}

class TimeLimitError extends Error {}

// How many lines of dotnet's output to show when something goes wrong.
const TAIL_LINES = 30;

// Build servers would keep running in the temporary folder and lock it,
// so the cleanup could not delete it.
const COMMON_ARGS = ["--nologo", "--disable-build-servers"];

// Builds the code in `dir`, runs its tests, and reads the TRX reports written to `resultsDir`.
// A failed build and failing tests are normal results. Only a timeout, or a run
// that builds but reports no tests, counts as an error.
export async function runDotnetTests(dir: string, resultsDir: string, timeoutSeconds: number): Promise<TestRun> {
  const { dotnet, elapsed } = startTimeLimit(dir, timeoutSeconds);

  // A separate build, because its exit code says for certain whether the code builds.
  // `dotnet test` alone gives the same exit code for a failed build and a failed test.
  const build = await dotnet(["build", ...COMMON_ARGS]);
  if (build.exitCode !== 0) {
    return {
      built: false,
      passed: 0,
      failed: 0,
      skipped: 0,
      failedTests: [],
      seconds: elapsed(),
      buildOutput: tail(build.output),
    };
  }

  const test = await dotnet([
    "test",
    "--no-build",
    ...COMMON_ARGS,
    ...trxArgs(resultsDir),
  ]);

  const tests = await readTrxReports(resultsDir);
  if (tests.length === 0) {
    throw new Error(`The code builds, but dotnet test produced no test results.\n${tail(test.output)}`);
  }

  const passed = tests.filter((t) => t.outcome === "Passed").length;
  const failedTests = tests.filter((t) => isFailure(t.outcome)).map((t) => t.name);
  return {
    built: true,
    passed,
    failed: failedTests.length,
    skipped: tests.length - passed - failedTests.length,
    failedTests,
    seconds: elapsed(),
    buildOutput: "",
  };
}

// Builds one test project in `dir` and runs only the test called `testName` (Class.Method).
// `resultsDir` must be a new folder, so that no older report is read.
// A timeout is a normal result here, because the new test itself may never finish.
export async function runSingleTest(
  dir: string,
  projectPath: string,
  testName: string,
  resultsDir: string,
  timeoutSeconds: number,
): Promise<SingleTestRun> {
  try {
    return await buildAndRunSingleTest(dir, projectPath, testName, resultsDir, timeoutSeconds);
  } catch (error) {
    if (error instanceof TimeLimitError) return { result: "timed out", details: error.message };
    throw error;
  }
}

async function buildAndRunSingleTest(
  dir: string,
  projectPath: string,
  testName: string,
  resultsDir: string,
  timeoutSeconds: number,
): Promise<SingleTestRun> {
  const { dotnet } = startTimeLimit(dir, timeoutSeconds);

  const build = await dotnet(["build", projectPath, ...COMMON_ARGS]);
  if (build.exitCode !== 0) return { result: "did not build", details: tail(build.output) };

  const test = await dotnet([
    "test",
    projectPath,
    "--no-build",
    ...COMMON_ARGS,
    // ~ means "contains", because the full name starts with a namespace we do not know.
    "--filter",
    `FullyQualifiedName~${testName}`,
    ...trxArgs(resultsDir),
  ]);

  // A project for several .NET versions reports the test once for each version.
  const tests = await readTrxReports(resultsDir);
  const failures = tests.filter((t) => isFailure(t.outcome));
  const crash = failures.find((t) => isCrash(t.message));
  if (crash) return { result: "crashed", details: crash.message || tail(test.output) };
  if (failures.length > 0) return { result: "failed", details: failures[0].message };

  // dotnet also exits with 0 when no test matches, so only the report proves that the test ran.
  if (test.exitCode === 0 && tests.length > 0 && tests.every((t) => t.outcome === "Passed")) {
    return { result: "passed", details: "" };
  }
  return { result: "did not run", details: tail(test.output) };
}

// Starts the clock and returns a function that runs dotnet commands in `dir`.
// Each command gets whatever is left of the time limit.
function startTimeLimit(dir: string, timeoutSeconds: number) {
  const started = Date.now();
  const elapsed = () => (Date.now() - started) / 1000;

  const dotnet = async (args: string[]) => {
    const remainingMs = Math.max(1, (timeoutSeconds - elapsed()) * 1000);
    const result = await runWithTimeout("dotnet", args, dir, remainingMs);
    if (result.timedOut) {
      throw new TimeLimitError(
        `Build and tests took longer than ${timeoutSeconds} seconds. Stopped during dotnet ${args[0]}.\n${tail(result.output)}`,
      );
    }
    return result;
  };
  return { dotnet, elapsed };
}

// No LogFileName: with several test projects, each one writes its own report.
function trxArgs(resultsDir: string): string[] {
  return ["--logger", "trx", "--results-directory", resultsDir];
}

function isFailure(outcome: string): boolean {
  return ["Failed", "Error", "Timeout", "Aborted"].includes(outcome);
}

// Tells an exception apart from a failed assertion, by the message that xUnit reports.
// For an exception it starts with the type, such as "System.InvalidOperationException : ...".
// For a failed assertion it does not. When in doubt this returns true, because
// a crash that counts as a failed assertion could look like proof.
function isCrash(message: string): boolean {
  if (message === "") return true;
  // xUnit's own errors have no type in front: a [Fact(Timeout = ...)] that ran out, or a broken fixture.
  if (/^(Test execution timed out|Class fixture type|Collection fixture type|The following constructor parameters)/.test(message)) {
    return true;
  }
  return /^[\w.+`]+ :(\s|$)/.test(message);
}

const NO_API_KEYS = Object.fromEntries(Object.values(PROVIDERS).map((provider) => [provider.apiKeyName, undefined]));

function runWithTimeout(
  command: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
): Promise<{ timedOut: boolean; exitCode: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      // The code under test runs with these variables, so it must not get any API key.
      env: { ...process.env, ...NO_API_KEYS, DOTNET_NOLOGO: "1", DOTNET_CLI_TELEMETRY_OPTOUT: "1" },
      // On Linux and macOS, a separate process group lets us stop dotnet and everything it started.
      detached: process.platform !== "win32",
    });

    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, timeoutMs);

    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new Error(`Could not start ${command}: ${error.message}. Is the .NET SDK installed?`));
    });
    child.on("close", (exitCode) => {
      clearTimeout(timer);
      resolve({ timedOut, exitCode, output });
    });
  });
}

// Stops a process and every process it started.
function killTree(pid: number | undefined): void {
  if (pid === undefined) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    try {
      process.kill(-pid, "SIGKILL"); // a negative pid means the whole process group
    } catch {
      // Already gone.
    }
  }
}

// Reads every .trx file in the folder. A TRX report is XML with one
// <UnitTestResult testName="..." outcome="..."> element per test.
// A failed test has a <Message> inside that element.
async function readTrxReports(resultsDir: string): Promise<TestResult[]> {
  let files: string[];
  try {
    files = (await readdir(resultsDir)).filter((f) => f.endsWith(".trx"));
  } catch {
    return []; // dotnet never created the folder
  }

  const tests: TestResult[] = [];
  for (const file of files) {
    const xml = await readFile(join(resultsDir, file), "utf8");
    // The content stops at the next UnitTestResult tag, because these elements can be nested.
    for (const [, element, content] of xml.matchAll(
      /(<UnitTestResult\b[^>]*>)([\s\S]*?)(?=<\/?UnitTestResult\b|$)/g,
    )) {
      const name = attribute(element, "testName");
      const outcome = attribute(element, "outcome");
      if (name !== undefined && outcome !== undefined) {
        const message = content.match(/<Message>([\s\S]*?)<\/Message>/)?.[1] ?? "";
        tests.push({ name, outcome, message: decodeXml(message).replaceAll("\r\n", "\n").trim() });
      }
    }
  }
  return tests;
}

function attribute(element: string, name: string): string | undefined {
  const match = element.match(new RegExp(`\\s${name}="([^"]*)"`));
  return match ? decodeXml(match[1]) : undefined;
}

function decodeXml(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16))) // such as &#xD;
    .replace(/&amp;/g, "&");
}

function tail(output: string): string {
  return output.trimEnd().split(/\r?\n/).slice(-TAIL_LINES).join("\n");
}
