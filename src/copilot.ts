import type { CopilotClient, CopilotSession, Model } from "@microsoft/copilot-sdk";
import { rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseJson, UnusableAnswerError, type AIAnswer, type AIProvider, type AIRequest, type Usage } from "./provider.js";

export const COPILOT_MODELS_PAGE = "https://docs.github.com/en/copilot/reference/ai-models/supported-models";

const SDK_NAME = "@microsoft/copilot-sdk";

// The most one answer may use, including the model's reasoning. This also limits the cost.
// Copilot passes it on for Claude models, but not for every other model.
const MAX_OUTPUT_TOKENS = 25_000;

const ANSWER_TIMEOUT_MS = 10 * 60 * 1000;

// Copilot counts in AI credits. One is worth $0.01:
// https://docs.github.com/en/copilot/concepts/billing/usage-based-billing-for-individuals
const NANO_CREDITS_PER_CREDIT = 1_000_000_000;
const DOLLARS_PER_CREDIT = 0.01;

type UsageEvent = Extract<Parameters<Parameters<CopilotSession["on"]>[0]>[0], { type: "assistant.usage" }>["data"];

// The models of a GitHub Copilot subscription. Copilot is made for agents that read files and run commands,
// so everything except answering is turned off here.
export class CopilotProvider implements AIProvider {
  readonly model: string;

  private constructor(
    private readonly token: string,
    private readonly info: Model,
  ) {
    this.model = info.id;
  }

  // Looks the model up first, so that one that cannot work is refused before anything is built or paid.
  static async create(token: string, model: string): Promise<CopilotProvider> {
    // Copilot would ignore such a token and only say that nobody is logged in.
    if (token.startsWith("ghp_")) {
      throw new Error('COPILOT_GITHUB_TOKEN is a classic token, and Copilot does not accept those. Make a fine-grained one with the "Copilot Requests" permission.');
    }
    const models = await withCopilot(token, (client) => client.listModels());
    const info = models.find(({ id }) => id === model);
    if (!info) {
      throw new Error(`Your Copilot subscription has no model called "${model}". Choose from: ${models.map(({ id }) => id).join(", ")}`);
    }
    if (info.policy?.state === "disabled") {
      throw new Error(`"${model}" is turned off in the Copilot settings of your GitHub account or organization.`);
    }
    return new CopilotProvider(token, info);
  }

  async ask<T>(request: AIRequest<T>): Promise<AIAnswer<T>> {
    return withCopilot(this.token, async (client, emptyDir) => {
      const limit = this.info.capabilities.limits?.max_output_tokens;
      const session = await client.createSession({
        model: this.model,
        workingDirectory: emptyDir,
        // Replaces Copilot's own instructions, which are about working on code in a folder.
        systemMessage: { mode: "replace", content: request.instructions },
        tools: { availableTools: [] },
        state: { infiniteSessions: { enabled: false } },
        inference: {
          capabilities: { limits: { max_output_tokens: Math.min(limit ?? MAX_OUTPUT_TOKENS, MAX_OUTPUT_TOKENS) } },
          // The same effort as for the other providers, or the model's own default when it does not have that level.
          ...(this.info.supportedReasoningEfforts?.includes("medium") && { reasoningEffort: "medium" }),
        },
      });

      // Copilot tries again when an answer is cut off, so there can be more than one.
      const calls: UsageEvent[] = [];
      session.on("assistant.usage", ({ data }) => void calls.push(data));

      let text: string;
      try {
        const answer = await session.sendAndWait({ prompt: request.input, responseSchema: request.schema }, ANSWER_TIMEOUT_MS);
        text = answer?.data.content ?? "";
      } catch (error) {
        // With usage, the model did answer, so the call was paid for.
        if (calls.length > 0) {
          throw new UnusableAnswerError(`${this.model} gave no usable answer (${explain(error)}).`, this.addUp(calls));
        }
        throw error;
      }

      const usage = this.addUp(calls);
      // Any other reason means the answer is cut off or blocked.
      const reason = calls.at(-1)?.finishReason;
      if (reason && reason !== "stop") {
        throw new UnusableAnswerError(`${this.model} gave no usable answer (${reason}).`, usage);
      }
      const checked = request.schema.safeParse(parseJson(text));
      if (!checked.success) {
        throw new UnusableAnswerError(`${this.model} answered in the wrong structure:\n${checked.error.message}`, usage);
      }
      return { value: checked.data, ...usage };
    });
  }

