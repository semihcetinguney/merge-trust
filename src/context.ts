import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { isAbsolute, join, posix, relative } from "node:path";
import { git } from "./git.js";
import type { Checkout } from "./worktrees.js";

export type Language = "C#" | "TypeScript" | "Python";

export interface SourceFile {
  path: string; // relative to the repository, with forward slashes
  text: string;
}

// Everything the AI gets to see of the repository.
export interface ChangeContext {
  diff: string; // code and project files only
  baseFiles: SourceFile[]; // the changed code files, as they were before the change; without files that hold tests
  testProject: SourceFile; // the .csproj, package.json or Python project the new test will belong to
  exampleTest: SourceFile | undefined; // an existing test, to copy the style from
  // Only when the test project is MergeTrust's own: the repository's test projects that it can use.
  ownProject?: { helperProjects: string[] };
  typescript?: TypeScriptDetails; // only for a TypeScript change
  python?: PythonDetails; // only for a Python change
  // Files that belong here but are too large to send. Only with a search, because the AI can then read parts of them.
  leftOut?: string[];
}

// What the AI needs to know to write a test in TypeScript.
export interface TypeScriptDetails {
  framework: "vitest" | "jest";
  testPath: string; // where the new test is saved, for its imports
  testImport: string | undefined; // the package that test and expect come from; undefined when they are global
  tsconfig: SourceFile | undefined;
  ui: UiDetails | undefined; // only when the change is in Angular or React code
}

// What the AI needs to know to write a test in Python.
export interface PythonDetails {
  testPath: string; // where the new test is saved
  fixtures: SourceFile[]; // the conftest.py files that apply to it
}

// What the AI needs to know to test a component.
export interface UiDetails {
  library: UiLibrary;
  environment: string | undefined; // a comment that the test must start with, to get a DOM
  hasDom: boolean;
  hasTestingLibrary: boolean; // @testing-library/react; not looked up for Angular
}

export type UiLibrary = "angular" | "react";

// Projects of the repository that MergeTrust's own test project needs.
export interface ProjectReferences {
  codeProjects: string[]; // the changed code
  helperProjects: string[]; // NUnit, MSTest and other test projects for that code, which can have useful helpers
}

// The new test goes into a project of the repository, or into our own when no xUnit project fits.
export type TestProjectChoice = { existing: SourceFile } | { own: ProjectReferences };

// Either the context and the test project, or the reason why no test can be written.
export type ContextResult =
  | { context: Omit<ChangeContext, "testProject" | "ownProject" | "typescript" | "python">; testProject: TestProjectChoice }
  | { reason: string };

interface Project extends SourceFile {
  references: string[]; // paths of the projects it uses
}

// Only these files are ever sent. Settings files, which may hold secrets, stay out.
const SENT_FILES = ["*.cs", "*.csproj"];

// Roughly 60,000 tokens. A larger change is refused instead of cut off,
// because half a change would lead to a wrong test.
const MAX_CHARACTERS = 200_000;

export async function collectContext(
  repo: string,
  base: Checkout,
  head: Checkout,
  testProjectOption: string | undefined,
  canSearch: boolean,
): Promise<ContextResult> {
  const changed = await listFiles(base.dir, ["diff", "--name-only", "--no-renames", "-z", base.sha, head.sha, "--", ...SENT_FILES]);

  // The new test has to run on both sides, so its project must exist on both.
  const projectPaths = (await listFiles(base.dir, ["ls-files", "-z", "--", "*.csproj"])).filter((path) =>
    existsSync(join(head.dir, path)),
  );
  const projects = await Promise.all(projectPaths.map((path) => readProject(base.dir, path)));

  const choice = chooseTestProject(projects, changed, repo, testProjectOption);
  if ("reason" in choice) return choice;

  const baseFiles: SourceFile[] = [];
  for (const path of changed) {
    // A file that is new in head has no base version. The diff shows it completely.
    if (path.endsWith(".cs") && existsSync(join(base.dir, path))) {
      const file = await readSource(base.dir, path);
      // Test files can be very large, and the diff already shows what changed in them.
      if (!XUNIT_TEST.test(file.text) && !OTHER_TEST.test(file.text)) baseFiles.push(file);
    }
  }

  const testProject: TestProjectChoice =
    "own" in choice ? choice : { existing: { path: choice.existing.path, text: choice.existing.text } };
  const exampleTest =
    "own" in choice
      ? await findExampleTest(base.dir, choice.own.helperProjects, OTHER_TEST, changed)
      : await findExampleTest(base.dir, [choice.existing.path], XUNIT_TEST, changed);

  const context = {
    diff: await readDiff(base, head, SENT_FILES),
    baseFiles,
    exampleTest,
  };

  const sent = limitSize(context, "existing" in testProject ? [testProject.existing] : [], canSearch);
  return "reason" in sent ? sent : { context: sent, testProject };
}

