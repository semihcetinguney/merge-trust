// The result of getting one version of the code ready: building it, or installing its packages.
export interface BuildResult {
  built: boolean; // false when `dotnet build` or the installation failed
  seconds: number;
  output: string; // the last lines of the output when it failed, otherwise empty
  missingSdk?: string; // the version of the .NET SDK that global.json asks for, when it is not installed
}

// The result of running one chosen test on one version of the code.
export interface SingleTestRun {
  // "failed" means that an assertion failed. Any other exception is "crashed".
  result: "passed" | "failed" | "crashed" | "timed out" | "did not build" | "did not run";
  details: string; // the failure message or the last lines of the output; empty when it passed
}
