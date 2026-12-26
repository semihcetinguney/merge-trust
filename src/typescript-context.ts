import { existsSync } from "node:fs";
import { join, posix } from "node:path";
import { listFiles, optionPath, readDiff, readSource, samePath, sizeProblem, type ChangeContext, type SourceFile } from "./context.js";
import type { Checkout } from "./worktrees.js";

export type Framework = "vitest" | "jest";

// How the new test has to be written and run.
export interface TypeScriptSetup {
  framework: Framework;
  packageFile: SourceFile; // the package.json that has the test framework; tests run in its folder
  testPath: string; // where the new test is saved, relative to the repository
  importsJestGlobals: boolean; // true when the example test imports from @jest/globals
  sources: string[]; // files that the project's own tsconfig is expected to cover, best one first
}

export type TypeScriptContext = { context: Omit<ChangeContext, "testProject">; setup: TypeScriptSetup } | { reason: string };

interface Package extends SourceFile {
  framework: Framework | undefined;
}

const SOURCE_FILES = ["*.ts", "*.tsx", "*.mts", "*.cts"];

// Only these files are ever sent. Settings files, which may hold secrets, stay out.
const SENT_FILES = [...SOURCE_FILES, "package.json", "*/package.json", "*tsconfig*.json"];

// Chosen here and not by the AI, so its answer cannot decide where a file is written.
export const NEW_TEST_NAME = "mergetrust-generated";

// Returns undefined when the change must be checked as a C# change.
export async function collectTypeScriptContext(
  repo: string,
  base: Checkout,
  head: Checkout,
  testProjectOption: string | undefined,
): Promise<TypeScriptContext | undefined> {
  const changedFiles = (patterns: string[]) =>
    listFiles(base.dir, ["diff", "--name-only", "--no-renames", "-z", base.sha, head.sha, "--", ...patterns]);
  const csharpProjects = await listFiles(base.dir, ["ls-files", "-z", "--", "*.csproj"]);
  const packages = await readPackages(base, head);

  let chosen: Package | undefined;
  if (testProjectOption !== undefined) {
    const wanted = optionPath(repo, testProjectOption);
    const isChosen = (path: string) => samePath(path, wanted) || samePath(posix.dirname(path), wanted);
    if (csharpProjects.some(isChosen)) return undefined;
    chosen = packages.find((p) => isChosen(p.path));
    if (!chosen) {
      if (csharpProjects.length > 0) return undefined; // the C# side names the projects to choose from
      throw new Error(`--test-project "${testProjectOption}" is not a package.json that exists in both base and head.${list(packages)}`);
    }
  }

  const changed = await changedFiles(SOURCE_FILES);
  if (changed.length === 0 && !chosen) {
    return csharpProjects.length > 0 ? undefined : { reason: "the change touches no C# or TypeScript code." };
  }

  const result = await collect(base, head, packages, changed, chosen);
  if (!chosen && (await changedFiles(["*.cs", "*.csproj"])).length > 0) {
    // Without a way to test the TypeScript side, only the C# side is left.
    if ("reason" in result) return undefined;
    return {
      reason: `the change touches both C# and TypeScript code. Choose which one to test with --test-project: a .csproj file, or ${result.setup.packageFile.path}.`,
    };
  }
  return result;
}

