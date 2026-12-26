import { existsSync, realpathSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, posix, relative, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { readSource, type TypeScriptDetails, type UiLibrary } from "./context.js";
import type { TestProject } from "./new-test.js";
import { findPackage, foldersUpTo } from "./packages.js";
import { startTimeLimit, tail, timeoutAsResult, type ProcessOptions, type ProcessResult } from "./process.js";
import type { SingleTestRun } from "./results.js";
import { NEW_TEST_NAME, type Framework, type TypeScriptSetup } from "./typescript-context.js";
import type { Checkout } from "./worktrees.js";

export const FRAMEWORK_NAMES: Record<Framework, string> = { vitest: "Vitest", jest: "Jest" };

// Where everything is in one checkout. All full paths.
interface Tools {
  checkoutDir: string;
  testFile: string;
  packageDir: string; // where the tests run
  tsc: string;
  runner: string; // the program of Vitest or Jest, or of Angular when that starts Vitest
  angular: AngularTarget | undefined; // only when the runner is Angular's
  tsconfig: string | undefined; // the project's own
  jestTypes: boolean; // whether @types/jest is installed
  testTypes: string[]; // lines that load the types a test can use without importing them
  needsVmModules: boolean; // Jest needs a Node option for projects that use ES modules
}

// How Angular's own "ng test" runs one test file.
interface AngularTarget {
  project: string; // the name in angular.json
  include: string; // the test file, relative to the source folder of that project
}

type Run = (command: string, args: string[], options: ProcessOptions) => Promise<ProcessResult>;

export interface PreparedTypeScript {
  project: TestProject;
  details: TypeScriptDetails;
}

const TSCONFIG = "tsconfig.mergetrust.json";
const CANARY = "mergetrust-canary";
const TEST_TYPES = "mergetrust-test-types.d.ts";

// Finds the project's own tools in both checkouts, and tries them with a small test.
// Done before the AI call, so a project that cannot work costs nothing.
export async function prepareTypeScript(
  baseCheckout: Checkout,
  headCheckout: Checkout,
  setup: TypeScriptSetup,
  timeoutSeconds: number,
): Promise<PreparedTypeScript | { reason: string; output?: string }> {
  const { framework, packageFile, testPath } = setup;
  // Windows can give a short path, such as C:\Users\SOMEON~1. Jest then prints long relative paths with the
  // user's name in them, which hidePersonalDetails does not recognise.
  const [base, head] = [baseCheckout, headCheckout].map((checkout) => ({ ...checkout, dir: realpathSync.native(checkout.dir) }));
  const found = new Map<string, Tools>();
  for (const checkout of [base, head]) {
    const tools = await findTools(checkout, setup, timeoutSeconds);
    if ("missing" in tools) return { reason: `${tools.missing} is not installed in ${packageFile.path} on ${checkout.name}.` };
    found.set(checkout.name, tools);
  }

  const { tsconfig, jestTypes, packageDir } = found.get(base.name)!;
  const testImport = framework === "vitest" ? "vitest" : setup.importsJestGlobals || !jestTypes ? "@jest/globals" : undefined;

  const probe = probeFor(setup, testImport);
  const project: TestProject = {
    file: packageFile,
    newFile: (checkout) => found.get(checkout.name)!.testFile,
    run: (checkout, _test, resultsDir, timeout) => {
      const tools = found.get(checkout.name)!;
      return runTypeScriptTest(tools, framework, join(tools.checkoutDir, "..", `${basename(resultsDir)}.json`), timeout);
    },
  };
  let hasDom = true;
  for (const checkout of [base, head]) {
    const tools = found.get(checkout.name)!;
    await writeFile(tools.testFile, probe, { flag: "wx" });
    try {
      const report = join(checkout.dir, "..", `${checkout.name}-probe.json`);
      const { result, details } = await runTypeScriptTest(tools, framework, report, timeoutSeconds);
      // The only thing the test for React checks is whether there is a DOM. Without one, the test can still render to text.
      if (setup.library === "react" && result === "failed") hasDom = false;
      else if (result !== "passed") {
        return { reason: `a small test that must pass does not work in ${posix.dirname(testPath)} on ${checkout.name} (${result}).`, output: details };
      }
    } finally {
      await rm(tools.testFile, { force: true });
    }
  }

  return {
    project,
    details: {
      framework,
      testPath,
      testImport,
      tsconfig: tsconfig ? await readSource(base.dir, relative(base.dir, tsconfig).replaceAll("\\", "/")) : undefined,
      ui: setup.library && {
        library: setup.library,
        environment: setup.environment,
        hasDom,
        hasTestingLibrary: setup.library === "react" && findPackage(base.dir, packageDir, "@testing-library/react") !== undefined,
      },
    },
  };
}

// A small test that shows whether the new test can work at all. It needs what a test of the changed code needs.
function probeFor({ library, environment }: TypeScriptSetup, testImport: string | undefined): string {
  const lines: string[] = environment ? [environment] : [];
  if (testImport) lines.push(`import { expect, test } from "${testImport}";`);
  if (library === "angular") lines.push('import { Injector } from "@angular/core";', 'import { TestBed } from "@angular/core/testing";');
  const checks: Record<UiLibrary, string> = {
    angular: "expect(TestBed.inject(Injector)).toBeTruthy();",
    react: 'expect("document" in globalThis).toBe(true);',
  };
  lines.push("", 'test("works", () => {', `  ${library ? checks[library] : "expect(1).toBe(1);"}`, "});", "", "export {};", "");
  return lines.join("\n");
}

async function findTools(checkout: Checkout, setup: TypeScriptSetup, timeoutSeconds: number): Promise<Tools | { missing: string }> {
  const { framework, packageFile, testPath, sources } = setup;
  const packageDir = dirname(join(checkout.dir, packageFile.path));
  const tsc = await findProgram(checkout.dir, packageDir, "typescript", "tsc");
  if (!tsc) return { missing: "TypeScript" };
  const jestTypes = findPackage(checkout.dir, packageDir, "@types/jest") !== undefined;
  const testTypes = jestTypes ? ['/// <reference types="jest" />'] : [];
  if (findPackage(checkout.dir, packageDir, "@testing-library/jest-dom")) {
    // Projects load these matchers in a setup file, which the type check does not read.
    const entry = framework === "vitest" ? "/vitest" : setup.importsJestGlobals || !jestTypes ? "/jest-globals" : "";
    testTypes.push(`import "@testing-library/jest-dom${entry}";`);
  }

  const testFile = join(checkout.dir, testPath);
  const angular = framework === "vitest" ? await findAngularTarget(packageDir, testFile) : undefined;
  const runner = angular
    ? await findProgram(checkout.dir, packageDir, "@angular/cli", "ng")
    : await findProgram(checkout.dir, packageDir, framework, framework);
  if (!runner) return { missing: angular ? "The Angular CLI" : FRAMEWORK_NAMES[framework] };

  const { run } = startTimeLimit(timeoutSeconds);
  return {
    checkoutDir: checkout.dir,
    testFile,
    packageDir,
    tsc,
    runner,
    angular,
    tsconfig: await findTsconfig(checkout.dir, dirname(testFile), tsc, sources, run),
    jestTypes,
    testTypes,
    needsVmModules: framework === "jest" && packageFile.text.includes("experimental-vm-modules"),
  };
}

// The project in angular.json that the test belongs to, when Angular itself starts Vitest for it.
// Vitest cannot run those tests on its own, because Angular first compiles the components.
async function findAngularTarget(packageDir: string, testFile: string): Promise<AngularTarget | undefined> {
  interface Target {
    builder?: string;
    options?: { runner?: string };
  }
  interface Project {
    root?: string;
    sourceRoot?: string;
    architect?: Record<string, Target>;
    targets?: Record<string, Target>;
  }
  let projects: Record<string, Project>;
  try {
    ({ projects = {} } = JSON.parse(await readFile(join(packageDir, "angular.json"), "utf8")) as { projects?: Record<string, Project> });
  } catch {
    return undefined; // most projects do not have this file
  }

  const found: AngularTarget[] = [];
  for (const [project, { root = "", sourceRoot, architect, targets }] of Object.entries(projects)) {
    const test = (architect ?? targets)?.test;
    if (test?.builder !== "@angular/build:unit-test" || test.options?.runner === "karma") continue;
    const include = relative(join(packageDir, sourceRoot ?? join(root, "src")), testFile).replaceAll("\\", "/");
    if (!include.startsWith("../")) found.push({ project, include });
  }
  // The shortest path belongs to the project closest to the test.
  return found.sort((a, b) => a.include.length - b.include.length)[0];
}

// The JavaScript file behind a command of an installed package.
async function findProgram(checkoutDir: string, from: string, packageName: string, command: string): Promise<string | undefined> {
  const folder = findPackage(checkoutDir, from, packageName);
  if (!folder) return undefined;
  const { bin } = JSON.parse(await readFile(join(folder, "package.json"), "utf8")) as { bin?: string | Record<string, string> };
  const file = typeof bin === "string" ? bin : bin?.[command];
  return file && join(folder, file);
}

// Finds the tsconfig.json that belongs to the test. Some projects only use it to list other ones, such as
// tsconfig.app.json. Then this returns the one that covers the first of `sources` that any of them covers.
async function findTsconfig(checkoutDir: string, testDir: string, tsc: string, sources: string[], run: Run): Promise<string | undefined> {
  const nearest = foldersUpTo(checkoutDir, testDir).map((folder) => join(folder, "tsconfig.json")).find(existsSync);
  if (!nearest) return undefined;

  const read = async (config: string): Promise<{ references?: { path: string }[]; files?: string[] }> => {
    const { output } = await run(process.execPath, [tsc, "-p", config, "--showConfig"], { name: "reading tsconfig.json", cwd: dirname(config) });
    try {
      return JSON.parse(output);
    } catch {
      return {}; // such as an error because it covers no files
    }
  };
  const { references = [], files = [] } = await read(nearest);
  if (references.length === 0 || files.length > 0) return nearest;

  const listed: { config: string; files: Set<string> }[] = [];
  for (const { path } of references) {
    const full = resolve(dirname(nearest), path);
    const config = full.endsWith(".json") ? full : join(full, "tsconfig.json");
    if (!existsSync(config)) continue;
    listed.push({ config, files: new Set((await read(config)).files?.map((file) => resolve(dirname(config), file))) });
  }
  for (const source of sources) {
    const match = listed.find(({ files }) => files.has(join(checkoutDir, source)));
    if (match) return match.config;
  }
  return listed[0]?.config ?? nearest;
}

function runTypeScriptTest(tools: Tools, framework: Framework, report: string, timeoutSeconds: number): Promise<SingleTestRun> {
  const { run } = startTimeLimit(timeoutSeconds);
  return timeoutAsResult(
    (async () => (await checkTypes(tools, run)) ?? (await runFramework(tools, framework, report, run)))(),
  );
}

// Checks the types of the new test. Vitest and most Jest setups ignore them, so without this a test that uses
// something that base does not have could fail at an assertion there, and look like proof.
// Errors in other files are ignored: the project itself may not be free of them.
async function checkTypes(tools: Tools, run: Run): Promise<SingleTestRun | undefined> {
  const { testFile, tsc, tsconfig, testTypes } = tools;
  const dir = tsconfig ? dirname(tsconfig) : tools.packageDir;
  const path = (file: string) => `./${relative(dir, file).replaceAll("\\", "/")}`;
  // tsc skips the types when something else is wrong, such as an unknown option. It must find the error in this
  // file, or finding none in the test means nothing.
  const canary = join(dir, `${CANARY}.ts`);
  const added: Record<string, string> = {
    [canary]: 'export const canary: string = 1;\n',
    ...(testTypes.length > 0 && { [join(dir, TEST_TYPES)]: `${testTypes.join("\n")}\n` }),
  };
  const config = {
    ...(tsconfig && { extends: path(tsconfig) }),
    compilerOptions: {
      ...(!tsconfig && { module: "esnext", moduleResolution: "bundler", target: "es2022", esModuleInterop: true, jsx: "react-jsx" }),
      noEmit: true,
      // The rest only makes the project's own options fit a check of a few files.
      composite: false,
      incremental: false,
      tsBuildInfoFile: null,
      declaration: true,
      emitDeclarationOnly: false,
      rootDir: path(tools.checkoutDir),
      skipLibCheck: true,
      noUnusedLocals: false,
      noUnusedParameters: false,
    },
    files: [testFile, ...Object.keys(added)].map(path),
    include: [],
    exclude: [],
    references: [],
  };
  added[join(dir, TSCONFIG)] = JSON.stringify(config, null, 2);

  try {
    for (const [file, text] of Object.entries(added)) await writeFile(file, text);
    const { output } = await run(process.execPath, [tsc, "-p", TSCONFIG, "--pretty", "false"], { name: "the type check", cwd: dir });
    const errors = errorsIn(output, basename(testFile));
    if (errors) return { result: "did not build", details: errors };
    if (!errorsIn(output, basename(canary))) return { result: "did not run", details: `The types could not be checked.\n${tail(output)}` };
    return undefined;
  } finally {
    for (const file of Object.keys(added)) await rm(file, { force: true });
  }
}

// The errors that tsc reports for one file. More lines of the same error start with a space.
function errorsIn(output: string, fileName: string): string {
  const errors: string[] = [];
  const start = new RegExp(`(^|[\\\\/])${fileName.replaceAll(".", "\\.")}\\(\\d+,\\d+\\): error`);
  let inFile = false;
  for (const line of output.split(/\r?\n/)) {
    if (!/^\s/.test(line)) inFile = start.test(line);
    if (inFile && line.trim() !== "") errors.push(line);
  }
  return errors.slice(0, MAX_LINES).join("\n");
}

const MAX_LINES = 30;

// The parts that we use of the JSON report. Vitest writes the same structure as Jest.
interface Report {
  testResults: {
    name: string; // the full path of the test file
    message?: string; // why the file could not run
    assertionResults: { status: string; failureMessages?: string[] | null; failureDetails?: unknown[] | null }[];
  }[];
}

async function runFramework({ testFile, packageDir, runner, angular, needsVmModules }: Tools, framework: Framework, report: string, run: Run): Promise<SingleTestRun> {
  const args = angular
    ? ["test", angular.project, "--watch=false", `--include=${angular.include}`, "--reporters=json", `--output-file=${report}`, "--coverage=false", "--progress=false"]
    : framework === "vitest"
      ? ["run", NEW_TEST_NAME, "--reporter=json", `--outputFile=${report}`, "--coverage.enabled=false", "--retry=0"]
      : // A relative path, because Jest compares it with the long form of a short Windows path.
        ["--ci", "--json", `--outputFile=${report}`, "--coverage=false", "--watchman=false", "--runTestsByPath", relative(packageDir, testFile)];
  const nodeOptions = needsVmModules ? { NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --experimental-vm-modules`.trim() } : {};
  const { exitCode, output } = await run(process.execPath, [runner, ...args], {
    name: FRAMEWORK_NAMES[framework],
    cwd: packageDir,
    // CI: a snapshot that does not exist yet must not count as a passed test.
    env: { ...process.env, CI: "true", NO_COLOR: "1", FORCE_COLOR: undefined, NG_CLI_ANALYTICS: "false", ...nodeOptions },
  });

  const files = (await readReport(report)).testResults.filter((file) => basename(file.name.replaceAll("\\", "/")) === basename(testFile));
  // A project with several test setups reports the test once for each of them.
  const tests = files.flatMap((file) => file.assertionResults);
  const failures = tests.filter((test) => test.status === "failed");
  const isAssertion = framework === "vitest" ? isVitestAssertion : isJestAssertion;
  const crash = failures.find((test) => !isAssertion(test));
  if (crash) return { result: "crashed", details: messageOf(crash) || cleanUp(output) };
  if (failures.length > 0) return { result: "failed", details: messageOf(failures[0]) };

  // The exit code also shows errors outside the test, such as a promise that nobody waited for.
  if (exitCode === 0 && tests.length > 0 && tests.every((test) => test.status === "passed")) return { result: "passed", details: "" };
  const message = files.map((file) => file.message ?? "").find((text) => text.trim() !== "");
  return { result: "did not run", details: message ? cleanUp(message) : tail(stripVTControlCharacters(output)) };
}

async function readReport(path: string): Promise<Report> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as Report;
  } catch {
    return { testResults: [] }; // the framework stopped before it wrote a report
  }
}

type TestReport = Report["testResults"][number]["assertionResults"][number];

// Tells a failed assertion apart from any other error. When in doubt these return false, because
// a crash that counts as a failed assertion could look like proof.

// Vitest only reports the text of the error. The code under test can throw an error with the same name,
// so the first line of the stack that is not in a package must be in the test itself.
// Matchers that a package adds, such as toBeInTheDocument, give a plain Error. There, the first line of the stack
// is the function of Vitest that calls them.
function isVitestAssertion({ failureMessages }: TestReport): boolean {
  return (
    !!failureMessages?.length &&
    failureMessages.every((text) => {
      const message = stripVTControlCharacters(text);
      const stack = message.split("\n").filter((line) => /^\s+at /.test(line));
      const place = stack.find((line) => !/node_modules|node:/.test(line));
      const isAdded = /\b(__VITEST_EXTEND_ASSERTION__|expectWrapper)\b/.test(stack[0] ?? "") && (!WRONG_VALUE.test(message) || isMissingElement(message));
      return (message.startsWith("AssertionError: ") || isAdded) && place?.includes(NEW_TEST_NAME) === true;
    })
  );
}

// Jest gives details about the error. Only its own assertions have a matcherResult.
function isJestAssertion({ failureDetails, failureMessages }: TestReport): boolean {
  return (
    !!failureDetails?.length &&
    failureDetails.every((error, i) => Object(error).matcherResult !== undefined || isMissingElement(stripVTControlCharacters(failureMessages?.[i] ?? "")))
  );
}

// The matchers of jest-dom throw this for a value that is not an element.
const WRONG_VALUE = /^received value must be /m;

// expect(null).toBeInTheDocument() also throws it, but there it means what the test asks: the element is missing.
function isMissingElement(message: string): boolean {
  return /^Error: expect\(received\)\.toBeInTheDocument\(\)\s+received value must be an HTMLElement or an SVGElement\.\s+Received has (type|value):\s+null\s/i.test(message);
}

function messageOf({ failureMessages }: TestReport): string {
  return cleanUp(failureMessages?.[0] ?? "");
}

// Leaves out colours and the lines of the stack that are inside a package.
function cleanUp(message: string): string {
  const lines = stripVTControlCharacters(message).split(/\r?\n/).filter((line) => !/^\s+at .*(node_modules|node:)/.test(line));
  return lines.slice(0, MAX_LINES).join("\n").trim();
}
