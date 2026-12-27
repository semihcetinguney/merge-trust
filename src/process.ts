import { spawn, spawnSync } from "node:child_process";
import { PROVIDERS } from "./providers.js";
import { GITHUB_TOKEN_NAME } from "./pull-request.js";
import type { SingleTestRun } from "./results.js";
import type { Workspace } from "./workspace.js";

export interface ProcessOptions {
  name: string; // what to call it when it takes too long, such as "dotnet build"
  cwd: string;
  env?: NodeJS.ProcessEnv; // on top of the variables that every program gets there
  isCmdFile?: boolean; // on Windows it only starts in a shell, so only for arguments that are safe there
  hint?: string; // what to check when the program does not start
}

export interface ProcessResult {
  exitCode: number | null;
  output: string;
}

export type ProgramResult = ProcessResult & { timedOut: boolean };

export class TimeLimitError extends Error {}

// How many lines of the output to show when something goes wrong.
const TAIL_LINES = 30;

// Of a longer output only the end is kept, because the code under test can print without end.
const MAX_OUTPUT_LENGTH = 64 * 1024 * 1024;

// The programs that are running now.
const running = new Set<number>();

// Added to the variables of a program, this takes away every key that MergeTrust uses.
export const NO_KEYS = Object.fromEntries([...Object.values(PROVIDERS).map((provider) => provider.apiKeyName), GITHUB_TOKEN_NAME].map((name) => [name, undefined]));

// Starts the clock and returns a function that runs programs in the workspace.
// Each program gets whatever is left of the time limit.
export function startTimeLimit(workspace: Workspace, timeoutSeconds: number) {
  const started = Date.now();
  const elapsed = () => (Date.now() - started) / 1000;

  const run = async (command: string, args: string[], options: ProcessOptions): Promise<ProcessResult> => {
    const remainingMs = Math.max(1, (timeoutSeconds - elapsed()) * 1000);
    const result = await workspace.run(command, args, options, remainingMs);
    if (result.timedOut) {
      throw new TimeLimitError(`This took longer than ${timeoutSeconds} seconds. Stopped during ${options.name}.\n${tail(result.output)}`);
    }
    return result;
  };
  return { run, elapsed };
}

// A timeout is a normal result of a test, because the new test itself may never finish.
export async function timeoutAsResult(work: Promise<SingleTestRun>): Promise<SingleTestRun> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof TimeLimitError) return { result: "timed out", details: error.message };
    throw error;
  }
}

// Stops everything that is running. Needed when MergeTrust itself is stopped: on Linux and macOS
// each program has its own process group, so Ctrl+C and a cancelled pipeline do not reach it.
export function stopPrograms(): void {
  for (const pid of running) killTree(pid);
}

export function tail(output: string): string {
  return output.trimEnd().split(/\r?\n/).slice(-TAIL_LINES).join("\n");
}

interface ProgramOptions {
  timeoutMs: number;
  cwd?: string;
  env?: NodeJS.ProcessEnv; // default: the environment of MergeTrust itself
  shell?: boolean;
  hint?: string;
  input?: string | Buffer; // what the program reads
}

// Runs a program on this computer.
export function runProgram(
  command: string,
  args: string[],
  { timeoutMs, cwd, env = process.env, shell = false, hint = "", input }: ProgramOptions,
): Promise<ProgramResult> {
  return new Promise((resolve, reject) => {
    // With a shell, Node wants the whole command as one text.
    const child = spawn(shell ? [command, ...args].join(" ") : command, shell ? [] : args, {
      cwd,
      // The code under test runs with these variables, so it must not get any API key or token. This is no real
      // protection: without the sandbox, that code can still read them from MergeTrust itself, such as in /proc on Linux.
      env: { ...env, ...NO_KEYS },
      shell,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      // On Linux and macOS, a separate process group lets us stop the program and everything it started.
      detached: process.platform !== "win32",
    });

    const { pid } = child; // undefined when the program could not start
    if (pid !== undefined) running.add(pid);

    let output = "";
    const add = (chunk: string) => {
      output += chunk;
      if (output.length > 2 * MAX_OUTPUT_LENGTH) output = output.slice(-MAX_OUTPUT_LENGTH);
    };
    child.stdout!.setEncoding("utf8").on("data", add);
    child.stderr!.setEncoding("utf8").on("data", add);
    child.stdin?.on("error", () => {}); // it stopped before it read everything, which its exit code shows
    child.stdin?.end(input);

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(pid);
    }, timeoutMs);

    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new Error(`Could not start ${command}: ${error.message}.${hint ? ` ${hint}` : ""}`));
    });
    child.on("close", (exitCode) => {
      if (pid !== undefined) running.delete(pid);
      clearTimeout(timer);
      resolve({ timedOut, exitCode, output });
    });
  });
}

// Stops a process and every process it started.
function killTree(pid: number | undefined): void {
  if (pid === undefined) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    try {
      process.kill(-pid, "SIGKILL"); // a negative pid means the whole process group
    } catch {
      // Already gone.
    }
  }
}
