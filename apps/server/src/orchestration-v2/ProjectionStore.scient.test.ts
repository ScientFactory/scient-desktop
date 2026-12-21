import {
  EventId,
  GuestMessageId,
  GuestShareId,
  IDLE_COMPACTION_TEXT,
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
import * as SqlClient from "effect/sql/SqlClient";

import { layerReaderDatabase, traceSqlRouting } from "../persistence/testkit/SqliteRouting.ts";
import { layerMemory as SqlitePersistenceMemory } from "../persistence/Sqlite.ts";
import {
  makeDynamicToolItem,
  makeRun,
  makeThread,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { packProjectionPage } from "./scient-fork/PackedHistory.ts";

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

const bothShells = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const sqlShell = (yield* store.getShellSnapshot()).threads.find(
      (thread) => thread.id === threadId,
    );
    const memoryShell = threadShellFromProjection(yield* store.getThreadProjection(threadId));
    return [scientShellFields(sqlShell), scientShellFields(memoryShell)];
  });

const messageEvent = (
  eventId: string,
  threadId: ThreadId,
  at: DateTime.Utc,
  message: {
    readonly id: MessageId;
    readonly runId: RunId;
    readonly nodeId: NodeId | null;
    readonly role: "user" | "assistant";
    readonly text: string;
    readonly idleCompaction?: "beforeCacheExpires";
  },
) => ({
  id: EventId.make(eventId),
  type: "message.updated" as const,
  threadId,
  occurredAt: at,
  payload: {
    createdBy: "agent" as const,
    creationSource: "server" as const,
    threadId,
    attachments: [],
    streaming: false,
    createdAt: at,
    updatedAt: at,
    ...message,
  },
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

  it.effect("count guest-share and room messages together", () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = DateTime.makeUnsafe("2026-12-18T11:00:00.000Z");
      const threadId = ThreadId.make("thread:scient-shell-pending");
      const guestMessage = (id: string, status: "pending" | "sent" | "dismissed") => ({
        id: GuestMessageId.make(id),
        text: `Guest ${id}`,
        status,
        submittedAt: "2026-12-18T10:50:00.000Z",
      });
      yield* store.apply(
        threadCreatedEvent(
          "event:scient-shell-pending:thread",
          makeThread(threadId, now, {
            guestShare: {
              id: GuestShareId.make("share:scient-shell-pending"),
              host: "guest.example.test",
              createdAt: "2026-12-18T10:30:00.000Z",
              expiresAt: "2026-12-19T10:30:00.000Z",
              guestName: "Guest",
              messages: [
                guestMessage("guest:pending-1", "pending"),
                guestMessage("guest:sent", "sent"),
                guestMessage("guest:pending-2", "pending"),
                guestMessage("guest:dismissed", "dismissed"),
              ],
            },
            room: {
              id: ThreadRoomId.make("room:scient-shell-pending"),
              host: "connect.example.test",
              createdAt: "2026-12-18T10:30:00.000Z",
              participants: [],
              waiting: [TurnItemId.make("turn-item:room:pending")],
            },
          }),
        ),
      );
      const expected = {
        latestRunId: null,
        status: "idle",
        handoffBlocked: undefined,
        // Two pending guest-share messages plus one waiting room message.
        pendingGuestMessageCount: 3,
        roomPeople: [],
        sectionId: null,
        conversationImport: null,
        forkLineage: null,
        latestCompletedAnswer: null,
      };
      expect(yield* bothShells(threadId)).toEqual([expected, expected]);
    }),
  );

  it.effect("keep the earlier answer past a silent compaction with output", () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = DateTime.makeUnsafe("2026-12-18T12:00:00.000Z");
      const later = DateTime.makeUnsafe("2026-12-18T12:30:00.000Z");
      const threadId = ThreadId.make("thread:scient-shell-compaction");
      yield* store.apply(
        threadCreatedEvent("event:scient-shell-compaction:thread", makeThread(threadId, now)),
      );
      const answeredRun = makeRun(
        threadId,
        RunId.make("run:scient-shell-compaction:answered"),
        now,
        {
          rootNodeId: NodeId.make("node:scient-shell-compaction:answered"),
        },
      );
      const answerId = MessageId.make("message:scient-shell-compaction:answer");
      yield* store.apply(
        runEvent("event:scient-shell-compaction:answered", "run.created", answeredRun),
      );
      yield* store.apply(
        messageEvent("event:scient-shell-compaction:answer", threadId, now, {
          id: answerId,
          runId: answeredRun.id,
          nodeId: answeredRun.rootNodeId,
          role: "assistant",
          text: "The answer.",
        }),
      );
      const compactionRun = makeRun(
        threadId,
        RunId.make("run:scient-shell-compaction:silent"),
        later,
        { ordinal: 2, rootNodeId: NodeId.make("node:scient-shell-compaction:silent") },
      );
      yield* store.apply(
        runEvent("event:scient-shell-compaction:silent", "run.created", compactionRun),
      );
      yield* store.apply(
        messageEvent("event:scient-shell-compaction:prompt", threadId, later, {
          id: compactionRun.userMessageId,
          runId: compactionRun.id,
          nodeId: null,
          role: "user",
          text: IDLE_COMPACTION_TEXT,
          idleCompaction: "beforeCacheExpires",
        }),
      );
      yield* store.apply(
        messageEvent("event:scient-shell-compaction:output", threadId, later, {
          id: MessageId.make("message:scient-shell-compaction:output"),
          runId: compactionRun.id,
          nodeId: compactionRun.rootNodeId,
          role: "assistant",
          text: "Context compacted.",
        }),
      );
      const expected = {
        latestRunId: answeredRun.id,
        status: "completed",
        handoffBlocked: undefined,
        pendingGuestMessageCount: 0,
        roomPeople: [],
        sectionId: null,
        conversationImport: null,
        forkLineage: null,
        latestCompletedAnswer: {
          turnId: answeredRun.id,
          messageId: answerId,
          completedAt: DateTime.formatIso(now),
        },
      };
      expect(yield* bothShells(threadId)).toEqual([expected, expected]);
    }),
  );

  it.effect("leave absent metadata null", () =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = DateTime.makeUnsafe("2026-12-18T13:00:00.000Z");
      const threadId = ThreadId.make("thread:scient-shell-bare");
      yield* store.apply(
        threadCreatedEvent("event:scient-shell-bare:thread", makeThread(threadId, now)),
      );
      const expected = {
        latestRunId: null,
        status: "idle",
        handoffBlocked: undefined,
        pendingGuestMessageCount: 0,
        roomPeople: [],
        sectionId: null,
        conversationImport: null,
        forkLineage: null,
        latestCompletedAnswer: null,
      };
      expect(yield* bothShells(threadId)).toEqual([expected, expected]);
    }),
  );
});

