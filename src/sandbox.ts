import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { Language } from "./context.js";
import { LONG_PATHS } from "./git.js";
import { runProgram, tail } from "./process.js";
import type { Workspace } from "./workspace.js";
import type { Checkout } from "./worktrees.js";

// Builds and tests the code in Docker containers, one for each version, so that it cannot reach this computer.
// The code is copied into the container. A shared folder would let it leave links or Git settings behind,
// which programs on this computer would then follow.

const ROOT = "/mergetrust";
const HOME = `${ROOT}/home`;

// Not root. The images do not all have the same users, but a number always works.
const USER = "1000:1000";

const LIMITS = [
  ...["--cap-drop", "ALL"],
  ...["--security-opt", "no-new-privileges"],
  ...["--pids-limit", "4096"], // processes and threads
  ...["--memory", "8g"],
  ...["--memory-swap", "8g"], // the same number means: no swap
];

// A container stops by itself after this time, in case MergeTrust was killed and could not remove it.
const MAX_SECONDS = 24 * 60 * 60;

const COMMAND_TIMEOUT_MS = 2 * 60_000; // for our own small Docker commands
const DOWNLOAD_TIMEOUT_MS = 60 * 60_000;

// Used when the repository has no global.json. A newer SDK can also build code for older versions of .NET.
const DEFAULT_SDK = "11.0";

// Used when a Python project does not say what it needs, best one first. Not the newest version,
// because many packages take months to support a new one.
const PYTHON_VERSIONS = ["3.14", "3.13", "3.12", "3.11", "3.10", "3.9", "3.8"];

// Checked early, so that a missing Docker is not noticed only after a download.
export async function requireDocker(): Promise<void> {
  const advice = "Or use --no-sandbox to run the code directly on your computer, but only if you trust it.";
  let result;
  try {
    result = await runProgram("docker", ["version", "--format", "{{.Server.Os}}"], { timeoutMs: COMMAND_TIMEOUT_MS });
  } catch {
    throw new Error(`The sandbox needs Docker, which is not installed: https://docs.docker.com/get-started/get-docker. ${advice}`);
  }
  if (result.exitCode !== 0) throw new Error(`The sandbox needs Docker, which is not running. Start Docker and try again. ${advice}\n${tail(result.output)}`);
  if (result.output.trim() !== "linux") throw new Error(`The sandbox needs Docker with Linux containers. Switch Docker to those and try again. ${advice}`);
}

interface SandboxProject {
  language: Language;
  folder: string; // of a Python project, relative to the repository
}

// Starts a container for base and one for head, copies the code into them and runs `work`.
// Always removes both afterwards: on success, on an error, and on Ctrl+C.
export async function withSandboxes<T>(
  repo: string,
  base: Checkout,
  head: Checkout,
  project: SandboxProject,
  work: (base: Workspace, head: Workspace) => Promise<T>,
): Promise<T> {
  const id = `mergetrust-${randomBytes(6).toString("hex")}`;
  const names = [base, head].map((checkout) => `${id}-${checkout.name}`);

  // Each container has a network of its own, with the same name. Synchronous on purpose, so it can also run while the program exits.
  const cleanup = () => {
    spawnSync("docker", ["rm", "--force", ...names], { stdio: "ignore" });
    spawnSync("docker", ["network", "rm", ...names], { stdio: "ignore" });
  };
  // The Ctrl+C handler of withWorktrees ends the program, and then this still runs.
  process.once("exit", cleanup);
  try {
    const sandboxes: Workspace[] = [];
    for (const [i, checkout] of [base, head].entries()) {
      const image = await findImage(checkout, project);
      console.log(`Starting a sandbox for ${checkout.name} with ${image}...`);
      sandboxes.push(await startSandbox(repo, checkout, names[i], image));
    }
    return await work(sandboxes[0], sandboxes[1]);
  } finally {
    process.off("exit", cleanup);
    cleanup();
  }
}

async function startSandbox(repo: string, checkout: Checkout, name: string, image: string): Promise<Workspace> {
  // Its own network, so that it cannot reach other containers.
  await docker(["network", "create", name]);
  await docker(["create", "--rm", "--init", "--name", name, "--hostname", "mergetrust", "--network", name, ...LIMITS, image, "sleep", String(MAX_SECONDS)]);
  await docker(["start", name]);
  await docker(["exec", "--user", "0", name, "mkdir", "--mode", "777", ROOT]);

  const sandbox = sandboxIn(name, checkout.name);
  await docker(["exec", "--user", USER, name, "mkdir", HOME]);
  await copyCode(repo, checkout.sha, name, sandbox.dir);
  return sandbox;
}

