import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { z } from "zod";
import { AnthropicProvider } from "../src/anthropic.ts";
import { createCodeSearch, maySee } from "../src/code-search.ts";
import { limitSize } from "../src/context.ts";
import { git } from "../src/git.ts";
import { UnusableAnswerError, type ToolBox } from "../src/provider.ts";
import { createTestRepo } from "./helpers.ts";

test("files that can hold secrets are never shown", () => {
  for (const path of [".env", "src/.hidden/a.py", "settings.py", "shop/settings/prod.py", "client_secrets.py", "README.md", "config.json"]) assert.ok(!maySee(path, "Python"), path);
  for (const path of ["src/environments/environment.prod.ts", "node_modules/a/index.ts", "app.min.js", ".npmrc"]) assert.ok(!maySee(path, "TypeScript"), path);
  assert.ok(!maySee("appsettings.json", "C#"));
  assert.ok(maySee("src/shop/cart.py", "Python") && maySee("src/cart.ts", "TypeScript") && maySee("src/Cart.cs", "C#"));
});

async function search(t: TestContext) {
  const repo = await createTestRepo(t);
  await mkdir(join(repo.dir, "src"));
  await repo.write(".env", "KEY=cart_total");
  await repo.write("settings.py", "KEY = 'cart_total'");
  await repo.write("src/keys.py", `cart_total = "sk-ant-${"a".repeat(30)}"`);
  // Made by Git, because Windows only lets a program create a link with extra rights.
  await git(repo.dir, ["config", "core.symlinks", "false"]);
  await repo.write("src/link.py", "/etc/passwd");
  const link = await git(repo.dir, ["hash-object", "-w", "--no-filters", "src/link.py"]);
  await git(repo.dir, ["update-index", "--add", "--cacheinfo", `120000,${link},src/link.py`]);
  const base = await repo.commit("src/cart.py", "def cart_total(items):\n    return 1\n");
  const head = await repo.commit("src/cart.py", "def cart_total(items):\n    return 2\n");
  const log: string[] = [];
  const box = await createCodeSearch({ name: "base", ref: "", sha: base, dir: repo.dir }, { name: "head", ref: "", sha: head, dir: repo.dir }, "Python", { log: (line) => log.push(line) });
  const ask = (name: string, input: object) => box.tools.find((tool) => tool.name === name)!.run(input);
  return { ask, log, repo };
}

test("the AI can search, read and list the code of both versions", async (t) => {
  const { ask, log } = await search(t);
  const read = { path: "src/cart.py", firstLine: 1, lastLine: 0 };
  assert.match(await ask("read_file", { ...read, version: "base" }), /2: {5}return 1/);
  assert.match(await ask("read_file", { ...read, version: "head" }), /2: {5}return 2/);
  assert.equal(await ask("list_files", { folder: "", version: "head" }), "src/cart.py\nsrc/keys.py");
  const found = await ask("search_code", { pattern: "cart_total", version: "head", folder: "" });
  assert.equal(found, 'src/cart.py:1: def cart_total(items):\nsrc/keys.py:1: cart_total = "[a key, hidden by MergeTrust]"');
  assert.equal(await ask("search_code", { pattern: "no_such_name", version: "head", folder: "src/" }), "No matches.");
  assert.equal(log.length, 5);
});

test("nothing outside the code files can be read", async (t) => {
  const { ask, repo } = await search(t);
  await repo.write("src/new.py", "not committed");
  for (const path of [".env", "settings.py", "src/link.py", "../../etc/passwd", "/etc/passwd", "src/../.env", "src/new.py", "src"]) {
    assert.match(await ask("read_file", { path, version: "head", firstLine: 1, lastLine: 0 }), /^There is no code file/, path);
  }
  await assert.rejects(ask("search_code", { pattern: "(", version: "head", folder: "" }), /The search failed/);
  assert.match(await ask("search_code", { pattern: "--open-files-in-pager=id", version: "head", folder: "" }), /No matches/);
  assert.match(await ask("read_file", { path: 1 }), /not in the right form/);
});

