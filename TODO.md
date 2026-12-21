# To do

## Before publishing

- [ ] Make the package work as a normal CLI:
  - Remove the `hello` script (`tsx --env-file=.env src/hello.ts`) from `package.json`, and delete `src/hello.ts`. They only test the API key during development.
  - Check that the installed `mergetrust` command runs without `tsx` or `--env-file`, and reads `ANTHROPIC_API_KEY` from the user's own environment.
