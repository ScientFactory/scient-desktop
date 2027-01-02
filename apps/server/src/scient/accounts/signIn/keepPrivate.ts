// oxlint-disable effecttsgo/node-builtin-import -- Opaque hand-off ids use the operating system CSPRNG.
import type { AccountId } from "@t3tools/contracts/scient/accounts";
import type { PreviewAutomationStatus } from "@t3tools/contracts/previewAutomation";
import type { PreviewTabId } from "@t3tools/contracts/preview";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as NodeCrypto from "node:crypto";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { AccountsService } from "../AccountsService.ts";

/** How soon a held tab is tried again. */
export const PrivacyRetryMs = Context.Reference<number>("scient/accounts/PrivacyRetryMs", {
  defaultValue: () => 2_000,
});
/** A tab never closed is tried again less often the longer it holds, down to this. */
const SLOWEST_RETRY_MS = 30_000;

/** A targeted status shows its tab, or that it has none (`tabId: null`, no `tabs`). */
export const showsTab = (status: PreviewAutomationStatus, tabId: PreviewTabId) =>
  status.tabId === tabId || status.tabs?.some((tab) => tab.tabId === tabId) === true;

/**
 * Keeps a tab private and the person's, with a hand-off asking them to `reason`, until `settle`
 * works. With `close`: tried every 2 s, then `close` when their wait is up (a failed close waits
 * again). Without (their own tab): only `settle` ends it, tried less often up to every 30 s.
 * With `gone`: a tab the browser says is gone has nothing left to keep private.
 */
export const keepPrivateUntil = Effect.fn("AccountsAgent.keepPrivateUntil")(function* (input: {
  readonly tabId: PreviewTabId;
  readonly threadId: ThreadId;
  readonly accountId: AccountId;
  readonly accountName: string;
  readonly site: string;
  readonly reason: string;
  readonly waitMs: number;
  readonly settle: Effect.Effect<boolean>;
  readonly gone?: Effect.Effect<boolean>;
  readonly close?: Effect.Effect<boolean>;
  /** Shows the tab to the person when the hand-off appears. */
  readonly show: Effect.Effect<void>;
}) {
  const firstRetryMs = yield* PrivacyRetryMs;
  const { gone } = input;
  const settle = gone
    ? input.settle.pipe(Effect.flatMap((done) => (done ? Effect.succeed(true) : gone)))
    : input.settle;
  if (yield* settle) return true;
  const accounts = yield* AccountsService;
  const attemptId = `held:${NodeCrypto.randomUUID()}`;
  yield* accounts.setAttempt({
    attemptId,
    threadId: input.threadId,
    tabId: input.tabId,
    accountId: input.accountId,
    state: "person",
  });
  const handoffId = NodeCrypto.randomUUID();
  const publish = Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis;
    yield* accounts.setHandoff(
      {
        handoffId,
        threadId: input.threadId,
        accountId: input.accountId,
        accountName: input.accountName,
        site: input.site,
        tabId: input.tabId,
        kind: "other",
        reason: input.reason,
        startedAt: DateTime.formatIso(DateTime.makeUnsafe(startedAt)),
        expiresAt: DateTime.formatIso(DateTime.makeUnsafe(startedAt + input.waitMs)),
      },
      input.show,
    );
  });
  yield* publish;
  const { close } = input;
  const hold =
    close === undefined
      ? Effect.gen(function* () {
          for (let retryMs = firstRetryMs; ; retryMs = Math.min(retryMs * 2, SLOWEST_RETRY_MS)) {
            yield* Effect.sleep(retryMs);
            if (yield* settle) return;
          }
        })
      : Effect.gen(function* () {
          for (;;) {
            for (let poll = 0; poll < input.waitMs / firstRetryMs; poll++) {
              yield* Effect.sleep(firstRetryMs);
              if (yield* accounts.handoffCancelled(handoffId)) break;
              if (yield* settle) return;
            }
            if (yield* close) return;
            yield* publish;
          }
        });
  yield* Effect.forkDetach(
    hold.pipe(
      Effect.ensuring(
        Effect.all([accounts.removeHandoff(handoffId), accounts.removeAttempt(attemptId)]),
      ),
    ),
  );
  return false;
});
