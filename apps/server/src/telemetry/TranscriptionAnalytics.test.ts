import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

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
  it.effect("records a finished job by closed facts only", () =>
    Effect.gen(function* () {
      const recorded: Array<readonly [string, unknown]> = [];
      yield* TestClock.adjust("5 seconds");
      const record = yield* makeTranscriptionJobRecorder.pipe(
        Effect.provideService(
          AnalyticsService,
          AnalyticsService.of({
            ...makeTestAnalytics(),
            record: (name, properties) =>
              Effect.sync(() => {
                recorded.push([name, properties]);
                return true;
              }),
            flush: Effect.void,
          }),
        ),
      );
      // The job's own context lacks analytics; the recorder already holds it.
      yield* record(facts);
      const { startedAt: _startedAt, ...sent } = facts;
      expect(recorded).toEqual([["transcription.job.finished", { ...sent, durationMs: 4_000 }]]);
    }),
  );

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
