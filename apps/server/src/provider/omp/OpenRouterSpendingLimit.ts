import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

/**
 * OpenRouter refuses a request over a spending limit with a 403 whose message ends in these
 * figures, for workspace, member and key limits alike:
 * https://openrouter.ai/docs/api_reference/errors-and-debugging#budget-errors
 */
const SPENT_LIMIT =
  /(\$\d[\d,]*(?:\.\d+)?) of (\$\d[\d,]*(?:\.\d+)?) used; (?:does not reset|resets (\S+?))\.?\s*$/u;

export interface OpenRouterSpendingLimit {
  readonly message: string;
  /** ISO time the limit resets; absent when it never does or the text gives no readable time. */
  readonly resetAt?: string;
}

/**
 * The spending limit set in OpenRouter that stopped a turn, or undefined for any other failure.
 * The provider's own text speaks of a "workspace" and an "org admin" without naming OpenRouter.
 */
export function openRouterSpendingLimit(
  provider: string | undefined,
  detail: string | undefined,
): OpenRouterSpendingLimit | undefined {
  if (provider !== "openrouter" || detail === undefined) return undefined;
  const match = SPENT_LIMIT.exec(detail);
  if (match === null) return undefined;
  const [, used, limit, resets] = match;
  const resetAt =
    resets === undefined
      ? undefined
      : Option.getOrUndefined(DateTime.make(resets).pipe(Option.map(DateTime.formatIso)));
  return {
    message: `OpenRouter spending limit reached (${used} of ${limit} used).`,
    ...(resetAt === undefined ? {} : { resetAt }),
  };
}
