import type { SingleTestRun, TestRun } from "./dotnet.js";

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

// Builds the text for the new test: its result on base next to head, and what went wrong.
export function formatNewTest(testName: string, base: SingleTestRun, head: SingleTestRun): string {
  // "did not build" is wider than the normal column.
  const width = Math.max(10, base.result.length + 2);
  const lines = [
    `New test: ${testName}`,
    "",
    row("", "Base", "Head", width),
    row("Result", base.result, head.result, width),
    "",
    `Meaning: ${meaning(base, head)}`,
  ];

  for (const [name, run] of [["Base", base], ["Head", head]] as const) {
    if (run.result === "passed") continue;
    const title =
      run.result === "failed" ? `${name} failure:` : `${name} ${run.result}. Last lines of the dotnet output:`;
    lines.push("", title, ...run.details.split(/\r?\n/).map((line) => `  ${line}`));
  }
  return lines.join("\n");
}

// Says in one sentence what the two results of the new test mean together.
function meaning(base: SingleTestRun, head: SingleTestRun): string {
  if (base.result === "did not build") return "No proof. The test does not compile on base.";
  if (head.result === "did not build") return "No proof. The test does not compile on head.";
  if (base.result === "did not run" || head.result === "did not run") {
    return "No proof. The test did not run on both versions.";
  }
  if (base.result === "failed" && head.result === "passed") {
    return "The test supports the claim. It fails on base and passes on head.";
  }
  if (base.result === "failed") return "No proof. The test fails on head too.";
  if (head.result === "passed") return "No proof. The test passes on both, so it does not show the change.";
  return "No proof. The test passes on base and fails on head, the opposite of what a fix does.";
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

function row(label: string, base: string, head: string, baseWidth = 10): string {
  return `${label.padEnd(10)}${base.padEnd(baseWidth)}${head}`;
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
