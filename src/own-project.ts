import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import type { ProjectReferences, SourceFile } from "./context.js";
import { buildProject, readProperties, sdkVersion, type TestLocation } from "./dotnet.js";
import { csharpProject, type TestProject } from "./new-test.js";
import type { Checkout } from "./worktrees.js";

// MergeTrust's own xUnit project, for code that no xUnit project of the repository covers.
// It is written next to each checkout, in <checkout>/../MergeTrust.Tests, so nothing in the
// repository's own files changes. Base and head get exactly the same files.

const PROJECT_NAME = "MergeTrust.Tests";
const PROJECT_FILE = `${PROJECT_NAME}/${PROJECT_NAME}.csproj`;

// Used while building the code. They make internal types and members visible to our project.
const ACCESS_FOLDER = "MergeTrust.Access";

// Microsoft.NET.Test.Sdk is a recent version on purpose: when the repository's own test project
// uses a newer one than we do, NuGet refuses the combination.
const PACKAGES = [
  ["Microsoft.NET.Test.Sdk", "18.12.0"],
  ["xunit", "2.9.3"],
  ["xunit.runner.visualstudio", "3.1.5"],
];

// The oldest .NET version that these packages support. It can test code for older versions too.
const OLDEST_VERSION = 8;

// A signed project only gives access to another project with a public key. No private key is needed,
// because .NET does not check the signature. This key was made for MergeTrust and is used nowhere else.
const PUBLIC_KEY =
  "0024000004800000940000000602000000240000525341310004000001000100bff2237e7df957e1049b9d7b840044e1" +
  "bdd651845a94cfeedeaf9a48cacd21e3f550d04e57d502ee4958e0530c3532841d8040cbd3560793ca2a322aa1fec756" +
  "fbdefaa35c0d22a8f511c4a7cec36313b6fc1114ca67927cc3b537bbef579f90fa41d423df34a0e5745814f26e15acf0" +
  "945751b0a9c3e9cac12f052c555832f5";

export interface OwnProject {
  project: TestProject;
  helperProjects: string[]; // the repository's own test projects that ours can use
}

// Adds the project to both checkouts and builds it there.
// It first tries to use the repository's own test projects too, for their helpers.
// When that does not build on both sides, both sides go without.
export async function addOwnProject(
  base: Checkout,
  head: Checkout,
  references: ProjectReferences,
  timeoutSeconds: number,
): Promise<OwnProject | { reason: string; output: string }> {
  const { codeProjects, helperProjects } = references;
  let problem = { reason: "", output: "" };

  for (const helpers of helperProjects.length > 0 ? [helperProjects, []] : [[]]) {
    const framework = await chooseFramework([base, head], [...codeProjects, ...helpers], timeoutSeconds);
    if ("reason" in framework) {
      problem = { ...framework, output: "" };
      continue;
    }

    const file: SourceFile = { path: PROJECT_FILE, text: projectText(framework.name, codeProjects, helpers) };
    const failure = (await tryBuild(base, file, timeoutSeconds)) ?? (await tryBuild(head, file, timeoutSeconds));
    if (!failure) return { project: csharpProject(file, locateOwnProject), helperProjects: helpers };
    problem = failure;
  }
  return problem;
}

function locateOwnProject(checkout: Checkout): TestLocation {
  const path = join(checkout.dir, "..", PROJECT_FILE);
  return {
    path,
    // MSBuild reads environment variables as properties, and loads this file in every project it builds.
    buildEnv: { CustomAfterMicrosoftCommonTargets: join(checkout.dir, "..", ACCESS_FOLDER, "Access.targets") },
    // Outside the checkout, because its global.json can switch `dotnet test` to a mode with other options.
    testDir: dirname(path),
  };
}

// Writes our files next to one checkout and builds them, with a small test that shows whether xUnit works.
async function tryBuild(checkout: Checkout, file: SourceFile, timeoutSeconds: number): Promise<{ reason: string; output: string } | undefined> {
  const { path, buildEnv } = locateOwnProject(checkout);
  const accessDir = join(checkout.dir, "..", ACCESS_FOLDER);
  await rm(dirname(path), { recursive: true, force: true }); // from the try with helpers
  await mkdir(dirname(path), { recursive: true });
  await mkdir(accessDir, { recursive: true });
  await writeFile(join(accessDir, "Access.targets"), ACCESS_TARGETS);
  await writeFile(join(accessDir, "Access.g.cs"), ACCESS_CODE);
  await writeFile(join(accessDir, "Key.snk"), Buffer.from(PUBLIC_KEY, "hex"));
  await writeFile(path, file.text);

  const probe = join(dirname(path), "Probe.cs");
  await writeFile(probe, PROBE_CODE);
  try {
    const build = await buildProject(checkout.dir, path, buildEnv ?? {}, timeoutSeconds);
    if (build.built) return undefined;
    return { reason: `MergeTrust's own xUnit project does not build on ${checkout.name}.`, output: build.output };
  } finally {
    await rm(probe, { force: true });
  }
}

// "auto-generated" keeps the repository's own style rules away from this file.
const ACCESS_CODE = `// <auto-generated/>
[assembly: System.Runtime.CompilerServices.InternalsVisibleTo("${PROJECT_NAME}, PublicKey=${PUBLIC_KEY}")]
`;