function sandboxIn(container: string, name: string): Workspace {
  const exec = (args: string[], input?: string | Buffer) =>
    docker(["exec", ...(input === undefined ? [] : ["--interactive"]), "--user", USER, container, ...args], input);
  return {
    name,
    dir: `${ROOT}/repo`,
    path: posix,
    node: "node",
    env: {}, // nothing of this computer
    run: async (command, args, { cwd, env = {} }, timeoutMs) => {
      const variables = Object.entries({ HOME, ...env }).flatMap(([key, value]) => (value === undefined ? [] : ["--env", `${key}=${value}`]));
      const result = await runProgram("docker", ["exec", "--user", USER, "--workdir", cwd, ...variables, container, command, ...args], { timeoutMs });
      // Stopping "docker exec" does not stop the program in the container. A restart stops everything, and keeps the files.
      if (result.timedOut) await docker(["restart", "-t", "0", container]);
      // The output ends up in the terminal of the user, where these characters could do more than show text.
      return { ...result, output: stripVTControlCharacters(result.output) };
    },
    // Paths are given as separate arguments, so that the shell never reads them as commands.
    exists: async (file) => (await exec(["sh", "-c", 'if [ -e "$1" ]; then echo yes; fi', "sh", file])).trim() === "yes",
    readFile: (file) => exec(["cat", "--", file]),
    writeFile: async (file, content, { isNew } = { isNew: false }) => {
      // "set -C" makes the shell refuse to write to a file that already exists.
      await exec(["sh", "-c", `mkdir -p "$1" && ${isNew ? "set -C && " : ""}cat > "$2"`, "sh", posix.dirname(file), file], content);
    },
    listFolder: async (dir) => (await exec(["ls", "-A1", "--", dir])).split("\n").filter((file) => file !== ""),
    remove: async (fileOrFolder) => void (await exec(["rm", "-rf", "--", fileOrFolder])),
    goOffline: async () => {
      await docker(["network", "disconnect", container, container]);
      await docker(["network", "rm", container]);
    },
  };
}

// Runs one Docker command that must work, and returns its output.
async function docker(args: string[], input?: string | Buffer): Promise<string> {
  const { exitCode, timedOut, output } = await runProgram("docker", args, { timeoutMs: COMMAND_TIMEOUT_MS, input });
  if (timedOut) throw new Error(`"docker ${args[0]}" for the sandbox took too long.`);
  if (exitCode !== 0) throw new Error(`"docker ${args[0]}" for the sandbox failed.\n${tail(stripVTControlCharacters(output))}`);
  return output;
}

// Sends one commit from Git to Git, without the history before it. This way the files are exactly those of the
// commit, with the links and line endings that belong on Linux. Build tools that ask Git for the commit work too.
async function copyCode(repo: string, sha: string, container: string, dir: string): Promise<void> {
  const script = `set -e
git init --quiet --object-format=${sha.length === 64 ? "sha256" : "sha1"} "$1"
cd "$1"
git index-pack --stdin > /dev/null
echo "$2" > .git/shallow
git checkout --quiet --detach "$2"`;
  const pack = spawn("git", [...LONG_PATHS, "-C", repo, "pack-objects", "--revs", "--stdout", "--quiet"], { stdio: ["pipe", "pipe", "pipe"] });
  const unpack = spawn("docker", ["exec", "--interactive", "--user", USER, "--env", `HOME=${HOME}`, container, "sh", "-c", script, "sh", dir, sha], {
    stdio: ["pipe", "ignore", "pipe"],
  });
  pack.stdout.pipe(unpack.stdin);
  unpack.stdin.on("error", () => {}); // it stopped early, which its exit code shows
  pack.stdin.end(`--shallow ${sha}\n${sha}\n`);

  const problems = await Promise.all(
    [pack, unpack].map(
      (child) =>
        new Promise<string>((resolve, reject) => {
          let errors = "";
          child.stderr.on("data", (chunk) => (errors += chunk));
          child.on("error", reject);
          child.on("close", (exitCode) => resolve(exitCode === 0 ? "" : errors || `exit code ${exitCode}`));
        }),
    ),
  );
  if (problems.some((problem) => problem !== "")) throw new Error(`Could not copy the code into the sandbox.\n${tail(problems.join("\n"))}`);
}

