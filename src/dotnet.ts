import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { startTimeLimit, tail, timeoutAsResult } from "./process.js";
import type { BuildResult, SingleTestRun } from "./results.js";

interface TestResult {
  outcome: string; // as written in the TRX report, such as Passed, Failed or NotExecuted
  message: string; // why the test failed, otherwise empty
}

// Build servers would keep running in the temporary folder and lock it,
// so the cleanup could not delete it.
const COMMON_ARGS = ["--nologo", "--disable-build-servers"];

// NuGet warns about packages with a known security problem. New problems are found all the time, so a project
// that treats warnings as errors can stop building without any change. That says nothing about the claim.
const BUILD_ARGS = [...COMMON_ARGS, "-p:NuGetAudit=false"];

// Builds the code in `dir`, without running any tests.
// A failed build is a normal result. Only a timeout counts as an error.
export async function buildCode(dir: string, timeoutSeconds: number): Promise<BuildResult> {
  const { dotnet, elapsed } = startDotnet(dir, timeoutSeconds);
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
  const { dotnet, elapsed } = startDotnet(dir, timeoutSeconds);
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
  const { dotnet } = startDotnet(dir, timeoutSeconds);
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
  const { dotnet } = startDotnet(dir, timeoutSeconds);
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
export async function runSingleTest(
  dir: string,
  project: TestLocation,
  testName: string,
  resultsDir: string,
  timeoutSeconds: number,
): Promise<SingleTestRun> {
  return timeoutAsResult(buildAndRunSingleTest(dir, project, testName, resultsDir, timeoutSeconds));
}

async function buildAndRunSingleTest(
  dir: string,
  project: TestLocation,
  testName: string,
  resultsDir: string,
  timeoutSeconds: number,
): Promise<SingleTestRun> {
  const { dotnet } = startDotnet(dir, timeoutSeconds);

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
function startDotnet(dir: string, timeoutSeconds: number) {
  const { run, elapsed } = startTimeLimit(timeoutSeconds);
  const dotnet = (args: string[], { cwd = dir, env = {} }: { cwd?: string; env?: Record<string, string> } = {}) =>
    run("dotnet", args, {
      name: `dotnet ${args[0]}`,
      cwd,
      env: {
        // Tests for a .NET version that is not installed run on the next newer one, instead of not at all.
        DOTNET_ROLL_FORWARD: "Major",
        ...process.env,
        ...env,
        DOTNET_NOLOGO: "1",
        DOTNET_CLI_TELEMETRY_OPTOUT: "1",
      },
      hint: "Is the .NET SDK installed?",
    });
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