export function readDiff(base: Checkout, head: Checkout, patterns: string[]): Promise<string> {
  return git(base.dir, ["diff", "--no-ext-diff", "--no-color", base.sha, head.sha, "--", ...patterns]);
}

export function sizeProblem(diff: string, files: SourceFile[]): string | undefined {
  const parts = [{ path: "the diff", size: diff.length }, ...files.map(({ path, text }) => ({ path, size: text.length }))];
  const total = parts.reduce((sum, part) => sum + part.size, 0);
  if (total <= MAX_CHARACTERS) return undefined;
  const number = (size: number) => size.toLocaleString("en-US");
  // The user cannot see what else is sent, such as an example test, so the cause is named.
  const largest = parts.sort((a, b) => b.size - a.size).slice(0, 2).map(({ path, size }) => `${path} (${number(size)})`);
  return `the change is too large to send: ${number(total)} characters with the files that belong to it, and the limit is ${number(MAX_CHARACTERS)}. The largest parts are ${largest.join(" and ")}.`;
}

// Refuses a change that is too large. The warning comes right away, and the verdict repeats the reason.
// An AI that can search does not need whole files, so then the largest ones are left out instead. The diff is always sent.
export function limitSize<Context extends Pick<ChangeContext, "diff" | "baseFiles" | "exampleTest">>(
  context: Context,
  otherFiles: SourceFile[],
  canSearch: boolean,
): (Context & Pick<ChangeContext, "leftOut">) | { reason: string } {
  const problemOf = ({ diff, baseFiles, exampleTest }: Context) => sizeProblem(diff, [...baseFiles, ...otherFiles, ...(exampleTest ? [exampleTest] : [])]);
  const problem = problemOf(context);
  if (!problem) return context;

  const leftOut: string[] = [];
  let smaller = context;
  while (canSearch && problemOf(smaller)) {
    const candidates = [...smaller.baseFiles, ...(smaller.exampleTest ? [smaller.exampleTest] : [])];
    if (candidates.length === 0) break;
    const largest = candidates.reduce((a, b) => (b.text.length > a.text.length ? b : a));
    leftOut.push(largest.path);
    smaller = {
      ...smaller,
      baseFiles: smaller.baseFiles.filter((file) => file !== largest),
      exampleTest: smaller.exampleTest === largest ? undefined : smaller.exampleTest,
    };
  }
  if (problemOf(smaller)) {
    console.log(`Warning: ${problem} Nothing is sent to the AI.`);
    return { reason: `${problem}${canSearch ? "" : " With --search, the AI reads only the parts of large files that it needs."}` };
  }
  console.log(`Too large to send as a whole, so the AI reads parts of it: ${leftOut.join(", ")}`);
  return { ...smaller, leftOut };
}

function chooseTestProject(
  projects: Project[],
  changed: string[],
  repo: string,
  option: string | undefined,
): { existing: Project } | { own: ProjectReferences } | { reason: string } {
  let chosenHelper: Project | undefined;
  if (option !== undefined) {
    const project = findProject(projects, repo, option);
    if (!project) {
      throw new Error(`--test-project "${option}" is not a project that exists in both base and head.${list(projects)}`);
    }
    // A project without a known framework may get xUnit from a shared file, so the user is trusted.
    if (usesXunit(project) || !usesOtherFramework(project)) return { existing: project };
    chosenHelper = project;
  }

  const testProjects = projects.filter(isTestProject);
  const changedProjects = new Set(
    changed.map((path) => ownerOf(projects, path)).filter((p) => p !== undefined).filter((p) => !testProjects.includes(p)),
  );
  if (changedProjects.size === 0) {
    return { reason: "the change touches no C# code outside the test projects." };
  }

  const matches = chosenHelper ? [] : testsOf(projects, testProjects.filter(usesXunit), changedProjects);
  if (matches.length === 1) return { existing: matches[0] };
  if (matches.length > 1) {
    return { reason: `more than one test project references the changed code. Choose one with --test-project.${list(matches)}` };
  }

  const helpers = chosenHelper ? [chosenHelper] : testsOf(projects, testProjects, changedProjects);
  return { own: { codeProjects: [...changedProjects].map((p) => p.path), helperProjects: helpers.map((p) => p.path) } };
}

// Prefers test projects that name the changed project themselves.
// Otherwise accepts those that reach it through another project.
function testsOf(projects: Project[], testProjects: Project[], changedProjects: Set<Project>): Project[] {
  const direct = testProjects.filter((test) => directReferences(projects, test).some((p) => changedProjects.has(p)));
  return direct.length > 0 ? direct : testProjects.filter((test) => reaches(projects, test, changedProjects));
}

