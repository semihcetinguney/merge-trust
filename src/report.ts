import type { Language } from "./context.js";
import type { BuildResult, SingleTestRun } from "./results.js";

// Builds the text shown before the new test: the claim, and the builds of base and head next to each other.
// TypeScript and Python code is not built. There the same lines show whether its packages could be installed.
export function formatReport(claim: string, base: BuildResult, head: BuildResult, language: Language): string {
  const [label, failed, output] =
    language === "C#" ? ["Built", "did not build", "build output"] : ["Installed", "has packages that could not be installed", "output"];
  const lines = [
    `Claim: ${claim}`,
    "",
    row("", "Base", "Head"),
    row(label, yesNo(base.built), yesNo(head.built)),
    row("Time", time(base), time(head)),
  ];

  for (const [name, run] of [["Base", base], ["Head", head]] as const) {
    if (run.missingSdk) {
      lines.push("", `${name} did not build: it needs .NET SDK ${run.missingSdk}, which is not installed.`);
    } else if (!run.built) {
      lines.push("", `${name} ${failed}. Last lines of the ${output}:`, run.output);
    }
  }
  return lines.join("\n");
}

// Builds the text for the new test: its result on base next to head, and what went wrong.
export function formatNewTest(testName: string, base: SingleTestRun, head: SingleTestRun): string {
  // "did not build" is wider than the normal column.
  const width = Math.max(10, base.result.length + 2);
  const lines = [
    `New test: ${testName}`,
    "",
    row("", "Base", "Head", width),
    row("Result", base.result, head.result, width),
  ];

  for (const [name, run] of [["Base", base], ["Head", head]] as const) {
    if (run.result === "passed") continue;
    lines.push("", title(name, run), ...run.details.split(/\r?\n/).map((line) => `  ${line}`));
  }
  return lines.join("\n");
}

function title(name: string, run: SingleTestRun): string {
  switch (run.result) {
    case "failed":
      return `${name} failure:`;
    case "crashed":
    case "timed out":
      return `${name} ${run.result}:`;
    default:
      return `${name} ${run.result}. Last lines of the output:`;
  }
}

function row(label: string, base: string, head: string, baseWidth = 10): string {
  return `${label.padEnd(10)}${base.padEnd(baseWidth)}${head}`;
}

function yesNo(value: boolean): string {
  return value ? "yes" : "no";
}

function time(run: BuildResult): string {
  return `${run.seconds.toFixed(1)}s`;
}