async function collect(
  base: Checkout,
  head: Checkout,
  packages: Package[],
  changed: string[],
  chosen: Package | undefined,
): Promise<TypeScriptContext> {
  const code = changed.filter((path) => !isTestFile(path) && !isDeclaration(path));
  if (code.length === 0) return { reason: "the change touches no TypeScript code outside the tests." };

  const testPackages = new Set<Package>();
  for (const path of chosen ? [chosen.path] : code) {
    // A package in a monorepo can have its test framework in a package.json higher up.
    const above = packages.filter((p) => path.startsWith(folderOf(p))).sort((a, b) => folderOf(b).length - folderOf(a).length);
    const testPackage = above.find((p) => p.framework !== undefined);
    if (testPackage) testPackages.add(testPackage);
  }
  if (testPackages.size === 0) {
    return { reason: "no package.json for the changed code uses Vitest or Jest. Other ways to test TypeScript are not supported yet." };
  }
  if (testPackages.size > 1) {
    return { reason: `the changed code belongs to more than one package with tests. Choose one with --test-project.${list([...testPackages])}` };
  }

  const [testPackage] = testPackages;
  const framework = testPackage.framework!;
  const exampleTest = await findExampleTest(base, head, testPackage, framework, code);
  const sources = code.filter((path) => existsSync(join(base.dir, path)) && existsSync(join(head.dir, path)));

  const baseFiles: SourceFile[] = [];
  for (const path of changed) {
    // A file that is new in head has no base version. The diff shows it completely.
    // Test files can be very large, and the diff already shows what changed in them.
    if (!isTestFile(path) && existsSync(join(base.dir, path))) baseFiles.push(await readSource(base.dir, path));
  }

  const context = { diff: await readDiff(base, head, SENT_FILES), baseFiles, exampleTest };
  const problem = sizeProblem(context.diff, [...baseFiles, testPackage, ...(exampleTest ? [exampleTest] : [])]);
  if (problem) return { reason: problem };

  return {
    context,
    setup: {
      framework,
      packageFile: { path: testPackage.path, text: testPackage.text },
      testPath: newTestPath(exampleTest, sources[0] ?? testPackage.path),
      importsJestGlobals: exampleTest !== undefined && /["']@jest\/globals["']/.test(exampleTest.text),
      sources: [...(exampleTest ? [exampleTest.path] : []), ...sources],
    },
  };
}

// The test has to run on both sides, so its package must exist on both.
async function readPackages(base: Checkout, head: Checkout): Promise<Package[]> {
  const paths = (await listFiles(base.dir, ["ls-files", "-z", "--", "package.json", "*/package.json"])).filter((path) =>
    existsSync(join(head.dir, path)),
  );
  const configs = await listFiles(base.dir, ["ls-files", "-z", "--", "*vitest.config.*", "*jest.config.*"]);
  return Promise.all(
    paths.map(async (path) => {
      const file = await readSource(base.dir, path);
      const names = configs.filter((config) => posix.dirname(config) === posix.dirname(path)).map((config) => posix.basename(config));
      return { ...file, framework: frameworkOf(file.text, names) };
    }),
  );
}

function frameworkOf(packageText: string, configFiles: string[]): Framework | undefined {
  let info: Record<string, unknown>;
  try {
    info = Object(JSON.parse(packageText)) as Record<string, unknown>;
  } catch {
    return undefined; // such as a broken package.json that is itself test data
  }
  const packages = { ...Object(info.dependencies), ...Object(info.devDependencies) };
  const scripts = Object.values(Object(info.scripts)).join("\n");
  const inScripts = (name: Framework) => new RegExp(`\\b${name}\\b`).test(scripts);
  const uses = (name: Framework) =>
    name in packages || (name === "jest" && "jest" in info) || configFiles.some((file) => file.startsWith(`${name}.config.`)) || inScripts(name);

  if (uses("vitest") && uses("jest")) return inScripts("jest") && !inScripts("vitest") ? "jest" : "vitest";
  return (["vitest", "jest"] as const).find(uses);
}

function isTestFile(path: string): boolean {
  return /\.(test|spec|e2e-spec)\.[cm]?tsx?$/.test(path) || /(^|\/)__tests__\//.test(path);
}

function isDeclaration(path: string): boolean {
  return /\.d\.[cm]?ts$/.test(path);
}

// Prefers the tests of a changed file, such as cart.test.ts for cart.ts, and then the ones closest to the changed code.
async function findExampleTest(
  base: Checkout,
  head: Checkout,
  testPackage: Package,
  framework: Framework,
  code: string[],
): Promise<SourceFile | undefined> {
  const folder = folderOf(testPackage);
  const paths = (await listFiles(base.dir, ["ls-files", "-z", "--", ...SOURCE_FILES])).filter(
    (path) => path.startsWith(folder) && isTestFile(path) && !isDeclaration(path) && existsSync(join(head.dir, posix.dirname(path))),
  );

  const changedNames = new Set(code.map(nameWithoutEnd));
  const rank = (path: string) => (changedNames.has(nameWithoutEnd(path)) ? 1000 : 0) + Math.max(...code.map((file) => sharedFolders(file, path)));
  const ranked = paths.map((path) => ({ path, rank: rank(path) })).sort((a, b) => b.rank - a.rank || a.path.length - b.path.length);

  // Tests for another tool, such as browser tests, would show the wrong style.
  const otherTool = framework === "vitest" ? /["'](@playwright\/test|cypress|node:test|@jest\/globals)["']/ : /["'](@playwright\/test|cypress|node:test|vitest)["']/;
  for (const { path } of ranked) {
    const file = await readSource(base.dir, path);
    if (/(?<![.\w])(test|it)\b/.test(file.text) && !otherTool.test(file.text)) return file;
  }
  return undefined;
}

// In the folder of the example test and with the same ending, because a project can limit where its tests are.
function newTestPath(exampleTest: SourceFile | undefined, otherwiseNextTo: string): string {
  // Everything after the first dot, such as ".unit.test.ts".
  const ending = exampleTest ? posix.basename(exampleTest.path).replace(/^[^.]*/, "") : ".test.ts";
  return posix.join(posix.dirname(exampleTest?.path ?? otherwiseNextTo), `${NEW_TEST_NAME}${ending}`);
}

// "src/cart.test.ts" and "src/cart.ts" both give "cart".
function nameWithoutEnd(path: string): string {
  return posix.basename(path).replace(/(\.(test|spec|e2e-spec))?\.[cm]?tsx?$/, "");
}

function sharedFolders(a: string, b: string): number {
  const [first, second] = [a, b].map((path) => path.split("/").slice(0, -1));
  const different = first.findIndex((part, i) => part !== second[i]);
  return different === -1 ? first.length : different;
}

// With a slash at the end, or empty for the top folder.
function folderOf(file: SourceFile): string {
  const folder = posix.dirname(file.path);
  return folder === "." ? "" : `${folder}/`;
}

function list(packages: Package[]): string {
  return ["", ...packages.map((p) => `  ${p.path}`)].join("\n");
}
