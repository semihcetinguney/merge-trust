import Anthropic from "@anthropic-ai/sdk";

if (!process.env.ANTHROPIC_API_KEY) {
  console.error("ANTHROPIC_API_KEY is not set. Set it, then open a new terminal.");
  process.exit(1);
}

// The client reads ANTHROPIC_API_KEY from the environment by itself.
const client = new Anthropic();

const response = await client.messages.create({
  model: "claude-haiku-5-5",
  max_tokens: 256,
  // A one-line greeting needs no reasoning, so keep the call small.
  thinking: { type: "disabled" },
  messages: [{ role: "user", content: "Say hello to MergeTrust in one short sentence." }],
});

// A reply is a list of blocks. Only text blocks have a .text field.
for (const block of response.content) {
  if (block.type === "text") {
    console.log(block.text);
  }
}

const { input_tokens, output_tokens } = response.usage;
console.log(`(${input_tokens} tokens in, ${output_tokens} tokens out)`);
