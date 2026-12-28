import type { PythonDetails } from "./context.js";
import type { TestProject } from "./new-test.js";
import { startTimeLimit, tail, timeoutAsResult, type ProcessResult } from "./process.js";
import { PYTEST_PLUGIN } from "./pytest-plugin.js";
import type { PythonSetup } from "./python-context.js";
import type { BuildResult, SingleTestRun } from "./results.js";
import type { Workspace } from "./workspace.js";

export interface PreparedPython {
  project: TestProject;
  details: PythonDetails;
}

const PROBE = "def test_works():\n    assert 1 == 1\n";
const PLUGIN_NAME = "mergetrust_report";

// Names under which projects list the packages that their tests need.
const TEST_NAME = /^(tests?|testing|pytest|dev|develop|development)$/i;
const TEST_REQUIREMENTS = [
  ...["requirements-dev.txt", "requirements_dev.txt", "dev-requirements.txt"],
  ...["requirements-test.txt", "requirements_test.txt", "test-requirements.txt", "requirements-tests.txt"],
  ...["requirements/dev.txt", "requirements/test.txt", "requirements/tests.txt"],
];

// The environment that belongs to one version, next to its code.
function environment({ dir, path: { join, sep } }: Workspace): { folder: string; python: string } {
  const folder = join(dir, "..", "venv");
  return { folder, python: sep === "\\" ? join(folder, "Scripts", "python.exe") : join(folder, "bin", "python") };
}

// Makes a virtual environment for one version, with the project, what its tests need, and pytest.
// The project is installed as editable, so that the tests use the files of this version.
// A failed installation is a normal result. Only a timeout counts as an error.
export async function installPython(workspace: Workspace, { folder }: PythonSetup, timeoutSeconds: number): Promise<BuildResult> {
  const { run, elapsed } = startTimeLimit(workspace, timeoutSeconds);
  const { python, folder: venv } = environment(workspace);
  const cwd = workspace.path.join(workspace.dir, folder);
  // -I keeps files of the project, such as its own json.py, away from Python's tools.
  const tool = (command: string, name: string, args: string[]) =>
    run(command, ["-I", ...args], { name, cwd, env: { PIP_DISABLE_PIP_VERSION_CHECK: "1", PIP_NO_INPUT: "1", PIP_REQUIRE_VIRTUALENV: undefined, NO_COLOR: "1" } });
  const failed = (name: string, { output }: ProcessResult): BuildResult => ({ built: false, seconds: elapsed(), output: `${name} failed.\n${tail(output)}` });

  const system = await findPython(workspace, cwd);
  if (!system) return { built: false, seconds: elapsed(), output: "Python 3 is not installed: https://www.python.org/downloads" };
  const created = await tool(system, "python -m venv", ["-m", "venv", venv]);
  if (created.exitCode !== 0) return failed("python -m venv", created);
  // An older pip does not know dependency groups.
  const [, major, minor] = (await tool(python, "pip --version", ["-m", "pip", "--version"])).output.match(/^pip (\d+)\.(\d+)/m) ?? [];
  if (!major || Number(major) < 25 || (major === "25" && minor === "0")) {
    const upgraded = await tool(python, "pip install", ["-m", "pip", "install", "--quiet", "--upgrade", "pip"]);
    if (upgraded.exitCode !== 0) return failed("pip install", upgraded);
  }

  const { project, forTests } = await whatToInstall(workspace, cwd, (args) => tool(python, "reading pyproject.toml", args));
  // Windows has no list of time zones that Python can read, so zoneinfo needs this package there.
  const timeZones = workspace.path.sep === "\\" ? ["tzdata"] : [];
  const install = (args: string[]) => tool(python, "pip install", ["-m", "pip", "install", "--quiet", ...args, "pytest", ...timeZones]);
  let result = await install([...project(true), ...forTests]);
  if (result.exitCode !== 0) {
    // Development packages can need more than a test does, such as a compiler. The test may work without them.
    console.log(`Not every development package of ${workspace.name} could be installed. Trying without them...`);
    result = await install(project(false));
  }
  return result.exitCode === 0 ? { built: true, seconds: elapsed(), output: "" } : failed("pip install", result);
}

