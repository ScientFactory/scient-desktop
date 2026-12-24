/**
 * How a transcription job ended: one `transcription.job.finished` per job, with its engine, closed
 * failure code and wall time. Never its file, language, words or text.
 */
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { AnalyticsService } from "./AnalyticsService.ts";

export interface TranscriptionJobFacts {
  readonly stage: string;
  readonly engine: string;
  /** A failed job's `error.code`, such as `tool-unavailable` or `decode-failed`. */
  readonly failureCode?: string | undefined;
  /** When the job started, by Effect's clock; its wall time is measured from here. */
  readonly startedAt: number;
  /** It continued an interrupted revision rather than starting over. */
  readonly resumed?: boolean;
  /** An agent started it, not the person. */
  readonly byAgent: boolean;
  /** A lesson's job, whose notes follow. */
  readonly lesson: boolean;
  readonly subtitleMode?: string | undefined;
  /** It failed before its job existed: preparing the decoder, model or engine. */
  readonly beforeJob?: boolean;
}

/**
 * Resolves analytics once, where the service is built: jobs run in a narrower context. The
 * recorder never fails or delays the job.
 */
export const makeTranscriptionJobRecorder = Effect.map(
  Effect.serviceOption(AnalyticsService),
  (analytics) =>
    (facts: TranscriptionJobFacts): Effect.Effect<void> =>
      Option.match(analytics, {
        onNone: () => Effect.void,
        onSome: (service) =>
          Effect.flatMap(Clock.currentTimeMillis, (now) =>
            service.record("transcription.job.finished", {
              stage: facts.stage,
              engine: facts.engine,
              ...(facts.failureCode === undefined ? {} : { failureCode: facts.failureCode }),
              durationMs: Math.max(0, now - facts.startedAt),
              ...(facts.resumed === undefined ? {} : { resumed: facts.resumed }),
              byAgent: facts.byAgent,
              lesson: facts.lesson,
              ...(facts.subtitleMode === undefined ? {} : { subtitleMode: facts.subtitleMode }),
              ...(facts.beforeJob === true ? { beforeJob: true } : {}),
            }),
          ).pipe(Effect.ignoreCause),
      }),
);