// Accepts a .csproj file or its folder, as a full path or relative to the repository.
function findProject(projects: Project[], repo: string, option: string): Project | undefined {
  const wanted = optionPath(repo, option);
  return projects.find((p) => samePath(p.path, wanted)) ?? projects.find((p) => samePath(posix.dirname(p.path), wanted));
}

// The value of --test-project, relative to the repository and with forward slashes.
export function optionPath(repo: string, option: string): string {
  const path = isAbsolute(option) ? relative(repo, option) : option;
  return posix.normalize(path.replaceAll("\\", "/")).replace(/\/$/, "") || ".";
}

function usesXunit(project: Project): boolean {
  return /<PackageReference\s[^>]*Include="xunit(\.v3[^"]*|\.core)?"/i.test(project.text);
}

function usesOtherFramework(project: Project): boolean {
  return /<PackageReference\s[^>]*Include="(NUnit|MSTest(\.TestFramework)?|TUnit)"|\bSdk="MSTest\.Sdk\b/i.test(project.text);
}

function isTestProject(project: Project): boolean {
  const hasTestSdk = /<PackageReference\s[^>]*Include="Microsoft\.NET\.Test\.Sdk"/i.test(project.text);
  return hasTestSdk || usesXunit(project) || usesOtherFramework(project);
}

// The project in the nearest folder above the file.
function ownerOf(projects: Project[], path: string): Project | undefined {
  const folder = (p: Project) => folderOf(p.path);
  return projects
    .filter((p) => path.startsWith(folder(p)))
    .sort((a, b) => folder(b).length - folder(a).length)[0];
}

function directReferences(projects: Project[], project: Project): Project[] {
  return projects.filter((p) => project.references.some((path) => samePath(path, p.path)));
}

function reaches(projects: Project[], start: Project, targets: Set<Project>): boolean {
  const seen = new Set([start]);
  // Projects added to a Set while looping over it are visited too.
  for (const project of seen) {
    for (const reference of directReferences(projects, project)) seen.add(reference);
  }
  return [...seen].some((project) => targets.has(project));
}

// How a test method is marked in xUnit, and in NUnit, MSTest and TUnit.
const XUNIT_TEST = /\[(Fact|Theory)\b/;
const OTHER_TEST = /\[(Test|TestCase|TestCaseSource|TestMethod|DataTestMethod)\b/;

// Prefers the tests of a changed file, such as CartTests.cs for Cart.cs.
async function findExampleTest(dir: string, projectPaths: string[], testMark: RegExp, changed: string[]): Promise<SourceFile | undefined> {
  const tests: SourceFile[] = [];
  for (const projectPath of projectPaths) {
    const paths = await listFiles(join(dir, posix.dirname(projectPath)), ["ls-files", "-z", "--full-name", "--", "*.cs"]);
    for (const path of paths) {
      const file = await readSource(dir, path);
      if (testMark.test(file.text)) tests.push(file);
    }
  }

  const testNames = changed.map((path) => `${posix.basename(path, ".cs")}Tests.cs`);
  return tests.find((file) => testNames.includes(posix.basename(file.path))) ?? tests[0];
}

async function readProject(dir: string, path: string): Promise<Project> {
  const file = await readSource(dir, path);
  const references = [...file.text.matchAll(/<ProjectReference\s[^>]*Include="([^"]+)"/gi)].map(([, include]) =>
    posix.normalize(posix.join(posix.dirname(path), include.replaceAll("\\", "/"))),
  );
  return { ...file, references };
}

export async function readSource(dir: string, path: string): Promise<SourceFile> {
  const text = await readFile(join(dir, path), "utf8");
  return { path, text: text.replace(/^\uFEFF/, "") }; // Visual Studio often starts files with a BOM
}

// For git commands that use -z: names are separated by \0 and never quoted.
export async function listFiles(dir: string, args: string[]): Promise<string[]> {
  return (await git(dir, args)).split("\0").filter((path) => path !== "");
}

// Project files are mostly written on Windows, where upper and lower case are the same.
export function samePath(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

// How many folders two files have in common, counted from the top.
export function sharedFolders(a: string, b: string): number {
  const [first, second] = [a, b].map((path) => path.split("/").slice(0, -1));
  const different = first.findIndex((part, i) => part !== second[i]);
  return different === -1 ? first.length : different;
}

// The folder of a file, with a slash at the end, or empty for the top folder.
export function folderOf(path: string): string {
  const folder = posix.dirname(path);
  return folder === "." ? "" : `${folder}/`;
}

function list(projects: Project[]): string {
  return ["", ...projects.map((p) => `  ${p.path}`)].join("\n");
}
