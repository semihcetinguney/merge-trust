import { existsSync, realpathSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { runProgram, type ProcessOptions, type ProgramResult } from "./process.js";
import type { Checkout } from "./worktrees.js";

// The place where one version of the code is built and tested: this computer, or a container of the sandbox.
// Once the code has run, its files may only be read, written and removed through this.
export interface Workspace {
  name: string; // "base" or "head"
  dir: string; // the folder with the code. Like in a checkout, it has a parent folder of its own.
  path: typeof path.posix; // works with the paths there: a container has Linux paths, also on Windows
  node: string; // the program that runs JavaScript
  env: NodeJS.ProcessEnv; // the variables that every program gets
  run(command: string, args: string[], options: ProcessOptions, timeoutMs: number): Promise<ProgramResult>;
  exists(file: string): Promise<boolean>;
  readFile(file: string): Promise<string>;
  // Also creates the folder. `isNew`: fail when the file already exists.
  writeFile(file: string, content: string | Buffer, options?: { isNew: boolean }): Promise<void>;
  listFolder(dir: string): Promise<string[]>;
  remove(fileOrFolder: string): Promise<void>; // also when it does not exist
  goOffline?(): Promise<void>; // only in a container: from now on, nothing in it can use the network
}

// Runs everything directly on this computer, in the temporary folder of the checkout.
export function localWorkspace({ name, dir }: Checkout): Workspace {
  return {
    name,
    // Windows can give a short path, such as C:\Users\SOMEON~1. Jest then prints long relative paths with the
    // user's name in them, which hidePersonalDetails does not recognise.
    dir: realpathSync.native(dir),
    path,
    node: process.execPath,
    env: process.env,
    run: (command, args, { cwd, env, isCmdFile, hint }, timeoutMs) =>
      runProgram(command, args, { cwd, env: { ...process.env, ...env }, shell: isCmdFile && process.platform === "win32", hint, timeoutMs }),
    exists: async (file) => existsSync(file),
    readFile: (file) => readFile(file, "utf8"),
    writeFile: async (file, content, { isNew } = { isNew: false }) => {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, content, { flag: isNew ? "wx" : "w" });
    },
    listFolder: (folder) => readdir(folder),
    remove: (fileOrFolder) => rm(fileOrFolder, { recursive: true, force: true }),
  };
}
