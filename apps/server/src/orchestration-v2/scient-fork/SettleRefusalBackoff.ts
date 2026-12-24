/**
 * Automatic settlement offers threads that `thread.settle` can still refuse (a queued message,
 * background work, a pending request). Without memory, every scheduled sweep would retry and
 * report the same refusal once a minute for as long as the blocker lasts.
 */
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { OrchestrationThreadSettleBlockedError } from "../Errors.ts";

const REFUSED_RETRY_MS = 30 * 60 * 1_000;
const isSettleBlocked = Schema.is(OrchestrationThreadSettleBlockedError);

/** True when automatic settlement failed because `thread.settle` refused the thread. */
export const isSettleRefusal = <E>(cause: Cause.Cause<E>): boolean => {
  // The refusal arrives as the cause of the dispatch error, possibly wrapped again.
  let current: unknown = Option.getOrUndefined(Cause.findErrorOption(cause));
  for (let depth = 0; depth < 4 && typeof current === "object" && current !== null; depth++) {
    if (isSettleBlocked(current)) return true;
    current = "cause" in current ? current.cause : undefined;
  }
  return false;
};

export function makeSettleRefusalBackoff() {
  const refusals = new Map<
    ThreadId,
    { readonly refusedAtMs: number; readonly updatedAtMs: number }
  >();
  return {
    /** Scheduled sweeps skip a refused thread until it changes or the wait passes. */
    holds: (threadId: ThreadId, updatedAtMs: number, nowMs: number): boolean => {
      const refusal = refusals.get(threadId);
      return (
        refusal !== undefined &&
        refusal.updatedAtMs === updatedAtMs &&
        nowMs - refusal.refusedAtMs < REFUSED_RETRY_MS
      );
    },
    record: (threadId: ThreadId, updatedAtMs: number, nowMs: number): void => {
      refusals.set(threadId, { refusedAtMs: nowMs, updatedAtMs });
    },
    retain: (threadIds: ReadonlySet<ThreadId>): void => {
      for (const threadId of refusals.keys()) {
        if (!threadIds.has(threadId)) refusals.delete(threadId);
      }
    },
  };
}
