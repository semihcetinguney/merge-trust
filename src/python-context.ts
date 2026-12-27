import { existsSync } from "node:fs";
import { join, posix } from "node:path";
import { folderOf, listFiles, optionPath, readDiff, readSource, samePath, sharedFolders, sizeProblem, limitSize, type ChangeContext, type SourceFile } from "./context.js";
import type { Checkout } from "./worktrees.js";

// How the new test has to be written and run.
export interface PythonSetup {
  folder: string; // of the project, relative to the repository; tests run there
  projectFile: SourceFile; // as shown to the AI
  testPath: string; // where the new test is saved, relative to the repository
  fixtures: SourceFile[]; // the conftest.py files that apply to the new test
}

export type PythonContext = { context: Omit<ChangeContext, "testProject">; setup: PythonSetup } | { reason: string };

// Best one first, when a folder has more than one.
const PROJECT_FILES = ["pyproject.toml", "setup.py", "setup.cfg"];
const REQUIREMENTS = "requirements.txt";

// Only these files are ever sent. Settings files, which may hold secrets, stay out.
const SENT_FILES = ["*.py", "pyproject.toml", "*/pyproject.toml"];

// Chosen here and not by the AI, so its answer cannot decide where a file is written.
const NEW_TEST_FILE = "test_mergetrust_generated.py";

// Returns undefined when the change must be checked in another language.
export async function collectPythonContext(
  repo: string,
  base: Checkout,
  head: Checkout,
  testProjectOption: string | undefined,
  canSearch: boolean,
): Promise<PythonContext | undefined> {
  const changedFiles = (patterns: string[]) =>
    listFiles(base.dir, ["diff", "--name-only", "--no-renames", "-z", base.sha, head.sha, "--", ...patterns]);
  const changed = await changedFiles(["*.py"]);
  const code = changed.filter(isCode);
  const otherLanguages = (await changedFiles(["*.cs", "*.csproj", "*.ts", "*.tsx", "*.mts", "*.cts"])).length > 0;

  // The test has to run on both sides, so its project must exist on both.
  const names = [...PROJECT_FILES, REQUIREMENTS];
  const files = (await listFiles(base.dir, ["ls-files", "-z", "--", ...names.flatMap((name) => [name, `*/${name}`])])).filter((path) =>
    existsSync(join(head.dir, path)),
  );

  if (testProjectOption !== undefined) {
    const wanted = optionPath(repo, testProjectOption);
    const file = files.find((path) => samePath(path, wanted));
    let folder = file && posix.dirname(file);
    if (!file && files.some((path) => samePath(posix.dirname(path), wanted))) {
      // A folder can hold projects in more than one language. Then the change decides.
      const others = await listFiles(base.dir, ["ls-files", "-z", "--", "package.json", "*/package.json", "*.csproj"]);
      if (!others.some((path) => samePath(posix.dirname(path), wanted)) || (code.length > 0 && !otherLanguages)) {
        folder = posix.dirname(files.find((path) => samePath(posix.dirname(path), wanted))!);
      }
    }
    if (folder !== undefined) return collect(base, head, files, changed, code, folder, canSearch);
    if (code.length === 0 || otherLanguages) return undefined; // the other languages name the projects to choose from
    throw new Error(`--test-project "${testProjectOption}" is not a Python project that exists in both base and head.${list(files)}`);
  }

  if (code.length === 0) {
    return changed.length > 0 && !otherLanguages ? { reason: "the change touches no Python code outside the tests." } : undefined;
  }
  const result = await collect(base, head, files, changed, code, undefined, canSearch);
  if (otherLanguages) {
    // Without a way to test the Python side, only the other side is left.
    if ("reason" in result) return undefined;
    return {
      reason: `the change touches both Python and other code. Choose which one to test with --test-project: a .csproj or package.json file, or ${result.setup.projectFile.path}.`,
    };
  }
  return result;
}