  private addUp(calls: UsageEvent[]): Usage {
    const sum = (read: (call: UsageEvent) => number | undefined) => calls.reduce((total, call) => total + (read(call) ?? 0), 0);
    // Without the credits of every call, the total would be too low.
    const known = calls.length > 0 && calls.every((call) => call.copilotUsage);
    return {
      model: calls.at(-1)?.model ?? this.model,
      inputTokens: sum((call) => call.inputTokens),
      outputTokens: sum((call) => call.outputTokens),
      costUsd: known ? (sum((call) => call.copilotUsage?.totalNanoAiu) / NANO_CREDITS_PER_CREDIT) * DOLLARS_PER_CREDIT : undefined,
    };
  }
}

// Starts Copilot's own program in an empty temporary folder, and always stops it again.
// It is a separate program for each call, so that nothing keeps running during the builds.
async function withCopilot<T>(token: string, work: (client: CopilotClient, emptyDir: string) => Promise<T>): Promise<T> {
  const { CopilotClient, RuntimeConnection } = await loadSdk();
  const dir = await mkdtemp(join(tmpdir(), "mergetrust-copilot-"));
  // Copilot's own program does not need the keys of the other providers.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/_(API_KEY|TOKEN)$/i.test(name)));
  const client = new CopilotClient({
    // Without this, Copilot would also load the user's own settings, instructions, skills and MCP servers.
    mode: "empty",
    runtime: RuntimeConnection.forSpawnedStdio({
      workingDirectory: dir,
      baseDirectory: join(dir, "copilot"),
      env: { ...env, COPILOT_TELEMETRY_DISABLED: "true" },
    }),
    github: { token, useLoggedInUser: false },
    observability: { logLevel: "none" },
  });
  // Ctrl+C ends the program without running `finally`. The folder holds a copy of the conversation, so it must go too.
  const onExit = () => {
    client.forceStop().catch(() => {}); // stops Copilot's program right away, without waiting
    // Windows keeps the folder locked for a moment after that. Only code that never waits can run here,
    // and rmSync's own retries do not cover this error, so this pauses and tries again itself.
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        rmSync(dir, { recursive: true, force: true });
        return;
      } catch {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100); // milliseconds
      }
    }
  };
  process.once("exit", onExit);
  try {
    return await work(client, dir);
  } catch (error) {
    if (error instanceof UnusableAnswerError) throw error;
    throw new Error(explain(error), { cause: error });
  } finally {
    await client.stop();
    process.off("exit", onExit);
    // Windows can keep a file locked for a moment after the program has stopped.
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
}

// Not installed together with MergeTrust, because it is about 235 MB and only this provider needs it.
async function loadSdk(): Promise<typeof import("@microsoft/copilot-sdk")> {
  try {
    return await import("@microsoft/copilot-sdk");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw error;
    throw new Error(`Copilot needs one more package. Install it in the same place as MergeTrust, such as with: npm install -g ${SDK_NAME}`, { cause: error });
  }
}

// An error of the model call has `data`. An error while reading the model list has JSON inside its message.
function explain(error: unknown): string {
  const { message, data } = error as Error & { data?: { statusCode?: number; errorType?: string } };
  const http = parseJson(message.slice(message.indexOf("{"))) as { kind?: string; status?: number; body?: string } | undefined;
  const status = data?.statusCode ?? http?.status;
  const details = http?.body || message;
  if (http?.kind === "network") return "Could not reach GitHub Copilot. Check your internet connection.";
  if (status === 401) return "GitHub Copilot did not accept the token in COPILOT_GITHUB_TOKEN. It may be wrong or expired.";
  if (status === 403) {
    return `GitHub Copilot refused the request. Check that your token has the "Copilot Requests" permission and that your account has Copilot: ${details}`;
  }
  if (status === 402 || data?.errorType === "quota") return `Your Copilot subscription has no AI credits left: ${details}`;
  if (status === 429) return `You reached a limit of GitHub Copilot. Try again later: ${details}`;
  return `The call to GitHub Copilot failed: ${details}`;
}