it.effect("pages packed history by expanded bytes for turn start and provider switch", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("packed-history");
    yield* store.apply(threadCreatedEvent("create", makeThread(threadId, NOW)));
    // Each packed command is just over half a page. Insert out of order and
    // leave a small plain command and a tool reference between the large outputs.
    for (const ordinal of [5, 1, 4, 2]) {
      const id = TurnItemId.make("command-" + ordinal);
      yield* store.apply(
        turnItemUpdatedEvent(id, {
          id,
          threadId,
          runId: null,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal,
          status: "completed",
          title: null,
          startedAt: NOW,
          completedAt: NOW,
          updatedAt: NOW,
          type: "command_execution",
          input: "ls",
          output: ordinal === 2 ? "plain" : "x".repeat(2 * 1024 * 1024) + id,
        }),
      );
    }
    const tool = makeDynamicToolItem(threadId, TurnItemId.make("tool"), NOW, {
      ordinal: 3,
      runId: RunId.make("tool-run"),
    });
    yield* store.apply(turnItemUpdatedEvent("tool", tool));
    for (let i = 0; i < 3; i++) yield* packProjectionPage(sql, "turn_items");
    expect(
      yield* sql`SELECT count(scient_packed) AS packed FROM orchestration_v2_projection_turn_items`,
    ).toEqual([{ packed: 3 }]);

    const { queries, trace } = traceSqlRouting();
    const pages = () => queries.filter(({ query }) => query.includes("scient_unpack_v1(")).length;
    const start = yield* store.getTurnStartHistory(threadId).pipe(trace);
    expect(start.map((item) => item.id)).toEqual([
      "command-1",
      "command-2",
      "tool",
      "command-4",
      "command-5",
    ]);
    expect(
      start.map((item) => (item.type === "command_execution" ? item.output?.slice(-9) : item)),
    ).toEqual([
      "command-1",
      "plain",
      expect.objectContaining({ type: "dynamic_tool", toolName: tool.toolName, input: null }),
      "command-4",
      "command-5",
    ]);
    const startPages = pages();
    queries.length = 0;
    const switched = yield* store.getProviderSwitchHistory(threadId).pipe(trace);
    expect(switched).toEqual(start);
    expect([startPages, pages()]).toEqual([3, 3]);
  }).pipe(Effect.provide(ProjectionStore.layer.pipe(Layer.provideMerge(layerReaderDatabase)))),
);

it.effect("reads history estimates on a reader and sees pending items inside a write", () =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("thread:estimate");
    const id = TurnItemId.make("item:estimate");
    yield* store.apply(threadCreatedEvent("event:estimate", makeThread(threadId, NOW)));
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* store.apply(
          turnItemUpdatedEvent("event:estimate:item", makeDynamicToolItem(threadId, id, NOW)),
        );
        const pending = yield* store.getNativeHistoryEstimates(threadId);
        expect(pending.map((item) => item.id)).toEqual([id]);
      }),
    );
    const { queries, trace } = traceSqlRouting();
    const committed = yield* store.getNativeHistoryEstimates(threadId).pipe(trace);
    expect(committed.map((item) => item.id)).toEqual([id]);
    expect(new Set(queries.map((query) => query.connection))).toEqual(new Set(["reader"]));
  }).pipe(Effect.provide(ProjectionStore.layer.pipe(Layer.provideMerge(layerReaderDatabase)))),
);
