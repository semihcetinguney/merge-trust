import { spawn, spawnSync } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { PROVIDERS } from "./providers.js";

interface TestResult {
  outcome: string; // as written in the TRX report, such as Passed, Failed or NotExecuted
  message: string; // why the test failed, otherwise empty
}

// The result of building one version of the code.
export interface BuildResult {
  built: boolean; // false when `dotnet build` failed
  seconds: number;
  output: string; // the last lines of the build output when it failed, otherwise empty
  missingSdk?: string; // the version of the .NET SDK that global.json asks for, when it is not installed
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

// NuGet warns about packages with a known security problem. New problems are found all the time, so a project
// that treats warnings as errors can stop building without any change. That says nothing about the claim.
const BUILD_ARGS = [...COMMON_ARGS, "-p:NuGetAudit=false"];

// Builds the code in `dir`, without running any tests.
// A failed build is a normal result. Only a timeout counts as an error.
export async function buildCode(dir: string, timeoutSeconds: number): Promise<BuildResult> {
  const { dotnet, elapsed } = startTimeLimit(dir, timeoutSeconds);
  const build = await dotnet(["build", ...BUILD_ARGS]);
  const built = build.exitCode === 0;
  return {
    built,
    seconds: elapsed(),
    output: built ? "" : tail(build.output),
    missingSdk: built ? undefined : findMissingSdk(build.output),
  };
}

// Builds one project, with extra environment variables.
export async function buildProject(
  dir: string,
  projectPath: string,
  env: Record<string, string>,
  timeoutSeconds: number,
): Promise<BuildResult> {
  const { dotnet, elapsed } = startTimeLimit(dir, timeoutSeconds);
  const build = await dotnet(["build", projectPath, ...BUILD_ARGS], { env });
  const built = build.exitCode === 0;
  return { built, seconds: elapsed(), output: built ? "" : tail(build.output) };
}

// dotnet refuses every command when the SDK that global.json asks for is not installed.
function findMissingSdk(output: string): string | undefined {
  if (!output.includes("A compatible .NET SDK was not found")) return undefined;
  return output.match(/^Requested SDK version: (\S+)/m)?.[1];
}

// Asks MSBuild for the final value of some properties of a project. Undefined when it cannot tell.
export async function readProperties<Name extends string>(
  dir: string,
  projectPath: string,
  names: Name[],
  timeoutSeconds: number,
): Promise<Record<Name, string> | undefined> {
  const { dotnet } = startTimeLimit(dir, timeoutSeconds);
  const { exitCode, output } = await dotnet(["msbuild", projectPath, "-nologo", ...names.map((name) => `-getProperty:${name}`)]);
  if (exitCode !== 0) return undefined;
  try {
    // With more than one property the output is JSON. A warning can come before or after it.
    return JSON.parse(output.slice(output.indexOf("{"), output.lastIndexOf("}") + 1)).Properties;
  } catch {
    return undefined;
  }
}

// The version of the .NET SDK that is used in `dir`, such as 11.0.101.
export async function sdkVersion(dir: string, timeoutSeconds: number): Promise<string> {
  const { dotnet } = startTimeLimit(dir, timeoutSeconds);
  return (await dotnet(["--version"])).output.trim();
}

// Where the test project is, and what it needs.
export interface TestLocation {
  path: string; // of the .csproj file, relative to the checkout or a full path
  buildEnv?: Record<string, string>; // extra environment variables for the build
  testDir?: string; // the folder to run `dotnet test` in, when that is not the checkout
}

// Builds one test project in `dir` and runs only the test called `testName` (Class.Method).
// `resultsDir` must be a new folder, so that no older report is read.
// A timeout is a normal result here, because the new test itself may never finish.
export async function runSingleTest(
  dir: string,
  project: TestLocation,
  testName: string,
  resultsDir: string,
  timeoutSeconds: number,
): Promise<SingleTestRun> {
  try {
    return await buildAndRunSingleTest(dir, project, testName, resultsDir, timeoutSeconds);
  } catch (error) {
    if (error instanceof TimeLimitError) return { result: "timed out", details: error.message };
    throw error;
  }
}

async function buildAndRunSingleTest(
  dir: string,
  project: TestLocation,
  testName: string,
  resultsDir: string,
  timeoutSeconds: number,
): Promise<SingleTestRun> {
  const { dotnet } = startTimeLimit(dir, timeoutSeconds);

  const build = await dotnet(["build", project.path, ...BUILD_ARGS], { env: project.buildEnv });
  if (build.exitCode !== 0) return { result: "did not build", details: tail(build.output) };

  const testArgs = [
    "test",
    project.path,
    "--no-build",
    ...COMMON_ARGS,
    // ~ means "contains", because the full name starts with a namespace we do not know.
    "--filter",
    `FullyQualifiedName~${testName}`,
    ...trxArgs(resultsDir),
  ];
  const test = await dotnet(testArgs, { cwd: project.testDir });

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

  const dotnet = async (args: string[], { cwd = dir, env = {} }: { cwd?: string; env?: Record<string, string> } = {}) => {
    const remainingMs = Math.max(1, (timeoutSeconds - elapsed()) * 1000);
    const result = await runWithTimeout("dotnet", args, cwd, env, remainingMs);
    if (result.timedOut) {
      throw new TimeLimitError(
        `This took longer than ${timeoutSeconds} seconds. Stopped during dotnet ${args[0]}.\n${tail(result.output)}`,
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

// The dotnet commands that are running now.
const running = new Set<number>();

// Stops everything that dotnet is doing. Needed when MergeTrust itself is stopped: on Linux and macOS
// dotnet has its own process group, so Ctrl+C and a cancelled pipeline do not reach it.
export function stopDotnet(): void {
  for (const pid of running) killTree(pid);
}

const NO_API_KEYS = Object.fromEntries(Object.values(PROVIDERS).map((provider) => [provider.apiKeyName, undefined]));

function runWithTimeout(
  command: string,
  args: string[],
  cwd: string,
  extraEnv: Record<string, string>,
  timeoutMs: number,
): Promise<{ timedOut: boolean; exitCode: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      // The code under test runs with these variables, so it must not get any API key.
      env: {
        // Tests for a .NET version that is not installed run on the next newer one, instead of not at all.
        DOTNET_ROLL_FORWARD: "Major",
        ...process.env,
        ...extraEnv,
        ...NO_API_KEYS,
        DOTNET_NOLOGO: "1",
        DOTNET_CLI_TELEMETRY_OPTOUT: "1",
      },
      // On Linux and macOS, a separate process group lets us stop dotnet and everything it started.
      detached: process.platform !== "win32",
    });

    const { pid } = child; // undefined when dotnet could not start
    if (pid !== undefined) running.add(pid);

    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(pid);
    }, timeoutMs);

    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new Error(`Could not start ${command}: ${error.message}. Is the .NET SDK installed?`));
    });
    child.on("close", (exitCode) => {
      if (pid !== undefined) running.delete(pid);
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
// <UnitTestResult outcome="..."> element per test.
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
      const outcome = attribute(element, "outcome");
      if (outcome !== undefined) {
        const message = content.match(/<Message>([\s\S]*?)<\/Message>/)?.[1] ?? "";
        tests.push({ outcome, message: decodeXml(message).replaceAll("\r\n", "\n").trim() });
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
