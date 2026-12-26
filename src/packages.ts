import { startTimeLimit, tail } from "./process.js";
import type { BuildResult } from "./results.js";
import type { Workspace } from "./workspace.js";

interface Installer {
  name: string; // as shown to the user
  args: string[]; // for npm, which can also download and run the other package managers
  env?: Record<string, string>;
}

// Installs the packages of one version, with the package manager that its lockfile belongs to.
// Install scripts are turned off. The checkout shares its Git settings with the user's own repository,
// and tools such as husky would change those. It also runs less code from strangers.
// A failed installation is a normal result. Only a timeout counts as an error.
export async function installPackages(workspace: Workspace, packageFile: string, timeoutSeconds: number): Promise<BuildResult> {
  const { run, elapsed } = startTimeLimit(workspace, timeoutSeconds);
  const dir = await findInstallFolder(workspace, workspace.path.dirname(workspace.path.join(workspace.dir, packageFile)));
  const installer = await chooseInstaller(workspace, dir);
  if (!installer) return { built: false, seconds: elapsed(), output: "Bun is not supported yet." };

  // On Windows npm is a .cmd file, which only starts in a shell. None of the arguments holds a path or a name from outside.
  const { exitCode, output } = await run("npm", installer.args, {
    name: installer.name,
    cwd: dir,
    env: { CI: "true", NO_COLOR: "1", ...installer.env },
    isCmdFile: true,
    hint: "Is npm installed?",
  });
  const built = exitCode === 0;
  return { built, seconds: elapsed(), output: built ? "" : `${installer.name} failed.\n${tail(output)}` };
}

// The folder of an installed package, seen from `from`. Looks in the folders above too, but not outside the code.
export async function findPackage(workspace: Workspace, from: string, name: string): Promise<string | undefined> {
  const { join } = workspace.path;
  for (const folder of foldersUpTo(workspace, from).map((parent) => join(parent, "node_modules", name))) {
    if (await workspace.exists(join(folder, "package.json"))) return folder;
  }
  return undefined;
}

// `from` and the folders above it, up to and including the folder with the code.
export function foldersUpTo({ dir, path: { dirname, relative } }: Workspace, from: string): string[] {
  const folders = [from];
  while (relative(dir, folders.at(-1)!) !== "" && dirname(folders.at(-1)!) !== folders.at(-1)) folders.push(dirname(folders.at(-1)!));
  return folders;
}

const LOCKFILES = ["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"];

// In a monorepo the lockfile is in the top folder. Without any lockfile, that is where the workspaces are listed.
async function findInstallFolder(workspace: Workspace, packageDir: string): Promise<string> {
  const folders = foldersUpTo(workspace, packageDir);
  for (const folder of folders) {
    const files = await workspace.listFolder(folder);
    if (LOCKFILES.some((file) => files.includes(file))) return folder;
  }
  for (const folder of folders) {
    if ((await readPackage(workspace, folder))?.workspaces) return folder;
  }
  return packageDir;
}

// Undefined for Bun.
async function chooseInstaller(workspace: Workspace, dir: string): Promise<Installer | undefined> {
  const files = await workspace.listFolder(dir);
  const has = (file: string) => files.includes(file);
  const read = (file: string) => workspace.readFile(workspace.path.join(dir, file));

  if (has("pnpm-lock.yaml")) {
    const lockfile = await read("pnpm-lock.yaml");
    // Each version of the lockfile needs a pnpm that can read it.
    const format = Number.parseInt(lockfile.match(/^lockfileVersion:\s*['"]?(\d+)/m)?.[1] ?? "", 10);
    const version = (await wantedVersion(workspace, dir, "pnpm")) ?? (format === 5 ? "7" : format === 6 ? "8" : "10");
    return viaNpm(`pnpm@${version}`, "pnpm", ["install", "--frozen-lockfile", "--ignore-scripts", "--prod=false"]);
  }

  if (has("yarn.lock")) {
    const version = await wantedVersion(workspace, dir, "yarn");
    // Yarn 2 and later write this into the lockfile.
    const isModern = version ? Number.parseInt(version, 10) >= 2 : /^__metadata:/m.test(await read("yarn.lock"));
    if (isModern) {
      return viaNpm(`@yarnpkg/cli-dist@${version ?? "4"}`, "yarn", ["install", "--immutable"], {
        YARN_ENABLE_SCRIPTS: "false",
        YARN_NODE_LINKER: "node-modules", // the other ways to install have no folder where the tools can be found
      });
    }
    return viaNpm(`yarn@${version ?? "1"}`, "yarn", ["install", "--frozen-lockfile", "--ignore-scripts", "--production=false"]);
  }

  const options = ["--ignore-scripts", "--include=dev", "--no-audit", "--no-fund"];
  if (has("package-lock.json") || has("npm-shrinkwrap.json")) return { name: "npm ci", args: ["ci", ...options] };
  if (has("bun.lock") || has("bun.lockb")) return undefined;
  return { name: "npm install", args: ["install", ...options] };
}

// Runs another package manager through npm, so that the user does not have to install it.
function viaNpm(packageName: string, command: string, args: string[], env?: Record<string, string>): Installer {
  return { name: `${command} ${args[0]}`, args: ["exec", "--yes", `--package=${packageName}`, "--", command, ...args], env };
}

// The version in "packageManager" of package.json, such as "pnpm@10.4.1+sha512...".
// It ends up in a command, so only a plain version number is accepted.
async function wantedVersion(workspace: Workspace, dir: string, name: string): Promise<string | undefined> {
  const value = (await readPackage(workspace, dir))?.packageManager;
  return typeof value === "string" ? value.match(new RegExp(`^${name}@(\\d+\\.\\d+\\.\\d+(?:-[\\w.]+)?)(?:\\+|$)`))?.[1] : undefined;
}

async function readPackage(workspace: Workspace, dir: string): Promise<Record<string, unknown> | undefined> {
  try {
    return JSON.parse((await workspace.readFile(workspace.path.join(dir, "package.json"))).replace(/^\uFEFF/, "")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}
