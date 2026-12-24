import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { expect, it } from "vitest";

import { summarizeSectionStatus } from "./sectionStatus";

const quiet = {
  hasActionableProposedPlan: false,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  interactionMode: "default" as const,
  latestRun: {
    runId: "turn-1" as never,
    status: "completed" as const,
    assistantMessageId: null,
    requestedAt: "2026-03-09T10:00:00.000Z",
    startedAt: "2026-03-09T10:00:00.000Z",
    completedAt: "2026-03-09T10:05:00.000Z",
  },
  lastVisitedAt: "2026-03-09T10:06:00.000Z",
  runtime: null,
};
const runtime = {
  status: "running" as const,
  activeRunId: null,
  providerInstanceId: ProviderInstanceId.make("codex"),
  providerName: "Codex",
  lastError: null,
  updatedAt: "2026-03-09T10:00:00.000Z",
};
const working = { ...quiet, runtime };

it("counts a thread waiting on something only the user can do as needing attention", () => {
  const needsAction = {
    ...quiet,
    hasPendingUserInput: true,
    pendingBackgroundTasks: [
      {
        taskId: "login",
        kind: "command" as const,
        awaited: true as const,
        needsUserAction: true as const,
      },
    ],
  };
  expect(summarizeSectionStatus([needsAction, working])).toEqual([
    { kind: "attention", count: 1 },
    { kind: "working", count: 1 },
  ]);
});