// The first of the usual names that really is Python 3. On Windows, "python" can be a link to the Microsoft Store.
async function findPython(workspace: Workspace, cwd: string): Promise<string | undefined> {
  const { run } = startTimeLimit(workspace, 60);
  for (const command of workspace.path.sep === "\\" ? ["python", "py"] : ["python3", "python"]) {
    try {
      const { exitCode, output } = await run(command, ["--version"], { name: "python --version", cwd });
      if (exitCode === 0 && /^Python 3\./m.test(output)) return command;
    } catch {
      // Not installed under this name.
    }
  }
  return undefined;
}

type Table = Record<string, unknown>;
const table = (value: unknown): Table => Object(value) as Table;
const texts = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

interface InstallArgs {
  project(withExtras: boolean): string[];
  forTests: string[];
}

// The arguments for pip, from the files of the project.
async function whatToInstall(workspace: Workspace, dir: string, runPython: (args: string[]) => Promise<ProcessResult>): Promise<InstallArgs> {
  const { join } = workspace.path;
  const has = (file: string) => workspace.exists(join(dir, file));

  const toml = (await has("pyproject.toml")) ? await readToml(join(dir, "pyproject.toml"), runPython) : {};
  const project = table(toml.project);
  const { poetry: poetryValue, uv: uvValue } = table(toml.tool);
  const [poetry, uv] = [table(poetryValue), table(uvValue)];
  const hasSetup = await has("setup.py");

  const requirements: string[] = [];
  for (const file of TEST_REQUIREMENTS) if (await has(file)) requirements.push("-r", file);
  const groups = Object.keys(table(toml["dependency-groups"])).filter((name) => TEST_NAME.test(name));
  const poetryGroups = Object.entries(table(poetry.group)).filter(([name]) => TEST_NAME.test(name));
  const forTests = [
    ...groups.flatMap((name) => ["--group", name]),
    ...requirements,
    ...packages(texts(uv["dev-dependencies"])),
    // pip does not know Poetry's own lists.
    ...poetryPackages(table(poetry["dev-dependencies"])),
    ...poetryGroups.flatMap(([, group]) => poetryPackages(table(table(group).dependencies))),
  ];

  // Without a build system it is a folder with scripts, which cannot be installed itself. Only what it needs can.
  const isPackage = (hasSetup || "build-system" in toml) && poetry["package-mode"] !== false && uv.package !== false;
  if (isPackage) {
    const listed = Object.keys({ ...table(project["optional-dependencies"]), ...table(poetry.extras) }).filter((name) => TEST_NAME.test(name));
    // setup.py can only be read by running it. pip gives no more than a warning about a name that does not exist.
    const extras = listed.length > 0 || !hasSetup ? listed : ["test", "tests", "testing", "dev"];
    return { project: (withExtras) => ["-e", withExtras && extras.length > 0 ? `.[${extras.join(",")}]` : "."], forTests };
  }
  const needed = [
    ...((await has("requirements.txt")) ? ["-r", "requirements.txt"] : []),
    ...packages(texts(project.dependencies)),
    ...poetryPackages(table(poetry.dependencies)),
  ];
  const optional = Object.entries(table(project["optional-dependencies"])).filter(([name]) => TEST_NAME.test(name));
  return { project: () => needed, forTests: [...forTests, ...optional.flatMap(([, list]) => packages(texts(list)))] };
}

// Something that starts with a dash would be an option for pip.
function packages(names: string[]): string[] {
  return names.filter((name) => !name.trim().startsWith("-"));
}

// Only the names, because pip does not understand Poetry's versions. Packages from another place than PyPI are left out.
function poetryPackages(list: Table): string[] {
  return Object.entries(list)
    .filter(([name, value]) => name !== "python" && /^\w[\w.-]*$/.test(name) && !["path", "git", "url"].some((key) => key in table(value)))
    .map(([name]) => name);
}

// Python can read TOML itself since 3.11. For older versions, pip has a copy of the same reader.
const READ_TOML = `
import json, sys
try:
    import tomllib
except ImportError:
    from pip._vendor import tomli as tomllib
with open(sys.argv[1], "rb") as file:
    print(json.dumps(tomllib.load(file), default=str))
`;

async function readToml(file: string, runPython: (args: string[]) => Promise<ProcessResult>): Promise<Table> {
  const { exitCode, output } = await runPython(["-c", READ_TOML, file]);
  if (exitCode !== 0) return {}; // pip gives a clear error about a broken file
  try {
    return table(JSON.parse(output));
  } catch {
    return {};
  }
}

