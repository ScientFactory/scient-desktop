import * as Effect from "effect/Effect";
import type { AnalyticsService } from "./AnalyticsService.ts";
import { userMessageSignals } from "./UserMessageSignals.ts";

/** The websocket owns this best-effort work. A receipt never waits for language detection. */
export const makeClientTurnRecorder = Effect.fnUntraced(function* (
  analytics: Pick<AnalyticsService["Service"], "status" | "record">,
  origin: Readonly<Record<string, unknown>>,
) {
  const scope = yield* Effect.scope;
  return (text: string | undefined) =>
    Effect.gen(function* () {
      const status = yield* analytics.status;
      if (status.effectiveTier === "off" || status.paused) return;
      const language = yield* Effect.tryPromise({
        try: () => import("./UserMessageLanguage.ts"),
        catch: () => "language-detector-unavailable" as const,
      }).pipe(
        Effect.map(({ userMessageLanguage }) => userMessageLanguage(text)),
        Effect.orElseSucceed(() => ({
          messageLanguage: "unknown",
          messageLanguages: [],
          messageLanguageVersion: 1,
        })),
      );
      yield* analytics.record("client.turn.requested", {
        ...origin,
        ...userMessageSignals(text),
        ...language,
      });
    }).pipe(Effect.ignoreCause, Effect.forkIn(scope), Effect.asVoid);
});