test("with a search, large files are left out instead of refused", () => {
  const file = (path: string, size: number) => ({ path, text: "x".repeat(size) });
  const context = { diff: "x", baseFiles: [file("small.py", 10), file("large.py", 250_000)], exampleTest: undefined };
  assert.ok("reason" in limitSize(context, [], false));
  const sent = limitSize(context, [], true);
  assert.ok(!("reason" in sent));
  assert.deepEqual([sent.baseFiles.map((item) => item.path), sent.leftOut], [["small.py"], ["large.py"]]);
  assert.ok("reason" in limitSize({ ...context, diff: "x".repeat(250_000) }, [], true));
});

// A server on this computer that takes the place of Anthropic. It gives the answers in order.
async function fakeAnthropic(t: TestContext, answers: object[]) {
  const requests: any[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk)).on("end", () => {
      requests.push(JSON.parse(body));
      const answer = answers[Math.min(requests.length, answers.length) - 1];
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ id: "msg", type: "message", role: "assistant", model: "claude-sonnet-5-6", ...answer }));
    });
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
  return requests;
}

const usage = { input_tokens: 1_000, output_tokens: 100, cache_creation_input_tokens: 2_000, cache_read_input_tokens: 10_000 };
const thinking = { type: "thinking", thinking: "", signature: "signed" };
const question = { content: [thinking, { type: "tool_use", id: "call_1", name: "look", input: { word: "cart" } }], stop_reason: "tool_use", usage };
const final = { content: [{ type: "text", text: '{"answer":"yes"}' }], stop_reason: "end_turn", usage };
const schema = z.object({ answer: z.string() });

function lookBox(whyStop: ToolBox["whyStop"] = () => undefined, maxRounds = 3) {
  const asked: unknown[] = [];
  const run = async (input: unknown) => {
    asked.push(input);
    return "found it";
  };
  const toolBox: ToolBox = { tools: [{ name: "look", description: "Looks.", schema: z.object({ word: z.string(), line: z.number().int() }), run }], maxRounds, whyStop };
  return { asked, toolBox };
}

test("the answers of the tools go back to the model, and every round is paid", async (t) => {
  const requests = await fakeAnthropic(t, [question, final]);
  const { asked, toolBox } = lookBox();
  const answer = await new AnthropicProvider("key", "claude-sonnet-5-6").ask({ instructions: "i", input: "q", schema, toolBox });
  assert.equal(answer.value.answer, "yes");
  assert.deepEqual(asked, [{ word: "cart" }]);
  assert.equal(answer.inputTokens, 26_000);
  // Two rounds of 1,000 new, 2,000 stored and 10,000 cached tokens in, and 100 out.
  assert.ok(Math.abs(answer.costUsd! - (2 * (1_000 * 2 + 2_000 * 2.5 + 10_000 * 0.1 + 100 * 10)) / 1_000_000) < 1e-12);

  const [first, second] = requests;
  assert.deepEqual(first.cache_control, { type: "ephemeral" });
  assert.equal(first.tools[0].strict, true);
  assert.doesNotMatch(JSON.stringify(first.tools[0].input_schema), /"(minimum|maximum|\$schema)":/);
  // Nothing that was sent before may change, or the API refuses it.
  assert.deepEqual(second.messages.slice(0, 1), first.messages);
  assert.deepEqual(second.messages[1].content, question.content);
  assert.deepEqual(second.messages[2].content, [{ type: "tool_result", tool_use_id: "call_1", content: "found it" }]);
});

test("a question without tools is sent as before", async (t) => {
  const requests = await fakeAnthropic(t, [final]);
  await new AnthropicProvider("key", "claude-sonnet-5-6").ask({ instructions: "i", input: "q", schema });
  assert.ok(!("tools" in requests[0]) && !("cache_control" in requests[0]));
});

test("the search stops at the cost limit and at the last round", async (t) => {
  const requests = await fakeAnthropic(t, [question]);
  const limited = lookBox((cost) => (cost! > 0 ? "The cost limit was reached." : undefined), 2);
  const ask = new AnthropicProvider("key", "claude-sonnet-5-6").ask({ instructions: "i", input: "q", schema, toolBox: limited.toolBox });
  await assert.rejects(ask, (error) => error instanceof UnusableAnswerError && error.usage.costUsd! > 0);
  assert.equal(limited.asked.length, 0);
  assert.equal(requests.length, 4);
  assert.match(requests[1].messages[2].content[0].content, /cost limit was reached\. Give your final answer now/);
});