const ACCESS_TARGETS = `<Project>
  <ItemGroup Condition="'$(MSBuildProjectExtension)' == '.csproj' and '$(MSBuildProjectName)' != '${PROJECT_NAME}'">
    <Compile Include="$(MSBuildThisFileDirectory)Access.g.cs" Visible="false" />
  </ItemGroup>
</Project>
`;

const PROBE_CODE = `public class Probe
{
    [Fact]
    public void Works() => Assert.Equal(1, 1);
}
`;

function projectText(framework: string, codeProjects: string[], helperProjects: string[]): string {
  const path = (project: string) => escapeForMSBuild(`../repo/${project}`);
  const lines = (items: string[]) => items.map((item) => `    ${item}`).join("\n");
  return `<Project Sdk="Microsoft.NET.Sdk">

  <PropertyGroup>
    <TargetFramework>${framework}</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
    <Nullable>enable</Nullable>
    <IsPackable>false</IsPackable>
    <RollForward>Major</RollForward>
    <SignAssembly>true</SignAssembly>
    <PublicSign>true</PublicSign>
    <AssemblyOriginatorKeyFile>../${ACCESS_FOLDER}/Key.snk</AssemblyOriginatorKeyFile>
    <NoWarn>$(NoWarn);CS8002</NoWarn>
    <NuGetAudit>false</NuGetAudit>
    <ValidateExecutableReferencesMatchSelfContained>false</ValidateExecutableReferencesMatchSelfContained>
    <RestoreRootConfigDirectory>$(MSBuildProjectDirectory)/${posix.dirname(path(codeProjects[0]))}</RestoreRootConfigDirectory>
  </PropertyGroup>

  <ItemGroup>
${lines(PACKAGES.map(([name, version]) => `<PackageReference Include="${name}" Version="${version}" />`))}
  </ItemGroup>

  <ItemGroup>
    <Using Include="Xunit" />
  </ItemGroup>

  <ItemGroup>
${lines([
  ...codeProjects.map((project) => `<ProjectReference Include="${path(project)}" />`),
  // Without the build steps of the other test framework, which would try to take over our project.
  ...helperProjects.map((project) => `<ProjectReference Include="${path(project)}" ExcludeAssets="build;buildTransitive;analyzers" />`),
])}
  </ItemGroup>

</Project>
`;
}

// Some characters that are allowed in a file name have a meaning in a project file.
function escapeForMSBuild(path: string): string {
  return path
    .replace(/[%$@;*?]/g, (character) => `%${character.charCodeAt(0).toString(16)}`)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll('"', "&quot;");
}

// What one project needs from a project that uses it.
interface Need {
  version: number; // of .NET; 0 when any version will do
  windows: string | undefined; // such as "windows10.0.19041.0", when the project only works on Windows
}

// Finds one .NET version that can use all the given projects, in both checkouts.
async function chooseFramework(checkouts: Checkout[], projects: string[], timeoutSeconds: number): Promise<{ name: string } | { reason: string }> {
  const needs: Need[] = [];
  for (const checkout of checkouts) {
    for (const project of projects) {
      // Asked from MSBuild, because the version is often set in a shared file such as Directory.Build.props.
      const properties = await readProperties(checkout.dir, project, ["TargetFramework", "TargetFrameworks"], timeoutSeconds);
      if (!properties) return { reason: `the .NET version of ${project} could not be read on ${checkout.name}.` };
      const frameworks = (properties.TargetFrameworks || properties.TargetFramework).split(";").map((f) => f.trim()).filter((f) => f !== "");
      const need = whatItNeeds(frameworks);
      if (!need) {
        return { reason: `${project} is made for ${frameworks.join(", ") || "an unknown .NET version"}, which MergeTrust's own xUnit project does not support.` };
      }
      needs.push(need);
    }
  }

  let version = Math.max(...needs.map((need) => need.version));
  if (version === 0) version = Number.parseInt(await sdkVersion(checkouts[0].dir, timeoutSeconds), 10) || OLDEST_VERSION;
  const windows = needs
    .flatMap((need) => need.windows ?? [])
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
    .at(-1);
  return { name: `net${Math.max(version, OLDEST_VERSION)}.0${windows ? `-${windows}` : ""}` };
}

// Undefined when our project cannot use it, such as .NET Framework or Android.
function whatItNeeds(frameworks: string[]): Need | undefined {
  const needs = frameworks.flatMap((framework): Need[] => {
    const name = framework.toLowerCase();
    if (/^netstandard\d/.test(name)) return [{ version: 0, windows: undefined }];
    // From .NET 5 on the version has a dot. Without one, such as net48, it is .NET Framework.
    const match = name.match(/^net(?:coreapp)?(\d+)\.\d+(?:-(windows[\d.]*))?$/);
    return match ? [{ version: Number(match[1]), windows: match[2] }] : [];
  });
  // The newest version, and without Windows when there is a choice.
  return needs.sort((a, b) => Number(a.windows !== undefined) - Number(b.windows !== undefined) || b.version - a.version)[0];
}
