import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { antigravityAccountFingerprint, antigravitySummaryWindows } from "./antigravityHubQuota.ts";

const at = (iso: string) => DateTime.toEpochMillis(DateTime.makeUnsafe(iso));

describe("Antigravity hub quota summary", () => {
  it.effect("omits rolling resets for untouched buckets and keeps used ones", () =>
    Effect.gen(function* () {
      const windows = yield* antigravitySummaryWindows(
        {
          groups: [
            {
              buckets: [
                {
                  bucketId: "3p-5h",
                  window: "5h",
                  remainingFraction: 1,
                  resetTime: "2026-10-21T15:16:05Z",
                },
                {
                  bucketId: "gemini-weekly",
                  window: "weekly",
                  remainingFraction: 0.9620177,
                  resetTime: "2026-10-28T08:29:53Z",
                  description: "You have used some of your weekly limit.",
                },
              ],
            },
          ],
        },
        at("2026-10-21T10:16:04Z"),
      );
      expect(windows).toEqual([
        {
          id: "3p-5h",
          label: "Claude & GPT (shared) · 5-hour",
          kind: "session",
          usedPercent: 0,
          windowDurationMins: 300,
        },
        {
          id: "gemini-weekly",
          label: "Gemini · Weekly",
          kind: "weekly",
          usedPercent: expect.closeTo(3.79823, 4),
          resetsAt: "2026-10-28T08:29:53.000Z",
          windowDurationMins: 10080,
        },
      ]);
    }),
  );

  it.effect("treats resets within 60 seconds of a full window as rolling", () =>
    Effect.gen(function* () {
      const windows = yield* antigravitySummaryWindows(
        {
          buckets: [
            {
              bucketId: "before",
              window: "5h",
              remainingFraction: 1,
              resetTime: "2026-10-21T15:15:05Z",
            },
            {
              bucketId: "after",
              window: "5h",
              remainingFraction: 1,
              resetTime: "2026-10-21T15:17:05Z",
            },
          ],
        },
        at("2026-10-21T10:16:04Z"),
      );
      expect(windows.map(({ id, resetsAt }) => ({ id, resetsAt }))).toEqual([
        { id: "before", resetsAt: undefined },
        { id: "after", resetsAt: "2026-10-21T15:17:05.000Z" },
      ]);
    }),
  );

  it.effect("labels Argon and Carbon apart and skips disabled or empty buckets", () =>
    Effect.gen(function* () {
      const windows = yield* antigravitySummaryWindows(
        {
          groups: [
            {
              displayName: "Gemini 4 Argon",
              buckets: [
                { bucketId: "gemini-argon-wtu-weekly", window: "weekly", remainingFraction: 0.6 },
              ],
            },
            {
              displayName: " ",
              buckets: [
                { bucketId: "gemini-carbon-5h", window: "5h", remainingFraction: 0.8 },
                { bucketId: "gemini-5h", window: "5h", remainingFraction: 2 },
                { bucketId: "disabled", remainingFraction: 0, disabled: true },
                { bucketId: "missing" },
              ],
            },
          ],
        },
        at("2026-10-21T10:16:04Z"),
      );
      expect(windows.map(({ id, label, usedPercent }) => ({ id, label, usedPercent }))).toEqual([
        { id: "gemini-argon-wtu-weekly", label: "Gemini 4 Argon · Weekly", usedPercent: 40 },
        {
          id: "gemini-carbon-5h",
          label: "Gemini Carbon · 5-hour",
          usedPercent: expect.closeTo(20, 6),
        },
        { id: "gemini-5h", label: "Gemini · 5-hour", usedPercent: 0 },
      ]);
    }),
  );

  it.effect("names one Google account the same way from every sign-in", () =>
    Effect.gen(function* () {
      const a = yield* antigravityAccountFingerprint({ id: "google-user-1" });
      const b = yield* antigravityAccountFingerprint({ id: "google-user-1" });
      const other = yield* antigravityAccountFingerprint({ id: "google-user-2" });
      expect(a).toMatch(/^[0-9a-f]{64}$/);
      expect(b).toBe(a);
      expect(other).not.toBe(a);
    }).pipe(Effect.provide(NodeCrypto.layer)),
  );
});
