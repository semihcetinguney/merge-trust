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
const CASES_DIR = join(EVALS_DIR, "cases");

// The content of a case.json. Only the claim is ever sent to the AI.
const CaseInfo = z.strictObject({
  claim: z.string(),
  expected: z.enum(["proven", "not proven", "couldn't test"]), // the right verdict
  why: z.string(), // why that is the right verdict
  trap: z.string().optional(), // what is wrong with trap.cs, trap.ts or trap.tsx
  // What the shop has instead of its xUnit tests: a folder in evals/other-tests.
  tests: z.enum(["nunit", "mstest", "none"]).optional(),
  // For a case in TypeScript: the shop with these tests, a folder in evals/typescript.
  typescript: z.enum(["vitest", "jest", "angular", "react"]).optional(),
});

// A code change with a claim, for which the right verdict is known.
export interface EvalCase extends z.infer<typeof CaseInfo> {
  name: string; // the name of its folder
  dir: string;
  proofFile: string | undefined; // a correct test for the claim
  trapFile: string | undefined; // a weak test that looks like proof for a fake fix
}

// Reads all cases, or only those with the given names.
export async function loadCases(names: string[]): Promise<EvalCase[]> {
  const folders = (await readdir(CASES_DIR, { withFileTypes: true })).filter((f) => f.isDirectory()).map((f) => f.name);
  const unknown = names.find((name) => !folders.includes(name));
  if (unknown !== undefined) {
    throw new Error(`There is no case called "${unknown}". Choose from:\n${folders.map((f) => `  ${f}`).join("\n")}`);
  }
  return Promise.all((names.length > 0 ? names : folders).map(loadCase));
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
  const ending = info.typescript === "react" ? "tsx" : info.typescript ? "ts" : "cs";
  const evalCase = { ...info, name, dir, proofFile: optionalFile(`proof.${ending}`), trapFile: optionalFile(`trap.${ending}`) };

  // A case without a correct test would otherwise be skipped without anyone noticing.
  if ((evalCase.proofFile === undefined) !== (info.expected === "couldn't test")) {
    throw new Error(`${name} needs a proof.${ending}, unless the expected verdict is "couldn't test".`);
  }
  if ((evalCase.trapFile === undefined) !== (info.trap === undefined)) {
    throw new Error(`${name} needs both a trap.${ending} and a "trap" text in case.json, or neither.`);
  }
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

  const sourceDir = evalCase.typescript ? join(dir, "src") : join(dir, "src", "Shop");
  await cp(evalCase.typescript ? join(TYPESCRIPT_DIR, evalCase.typescript) : TEMPLATE_DIR, dir, {
    recursive: true,
    filter: (path) => basename(path) !== "node_modules", // when someone installed the packages there
  });
  if (evalCase.tests) {
    await rm(join(dir, "tests"), { recursive: true });
    await cp(join(OTHER_TESTS_DIR, evalCase.tests), dir, { recursive: true });
  }
  await cp(join(evalCase.dir, "base"), sourceDir, { recursive: true });
  await commit(dir, "Old code");

  await cp(join(evalCase.dir, "head"), sourceDir, { recursive: true });
  await commit(dir, "New code");
}

async function commit(dir: string, message: string): Promise<void> {
  await git(dir, ["add", "--all"]);
  await git(dir, ["commit", "--quiet", "--no-verify", "-m", message]);
}
