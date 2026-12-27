import { existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { git } from "../git.js";

const EVALS_DIR = fileURLToPath(new URL("../../evals/", import.meta.url));
const TEMPLATE_DIR = join(EVALS_DIR, "template");
const OTHER_TESTS_DIR = join(EVALS_DIR, "other-tests");
const TYPESCRIPT_DIR = join(EVALS_DIR, "typescript");
const PYTHON_DIR = join(EVALS_DIR, "python");
const CASES_DIR = join(EVALS_DIR, "cases");

const COMMIT = z.string().regex(/^[0-9a-f]{40}$/);

// The content of a case.json. Only the claim and the description are ever sent to the AI.
const CaseInfo = z.strictObject({
  claim: z.string(),
  // The rest of what the author wrote. Then the claim is only the title, and the AI must find the claims itself.
  description: z.string().optional(),
  // The claim is about something that base does not have, so the tests of this case cannot work there.
  newFeature: z.boolean().optional(),
  expected: z.enum(["proven", "works as claimed", "not proven", "couldn't test"]), // the right verdict
  why: z.string(), // why that is the right verdict
  trap: z.string().optional(), // what is wrong with trap.cs, or trap.ts, trap.tsx or trap.py
  sideEffect: z.string().optional(), // what the fix broke next to its claim, which side-effect.cs, .ts, .tsx or .py shows
  // For a bug fix from an open-source project, instead of a change to one of the shops. Its code is downloaded.
  source: z
    .strictObject({
      repository: z.string().regex(/^https:\/\/github\.com\/[\w-]+\/[\w.-]+$/),
      base: COMMIT,
      head: COMMIT,
      // The folder with the project's own tests. It stays as it was in base, because the tests that came with
      // the fix would show the AI what to write.
      tests: z.string(),
      language: z.enum(["cs", "ts", "py"]), // the ending of proof.cs, proof.ts or proof.py
    })
    .optional(),
  // What the shop has instead of its xUnit tests: a folder in evals/other-tests.
  tests: z.enum(["nunit", "mstest", "none"]).optional(),
  // For a case in TypeScript: the shop with these tests, a folder in evals/typescript.
  typescript: z.enum(["vitest", "jest", "angular", "react"]).optional(),
  // For a case in Python: the shop with these tests, a folder in evals/python.
  python: z.enum(["pytest", "unittest"]).optional(),
});

// A code change with a claim, for which the right verdict is known.
export interface EvalCase extends z.infer<typeof CaseInfo> {
  name: string; // the name of its folder
  dir: string;
  proofFile: string | undefined; // a correct test for the claim
  trapFile: string | undefined; // a weak test that looks like proof for a fake fix
  sideEffectFile: string | undefined; // a test for what the fix broke
}

// Reads all cases, or only those with the given names. `onlyReal`: only bug fixes from open-source projects.
export async function loadCases(names: string[], onlyReal = false): Promise<EvalCase[]> {
  const folders = (await readdir(CASES_DIR, { withFileTypes: true })).filter((f) => f.isDirectory()).map((f) => f.name);
  const unknown = names.find((name) => !folders.includes(name));
  if (unknown !== undefined) {
    throw new Error(`There is no case called "${unknown}". Choose from:\n${folders.map((f) => `  ${f}`).join("\n")}`);
  }
  const cases = await Promise.all((names.length > 0 ? names : folders).map(loadCase));
  const chosen = onlyReal ? cases.filter((evalCase) => evalCase.source) : cases;
  if (chosen.length === 0) throw new Error("None of these cases is from an open-source project.");
  return chosen;
}

async function loadCase(name: string): Promise<EvalCase> {
  const dir = join(CASES_DIR, name);
  let info: z.infer<typeof CaseInfo>;
  try {
    info = CaseInfo.parse(JSON.parse(await readFile(join(dir, "case.json"), "utf8")));
  } catch (error) {
    throw new Error(`Could not read case.json of ${name}: ${(error as Error).message}`);
  }

  const optionalFile = (file: string) => (existsSync(join(dir, file)) ? join(dir, file) : undefined);
  const ending = info.source ? info.source.language : info.typescript === "react" ? "tsx" : info.typescript ? "ts" : info.python ? "py" : "cs";
  const evalCase = {
    ...info,
    name,
    dir,
    proofFile: optionalFile(`proof.${ending}`),
    trapFile: optionalFile(`trap.${ending}`),
    sideEffectFile: optionalFile(`side-effect.${ending}`),
  };

  // A case without a correct test would otherwise be skipped without anyone noticing.
  if ((evalCase.proofFile === undefined) !== (info.expected === "couldn't test")) {
    throw new Error(`${name} needs a proof.${ending}, unless the expected verdict is "couldn't test".`);
  }
  if ((evalCase.trapFile === undefined) !== (info.trap === undefined)) {
    throw new Error(`${name} needs both a trap.${ending} and a "trap" text in case.json, or neither.`);
  }
  if ((evalCase.sideEffectFile === undefined) !== (info.sideEffect === undefined)) {
    throw new Error(`${name} needs both a side-effect.${ending} and a "sideEffect" text in case.json, or neither.`);
  }
  if (info.expected === "works as claimed" && !info.newFeature) throw new Error(`${name} needs "newFeature": true for the expected verdict "works as claimed".`);
  // Side effects are only looked for after a right claim.
  if (evalCase.sideEffectFile && !["proven", "works as claimed"].includes(info.expected)) throw new Error(`${name} can only have a side effect when its claim is right.`);
  return evalCase;
}

// Creates a Git repository in the new folder `dir`, with the old code in HEAD~1 and the new code in HEAD.
export async function createRepo(evalCase: EvalCase, dir: string): Promise<void> {
  await mkdir(dir);
  await git(dir, ["init", "--quiet"]);
  // Fixed settings, so that the user's own Git settings make no difference.
  const settings = {
    "user.name": "MergeTrust evals",
    "user.email": "evals@example.invalid",
    "commit.gpgSign": "false",
    "core.autocrlf": "false",
  };
  for (const [name, value] of Object.entries(settings)) await git(dir, ["config", name, value]);

  if (evalCase.source) return downloadCode(evalCase.source, dir);

  const [template, sourceDir] = foldersOf(evalCase, dir);
  await cp(template, dir, {
    recursive: true,
    filter: (path) => !["node_modules", "__pycache__"].includes(basename(path)), // when someone ran the tests there
  });
  if (evalCase.tests) {
    await rm(join(dir, "tests"), { recursive: true });
    await cp(join(OTHER_TESTS_DIR, evalCase.tests), dir, { recursive: true });
  }
  // A new feature in a new file changes nothing that was there.
  if (existsSync(join(evalCase.dir, "base"))) await cp(join(evalCase.dir, "base"), sourceDir, { recursive: true });
  await commit(dir, "Old code");

  await cp(join(evalCase.dir, "head"), sourceDir, { recursive: true });
  await commit(dir, "New code");
}

// Makes the same two commits from the code of a real project. The commits are new, so they say nothing about the fix.
async function downloadCode({ repository, base, head, tests }: NonNullable<EvalCase["source"]>, dir: string): Promise<void> {
  await git(dir, ["fetch", "--quiet", "--depth", "1", repository, base, head]);
  await git(dir, ["read-tree", "--reset", "-u", base]);
  await rm(join(dir, "global.json"), { force: true }); // so that any newer .NET SDK can build it
  await commit(dir, "Old code");
  await git(dir, ["read-tree", "--reset", "-u", head]);
  await git(dir, ["rm", "-r", "--quiet", "--force", "--", tests]);
  await git(dir, ["checkout", "--quiet", base, "--", tests]);
  await rm(join(dir, "global.json"), { force: true });
  await commit(dir, "New code");
}

// The shop to start from, and where its code is in the repository `dir`.
function foldersOf({ typescript, python }: EvalCase, dir: string): [template: string, source: string] {
  if (typescript) return [join(TYPESCRIPT_DIR, typescript), join(dir, "src")];
  if (python) return [join(PYTHON_DIR, python), python === "pytest" ? join(dir, "src", "shop") : join(dir, "shop")];
  return [TEMPLATE_DIR, join(dir, "src", "Shop")];
}

async function commit(dir: string, message: string): Promise<void> {
  await git(dir, ["add", "--all"]);
  await git(dir, ["commit", "--quiet", "--no-verify", "-m", message]);
}
