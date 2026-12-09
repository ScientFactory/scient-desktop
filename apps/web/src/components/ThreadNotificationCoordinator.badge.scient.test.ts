import {
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import { threadShellFromProjection } from "@t3tools/shared/orchestrationV2ThreadShell";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vitest";

const NOW = DateTime.makeUnsafe("2026-09-13T07:00:00.000Z");

function compaction(
  silent: boolean,
  status: "completed" | "failed",
): OrchestrationV2ThreadProjection {
  const threadId = ThreadId.make("thread");
  const providerInstanceId = ProviderInstanceId.make("codex");
  const runId = RunId.make("compact-run");
  const messageId = MessageId.make("compact-message");
  const modelSelection = { instanceId: providerInstanceId, model: "gpt-5.4" };
  return {
    thread: {
      id: threadId,
      projectId: ProjectId.make("project"),
      title: "Test thread",
      providerInstanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
      createdBy: "user",
      creationSource: "web",
      createdAt: NOW,
      updatedAt: NOW,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
    runs: [
      {
        id: runId,
        threadId,
        ordinal: 1,
        providerInstanceId,
        modelSelection,
        providerThreadId: null,
        userMessageId: messageId,
        rootNodeId: null,
        activeAttemptId: null,
        status,
        requestedAt: NOW,
        startedAt: NOW,
        completedAt: DateTime.makeUnsafe("2026-09-13T07:01:00.000Z"),
        checkpointId: null,
        contextHandoffId: null,
      },
    ],
    messages: [
      {
        id: messageId,
        threadId,
        runId,
        nodeId: null,
        role: "user",
        createdBy: silent ? "agent" : "user",
        creationSource: silent ? "server" : "web",
        text: "/compact",
        attachments: [],
        streaming: false,
        createdAt: NOW,
        updatedAt: NOW,
        ...(silent ? { idleCompaction: "beforeCacheExpires" as const } : {}),
      },
    ],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    plans: [],
    turnItems: [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [],
    updatedAt: NOW,
  };
}

// The notifier announces the shell's latest run, so a hidden run never notifies.
describe("thread shell compaction runs (Scient)", () => {
  it.each([
    ["a pre-expiry compaction stays hidden", true, "completed", null, "idle"],
    ["a manual compaction shows", false, "completed", "compact-run", "completed"],
    ["a failed pre-expiry compaction shows", true, "failed", "compact-run", "failed"],
  ] as const)("%s", (_, silent, status, latestRunId, shellStatus) => {
    const shell = threadShellFromProjection(compaction(silent, status), () => []);
    expect([shell.latestRunId, shell.status]).toEqual([latestRunId, shellStatus]);
  });
});