// Tries pytest in both versions with a small test.
// Done before the AI call, so a project that cannot work costs nothing.
export async function preparePython(
  base: Workspace,
  head: Workspace,
  { projectFile, folder, testPath, fixtures }: PythonSetup,
  timeoutSeconds: number,
): Promise<PreparedPython | { reason: string; output: string }> {
  const testFile = (workspace: Workspace) => workspace.path.join(workspace.dir, testPath);
  for (const workspace of [base, head]) {
    await workspace.writeFile(workspace.path.join(pluginFolder(workspace), `${PLUGIN_NAME}.py`), PYTEST_PLUGIN);
  }

  let problem = { reason: "", output: "" };
  // The project's own options can ask for a plugin that is not installed, or for a minimum test coverage.
  for (const ownOptions of [true, false]) {
    const runOne = (workspace: Workspace, report: string, timeout: number) =>
      runPytest(workspace, workspace.path.join(workspace.dir, folder), testFile(workspace), report, ownOptions, timeout);
    let failed = false;
    for (const workspace of [base, head]) {
      await workspace.writeFile(testFile(workspace), PROBE, { isNew: true });
      try {
        const report = workspace.path.join(workspace.dir, "..", `${workspace.name}-probe-${ownOptions ? 1 : 2}.json`);
        const { result, details } = await runOne(workspace, report, timeoutSeconds);
        if (result === "passed") continue;
        problem = { reason: `a small test that must pass does not work in ${testPath} on ${workspace.name} (${result}).`, output: details };
        failed = true;
        break;
      } finally {
        await workspace.remove(testFile(workspace));
      }
    }
    if (failed) continue;
    return {
      project: { file: projectFile, newFile: testFile, run: (workspace, _test, resultsDir, timeout) => runOne(workspace, `${resultsDir}.json`, timeout) },
      details: { testPath, fixtures },
    };
  }
  return problem;
}

function pluginFolder({ dir, path }: Workspace): string {
  return path.join(dir, "..", "mergetrust-pytest");
}

// What our plugin for pytest writes.
interface Report {
  tests: { outcome: "passed" | "failed" | "crashed" | "skipped"; message: string }[];
  missing?: boolean; // the test uses something that this version does not have
  errors: string[]; // why the test file could not be loaded
}

function runPytest(workspace: Workspace, cwd: string, testFile: string, report: string, ownOptions: boolean, timeoutSeconds: number): Promise<SingleTestRun> {
  const { run } = startTimeLimit(workspace, timeoutSeconds);
  const { join, relative } = workspace.path;
  const args = [
    ...["-m", "pytest", "-p", PLUGIN_NAME, "-p", "no:cacheprovider"],
    ...["-p", "no:xdist"], // it runs tests in other processes, where the plugin would not see them
    ...["--tb=short", "--color=no", ...(ownOptions ? [] : ["-o", "addopts="])],
    relative(cwd, testFile),
  ];
  return timeoutAsResult(
    (async (): Promise<SingleTestRun> => {
      const { exitCode, output } = await run(environment(workspace).python, args, {
        name: "pytest",
        cwd,
        env: {
          CI: "true",
          // The second folder is for scripts that are not installed.
          PYTHONPATH: [pluginFolder(workspace), join(cwd, "src")].join(workspace.path.delimiter),
          PYTHONDONTWRITEBYTECODE: "1", // a compiled file of an earlier try must never be used again
          PYTHONHASHSEED: "0", // the same order of a set on every run
          PYTHONIOENCODING: "utf-8",
          PYTEST_ADDOPTS: undefined,
          MERGETRUST_REPORT: report,
          MERGETRUST_TEST: testFile,
          MERGETRUST_ROOT: workspace.dir,
        },
      });

      const { tests, errors, missing } = await readReport(workspace, report);
      const crash = tests.find((test) => test.outcome === "crashed");
      if (crash) return { result: "crashed", missing, details: tail(crash.message) };
      const failure = tests.find((test) => test.outcome === "failed");
      if (failure) return { result: "failed", details: tail(failure.message) };
      // The exit code also shows other errors, such as one in a hook of the project.
      if (exitCode === 0 && tests.length > 0 && tests.every((test) => test.outcome === "passed")) return { result: "passed", details: "" };
      return { result: "did not run", missing, details: tail(errors[0] ?? output) };
    })(),
  );
}

async function readReport(workspace: Workspace, path: string): Promise<Report> {
  try {
    return JSON.parse(await workspace.readFile(path)) as Report;
  } catch {
    return { tests: [], errors: [] }; // pytest stopped before it wrote a report
  }
}
