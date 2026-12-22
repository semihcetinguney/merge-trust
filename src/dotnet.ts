import { spawn, spawnSync } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

export interface TestResult {
  name: string;
  outcome: string; // as written in the TRX report, such as Passed, Failed or NotExecuted
}

export interface TestRun {
  passed: number;
  failed: number;
  skipped: number;
  tests: TestResult[];
  seconds: number;
}

// How many lines of dotnet's output to show when something goes wrong.
const TAIL_LINES = 30;

// Runs `dotnet test` in `dir` and reads the TRX reports it writes to `resultsDir`.
// Failing tests are a normal result. Only a timeout, or a run with no report
// (for example because the code does not build), counts as an error.
export async function runDotnetTests(dir: string, resultsDir: string, timeoutSeconds: number): Promise<TestRun> {
  const started = Date.now();
  const { timedOut, output } = await runWithTimeout(
    "dotnet",
    [
      "test",
      "--nologo",
      // Build servers would keep running in the temporary folder and lock it,
      // so the cleanup could not delete it.
      "--disable-build-servers",
      // No LogFileName: with several test projects, each one writes its own report.
      "--logger",
      "trx",
      "--results-directory",
      resultsDir,
    ],
    dir,
    timeoutSeconds * 1000,
  );
  const seconds = (Date.now() - started) / 1000;

  if (timedOut) {
    throw new Error(`dotnet test took longer than ${timeoutSeconds} seconds and was stopped.\n${tail(output)}`);
  }

  const tests = await readTrxReports(resultsDir);
  if (tests.length === 0) {
    throw new Error(`dotnet test produced no test results. Does the code build?\n${tail(output)}`);
  }

  const passed = tests.filter((t) => t.outcome === "Passed").length;
  const failed = tests.filter((t) => isFailure(t.outcome)).length;
  return { passed, failed, skipped: tests.length - passed - failed, tests, seconds };
}

function isFailure(outcome: string): boolean {
  return ["Failed", "Error", "Timeout", "Aborted"].includes(outcome);
}

function runWithTimeout(
  command: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
): Promise<{ timedOut: boolean; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: { ...process.env, DOTNET_NOLOGO: "1", DOTNET_CLI_TELEMETRY_OPTOUT: "1" },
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
    child.on("close", () => {
      clearTimeout(timer);
      resolve({ timedOut, output });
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
    for (const [element] of xml.matchAll(/<UnitTestResult\b[^>]*>/g)) {
      const name = attribute(element, "testName");
      const outcome = attribute(element, "outcome");
      if (name !== undefined && outcome !== undefined) {
        tests.push({ name, outcome });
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
    .replace(/&amp;/g, "&");
}

function tail(output: string): string {
  return output.trimEnd().split(/\r?\n/).slice(-TAIL_LINES).join("\n");
}
