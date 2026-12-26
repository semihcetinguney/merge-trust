import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join, posix } from "node:path";
import { listFiles, optionPath, readDiff, readSource, samePath, sizeProblem, type ChangeContext, type SourceFile, type UiLibrary } from "./context.js";
import type { Checkout } from "./worktrees.js";

export type Framework = "vitest" | "jest";

// How the new test has to be written and run.
export interface TypeScriptSetup {
  framework: Framework;
  packageFile: SourceFile; // the package.json that has the test framework; tests run in its folder
  testPath: string; // where the new test is saved, relative to the repository
  importsJestGlobals: boolean; // true when the example test imports from @jest/globals
  sources: string[]; // files that the project's own tsconfig is expected to cover, best one first
  library: UiLibrary | undefined; // what the changed code is written with
  environment: string | undefined; // the comment that gives the example test a DOM
}

export type TypeScriptContext = { context: Omit<ChangeContext, "testProject">; setup: TypeScriptSetup } | { reason: string };

interface Package extends SourceFile {
  framework: Framework | undefined;
}

const SOURCE_FILES = ["*.ts", "*.tsx", "*.mts", "*.cts"];

// Only these files are ever sent. Settings files, which may hold secrets, stay out.
// The templates of changed Angular components are added to these.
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

  const changedSources = await changedFiles(SOURCE_FILES);
  const templates = await findTemplates(base, head, changedSources, await changedFiles(["*.html"]));
  const changed = [...changedSources, ...templates.changed];
  if (changed.length === 0 && !chosen) {
    return csharpProjects.length > 0 ? undefined : { reason: "the change touches no C# or TypeScript code." };
  }

  const result = await collect(base, head, packages, changed, templates, chosen);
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
  templates: Templates,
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
    return { reason: "no package.json for the changed code uses Vitest or Jest. Other ways to test TypeScript, such as Karma for Angular, are not supported yet." };
  }
  if (testPackages.size > 1) {
    return { reason: `the changed code belongs to more than one package with tests. Choose one with --test-project.${list([...testPackages])}` };
  }

  const [testPackage] = testPackages;
  const framework = testPackage.framework!;
  const exampleTest = await findExampleTest(base, head, testPackage, framework, code);
  const inBoth = (path: string) => existsSync(join(base.dir, path)) && existsSync(join(head.dir, path));
  const sources = [...code.filter((path) => !isTemplate(path)), ...templates.components].filter(inBoth);
  const library = await libraryOf(base, head, code);

  const baseFiles: SourceFile[] = [];
  for (const path of changed) {
    // A file that is new in head has no base version. The diff shows it completely.
    // Test files can be very large, and the diff already shows what changed in them.
    if (!isTestFile(path) && existsSync(join(base.dir, path))) baseFiles.push(await readSource(base.dir, path));
  }
  // A component cannot be tested without knowing its other half.
  for (const path of templates.unchanged) baseFiles.push(await readSource(base.dir, path));

  const sentFiles = [...SENT_FILES, ...templates.changed.map((path) => `:(literal)${path}`)];
  const context = { diff: await readDiff(base, head, sentFiles), baseFiles, exampleTest };
  const problem = sizeProblem(context.diff, [...baseFiles, testPackage, ...(exampleTest ? [exampleTest] : [])]);
  if (problem) return { reason: problem };

  return {
    context,
    setup: {
      framework,
      packageFile: { path: testPackage.path, text: testPackage.text },
      testPath: newTestPath(exampleTest, sources[0] ?? testPackage.path, library, code.some((path) => path.endsWith(".tsx"))),
      importsJestGlobals: exampleTest !== undefined && /["']@jest\/globals["']/.test(exampleTest.text),
      sources: [...(exampleTest ? [exampleTest.path] : []), ...sources],
      library,
      environment: exampleTest && environmentOf(exampleTest.text),
    },
  };
}

interface Templates {
  changed: string[]; // changed .html files that belong to a component
  components: string[]; // the components of those
  unchanged: string[]; // the other half of a changed component or template, when only one of the two changed
}

