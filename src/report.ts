import type { TestRun } from "./dotnet.js";

// Builds the text shown at the end of a check: the claim, and base next to head.
export function formatReport(claim: string, base: TestRun, head: TestRun): string {
  const lines = [
    `Claim: ${claim}`,
    "",
    row("", "Base", "Head"),
    row("Built", yesNo(base.built), yesNo(head.built)),
    row("Passed", count(base, base.passed), count(head, head.passed)),
    row("Failed", count(base, base.failed), count(head, head.failed)),
  ];
  if (base.skipped > 0 || head.skipped > 0) {
    lines.push(row("Skipped", count(base, base.skipped), count(head, head.skipped)));
  }
  lines.push(row("Time", time(base), time(head)));

  lines.push("", ...failedTests(base, head));

  for (const [name, run] of [["Base", base], ["Head", head]] as const) {
    if (!run.built) {
      lines.push("", `${name} did not build. Last lines of the build output:`, run.buildOutput);
    }
  }
  return lines.join("\n");
}

function failedTests(base: TestRun, head: TestRun): string[] {
  if (base.failed === 0 && head.failed === 0) return ["Failed tests: none"];

  const lines = ["Failed tests:"];
  for (const [name, run] of [["Base", base], ["Head", head]] as const) {
    if (run.failed > 0) {
      lines.push(`  ${name}:`, ...run.failedTests.map((test) => `    ${test}`));
    }
  }
  return lines;
}

function row(label: string, base: string, head: string): string {
  return `${label.padEnd(10)}${base.padEnd(10)}${head}`;
}

function yesNo(value: boolean): string {
  return value ? "yes" : "no";
}

// "-" instead of 0 when the code did not build, because no tests ran.
function count(run: TestRun, value: number): string {
  return run.built ? String(value) : "-";
}

function time(run: TestRun): string {
  return `${run.seconds.toFixed(1)}s`;
}
