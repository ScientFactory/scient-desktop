import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import { MessageId, TurnId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { Thread } from "../types";

function makeLatestRun(completedAt: string): NonNullable<Thread["latestRun"]> {
  return {
    runId: "turn-1" as never,
    status: "completed",
    assistantMessageId: null,
    requestedAt: "2026-03-09T10:00:00.000Z",
    startedAt: "2026-03-09T10:00:00.000Z",
    completedAt,
  };
}

// Unread follows Scient's latest completed answer, not the latest run's completion time.
describe("canonical completed-answer sidebar watermark", () => {
  const base = {
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "default" as const,
    runtime: null,
    latestRun: makeLatestRun("2026-03-09T12:00:00.000Z"),
    lastVisitedAt: "2026-03-09T10:04:00.000Z",
  };
  it("treats explicit null as authoritative despite a newer completed run", () => {
    expect(hasUnseenCompletion({ ...base, latestCompletedAnswer: null })).toBe(false);
  });
  it("uses the retained earlier answer rather than the latest run time", () => {
    const answer = {
      turnId: TurnId.make("earlier-run"),
      messageId: MessageId.make("earlier-answer"),
      completedAt: "2026-03-09T10:05:00.000Z",
    };
    expect(hasUnseenCompletion({ ...base, latestCompletedAnswer: answer })).toBe(true);
    const quiet = { ...base, source: { latestRunQuiet: true } };
    expect(hasUnseenCompletion(quiet)).toBe(false);
    expect(hasUnseenCompletion({ ...quiet, latestCompletedAnswer: answer })).toBe(true);
    expect(
      hasUnseenCompletion({
        ...base,
        latestCompletedAnswer: answer,
        lastVisitedAt: "2026-03-09T11:00:00.000Z",
      }),
    ).toBe(false);
  });
});