// Finds the Docker image for the code, and downloads it when it is not there yet.
async function findImage(checkout: Checkout, { language, folder }: SandboxProject): Promise<string> {
  if (language === "TypeScript") {
    const image = `node:${process.versions.node.split(".")[0]}`; // the version that also runs MergeTrust
    if (!(await hasImage(image))) throw new Error(`Docker has no image ${image}.`);
    return image;
  }
  if (language === "Python") {
    const image = `python:${await pythonVersion(checkout.dir, folder)}`;
    if (!(await hasImage(image))) throw new Error(`Docker has no image ${image}, which ${checkout.name} asks for.`);
    return image;
  }
  const versions = await sdkVersions(checkout.dir);
  for (const image of versions.map((version) => `mcr.microsoft.com/dotnet/sdk:${version}`)) {
    if (await hasImage(image)) return image;
  }
  throw new Error(`Microsoft has no Docker image for .NET SDK ${versions[0]}, which global.json of ${checkout.name} asks for.`);
}

// Returns false when the image does not exist.
async function hasImage(image: string): Promise<boolean> {
  const local = await runProgram("docker", ["image", "inspect", image], { timeoutMs: COMMAND_TIMEOUT_MS });
  if (local.exitCode === 0) return true;
  console.log(`Downloading ${image}. This is only needed once...`);
  const { exitCode, output } = await runProgram("docker", ["pull", "--quiet", image], { timeoutMs: DOWNLOAD_TIMEOUT_MS });
  if (exitCode === 0) return true;
  if (/not found|manifest unknown/i.test(output)) return false;
  throw new Error(`Could not download ${image}.\n${tail(output)}`);
}

// The version of Python that the project asks for, such as 3.12.
async function pythonVersion(dir: string, folder: string): Promise<string> {
  const read = (...path: string[]) => readFile(join(dir, ...path), "utf8").catch(() => "");
  for (const text of [await read(folder, ".python-version"), await read(".python-version")]) {
    const [, version] = text.match(/^\s*(3\.\d+)/) ?? [];
    if (version) return version;
  }
  for (const file of ["pyproject.toml", "setup.cfg", "setup.py"]) {
    const [, limits] = (await read(folder, file)).match(/^\s*(?:requires-python|python_requires|python)\s*=\s*["']?([^"'\r\n]*)/m) ?? [];
    if (limits) return PYTHON_VERSIONS.find((version) => allowsPython(limits, version)) ?? PYTHON_VERSIONS[0];
  }
  return PYTHON_VERSIONS[0];
}

// Whether limits such as ">=3.9,<3.13" or Poetry's "^3.9" allow a version. A part that is not understood allows all.
function allowsPython(limits: string, version: string): boolean {
  const minor = Number(version.split(".")[1]);
  return limits.split(",").every((limit) => {
    const [, sign, major, limitText, patch] = limit.trim().match(/^(>=|<=|>|<|==|!=|~=|\^|~)?\s*(\d+)(?:\.(\d+))?(?:\.(\d+))?/) ?? [];
    if (major !== "3") return major !== "4" || sign !== ">="; // such as <4
    if (limitText === undefined) return true;
    const limitMinor = Number(limitText);
    switch (sign) {
      case ">=":
      case "^":
      case ">":
        return minor >= limitMinor;
      case "<":
        return minor < limitMinor || (minor === limitMinor && Number(patch ?? 0) > 0);
      case "<=":
        return minor <= limitMinor;
      case "!=":
        return minor !== limitMinor || patch !== undefined;
      case "~=":
        return patch === undefined ? minor >= limitMinor : minor === limitMinor;
      default:
        return minor === limitMinor;
    }
  });
}

// The versions of the .NET SDK to try, the best one first.
async function sdkVersions(dir: string): Promise<string[]> {
  let text: string;
  try {
    text = await readFile(join(dir, "global.json"), "utf8");
  } catch {
    return [DEFAULT_SDK];
  }
  const [, version, release] = text.match(/"sdk"\s*:\s*\{[^}]*?"version"\s*:\s*"((\d+\.\d+)\.\d+[\w.-]*)"/) ?? [];
  // With this setting the project itself asks for the newest version there is.
  if (!version || /"rollForward"\s*:\s*"latestMajor"/i.test(text)) return [DEFAULT_SDK];
  return [version, release];
}
