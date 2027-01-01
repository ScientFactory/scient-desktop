import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import { AnalyticsService } from "../../../telemetry/AnalyticsService.ts";
import type { CredentialEvents } from "../../../telemetry/CredentialAnalytics.ts";

import type { CodeReaderObservation as ReaderResult } from "./signInCodes.ts";

export type CodeStage =
  | { stage: "detected" }
  | { stage: "offered" }
  | { stage: "lookup"; match: "none" | "single" | "multiple" | "automatic" }
  | {
      stage: "typed";
      via: "automatic" | "selected" | "provided" | "authenticator";
      source: "messages" | "mail" | "outlook" | "whatsapp" | "other";
    };

type Trigger = CredentialEvents["credential.renewal"]["trigger"] | "manual_tab";
type Result = { readonly outcome: string; readonly sourcedCodeTaken?: boolean };

// One summary per engine invocation, even with repeated looks, retries or challenges.
// The observer receives no code, address, page content or candidate object.
export function codeAttempt(now: () => number) {
  let started: number | undefined;
  let matched: number | undefined;
  let offered: number | undefined;
  let typed: number | undefined;
  let match = "unchecked";
  let firstEntry: Extract<CodeStage, { stage: "typed" }> | undefined;
  let retried = false;
  const observe = (event: CodeStage) => {
    const at = now();
    started ??= at;
    if (event.stage === "lookup" && matched === undefined) {
      match = event.match;
      if (match !== "none") matched = at;
    }
    if (event.stage === "offered") offered ??= at;
    if (event.stage === "typed") {
      retried = firstEntry !== undefined;
      firstEntry ??= event;
      typed ??= at;
    }
  };
  function summary(trigger: Trigger, outcome: string, reads: readonly ReaderResult[]) {
    if (started === undefined) return;
    const readers = Object.fromEntries(
      reads.map(({ source, outcome }) => [source + "Read", outcome]),
    );
    return {
      feature: "accounts.code_attempt",
      trigger,
      outcome,
      match,
      ...readers,
      entry: firstEntry?.via ?? "none",
      source: firstEntry?.source ?? "none",
      retried,
      ...(matched === undefined ? {} : { matchMs: matched - started }),
      ...(offered === undefined ? {} : { offerMs: offered - started }),
      ...(typed === undefined ? {} : { entryMs: typed - started }),
      durationMs: now() - started,
    };
  }
  return { observe, summary };
}

export const observeCodeAttempt = Effect.fn("Accounts.observeCodeAttempt")(function* (
  trigger: Trigger,
  readers: { observations: () => readonly ReaderResult[] },
) {
  const clock = yield* Clock.clockWith(Effect.succeed);
  const analytics = Option.getOrUndefined(yield* Effect.serviceOption(AnalyticsService));
  const attempt = codeAttempt(() => clock.currentTimeMillisUnsafe());
  return {
    observe: attempt.observe,
    finish: (exit: Exit.Exit<Result, unknown>) =>
      Effect.suspend(() => {
        if (!analytics) return Effect.void;
        const outcome = Exit.isFailure(exit)
          ? Cause.hasInterruptsOnly(exit.cause)
            ? "cancelled"
            : "error"
          : exit.value.outcome === "signed-in"
            ? "signed_in"
            : exit.value.outcome === "code-rejected"
              ? "rejected"
              : exit.value.sourcedCodeTaken
                ? "passed_step"
                : exit.value.outcome === "needs-user"
                  ? "needs_user"
                  : "unconfirmed";
        const facts = attempt.summary(trigger, outcome, readers.observations());
        return facts ? analytics.record("feature.used", facts).pipe(Effect.asVoid) : Effect.void;
      }).pipe(Effect.ignoreCause()),
  };
});
