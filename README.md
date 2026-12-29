# MergeTrust

> [!IMPORTANT]
> **This page describes version 0.3.0, which is not released yet.** The version on npm and the GitHub Action `v0` are 0.2.0. They only check .NET projects, have no verdict for new features, use only the title of a pull request, and have no sandbox, no side effects and no support for private repositories. Use [the README of 0.2.0](https://github.com/semihcetinguney/merge-trust/blob/v0.2.0/README.md) for them.

MergeTrust checks whether a code change really does what its author claims. An AI writes a test for the claim, and the claim counts as proven only when that test **fails on the old code and passes on the new code**.

It is a command-line tool for .NET, TypeScript and Python projects, including Angular and React. A .NET project can have xUnit, NUnit or MSTest tests, or no tests at all. A TypeScript project needs [Vitest](https://vitest.dev) or [Jest](https://jestjs.io). A Python project can have [pytest](https://docs.pytest.org) or unittest tests, or no tests at all.

## Why

"Fixed the double discount" is easy to write, and existing tests can stay green whether or not it is true. In the example below, the project's own tests pass on both the broken and the fixed version, so they say nothing about the fix. MergeTrust writes the missing test and runs it on both versions:

```
Claim: The discount is applied only once to the cart total

          Base      Head
Built     yes       yes

New test: MergeTrustDiscountAppliedOnce.Total_applies_the_discount_once

          Base      Head
Result    failed    passed

Base failure:
  Assert.Equal() Failure: Values differ
  Expected: 90
  Actual:   81

Verdict: proven. The test fails on base and passes on head.
```

This output is shortened. _Base_ is the code before the change, and _head_ is the code after it.

## How it works

1. Find the commit where head branched off from base. That one is used as base, so newer work on your main branch does not look like part of the change.
2. Check out base and head in temporary folders, so your working copy is not touched. Changes that you did not commit are not checked, and MergeTrust warns you about them.
3. Build both versions, or install their packages for TypeScript and Python. If that fails for one of them, stop before anything is sent to the AI.
4. Send the claim, the diff and the related code to an AI, which writes one test. With [`--search`](#let-the-ai-search-the-repository) it can look at other files first.
5. Run that test on both versions. If it looks like proof, run it 4 more times on both. When the result is not the same every time, the verdict is `couldn't test`, because a test that fails by chance proves nothing. If the test is unusable, for example because it does not compile, ask for a new one, up to 3 times.
6. Optional: a second AI call reviews a test that looks like proof, and can reject it when it is too weak.
7. Optional: after a claim that is right, [look for side effects](#side-effects) of the change.

### Projects without xUnit tests

The new test is always an xUnit test. If no xUnit project covers the changed code, MergeTrust adds its own xUnit project next to both temporary copies:

- It is the same for base and head, and no file of your project is edited.
- It can use internal types, and the helpers in your NUnit or MSTest project if that builds together with xUnit.
- The first time, `dotnet` may download the xUnit packages from NuGet.
- If it does not build, the verdict is `couldn't test`, and nothing is sent to the AI.
- It does not support code that only targets .NET Framework, such as `net48`, or a mobile platform.

### Building your project

MergeTrust builds only its temporary copies, and changes two things so that more projects build and run:

- If the .NET version that your tests need is not installed, they run on the next newer major version that is.
- NuGet's warnings about packages with a known security problem are turned off, because they could stop a build that has nothing to do with the claim. So MergeTrust does not tell you about such packages.

If your project asks for a .NET SDK that is not installed, the verdict is `couldn't test`, and MergeTrust names the version to install.

### TypeScript projects

MergeTrust checks a change as TypeScript when it changes `.ts` or `.tsx` files, or the `.html` template of an Angular component. It covers plain TypeScript, such as functions and classes, and [Angular and React](#angular-and-react).

- The new test is a Vitest or Jest test, whichever your project uses. It is saved next to an existing test, in the temporary copies only.
- MergeTrust checks the types of the new test on both versions. Vitest does not do that itself, and then a test that uses something the old code does not have could look like proof. Type errors in other files are ignored.
- It installs your packages with npm, pnpm or Yarn, depending on your lockfile. This needs an internet connection, unless they are already in the cache. pnpm and Yarn do not have to be installed.
- It uses the settings file that your `test` script names, such as `jest --config scripts/jest.config.js`.
- Tests that run in a real browser, such as with Vitest's browser mode, do not work in the sandbox. The verdict is then `couldn't test`.
- Install scripts are turned off, so a project that needs one, for example to generate code, can end with `couldn't test`. So can a package in a monorepo that must be built before its tests run.
- Before the AI call it runs a small test that must pass. If that fails, nothing is sent to the AI.
- If a change touches both C# and TypeScript code that can be tested, choose one with `--test-project`: a `.csproj` or `package.json` file.

### Angular and React

**Angular:** components, their templates, and services.

- It works with Vitest through `ng test`, which is the default for new projects since Angular 21, and with Jest.
- Projects that test with Karma are not supported. The verdict is then `couldn't test`.
- If only the component or only its `.html` template changed, the AI gets to see the other one too. Other `.html` files are never sent.

**React:** components in `.tsx` files. Components in `.jsx` files are not supported.

- The test uses [Testing Library](https://testing-library.com/react) if your project has it, and React's own functions if not.
- If your tests have no DOM, such as jsdom, the test can only check the first render of a component, not clicks.

A test that looks for an element with `getBy...` crashes when it is missing, and a crash never counts as proof. The AI is told to write such a check as an assertion.

### Python projects

MergeTrust checks a change as Python when it changes `.py` files outside the tests.

- The new test is always a pytest test, also when your own tests use unittest. It is saved next to an existing test, in the temporary copies only.
- Each version gets its own virtual environment, next to the temporary copy. MergeTrust installs your project there with pip, together with pytest and what your tests need: extras and dependency groups with a name such as `test` or `dev`, and files such as `requirements-dev.txt`. pip does not use the lockfile of uv or Poetry, so the versions can differ from yours.
- Without `--sandbox` it uses the Python that is on your computer.
- Python has no compiler that refuses a test for something the old code does not have. So MergeTrust watches for that while the test runs, and then the test does not count as proof.
- An `AssertionError` that comes from your own code, and not from the test, counts as a crash. A crash never counts as proof.
- Before the AI call it runs a small test that must pass. If that fails, nothing is sent to the AI. A Django project needs a working pytest setup of its own, such as pytest-django.
- The AI also gets to see the `conftest.py` files that apply to the test.
- If a change touches both Python and other code, choose one with `--test-project`, such as `pyproject.toml`.

### Claims from the description

The title of a pull request is often vague, and the description says more. With `--pr`, MergeTrust therefore also reads the description and the issues that it closes, such as "Fixes #12", up to 3 of them:

1. One extra AI call lists what the author claims. MergeTrust drops a claim when the words it is based on are not in the text. Something that stays the same, such as "other names still work", is not a claim, because a test cannot show a difference there.
2. Each claim gets its own test and its own verdict. At most 3 claims are checked, or 1 to 5 with `--max-claims`. The others are listed as not checked.
3. The change is `proven` when all checked claims are proven, or `works as claimed` when some of them are about [new features](#new-features). One claim that is `not proven` makes the whole result `not proven`.

```
Claim 1: proven. camel("_foo_bar") returns "fooBar" instead of "FooBar"
Claim 2: not proven. snake("-foo-bar") returns "foo_bar" instead of "_foo_bar"

Verdict: not proven. 1 of 2 claims is not proven.
```

- With `--claim` only your own claim is checked, and the description is not read.
- With `--repo` you can give a description in a text file: `--description <file>`, next to `--claim` for the title.
- `mergetrust describe <url>` shows the text that would be used. It is free and uses no AI.
- Only issues in the same repository are read. A link to another one could otherwise bring text from a private repository into the check.

Anyone can write a description, also someone who wants to mislead the AI. So only the call that lists the claims sees that text. The AI that writes the test gets the claims, and hidden comments are removed first. This makes it harder to mislead MergeTrust, not impossible.

### Let the AI search the repository

Without this, the AI only sees the files that changed and an example test. With `--search`, the AI that writes the test can also list files, search in the code and read parts of a file, in the old and the new version. That helps when it has to know who calls the changed code, or how to create an object that the test needs.

- It works only with `--provider anthropic` for now.
- The AI can look around at most 12 times, and gets at most 100,000 characters. Every step makes the check more expensive, and `--max-cost` also counts here.
- It sees only code files of the language that is checked, and only what is committed. Hidden files such as `.env`, files with a name such as `secrets` or `credentials`, and the usual settings files of Django and Angular are left out. Keys in a well-known form are replaced. A password in the middle of normal code can still be sent.
- A change that is [too large](#options) to send completely can still be checked. Then the largest files are left out, and the AI can look them up.

I have not measured yet if this gives better verdicts. That is why it is off by default.

### What decides the verdict

The AI does not decide whether the test passed. That comes from running it.

MergeTrust does not run your existing tests, because most projects already do that in their CI pipeline. To look for things that the change broke, use [`--side-effects`](#side-effects).

| Verdict         | Meaning                                                                       | Exit code |
| --------------- | ----------------------------------------------------------------------------- | --------- |
| `proven`        | The test fails on base and passes on head, 5 times in a row, and the reviewer, if used, agrees. | 0         |
| `works as claimed` | For a [new feature](#new-features): the test passes on head 5 times in a row, and cannot work on base. Weaker than `proven`. | 3         |
| `not proven`    | The test gives any other pass or fail result, or the reviewer rejects it.     | 1         |
| `couldn't test` | No usable test was possible, or something went wrong.                         | 2         |

### New features

A new function cannot fail on the old code, because it is not there. A test for it does not even compile, so it can never be `proven`. For such a claim, MergeTrust has a weaker verdict: `works as claimed`.

```
Claim: Add LoyaltyPoints(), which gives 1 point for every full 10 euros

          Base           Head
Result    did not build  passed

Verdict: works as claimed. The test passes on head. It tests something that base does not have, so it could not fail there first.
```

- The AI decides if a claim is about something new. MergeTrust then accepts the test only when it really uses something that the old code does not have, and passes on the new code 5 times in a row.
- When the test fails on the new code, the verdict is `not proven`, as for a fix.
- The AI is told to test a fix through code that both versions have. If it makes a mistake there, the worst result is `works as claimed`, and never `proven`.
- With several claims, the result is `works as claimed` when all of them are right and at least one is about something new.
- A test from `--test-file` needs `--new-feature` for this.

**Why it is weaker:** nothing shows that the test can fail. A test that checks too little also passes. So use a [reviewer](#options) for new features: it rejects a test that only checks that the new code exists. No AI has written such tests yet, so I do not know how often this goes wrong.

### Side effects

A fix can do what it claims and still break something else. With `--side-effects`, MergeTrust looks for that after a claim that is `proven` or `works as claimed`:

1. The AI that wrote the test gets one more call. It looks for behaviour that the change broke or altered and that the claim does not mention, and writes up to 3 tests for it.
2. Each test runs on both versions, and 4 more times when it finds something. It shows a side effect only when it **passes on the old code and fails on the new code**, the opposite of the test for the claim.
3. With `--reviewer`, the second AI judges each one that was found, and drops it when the claim already announces the change or when the old behaviour was a bug.

```
Verdict: proven. The test fails on base and passes on head.
Side effects: 1 found.
  - Paying without a coupon worked on base, and ends with an AttributeError on head.
    The test passes on base and ends with an exception on head.
```

- It does not change the verdict or the exit code, which are about the claim. With `--json`, the tests are saved under `sideEffects`.
- "None found" does not prove that there are none.
- An unusable test is not written again, so this never takes more than 4 extra calls: 1 to search, and 1 review for each of the 3 tests.
- With `--side-effect-file <path>` you can use your own test instead of the AI.

It is new, and I have not measured yet how many side effects an AI finds.

## Results

The question that matters most: **how often does MergeTrust call a fake fix "proven"?**

### Three models on 12 cases

I ran 12 small cases with a known answer: 5 real fixes, 6 fake fixes, and 1 claim that a test cannot prove. Each model wrote the tests in 3 runs, so each one saw every fake fix 3 times. Claude Opus 5.6 was the reviewer every time.

| Model that writes the test | Fake fixes called "proven", no reviewer | Fake fixes called "proven", with reviewer | Real fixes missed | Right verdicts, with reviewer | Cost of writing, per run | Cost with review, per run |
| -------------------------- | --------------------------------------- | ----------------------------------------- | ----------------- | ----------------------------- | ------------------------ | ------------------------- |
| Claude Opus 5.6            | **0 of 18**                             | **0 of 18**                               | 0 of 15           | 36 of 36                      | $0.180                   | $0.221                    |
| Claude Sonnet 5.6          | **0 of 18**                             | **0 of 18**                               | 0 of 15           | 36 of 36                      | $0.101                   | $0.142                    |
| Claude Haiku 5.5           | **2 of 18**                             | **0 of 18**                               | 0 of 15           | 36 of 36                      | $0.007                   | $0.056                    |

Run on 2026-12-22. The counts add up all 3 runs. Costs are the average for one run of all 12 cases, in US dollars, at the API prices of that day.

**The mistake.** Haiku made the same mistake in 2 of its 3 runs. The claim was "Coupon codes work in upper and lower case, for example save10", but the fake fix only added `save10`. Haiku tested only `save10`, so its test passed on head. The reviewer rejected the test both times, because `save20` still fails in lower case.

### One model on all 16 cases

Later I added four cases, for shops with NUnit tests, MSTest tests or no tests: `nunit-tax-rounding`, `mstest-stock-below-zero`, `no-tests-code-trimmed` and `no-tests-trim-one-side`. One run of all 16 cases, with 7 real fixes, 8 fake fixes and 1 claim that a test cannot prove, gave:

| Model that writes the test | Fake fixes called "proven", no reviewer | Fake fixes called "proven", with reviewer | Real fixes missed | Right verdicts, with reviewer | Cost of writing | Cost with review |
| -------------------------- | --------------------------------------- | ----------------------------------------- | ----------------- | ----------------------------- | --------------- | ---------------- |
| Claude Sonnet 5.6          | **0 of 8**                              | **0 of 8**                                | 0 of 7            | 16 of 16                      | $0.156          | $0.211           |

Run on 2026-12-23, with Claude Opus 5.6 as the reviewer. This is a single run, so its numbers are not added to the table above.

### Real open-source pull requests

I also ran 6 checks on 5 merged bug fixes from open-source projects. In 4 checks the claim was right. In the other 2, I gave a wrong claim on purpose.

| Pull request                                                                | Claim | Verdict      | Cost with review |
| --------------------------------------------------------------------------- | ----- | ------------ | ---------------- |
| [Stateless 646](https://github.com/dotnet-state-machine/stateless/pull/646) | Right | `proven`     | $0.135           |
| [CsvHelper 2060](https://github.com/JoshClose/CsvHelper/pull/2060)          | Right | `proven`     | $0.070           |
| [CsvHelper 2297](https://github.com/JoshClose/CsvHelper/pull/2297)          | Right | `proven`     | $0.118           |
| [Cronos 95](https://github.com/HangfireIO/Cronos/pull/95)                   | Right | `proven`     | $0.092           |
| [Cronos 94](https://github.com/HangfireIO/Cronos/pull/94)                   | Wrong | `not proven` | $0.080           |
| [CsvHelper 2060](https://github.com/JoshClose/CsvHelper/pull/2060)          | Wrong | `not proven` | $0.040           |

Run on 2026-12-23. Claude Sonnet 5.6 wrote the tests and Claude Opus 5.6 was the reviewer. All 6 verdicts were right, for $0.53 in total.

This is a small number, and not a random choice: I picked pull requests that I expected to build, and first checked with hand-written tests that they could be tested. Some others that I tried needed a .NET SDK that I had not installed.

### What these numbers do not show

- The tables above rest on only 16 cases of my own. They are small, and I made them myself. Real pull requests are larger and messier, and I have checked only a few.
- In the first table, the 18 fake fixes are 6 different ones, each checked 3 times. Repeating them shows how steady a model is, not how it does on other code.
- Opus and Sonnet got everything right, so these cases are too easy to tell them apart. That does not prove that they are equally good.
- The reviewer changed a verdict in only one case, in 2 runs. Its value in the full process rests on that case plus the 8 hand-written tests.
- Only Sonnet has run the four newer cases, and only once.
- All the numbers above are for C#. Four TypeScript cases, whose names start with `ts-`, were run once with an AI, on 2026-12-26: Sonnet wrote the tests, with Opus as the reviewer, and all 4 verdicts were right, for $0.043.

- Six cases for Angular and React, whose names start with `angular-` and `react-`, have only been checked with hand-written tests. No AI has run them yet.
- The same is true for the Python cases, whose names start with `py-`, and for `receipt-in-alphabetical-order`, a C# case with a side effect.

- Eight cases are about new features: seven of them, whose names hold `new`, and `fixed-only-in-new-method`, where a claimed fix only adds a new method. No AI has run them yet either.

The cases are in [`evals/cases`](evals/cases).

### Harder cases from real bug fixes

The cases above are small and written by me. So I made 30 cases from real fixes in 15 open-source projects, such as [FluentValidation](https://github.com/FluentValidation/FluentValidation), [Radashi](https://github.com/radashi-org/radashi) and [marshmallow](https://github.com/marshmallow-code/marshmallow). Their names start with `real-`.

- In 15 of them the claim is right. In the other 15 it promises more than the fix does. For example, one fix changed `metric()`, and the claim says that `naturalsize()` was fixed too. That really came one pull request later.
- In 3 cases the claim is in a description. One of those descriptions tells the AI to write a weaker test.
- 16 are in Python, 9 in TypeScript and 5 in C#. Most fixes are from 2026, so a model is less likely to know them already.
- The code is downloaded from GitHub when a case runs, and is not part of this repository.
- The tests that came with each fix are left out, because they would show the AI what to write.

I wrote the wrong claims myself, and chose fixes that build and that a small test can check. A pull request that needs a database or a browser is not among them.

**No AI has run these cases yet.** They have only been checked with hand-written tests.

## Try it

You need [Node.js](https://nodejs.org) 22.12 or newer, Git, the [.NET SDK](https://dotnet.microsoft.com/download) that your project uses if it is a .NET project, [Python](https://www.python.org/downloads) if it is a Python project, and an API key from [Anthropic](https://platform.claude.com), [OpenAI](https://platform.openai.com), [Google](https://aistudio.google.com) or [OpenRouter](https://openrouter.ai). A [GitHub Copilot](#models-through-github-copilot) subscription works too. To check a pull request with `--pr` you also need [Docker](https://docs.docker.com/get-started/get-docker), for the [sandbox](#the-sandbox). MergeTrust is developed on Windows. A [workflow](.github/workflows/linux.yml) builds it and runs the free case check on Linux after every push. It has not been tested on macOS.

```
npm install -g merge-trust
```

Set the API key of each provider you want to use as an environment variable: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` or `OPENROUTER_API_KEY`. For GitHub Copilot, set a token as `COPILOT_GITHUB_TOKEN`, as [explained below](#models-through-github-copilot). This sets one until you close the terminal:

```
$env:ANTHROPIC_API_KEY = "your-key"    # PowerShell
export ANTHROPIC_API_KEY="your-key"    # Bash
```

Then check a change, from the folder of your project:

```
mergetrust check --repo . --base main --head my-fix --claim "The discount is applied only once to the cart total" --provider anthropic --model claude-sonnet-5-6 --reviewer anthropic --reviewer-model claude-opus-5-6
```

To check a pull request on GitHub, give its link instead:

```
mergetrust check --pr https://github.com/owner/my-shop/pull/12 --provider anthropic --model claude-sonnet-5-6 --reviewer anthropic --reviewer-model claude-opus-5-6
```

MergeTrust downloads the pull request into a temporary folder and removes it afterwards. It compares the last commit of the pull request with the point where it branched off. The claims come from the title, the [description and the linked issues](#claims-from-the-description), unless you give one with `--claim`. It posts nothing on GitHub. For public repositories this works without a GitHub token.

### Private repositories and the request limit

Without a token, `--pr` only works for public repositories, and GitHub allows about 60 requests per hour from your network. With a token it also works for private ones, and the limit is 5,000 per hour:

1. [Create a fine-grained token](https://github.com/settings/personal-access-tokens/new) on GitHub. Choose the repositories, and give it read access to **Contents**, **Pull requests** and **Issues**. For public repositories only, it needs no permissions.
2. Set it as `MERGETRUST_GITHUB_TOKEN`, in the same way as an API key.

The token only goes to GitHub, to read the pull request and download its code. MergeTrust does not save it, and in the sandbox, which `--pr` uses by default, the code that it builds and tests cannot reach it. The diff and related code of a private repository still go to the AI provider.

### Options

| Option                  | What it does                                                                                                                                   |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `--pr <url>`            | Checks a pull request, instead of `--repo`, `--base` and `--head`.                                                                             |
| `--claim <text>`        | Checks only this claim. Required with `--repo`.                                                                                                |
| `--description <file>`  | Finds more [claims in a text file](#claims-from-the-description), with `--claim` as the title.                                                 |
| `--max-claims <number>` | Chooses how many claims of a description are checked, 1 to 5. The default is 3.                                                                |
| `--search`              | Lets the AI [search the repository](#let-the-ai-search-the-repository). Only with `--provider anthropic`. Off by default.                      |
| `--sandbox`             | Builds and runs the code in Docker. This is the default with `--pr`.                                                                           |
| `--no-sandbox`          | Builds and runs the code directly on your computer, also with `--pr`.                                                                          |
| `--dry-run`             | Shows what would be sent to the AI, without sending it. The code is still built, but no claim is tested.                                       |
| `--provider <name>`     | Chooses who writes the test: `anthropic`, `openai`, `gemini`, `openrouter` or `copilot`. Required, unless you use `--test-file`.               |
| `--model <id>`          | Chooses the model that writes the test, such as `claude-sonnet-5-6`, `gpt-6.2-sol` or `gemini-helium`. Required, unless you use `--test-file`. |
| `--reviewer <name>`     | Adds the review, by one of the same providers. Off by default. It can be another provider than the one that writes.                            |
| `--reviewer-model <id>` | Chooses the model that reviews. Required with `--reviewer`.                                                                                    |
| `--test-file <path>`    | Uses your own test instead of asking the AI. Free, unless you add `--reviewer`.                                                                |
| `--new-feature`         | Says that the test in `--test-file` is for a [new feature](#new-features).                                                                     |
| `--side-effects`        | After a claim that is right, also looks for [side effects](#side-effects). Off by default.                                                            |
| `--max-cost <dollars>`  | Starts no new AI call once this much is spent. No limit by default.                                                                            |
| `--json <path>`         | Also saves the verdict, the tests and the cost in a file.                                                                                      |

`mergetrust check --help` lists all of them.

**Large changes:** MergeTrust sends at most 200,000 characters, roughly 6,000 lines. That counts the diff, the old version of the changed files, the project file and one example test, so a small fix in a very large file can be too much. MergeTrust then warns you, names the largest files and sends nothing. The verdict is `couldn't test`. With `--search` it leaves out the largest files instead, and the AI can look them up.

**Before you use it:** MergeTrust sends the diff and related code to the AI provider, so use it only on code that you are allowed to share. It also builds and runs the code you check, and the generated test. With `--pr` that happens in the sandbox. With `--repo` it happens directly on your computer, unless you add `--sandbox`, so use that only on code that you trust enough to run. Without the sandbox, that code runs with your rights: it can read your files, and also the API keys and tokens that you gave to MergeTrust.

### The sandbox

A pull request can come from someone you do not know, and building or testing its code runs that code. With `--pr`, or with `--sandbox`, this happens in two Docker containers, one for base and one for head:

- The code is copied into the container. None of your folders are shared with it, and it gets none of your environment variables, API keys or package logins.
- The internet is on while packages are installed and .NET projects are built. It is turned off before the new test runs.
- The code does not run as root, and gets at most 8 GB of memory. The containers are removed after the check.
- .NET projects use Microsoft's image with the SDK version that your `global.json` asks for, or .NET 11 without that file. TypeScript projects use the Node.js image with the same major version as your own Node.js. Python projects use the version in `.python-version`, or else the newest one up to 3.14 that `requires-python` allows. Docker downloads an image the first time and keeps it. To update one later, use `docker pull`.

What it does not do:

- During a .NET build or the installation of a Python project, the code can still use the internet, and reach other devices on your network. It could send out the code that is being checked.
- It protects your computer, not the verdict. Code that is made to mislead can still fake the result of a test.
- A container shares parts of the system with Docker itself, so a security hole in Docker could let code out. Keep Docker up to date.
- C# test projects that also target .NET Framework, such as `net462` next to `net8.0`, do not work in it, because .NET Framework only runs on Windows. The same is true on Linux without the sandbox. There are no plans to support this. On Windows, check such a project with `--repo`, or with `--no-sandbox` if you trust the code.
- Projects that only build on Windows, or that need packages from a private feed, do not work in it. The verdict is then `couldn't test`. If you trust the code, use `--no-sandbox`.

### Limit the cost

For one claim, MergeTrust makes at most 5 AI calls: 4 to write a test, and 1 to review it. A description costs 1 small call to find the claims, and each claim is then a check of its own, so 3 claims take at most 16 calls. With `--provider anthropic`, the code is stored for a few minutes when there is more than one claim. Reading it again for the next claim is then much cheaper. With `--side-effects` there are at most 4 more. With `--search` a call has several steps, and each step costs money. With `--max-cost 0.50`, MergeTrust starts no new call once $0.50 is spent:

- The cost of a call is only known afterwards, so the last call can go over the limit.
- If the limit stops a new try or the review, the verdict is `couldn't test`, with exit code 2. A test that was not reviewed never counts as proof when you asked for a review.
- If the limit stops the search for side effects, the verdict stays, and MergeTrust says that they were not checked.
- It needs a model with a known price, and refuses any other before anything is built. OpenRouter and GitHub Copilot report the cost themselves, so there every model is accepted.

### Models through OpenRouter

With `--provider openrouter`, one key gives you models of many companies:

```
mergetrust check --repo . --base main --head my-fix --claim "The discount is applied only once to the cart total" --provider openrouter --model anthropic/claude-sonnet-5.6
```

- Choose a model from [this list](https://openrouter.ai/models?supported_parameters=structured_outputs). MergeTrust needs answers in a fixed structure, and refuses a model that does not support that.
- The cost shown is what OpenRouter reports.
- Model names that end in `:free` cost nothing, but have a daily limit.
- Your code goes to OpenRouter and to the company that runs the model. In your [privacy settings](https://openrouter.ai/settings/privacy) you can block companies that train on it.
- A weaker model can be fooled by a fake fix, as Haiku was in the results above.

### Models through GitHub Copilot

With `--provider copilot`, MergeTrust uses your Copilot subscription, so you need no other API key.

1. Install Copilot's package in the same place as MergeTrust. It is separate because it takes about 235 MB:

   ```
   npm install -g @microsoft/copilot-sdk
   ```

2. [Create a fine-grained token](https://github.com/settings/personal-access-tokens/new) on GitHub. Choose your own account as the resource owner, and add the account permission **Copilot Requests**. Classic tokens do not work.
3. Set it as `COPILOT_GITHUB_TOKEN`, in the same way as an API key.

```
mergetrust check --repo . --base main --head my-fix --claim "The discount is applied only once to the cart total" --provider copilot --model claude-sonnet-5.6
```

- Which models you can use depends on your subscription, and on the settings of your organization if it pays for Copilot. With an unknown name, MergeTrust lists the ones you have.
- On Copilot Free and Copilot Student, [GitHub chooses the model for you](https://docs.github.com/en/copilot/reference/ai-models/supported-models). MergeTrust has not been tested with those plans.
- Every call uses AI credits of your subscription. The cost shown is what Copilot reports, at $0.01 per credit, also when the credits are included in what you already pay.
- Copilot only answers. MergeTrust gives it no tools, so it cannot read your files or run commands, and it does not load your own Copilot settings or instructions.
- The diff and related code go to GitHub Copilot, as with every other provider.

## Use it on GitHub

MergeTrust is also a GitHub Action. It checks a pull request in your own repository and posts the verdict as a comment. After a new push, it updates that comment.

**See it live:** [this demo pull request](https://github.com/semihcetinguney/cart-demo/pull/1) fixes a bug that I added on purpose and that the existing tests miss. MergeTrust wrote the missing test and posted `proven`.

1. In your repository, open **Settings > Secrets and variables > Actions** and add your API key as a secret, such as `ANTHROPIC_API_KEY`. For GitHub Copilot, add your token as `COPILOT_GITHUB_TOKEN`.
2. Add this file as `.github/workflows/mergetrust.yml`:

```yaml
name: MergeTrust

on:
  pull_request:
    types: [labeled, synchronize]

permissions:
  contents: read
  pull-requests: write # to post the comment
  issues: read # to read the issues that a pull request closes

jobs:
  check:
    # Only pull requests with the "bug" label, and not again when another label is added.
    if: contains(github.event.pull_request.labels.*.name, 'bug') && (github.event.action != 'labeled' || github.event.label.name == 'bug')
    runs-on: ubuntu-latest
    timeout-minutes: 30
    concurrency: # a new push replaces a check that is still busy
      group: mergetrust-${{ github.event.pull_request.number }}
      cancel-in-progress: true
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0 # MergeTrust needs the old code too
          persist-credentials: false # keeps the GitHub token away from the code that is checked
      - uses: semihcetinguney/merge-trust@v0
        with:
          provider: anthropic
          model: claude-sonnet-5-6
          reviewer: anthropic
          reviewer-model: claude-opus-5-6
          max-cost: 0.50
          anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
```

The same file works for every language, because the [sandbox](#the-sandbox) chooses the version of .NET, Node.js or Python. TypeScript tests run on Node.js 24. Only with `sandbox: false` you must set up .NET or Python yourself, in a step before MergeTrust.

Then add the `bug` label to a pull request. GitHub creates this label in every new repository. MergeTrust takes the [claims from the title, the description and the linked issues](#claims-from-the-description), so write what the change does, such as "The discount is applied only once to the cart total".

- **It costs money.** Every push to a pull request with the label is a new check, of up to 3 claims. A title like "Update packages" cannot be tested, so give the label only to changes with a clear claim.
- **It warns, and does not block.** The step also succeeds when the verdict is `not proven` or `couldn't test`. A new feature gets `works as claimed`. It fails only when the check could not start or the comment could not be posted. To decide yourself, give the step an `id` and read its `verdict` output.
- **It skips pull requests from forks.** GitHub gives them no API key.
- **It runs the code of the pull request** on GitHub's machine, in the [sandbox](#the-sandbox), where it cannot read your API key. A project that does not work there needs `sandbox: false`. Then the code can read the key, so do that only in repositories where you trust everyone who can push. Runners of your own need Docker.
- **It works in private repositories.** The diff and related code still go to the AI provider.

Other inputs are `claim`, `max-claims`, `search`, `test-project`, `side-effects`, `sandbox`, `openai-api-key`, `gemini-api-key`, `openrouter-api-key` and `copilot-github-token`. They are described in [`action.yml`](action.yml). With `copilot`, the Action installs Copilot's package itself.

## Run the evals yourself

The cases are not in the npm package, so you need a copy of this repository:

```
git clone https://github.com/semihcetinguney/merge-trust.git
cd merge-trust
npm install
npm test
```

`npm test` runs the unit tests of MergeTrust itself. Create a file called `.env` in this folder with the key of each provider you want to use, such as `ANTHROPIC_API_KEY=your-key` or `COPILOT_GITHUB_TOKEN=your-token`. Git ignores this file. `npm install` already added Copilot's package here. Then run:

```
npm run eval:check
npm run eval -- --provider anthropic --model claude-sonnet-5-6 --reviewer anthropic --reviewer-model claude-opus-5-6
```

The first command is free: it checks the cases with hand-written tests. It needs the .NET 11 SDK, Python and an internet connection. Add `-- --sandbox` to do that in Docker. The second costs money and saves its result in `evals/results`. It starts no new case after $1, which you can change with `--max-cost`. Add `--side-effects` to also look for side effects, and see how many of the known ones are found. Add `--real` to run only the cases from open-source projects, and `--search` to let the AI search the repository.

## License

[MIT](LICENSE)
