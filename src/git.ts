import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

// Node stops a command after 1 MB of output by default, which a large diff can exceed.
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

// Lets git on Windows create files with a path of more than 260 characters.
// This counts for one command only and does not change the user's git settings.
export const LONG_PATHS = ["-c", "core.longpaths=true"];

// Runs one git command inside `repo` and returns its output without the trailing newline.
// execFile passes the arguments straight to git, with no shell in between,
// so refs such as HEAD~1 or main^{commit} reach git unchanged.
// `env` holds extra environment variables, for what must not be visible in the arguments.
export async function git(repo: string, args: string[], env: Record<string, string> = {}): Promise<string> {
  try {
    const { stdout } = await execFileAsync("git", [...LONG_PATHS, "-C", repo, ...args], { maxBuffer: MAX_OUTPUT_BYTES, env: { ...process.env, ...env } });
    return stdout.trim();
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr?.trim();
    throw new Error(`git ${args.join(" ")} failed${stderr ? `: ${stderr}` : ""}`);
  }
}