// Angular can keep the template of a component in its own .html file. Other .html files are never sent.
async function findTemplates(base: Checkout, head: Checkout, changedSources: string[], changedHtml: string[]): Promise<Templates> {
  // The templates that a component uses in base or head.
  const templatesOf = async (component: string): Promise<string[]> => {
    const found: string[] = [];
    for (const { dir } of [base, head]) {
      if (!existsSync(join(dir, component))) continue;
      const { text } = await readSource(dir, component);
      for (const [, , url] of text.matchAll(/\btemplateUrl\s*:\s*(["'`])(.+?)\1/g)) found.push(posix.join(posix.dirname(component), url));
    }
    return found.filter((path) => path.endsWith(".html") && !/^\.\.\/|\\/.test(path)); // never a file outside the repository
  };

  const changed = new Set<string>();
  const components = new Set<string>();
  const unchanged = new Set<string>();
  const inBoth = (path: string) => existsSync(join(base.dir, path)) && existsSync(join(head.dir, path));

  for (const component of changedSources.filter((path) => path.endsWith(".ts") && !isTestFile(path))) {
    for (const template of await templatesOf(component)) {
      if (changedHtml.includes(template)) {
        changed.add(template);
        components.add(component);
      } else if (inBoth(template)) {
        unchanged.add(template);
      }
    }
  }
  // A component that did not change itself is nearly always in the same folder as its template.
  for (const folder of new Set(changedHtml.filter((path) => !changed.has(path)).map((path) => posix.dirname(path)))) {
    if (!inBoth(folder)) continue;
    const names = (await readdir(join(base.dir, folder))).filter((name) => name.endsWith(".ts") && !isTestFile(name) && !isDeclaration(name));
    for (const component of names.map((name) => posix.join(folder, name)).filter((path) => !changedSources.includes(path) && inBoth(path))) {
      for (const template of (await templatesOf(component)).filter((path) => changedHtml.includes(path))) {
        changed.add(template);
        components.add(component);
        unchanged.add(component);
      }
    }
  }
  return { changed: [...changed], components: [...components], unchanged: [...unchanged] };
}

// Looks at the changed code and not at the packages, because plain functions in the same project need nothing special.
async function libraryOf(base: Checkout, head: Checkout, code: string[]): Promise<UiLibrary | undefined> {
  if (code.some(isTemplate)) return "angular";
  const imports: string[] = [];
  for (const path of code) {
    const { dir } = [head, base].find((checkout) => existsSync(join(checkout.dir, path)))!;
    imports.push(...[...(await readSource(dir, path)).text.matchAll(/\bfrom\s*["']([^"']+)["']/g)].map(([, name]) => name));
  }
  if (imports.some((name) => name.startsWith("@angular/"))) return "angular";
  // With the current JSX, a component does not have to import React itself.
  const otherJsx = imports.some((name) => /^(preact|solid-js|vue|@builder\.io\/qwik)(\/|$)/.test(name));
  return imports.some((name) => /^react(-dom)?(\/|$)/.test(name)) || (!otherJsx && code.some((path) => path.endsWith(".tsx"))) ? "react" : undefined;
}

// A project can turn on the DOM for one test file, with a comment at its top.
function environmentOf(test: string): string | undefined {
  const [name] = test.match(/@(?:vitest|jest)-environment\s+[\w@./-]+/) ?? [];
  return name && `/** @${name.slice(1)} */`;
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

function isTemplate(path: string): boolean {
  return path.endsWith(".html");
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
  const hasJsx = code.some((path) => path.endsWith(".tsx"));
  const rank = (path: string) =>
    (changedNames.has(nameWithoutEnd(path)) ? 1000 : 0) +
    (hasJsx && path.endsWith(".tsx") ? 500 : 0) + // shows how the project renders components
    Math.max(...code.map((file) => sharedFolders(file, path)));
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
function newTestPath(exampleTest: SourceFile | undefined, otherwiseNextTo: string, library: UiLibrary | undefined, hasJsx: boolean): string {
  // Everything after the first dot, such as ".unit.test.ts".
  const ending = exampleTest ? posix.basename(exampleTest.path).replace(/^[^.]*/, "") : library === "angular" ? ".spec.ts" : ".test.ts";
  // Only a .tsx file can hold JSX.
  const name = `${NEW_TEST_NAME}${hasJsx ? ending.replace(/\.ts$/, ".tsx") : ending}`;
  return posix.join(posix.dirname(exampleTest?.path ?? otherwiseNextTo), name);
}

// "src/cart.test.ts", "src/cart.ts" and "src/cart.html" all give "cart".
function nameWithoutEnd(path: string): string {
  return posix.basename(path).replace(/(\.(test|spec|e2e-spec))?\.([cm]?tsx?|html)$/, "");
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
