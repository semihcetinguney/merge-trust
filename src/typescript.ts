import { posix } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { TypeScriptDetails, UiLibrary } from "./context.js";
import type { TestProject } from "./new-test.js";
import { findPackage, foldersUpTo } from "./packages.js";
import { startTimeLimit, tail, timeoutAsResult, type ProcessOptions, type ProcessResult } from "./process.js";
import type { SingleTestRun } from "./results.js";
import { NEW_TEST_NAME, type Framework, type TypeScriptSetup } from "./typescript-context.js";
import type { Workspace } from "./workspace.js";

export const FRAMEWORK_NAMES: Record<Framework, string> = { vitest: "Vitest", jest: "Jest" };

// Where everything is in one workspace. All full paths.
interface Tools {
  workspace: Workspace;
  testFile: string;
  packageDir: string; // where the tests run
  tsc: string;
  runner: string; // the program of Vitest or Jest, or of Angular when that starts Vitest
  config: string | undefined; // the settings file that the project's own test command names, relative to `packageDir`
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

// Finds the project's own tools in both workspaces, and tries them with a small test.
// Done before the AI call, so a project that cannot work costs nothing.
export async function prepareTypeScript(
  base: Workspace,
  head: Workspace,
  setup: TypeScriptSetup,
  timeoutSeconds: number,
): Promise<PreparedTypeScript | { reason: string; output?: string }> {
  const { framework, packageFile, testPath } = setup;
  const found = new Map<string, Tools>();
  for (const workspace of [base, head]) {
    const tools = await findTools(workspace, setup, timeoutSeconds);
    if ("missing" in tools) return { reason: `${tools.missing} is not installed in ${packageFile.path} on ${workspace.name}.` };
    found.set(workspace.name, tools);
  }

  const { tsconfig, jestTypes, packageDir } = found.get(base.name)!;
  const testImport = framework === "vitest" ? "vitest" : setup.importsJestGlobals || !jestTypes ? "@jest/globals" : undefined;

  const probe = probeFor(setup, testImport);
  const project: TestProject = {
    file: packageFile,
    newFile: (workspace) => found.get(workspace.name)!.testFile,
    run: (workspace, _test, resultsDir, timeout) => runTypeScriptTest(found.get(workspace.name)!, framework, `${resultsDir}.json`, timeout),
  };
  let hasDom = true;
  for (const workspace of [base, head]) {
    const tools = found.get(workspace.name)!;
    await workspace.writeFile(tools.testFile, probe, { isNew: true });
    try {
      const report = workspace.path.join(workspace.dir, "..", `${workspace.name}-probe.json`);
      const { result, details } = await runTypeScriptTest(tools, framework, report, timeoutSeconds);
      // The only thing the test for React checks is whether there is a DOM. Without one, the test can still render to text.
      if (setup.library === "react" && result === "failed") hasDom = false;
      else if (needsBrowser(details)) {
        return { reason: `the tests of this project run in a real browser, which is not installed ${workspace.goOffline ? "in the sandbox. MergeTrust does not support such tests there" : "on this computer"}.`, output: details };
      } else if (result !== "passed") {
        return { reason: `a small test that must pass does not work in ${posix.dirname(testPath)} on ${workspace.name} (${result}).`, output: details };
      }
    } finally {
      await workspace.remove(tools.testFile);
    }
  }

  return {
    project,
    details: {
      framework,
      testPath,
      testImport,
      tsconfig: tsconfig
        ? { path: base.path.relative(base.dir, tsconfig).replaceAll("\\", "/"), text: (await base.readFile(tsconfig)).replace(/^\uFEFF/, "") }
        : undefined,
      ui: setup.library && {
        library: setup.library,
        environment: setup.environment,
        hasDom,
        hasTestingLibrary: setup.library === "react" && (await findPackage(base, packageDir, "@testing-library/react")) !== undefined,
      },
    },
  };
}

// Vitest can run tests in a browser. These are the errors of Playwright and Puppeteer when theirs is missing.
export function needsBrowser(output: string): boolean {
  return /browserType\.launch: Executable doesn't exist|Could not find Chrom(e|ium)\b/.test(output);
}

// The settings file in a command such as "jest --config ./scripts/jest.config.js". Without it, the test would run
// with other settings than the project's own tests. Settings that are written in the command itself are not supported.
export function configInScript(packageText: string, framework: Framework): string | undefined {
  let script: unknown;
  try {
    script = Object(Object(JSON.parse(packageText)).scripts).test;
  } catch {
    return undefined;
  }
  if (typeof script !== "string") return undefined;
  // Only the options of this program, and not those of another one in the same line.
  const [, options] = new RegExp(`(?:^|[\\s/])${framework}(?=\\s)([^&|;]*)`).exec(script) ?? [];
  const [, inDouble, inSingle, plain] = /\s(?:--config|-c)(?:=|\s+)(?:"([^"]+)"|'([^']+)'|([^\s"']+))/.exec(options ?? "") ?? [];
  const config = inDouble ?? inSingle ?? plain;
  return config?.startsWith("{") ? undefined : config;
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

async function findTools(workspace: Workspace, setup: TypeScriptSetup, timeoutSeconds: number): Promise<Tools | { missing: string }> {
  const { framework, packageFile, testPath, sources } = setup;
  const { dirname, join } = workspace.path;
  const packageDir = dirname(join(workspace.dir, packageFile.path));
  const tsc = await findProgram(workspace, packageDir, "typescript", "tsc");
  if (!tsc) return { missing: "TypeScript" };
  const jestTypes = (await findPackage(workspace, packageDir, "@types/jest")) !== undefined;
  const testTypes = jestTypes ? ['/// <reference types="jest" />'] : [];
  if (await findPackage(workspace, packageDir, "@testing-library/jest-dom")) {
    // Projects load these matchers in a setup file, which the type check does not read.
    const entry = framework === "vitest" ? "/vitest" : setup.importsJestGlobals || !jestTypes ? "/jest-globals" : "";
    testTypes.push(`import "@testing-library/jest-dom${entry}";`);
  }

  const testFile = join(workspace.dir, testPath);
  const angular = framework === "vitest" ? await findAngularTarget(workspace, packageDir, testFile) : undefined;
  const runner = angular
    ? await findProgram(workspace, packageDir, "@angular/cli", "ng")
    : await findProgram(workspace, packageDir, framework, framework);
  if (!runner) return { missing: angular ? "The Angular CLI" : FRAMEWORK_NAMES[framework] };

  const { run } = startTimeLimit(workspace, timeoutSeconds);
  return {
    workspace,
    testFile,
    packageDir,
    tsc,
    runner,
    config: configInScript(await workspace.readFile(join(workspace.dir, packageFile.path)), framework),
    angular,
    tsconfig: await findTsconfig(workspace, dirname(testFile), tsc, sources, run),
    jestTypes,
    testTypes,
    needsVmModules: framework === "jest" && packageFile.text.includes("experimental-vm-modules"),
  };
}

// The project in angular.json that the test belongs to, when Angular itself starts Vitest for it.
// Vitest cannot run those tests on its own, because Angular first compiles the components.
async function findAngularTarget(workspace: Workspace, packageDir: string, testFile: string): Promise<AngularTarget | undefined> {
  const { join, relative } = workspace.path;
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
    ({ projects = {} } = JSON.parse(await workspace.readFile(join(packageDir, "angular.json"))) as { projects?: Record<string, Project> });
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
async function findProgram(workspace: Workspace, from: string, packageName: string, command: string): Promise<string | undefined> {
  const folder = await findPackage(workspace, from, packageName);
  if (!folder) return undefined;
  const { join } = workspace.path;
  const { bin } = JSON.parse(await workspace.readFile(join(folder, "package.json"))) as { bin?: string | Record<string, string> };
  const file = typeof bin === "string" ? bin : bin?.[command];
  return file && join(folder, file);
}

// Finds the tsconfig.json that belongs to the test. Some projects only use it to list other ones, such as
// tsconfig.app.json. Then this returns the one that covers the first of `sources` that any of them covers.
async function findTsconfig(workspace: Workspace, testDir: string, tsc: string, sources: string[], run: Run): Promise<string | undefined> {
  const { dirname, join, resolve } = workspace.path;
  let nearest: string | undefined;
  for (const config of foldersUpTo(workspace, testDir).map((folder) => join(folder, "tsconfig.json"))) {
    if (await workspace.exists(config)) {
      nearest = config;
      break;
    }
  }
  if (!nearest) return undefined;

  const read = async (config: string): Promise<{ references?: { path: string }[]; files?: string[] }> => {
    const { output } = await run(workspace.node, [tsc, "-p", config, "--showConfig"], { name: "reading tsconfig.json", cwd: dirname(config) });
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
    if (!(await workspace.exists(config))) continue;
    listed.push({ config, files: new Set((await read(config)).files?.map((file) => resolve(dirname(config), file))) });
  }
  for (const source of sources) {
    const match = listed.find(({ files }) => files.has(join(workspace.dir, source)));
    if (match) return match.config;
  }
  return listed[0]?.config ?? nearest;
}

function runTypeScriptTest(tools: Tools, framework: Framework, report: string, timeoutSeconds: number): Promise<SingleTestRun> {
  const { run } = startTimeLimit(tools.workspace, timeoutSeconds);
  return timeoutAsResult(
    (async () => (await checkTypes(tools, run)) ?? (await runFramework(tools, framework, report, run)))(),
  );
}

// Checks the types of the new test. Vitest and most Jest setups ignore them, so without this a test that uses
// something that base does not have could fail at an assertion there, and look like proof.
// Errors in other files are ignored: the project itself may not be free of them.
async function checkTypes(tools: Tools, run: Run): Promise<SingleTestRun | undefined> {
  const { workspace, testFile, tsc, tsconfig, testTypes } = tools;
  const { basename, dirname, join, relative } = workspace.path;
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
      rootDir: path(workspace.dir),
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
    for (const [file, text] of Object.entries(added)) await workspace.writeFile(file, text);
    const { output } = await run(workspace.node, [tsc, "-p", TSCONFIG, "--pretty", "false"], { name: "the type check", cwd: dir });
    const errors = errorsIn(output, basename(testFile));
    if (errors) return { result: "did not build", details: errors };
    if (!errorsIn(output, basename(canary))) return { result: "did not run", details: `The types could not be checked.\n${tail(output)}` };
    return undefined;
  } finally {
    for (const file of Object.keys(added)) await workspace.remove(file);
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

async function runFramework(tools: Tools, framework: Framework, report: string, run: Run): Promise<SingleTestRun> {
  const { workspace, testFile, packageDir, runner, config, angular, needsVmModules } = tools;
  const args = angular
    ? ["test", angular.project, "--watch=false", `--include=${angular.include}`, "--reporters=json", `--output-file=${report}`, "--coverage=false", "--progress=false"]
    : framework === "vitest"
      ? ["run", NEW_TEST_NAME, "--reporter=json", `--outputFile=${report}`, "--coverage.enabled=false", "--retry=0"]
      : // A relative path, because Jest compares it with the long form of a short Windows path.
        ["--ci", "--json", `--outputFile=${report}`, "--coverage=false", "--watchman=false", "--runTestsByPath", workspace.path.relative(packageDir, testFile)];
  if (config && !angular) args.push(`--config=${config}`);
  const nodeOptions = needsVmModules ? { NODE_OPTIONS: `${workspace.env.NODE_OPTIONS ?? ""} --experimental-vm-modules`.trim() } : {};
  const { exitCode, output } = await run(workspace.node, [runner, ...args], {
    name: FRAMEWORK_NAMES[framework],
    cwd: packageDir,
    // CI: a snapshot that does not exist yet must not count as a passed test.
    env: { CI: "true", NO_COLOR: "1", FORCE_COLOR: undefined, NG_CLI_ANALYTICS: "false", ...nodeOptions },
  });

  const files = (await readReport(workspace, report)).testResults.filter(
    (file) => posix.basename(file.name.replaceAll("\\", "/")) === workspace.path.basename(testFile),
  );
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

async function readReport(workspace: Workspace, path: string): Promise<Report> {
  try {
    return JSON.parse(await workspace.readFile(path)) as Report;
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
