import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { git } from "../src/git.ts";

export interface TestRepo {
  dir: string;
  write(file: string, text: string): Promise<void>;
  commit(file: string, text: string): Promise<string>; // returns the hash
}

// An empty repository on the branch main, which is removed after the test.
export async function createTestRepo(t: TestContext): Promise<TestRepo> {
  const dir = await mkdtemp(join(tmpdir(), "mergetrust-unit-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  await git(dir, ["init", "--quiet", "--initial-branch=main"]);
  // Fixed settings, so that the user's own Git settings make no difference.
  for (const [name, value] of Object.entries({ "user.name": "test", "user.email": "test@example.invalid", "commit.gpgSign": "false", "core.autocrlf": "false" })) {
    await git(dir, ["config", name, value]);
  }
  const write = (file: string, text: string) => writeFile(join(dir, file), text);
  return {
    dir,
    write,
    commit: async (file, text) => {
      await write(file, text);
      await git(dir, ["add", "--all"]);
      await git(dir, ["commit", "--quiet", "--no-verify", "-m", `Change ${file}`]);
      return git(dir, ["rev-parse", "HEAD"]);
    },
  };
}
