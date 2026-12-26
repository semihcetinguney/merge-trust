import { readdirSync, rmSync, unlinkSync } from "node:fs";
import { join } from "node:path";

// Windows refuses to remove a folder while a program that was just stopped still uses it,
// and the retry option of rmSync does not cover that error. So wait and try again, for up to 2 seconds.
// Synchronous on purpose, so it can also run while the program exits.
export function removeFolder(dir: string): void {
  for (let triesLeft = 10; ; triesLeft--) {
    try {
      return rmSync(dir, { recursive: true, force: true });
    } catch (error) {
      if (triesLeft === 0) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    }
  }
}

// Removes the links between folders that package managers such as pnpm make. Only the links, never what they point to.
// Windows cannot remove a link once the folder it points to is gone, so this must come before anything else is removed.
export function removeLinks(dir: string): void {
  if (process.platform !== "win32") return;
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink()) unlinkSync(path);
      else if (entry.isDirectory()) removeLinks(path);
    }
  } catch {
    // Removing the folder itself shows whether it matters.
  }
}
