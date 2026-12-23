import { InvalidArgumentError } from "commander";
import { totalCost, type AICall } from "./check-result.js";
import { PROVIDERS, type ProviderName } from "./providers.js";

// Reads the value of --max-cost.
export function parseDollars(value: string): number {
  const dollars = Number(value);
  if (!Number.isFinite(dollars) || dollars <= 0) throw new InvalidArgumentError("must be a number of dollars above 0.");
  return dollars;
}

// A cost limit only works when the cost of every call is known.
export function requireKnownPrice(provider: ProviderName, model: string): void {
  const { prices } = PROVIDERS[provider];
  // Without a price list, the provider reports the cost itself.
  if (prices && !Object.hasOwn(prices, model)) {
    throw new Error(`The price of "${model}" is not known, so the cost limit would not work. Choose from: ${Object.keys(prices).join(", ")}`);
  }
}

// Says why no new AI call may start, or returns undefined when one may.
// The cost of a call is only known afterwards, so the last call can go over the limit.
export function costLimitProblem(calls: AICall[], maxCost: number | undefined): string | undefined {
  if (maxCost === undefined) return undefined;
  const spent = totalCost(calls);
  if (spent === undefined) return "The cost of an AI call is not known, so --max-cost allows no new one.";
  return spent >= maxCost ? `The cost limit of $${maxCost} was reached.` : undefined;
}
