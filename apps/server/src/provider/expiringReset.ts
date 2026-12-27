import type { ServerProviderResetCredits } from "@t3tools/contracts/providerUsageLimits";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as DateTime from "effect/DateTime";

export type ExpiringReset = NonNullable<ServerProviderResetCredits["expiring"]>[number];
export interface ResetAttempt {
  readonly accountId: string;
  readonly credit: ExpiringReset;
  readonly requestId: string;
  /** Re-check the setting and live route after any queueing or network I/O. */
  readonly enabled: Effect.Effect<boolean>;
  /** Only a request past preflight can yield a final provider refusal. */
  readonly onDispatch: Effect.Effect<void>;
}

export const beginResetDispatch = Effect.fn("beginResetDispatch")(function* (
  attempt: ResetAttempt,
) {
  if (!(yield* attempt.enabled)) return false;
  const left = Date.parse(attempt.credit.expiresAt) - DateTime.toEpochMillis(yield* DateTime.now);
  if (!(left > 0 && left <= 120_000)) return false;
  yield* attempt.onDispatch;
  return true;
});

export function matchesCredit(attempt: ResetAttempt, live: ServerProviderResetCredits | undefined) {
  return (
    live?.expiring?.some(
      (c) =>
        c.creditId === attempt.credit.creditId &&
        c.expiresAt === attempt.credit.expiresAt &&
        c.kind === attempt.credit.kind &&
        c.remaining === attempt.credit.remaining,
    ) === true
  );
}

const CREDIT_REDEEM_NAMESPACE = new Uint8Array([
  0x6f, 0x1c, 0x2a, 0x9e, 0x2d, 0x4b, 0x4c, 0x1e, 0x9a, 0x7f, 0x3b, 0x8d, 0x5e, 0x0c, 0x1a, 0x42,
]);

// UUIDv5 per account and credit also deduplicates retries across T3 environments.
export const creditRedeemRequestId = Effect.fn("creditRedeemRequestId")(function* (
  accountId: string,
  creditId: string,
) {
  const digest = yield* Digest.Digest;
  const name = new TextEncoder().encode(`${accountId}:${creditId}`);
  const input = new Uint8Array(CREDIT_REDEEM_NAMESPACE.length + name.length);
  input.set(CREDIT_REDEEM_NAMESPACE);
  input.set(name, CREDIT_REDEEM_NAMESPACE.length);
  const bytes = (yield* digest.digest(Digest.sha1, input).pipe(Effect.orDie)).slice(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Hex.encode(bytes);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
});
