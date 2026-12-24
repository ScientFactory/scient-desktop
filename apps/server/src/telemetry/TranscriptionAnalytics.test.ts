import { describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { AnalyticsService } from "./AnalyticsService.ts";
import { makeTranscriptionJobRecorder } from "./TranscriptionAnalytics.ts";
import { makeTestAnalytics } from "../../testkit/AnalyticsFixtures.ts";

const facts = {
  stage: "failed",
  engine: "local",
  failureCode: "tool-unavailable",
  startedAt: 1_000,
  resumed: false,
  byAgent: true,
  lesson: false,
};

describe("makeTranscriptionJobRecorder", () => {
  it.effect("never fails the job when analytics fails or is absent", () =>
    Effect.gen(function* () {
      yield* (yield* makeTranscriptionJobRecorder)(facts);
      const failing = yield* makeTranscriptionJobRecorder.pipe(
        Effect.provideService(
          AnalyticsService,
          AnalyticsService.of({
            ...makeTestAnalytics(),
            record: () => Effect.die("analytics unavailable"),
            flush: Effect.void,
          }),
        ),
      );
      yield* failing(facts);
    }),
  );
});
