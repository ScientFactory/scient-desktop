import type { OrchestrationV2ProviderFailure } from "@t3tools/contracts/orchestrationV2";

const INPUT_LIMIT =
  /^The input token count \((\d+)\) exceeds the maximum number of tokens allowed \((\d+)\)\.?$/u;

export const inputLimitAdvice =
  " Check what already ran before continuing. Shorten large messages or files. If the session is full, your next message may start a new session here with selected history. You can also use /compact if available.";

export function antigravityInputLimit(failure: OrchestrationV2ProviderFailure) {
  if (
    failure.class !== "provider_error" ||
    failure.httpStatus !== 400 ||
    failure.code !== "INVALID_ARGUMENT"
  )
    return undefined;
  const message = failure.message;
  const match = INPUT_LIMIT.exec(
    message.endsWith(inputLimitAdvice) ? message.slice(0, -inputLimitAdvice.length) : message,
  );
  if (!match) return undefined;
  const count = Number(match[1]);
  const limit = Number(match[2]);
  return Number.isSafeInteger(count) && Number.isSafeInteger(limit) && limit > 0 && count > limit
    ? { limit, count }
    : undefined;
}
