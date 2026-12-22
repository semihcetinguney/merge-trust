# MergeTrust

MergeTrust checks whether a code change really does what its author claims. An AI writes a test for the claim, and the claim counts as proven only when that test **fails on the old code and passes on the new code**.

It is a command-line tool for .NET projects with xUnit tests, written in TypeScript.

## Why

"Fixed the double discount" is easy to write, and existing tests can stay green whether or not it is true. In the example below, the project's own tests pass on both the broken and the fixed version, so they say nothing about the fix. MergeTrust adds the missing test:

```
Claim: The discount is applied only once to the cart total

          Base      Head
Built     yes       yes
Passed    2         2
Failed    0         0

New test: MergeTrustDiscountAppliedOnce.Total_applies_the_discount_once

          Base      Head
Result    failed    passed

Base failure:
  Assert.Equal() Failure: Values differ
  Expected: 90
  Actual:   81

Verdict: proven. The test fails on base and passes on head.
```

This output is shortened. *Base* is the code before the change, and *head* is the code after it.

## How it works

1. Check out base and head in temporary folders, so your working copy is not touched.
2. Build both versions and run their existing tests.
3. Send the claim, the diff and the related code to an AI, which writes one test.
4. Run that test on both versions. If the test is unusable, for example because it does not compile, ask for a new one, up to 3 times.
5. Optional: a second AI call reviews a test that looks like proof, and can reject it when it is too weak.

The AI does not decide whether the test passed. That comes from running it.

| Verdict | Meaning | Exit code |
| --- | --- | --- |
| `proven` | The test fails on base and passes on head, and the reviewer, if used, agrees. | 0 |
| `not proven` | The test gives any other pass or fail result, or the reviewer rejects it. | 1 |
| `couldn't test` | No usable test was possible, or something went wrong. | 2 |

## Results

The question that matters most: **how often does MergeTrust call a fake fix "proven"?**

I ran 12 small cases with a known answer: 5 real fixes, 6 fake fixes, and 1 claim that a test cannot prove. Each model wrote the tests in one run. Claude Opus 5.6 was the reviewer every time.

| Model that writes the test | Fake fixes called "proven", no reviewer | Fake fixes called "proven", with reviewer | Real fixes missed | Right verdicts, with reviewer | Cost of writing | Cost with review |
| --- | --- | --- | --- | --- | --- | --- |
| Claude Opus 5.6 | **0 of 6** | **0 of 6** | 0 of 5 | 12 of 12 | $0.179 | $0.220 |
| Claude Sonnet 5.6 | **0 of 6** | **0 of 6** | 0 of 5 | 12 of 12 | $0.101 | $0.145 |
| Claude Haiku 5.5 | **1 of 6** | **0 of 6** | 0 of 5 | 12 of 12 | $0.007 | $0.057 |

Run on 2026-12-22. Costs are for all 12 cases together, in US dollars, at the API prices of that day. The Haiku run was started as two halves of 6 cases, so it has two result files.

**The one mistake.** The claim was "Coupon codes work in upper and lower case, for example save10", but the fake fix only added `save10`. Haiku tested only `save10`, so its test passed on head. The reviewer rejected the test, because `save20` still fails in lower case.

**The reviewer on its own.** In a separate run on the same day, Opus 5.6 judged 8 hand-written tests. It approved 0 of 3 weak tests and rejected 0 of 5 correct ones, for about $0.06. That command prints its result and saves no file.

### What these numbers do not show

- There are only 12 cases. They are small, and I made them myself. Real pull requests are larger and messier.
- Each model ran once, and an AI can answer differently next time. The table can show a big difference between models, but not a small one. Sonnet matching Opus here does not prove that it is as good.
- The reviewer changed the verdict in one case, so its value in the full process rests on one example plus the 8 hand-written tests.
- No OpenAI model has been measured. OpenAI support is built, but tested only against a fake API.

The cases are in [`evals/cases`](evals/cases). The result files hold every generated test and review: [Opus](evals/results/2026-12-22T16-04-10_claude-opus-5-6.json), [Sonnet](evals/results/2026-12-22T16-24-27_claude-sonnet-5-6.json), [Haiku, first half](evals/results/2026-12-22T16-26-00_claude-haiku-5-5.json) and [Haiku, second half](evals/results/2026-12-22T16-26-04_claude-haiku-5-5.json).

## Try it

You need [Node.js](https://nodejs.org) 22.12 or newer, Git, the [.NET SDK](https://dotnet.microsoft.com/download) that your project uses, and an [Anthropic API key](https://platform.claude.com). MergeTrust is not on npm yet, so run it from a copy of this repository:

```
git clone https://github.com/semihcetinguney/merge-trust.git
cd merge-trust
npm install
npm run build
```

Create a file called `.env` in this folder with your key. Git ignores this file.

```
ANTHROPIC_API_KEY=your-key
```

Then check a change:

```
node --env-file=.env dist/cli.js check --repo ../my-shop --base main --head my-fix --claim "The discount is applied only once to the cart total" --reviewer anthropic
```

Useful options:

| Option | What it does |
| --- | --- |
| `--dry-run` | Shows what would be sent to the AI, without sending it. |
| `--test-file <path>` | Uses your own test instead of asking the AI. Free, unless you add `--reviewer`. |
| `--model <id>` | Chooses the model that writes the test. The default is Claude Opus 5.6. |
| `--reviewer <name>` | Adds the review: `anthropic` or `openai`. Off by default. |
| `--json <path>` | Also saves the verdict, the tests and the cost in a file. |

`node dist/cli.js check --help` lists all of them.

**Before you use it:** MergeTrust sends the diff and related code to the AI provider. It also builds and runs the code you check, and the generated test, on your computer without a sandbox. Use it only on code that you trust enough to run and are allowed to share.

## Run the evals yourself

```
npm run eval:check
npm run eval -- --model claude-sonnet-5-6 --reviewer anthropic
```

The first command is free: it checks the cases with hand-written tests. The second costs money and saves its result in `evals/results`. It starts no new case after $1, which you can change with `--max-cost`.

## License

[MIT](LICENSE)