async function collect(
  base: Checkout,
  head: Checkout,
  files: string[],
  changed: string[],
  code: string[],
  chosen: string | undefined,
  canSearch: boolean,
): Promise<PythonContext> {
  if (code.length === 0) return { reason: "the change touches no Python code outside the tests." };
  const folders = chosen === undefined ? [...new Set(code.map((path) => projectFolder(files, path)))] : [chosen];
  if (folders.length > 1) {
    return { reason: `the changed code belongs to more than one Python project. Choose one with --test-project.${list(folders)}` };
  }

  const [folder] = folders;
  const inBoth = (path: string) => existsSync(join(base.dir, path)) && existsSync(join(head.dir, path));
  const exampleTest = await findExampleTest(base, head, folder, code);
  const testFolder = exampleTest
    ? posix.dirname(exampleTest.path)
    : (["tests", "test"].map((name) => posix.join(folder, name)).find(inBoth) ?? folder);

  const baseFiles: SourceFile[] = [];
  for (const path of code) {
    // A file that is new in head has no base version. The diff shows it completely.
    if (existsSync(join(base.dir, path))) baseFiles.push(await readSource(base.dir, path));
  }
  const projectFile = await readProjectFile(base, files, folder);
  const context = limitSize({ diff: await readDiff(base, head, SENT_FILES), baseFiles, exampleTest }, [projectFile], canSearch);
  if ("reason" in context) return context;
  const sent = [...context.baseFiles, projectFile, ...(context.exampleTest ? [context.exampleTest] : [])];

  let fixtures: SourceFile[] = [];
  for (let parent = testFolder; ; parent = posix.dirname(parent)) {
    const path = posix.join(parent, "conftest.py");
    if (inBoth(path)) fixtures.push(await readSource(base.dir, path));
    if (parent === ".") break;
  }
  // They help, but a test can also be written without them.
  if (sizeProblem(context.diff, [...sent, ...fixtures])) fixtures = [];

  return { context, setup: { folder, projectFile, testPath: posix.join(testFolder, NEW_TEST_FILE), fixtures } };
}

// The nearest folder above the file that is a project. A small repository can have only a requirements.txt, or nothing.
function projectFolder(files: string[], path: string): string {
  const nearest = (names: string[]) =>
    files
      .filter((file) => names.includes(posix.basename(file)) && path.startsWith(folderOf(file)))
      .map((file) => posix.dirname(file))
      .sort((a, b) => b.length - a.length)[0];
  return nearest(PROJECT_FILES) ?? nearest([REQUIREMENTS]) ?? ".";
}

async function readProjectFile(base: Checkout, files: string[], folder: string): Promise<SourceFile> {
  const path = [...PROJECT_FILES, REQUIREMENTS].map((name) => posix.join(folder, name)).find((file) => files.includes(file));
  if (!path) return { path: folder, text: "This folder has no pyproject.toml, setup.py, setup.cfg or requirements.txt." };
  const file = await readSource(base.dir, path);
  // Lines with options or addresses can hold the login of a private package server.
  const text = path.endsWith(REQUIREMENTS) ? file.text.split(/\r?\n/).filter((line) => !/^\s*-|:\/\//.test(line)).join("\n") : file.text;
  return { path, text };
}

function isTestFile(path: string): boolean {
  return /(^|\/)(test_[^/]*|[^/]*_test|tests|conftest)\.py$/.test(path) || /(^|\/)tests?\//.test(path);
}

// Files for building the project or its documentation are not what a claim is about.
function isCode(path: string): boolean {
  return !isTestFile(path) && !/(^|\/)(setup|noxfile)\.py$|(^|\/)docs?\//.test(path);
}

// Prefers the tests of a changed file, such as test_cart.py for cart.py, and then the ones closest to the changed code.
async function findExampleTest(base: Checkout, head: Checkout, folder: string, code: string[]): Promise<SourceFile | undefined> {
  const paths = (await listFiles(base.dir, ["ls-files", "-z", "--", "*.py"])).filter(
    (path) => isTestFile(path) && posix.basename(path) !== "conftest.py" && existsSync(join(head.dir, posix.dirname(path))),
  );
  const names = code.map((path) => posix.basename(path, ".py"));
  const isInProject = (path: string) => folder === "." || path.startsWith(`${folder}/`);
  const rank = (path: string) =>
    (isInProject(path) ? 2000 : 0) + // the tests of a project can also be in another folder
    (names.some((name) => [`test_${name}.py`, `${name}_test.py`].includes(posix.basename(path))) ? 1000 : 0) +
    Math.max(...code.map((file) => sharedFolders(file, path)));
  const ranked = paths.map((path) => ({ path, rank: rank(path) })).sort((a, b) => b.rank - a.rank || a.path.length - b.path.length);
  for (const { path } of ranked) {
    const file = await readSource(base.dir, path);
    if (/^\s*(async\s+)?def test/m.test(file.text)) return file;
  }
  return undefined;
}

function list(paths: string[]): string {
  return ["", ...paths.map((path) => `  ${path}`)].join("\n");
}
