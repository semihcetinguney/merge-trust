import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { isAbsolute, join, posix, relative } from "node:path";
import { git } from "./git.js";
import type { Checkout } from "./worktrees.js";

export interface SourceFile {
  path: string; // relative to the repository, with forward slashes
  text: string;
}

// Everything the AI gets to see of the repository.
export interface ChangeContext {
  diff: string; // C# and project files only
  baseFiles: SourceFile[]; // the changed C# files, as they were before the change
  testProject: SourceFile; // the .csproj the new test will belong to
  exampleTest: SourceFile | undefined; // an existing test, to copy the style from
}

// Either the context, or the reason why no test can be written.
export type ContextResult = { context: ChangeContext } | { reason: string };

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
      baseFiles.push(await readSource(base.dir, path));
    }
  }

  const context: ChangeContext = {
    diff: await git(base.dir, ["diff", "--no-ext-diff", "--no-color", base.sha, head.sha, "--", ...SENT_FILES]),
    baseFiles,
    testProject: { path: choice.project.path, text: choice.project.text },
    exampleTest: await findExampleTest(base.dir, choice.project, changed),
  };

  const files = [...context.baseFiles, context.testProject, ...(context.exampleTest ? [context.exampleTest] : [])];
  const size = files.reduce((total, file) => total + file.text.length, context.diff.length);
  if (size > MAX_CHARACTERS) {
    return { reason: `the change is too large to send (${size} characters, the limit is ${MAX_CHARACTERS}).` };
  }
  return { context };
}

function chooseTestProject(
  projects: Project[],
  changed: string[],
  repo: string,
  option: string | undefined,
): { project: Project } | { reason: string } {
  if (option !== undefined) {
    const project = findProject(projects, repo, option);
    if (!project) {
      throw new Error(`--test-project "${option}" is not a project that exists in both base and head.${list(projects)}`);
    }
    return { project };
  }

  const testProjects = projects.filter(usesXunit);
  if (testProjects.length === 0) return { reason: "no xUnit test project found." };

  const changedProjects = new Set(
    changed.map((path) => ownerOf(projects, path)).filter((p) => p !== undefined && !testProjects.includes(p)),
  );
  if (changedProjects.size === 0) {
    return { reason: "the change touches no C# code outside the test projects." };
  }

  // Prefer test projects that name the changed project themselves.
  // Otherwise accept those that reach it through another project.
  const direct = testProjects.filter((test) => directReferences(projects, test).some((p) => changedProjects.has(p)));
  const matches = direct.length > 0 ? direct : testProjects.filter((test) => reaches(projects, test, changedProjects));
  if (matches.length === 1) return { project: matches[0] };

  return {
    reason:
      matches.length === 0
        ? `no test project references the changed code. Choose one with --test-project.${list(testProjects)}`
        : `more than one test project references the changed code. Choose one with --test-project.${list(matches)}`,
  };
}

// Accepts a .csproj file or its folder, as a full path or relative to the repository.
function findProject(projects: Project[], repo: string, option: string): Project | undefined {
  const path = isAbsolute(option) ? relative(repo, option) : option;
  const wanted = posix.normalize(path.replaceAll("\\", "/")).replace(/\/$/, "");
  return projects.find((p) => samePath(p.path, wanted)) ?? projects.find((p) => samePath(posix.dirname(p.path), wanted));
}

function usesXunit(project: Project): boolean {
  return /<PackageReference\s[^>]*Include="xunit(\.v3[^"]*|\.core)?"/i.test(project.text);
}

// The project in the nearest folder above the file.
function ownerOf(projects: Project[], path: string): Project | undefined {
  const folder = (p: Project) => (posix.dirname(p.path) === "." ? "" : `${posix.dirname(p.path)}/`);
  return projects
    .filter((p) => path.startsWith(folder(p)))
    .sort((a, b) => folder(b).length - folder(a).length)[0];
}

function directReferences(projects: Project[], project: Project): Project[] {
  return projects.filter((p) => project.references.some((path) => samePath(path, p.path)));
}

function reaches(projects: Project[], start: Project, targets: Set<Project | undefined>): boolean {
  const seen = new Set([start]);
  // Projects added to a Set while looping over it are visited too.
  for (const project of seen) {
    for (const reference of directReferences(projects, project)) seen.add(reference);
  }
  return [...seen].some((project) => targets.has(project));
}

// Prefers the tests of a changed file, such as CartTests.cs for Cart.cs.
async function findExampleTest(dir: string, project: Project, changed: string[]): Promise<SourceFile | undefined> {
  const paths = await listFiles(join(dir, posix.dirname(project.path)), ["ls-files", "-z", "--full-name", "--", "*.cs"]);
  const tests: SourceFile[] = [];
  for (const path of paths) {
    const file = await readSource(dir, path);
    if (/\[(Fact|Theory)\b/.test(file.text)) tests.push(file);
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

async function readSource(dir: string, path: string): Promise<SourceFile> {
  const text = await readFile(join(dir, path), "utf8");
  return { path, text: text.replace(/^\uFEFF/, "") }; // Visual Studio often starts files with a BOM
}

// For git commands that use -z: names are separated by \0 and never quoted.
async function listFiles(dir: string, args: string[]): Promise<string[]> {
  return (await git(dir, args)).split("\0").filter((path) => path !== "");
}

// Project files are mostly written on Windows, where upper and lower case are the same.
function samePath(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

function list(projects: Project[]): string {
  return ["", ...projects.map((p) => `  ${p.path}`)].join("\n");
}
