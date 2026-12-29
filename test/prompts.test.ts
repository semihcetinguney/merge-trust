import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { z } from "zod";
import { AnthropicProvider } from "../src/anthropic.ts";
import type { ChangeContext } from "../src/context.ts";
import { buildReviewPrompt } from "../src/reviewer.ts";
import { buildPrompt } from "../src/test-writer.ts";
import { configInScript, needsBrowser } from "../src/typescript.ts";

const context: ChangeContext = {
  diff: "the diff",
  baseFiles: [{ path: "src/cart.ts", text: "the old code" }],
  testProject: { path: "Tests.csproj", text: "the project" },
  exampleTest: undefined,
};

test("the settings file of the project's own test command is used", () => {
  const config = (script: string, framework: "jest" | "vitest" = "jest") => configInScript(JSON.stringify({ scripts: { test: script } }), framework);
  assert.equal(config("jest --config ./scripts/jest/jest.config.js"), "./scripts/jest/jest.config.js");
  assert.equal(config("CI=1 node_modules/.bin/jest --ci -c='a b.js' --silent"), "a b.js");
  assert.equal(config("vitest run --config=vitest.unit.ts", "vitest"), "vitest.unit.ts");
  assert.equal(config("jest"), undefined);
  assert.equal(config("jest && eslint --config eslint.js"), undefined);
  assert.equal(config("eslint --config eslint.js && jest"), undefined);
  assert.equal(config("jest --config '{\"verbose\":true}'"), undefined);
  assert.equal(configInScript("{}", "jest"), undefined);
  assert.equal(configInScript("broken", "jest"), undefined);
});

test("a missing browser is recognised", () => {
  assert.ok(needsBrowser("Error: browserType.launch: Executable doesn't exist at /home/.cache/ms-playwright/chromium"));
  assert.ok(!needsBrowser("Error: Cannot find module './browser'"));
});

test("prompts about two claims share everything up to the claim", () => {
  const writer = ["first", "second"].map((claim) => buildPrompt(claim, context, true));
  const reviewer = ["first", "second"].map((claim) => buildReviewPrompt(claim, context, { testName: "t", code: "code" }, "failure", [], { reuse: true }));
  for (const [first, second] of [writer, reviewer]) {
    assert.equal(first.instructions, second.instructions);
    assert.equal(first.sharedInput, second.sharedInput);
    assert.ok(first.input.startsWith(`${first.sharedInput}\n\n===== claim =====\nfirst`));
    assert.doesNotMatch(first.sharedInput!, /===== claim/);
  }
  assert.equal(buildPrompt("only one", context).sharedInput, undefined);
});

test("Anthropic is asked to keep the shared start, and its cost is counted", async (t) => {
  const bodies: { messages: { content: unknown }[] }[] = [];
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    bodies.push(JSON.parse(text));
    const usage = { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 1_000_000, cache_creation_input_tokens: 1_000_000 };
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "claude-sonnet-5-6", stop_reason: "end_turn", content: [{ type: "text", text: '{"ok":true}' }], usage }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const before = process.env.ANTHROPIC_BASE_URL;
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t.after(() => {
    if (before === undefined) delete process.env.ANTHROPIC_BASE_URL;
    else process.env.ANTHROPIC_BASE_URL = before;
    server.closeAllConnections();
    server.close();
  });

  const provider = new AnthropicProvider("dummy", "claude-sonnet-5-6");
  const schema = z.object({ ok: z.boolean() });
  const answer = await provider.ask({ instructions: "i", input: "the code\n\nthe claim", sharedInput: "the code", schema });
  await provider.ask({ instructions: "i", input: "the code\n\nthe claim", schema });

  assert.deepEqual(bodies[0].messages[0].content, [
    { type: "text", text: "the code", cache_control: { type: "ephemeral" } },
    { type: "text", text: "\n\nthe claim" },
  ]);
  assert.equal(bodies[1].messages[0].content, "the code\n\nthe claim");
  // $2 for input: a quarter more to store it, and $0.10 to read it again.
  assert.ok(Math.abs(answer.costUsd! - (2.5 + 0.1 + 0.0002 + 0.0001)) < 1e-9);
});
