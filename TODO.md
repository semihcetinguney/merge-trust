# To do

## Before publishing

- [x] Make the package work as a normal CLI:
  - Remove the `hello` script (`tsx --env-file=.env src/hello.ts`) from `package.json`, and delete `src/hello.ts`. They only test the API key during development.
  - Check that the installed `mergetrust` command runs without `tsx` or `--env-file`, and reads `ANTHROPIC_API_KEY` from the user's own environment.
  - Add a `files` list to `package.json`, so that `evals/` and other development files stay out of the npm package.
- [x] Run all 16 eval cases once more, and update the scores in the README.
- [x] Change "Try it" in the README to `npm install -g merge-trust` and the `mergetrust` command, and remove "not on npm yet". Do this right before publishing, because npm shows the README from inside the package.

## After the base and head test runs work

- [x] Add `mergetrust check --pr <url>` as a shortcut for the other options:
  - Get the repo, base commit and head commit from the pull request.
  - Use the pull request title as the claim, unless `--claim` is given.
- [ ] Let `--pr` work with private repositories. This needs a GitHub token, which must stay out of the environment of `dotnet` and out of the output.
