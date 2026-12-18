import {
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  RoomParticipantId,
  RunId,
  ThreadId,
  ThreadRoomId,
  ThreadSectionId,
  TurnItemId,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { layerMemory as SqlitePersistenceMemory } from "../persistence/Sqlite.ts";
import {
  makeRun,
  makeThread,
  runEvent,
  threadCreatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const { threadShellFromProjection } = ProjectionStore;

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

// The thread notifier announces the shell's latest run, so a hidden run never notifies.
describe("thread shell compaction runs (Scient)", () => {
  it.each([
    ["a pre-expiry compaction stays hidden", true, "completed", null, "idle"],
    ["a manual compaction shows", false, "completed", "compact-run", "completed"],
    ["a failed pre-expiry compaction shows", true, "failed", "compact-run", "failed"],
  ] as const)("%s", (_, silent, status, latestRunId, shellStatus) => {
    const shell = threadShellFromProjection(compaction(silent, status));
    expect([shell.latestRunId, shell.status]).toEqual([latestRunId, shellStatus]);
  });
});

const layerTest = Layer.mergeAll(
  ProjectionStore.layer.pipe(Layer.provideMerge(SqlitePersistenceMemory)),
  SqlitePersistenceMemory,
);

const scientShellFields = (shell: OrchestrationV2ThreadShell | undefined) => ({
  latestRunId: shell?.latestRunId,
  status: shell?.status,
  handoffBlocked: shell?.handoffBlocked,
  pendingGuestMessageCount: shell?.pendingGuestMessageCount,
  roomPeople: shell?.roomPeople,
  sectionId: shell?.sectionId,
  conversationImport: shell?.conversationImport,
  forkLineage: shell?.forkLineage,
  latestCompletedAnswer: shell?.latestCompletedAnswer,
});

// The in-memory and database shell builders take Scient's fields from one hook.
it.layer(layerTest)("thread shell Scient fields (Scient)", (it) => {
  it.effect("match between the memory and database shells", () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = DateTime.makeUnsafe("2026-12-18T10:00:00.000Z");
      const later = DateTime.makeUnsafe("2026-12-18T10:05:00.000Z");
      const threadId = ThreadId.make("thread:scient-shell-fields");
      const sourceThreadId = ThreadId.make("thread:scient-shell-fields-source");
      const answerId = MessageId.make("message:scient-shell-fields:answer");
      const importSource = {
        source: "scic" as const,
        exportId: "export-1",
        sourceThreadId: "source-thread",
        packageDigest: `sha256:${"a".repeat(64)}`,
        sourceFormat: "scient-conversation",
        sourceFormatVersion: 1,
        importedAt: "2026-12-18T09:00:00.000Z",
        omissions: [],
      };
      yield* store.apply(
        threadCreatedEvent(
          "event:scient-shell-fields:thread",
          makeThread(threadId, now, {
            sectionId: ThreadSectionId.make("section:research"),
            conversationImport: importSource,
            forkLineage: {
              originThreadId: sourceThreadId,
              baselineAssistantMessageId: null,
              sourceImport: importSource,
            },
            room: {
              id: ThreadRoomId.make("room:scient-shell-fields"),
              host: "connect.example.test",
              createdAt: "2026-12-18T09:30:00.000Z",
              participants: [
                {
                  id: RoomParticipantId.make("participant:joined"),
                  name: "Dana",
                  role: "discuss",
                  invitedAt: "2026-12-18T09:30:00.000Z",
                  expiresAt: "2026-12-25T09:30:00.000Z",
                  joinedAt: "2026-12-18T09:40:00.000Z",
                },
                {
                  id: RoomParticipantId.make("participant:invited"),
                  name: null,
                  role: "watch",
                  invitedAt: "2026-12-18T09:30:00.000Z",
                  expiresAt: "2026-12-25T09:30:00.000Z",
                  joinedAt: null,
                },
              ],
              waiting: [
                TurnItemId.make("turn-item:room:first"),
                TurnItemId.make("turn-item:room:second"),
              ],
            },
          }),
        ),
      );
      const answeredRunId = RunId.make("run:scient-shell-fields:answered");
      const answeredRun = makeRun(threadId, answeredRunId, now, {
        rootNodeId: NodeId.make("node:scient-shell-fields:answered"),
      });
      yield* store.apply(
        runEvent("event:scient-shell-fields:answered", "run.created", answeredRun),
      );
      yield* store.apply({
        id: EventId.make("event:scient-shell-fields:answer"),
        type: "message.updated",
        threadId,
        occurredAt: now,
        payload: {
          createdBy: "agent",
          creationSource: "server",
          id: answerId,
          threadId,
          runId: answeredRunId,
          nodeId: answeredRun.rootNodeId,
          role: "assistant",
          text: "The answer.",
          attachments: [],
          streaming: false,
          createdAt: now,
          updatedAt: now,
        },
      });
      const shells = Effect.gen(function* () {
        const sqlShell = (yield* store.getShellSnapshot()).threads.find(
          (thread) => thread.id === threadId,
        );
        const memoryShell = threadShellFromProjection(yield* store.getThreadProjection(threadId));
        return [scientShellFields(sqlShell), scientShellFields(memoryShell)];
      });

      // A later failed run keeps the earlier answer unread.
      const failedRunId = RunId.make("run:scient-shell-fields:failed");
      yield* store.apply(
        runEvent(
          "event:scient-shell-fields:failed",
          "run.created",
          makeRun(threadId, failedRunId, later, { ordinal: 2, status: "failed" }),
        ),
      );
      const expected = {
        latestRunId: failedRunId,
        status: "failed",
        handoffBlocked: undefined,
        pendingGuestMessageCount: 2,
        roomPeople: [{ id: "participant:joined", name: "Dana" }],
        sectionId: "section:research",
        conversationImport: importSource,
        forkLineage: {
          originThreadId: sourceThreadId,
          baselineAssistantMessageId: null,
          sourceImport: importSource,
        },
        latestCompletedAnswer: {
          turnId: answeredRunId,
          messageId: answerId,
          completedAt: DateTime.formatIso(now),
        },
      };
      expect(yield* shells).toEqual([expected, expected]);

      // A queued follow-up blocks handoff and leaves the answer in place.
      const queuedRunId = RunId.make("run:scient-shell-fields:queued");
      yield* store.apply(
        runEvent(
          "event:scient-shell-fields:queued",
          "run.created",
          makeRun(threadId, queuedRunId, later, { ordinal: 3, status: "queued" }),
        ),
      );
      const queued = {
        ...expected,
        latestRunId: queuedRunId,
        status: "queued",
        handoffBlocked: true,
      };
      expect(yield* shells).toEqual([queued, queued]);
    }),
  );
});
