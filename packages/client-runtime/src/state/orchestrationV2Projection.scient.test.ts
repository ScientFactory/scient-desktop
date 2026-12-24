import { describe, expect, it } from "vite-plus/test";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import {
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
  ThreadSectionId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";

import { applyOrchestrationV2ProjectionEvent } from "./orchestrationV2Projection.ts";

const now = DateTime.makeUnsafe("2026-06-20T00:00:00.000Z");
const threadId = ThreadId.make("thread-reducer");
const runId = RunId.make("run-reducer");
const run = {
  id: runId,
  threadId,
  ordinal: 1,
  providerInstanceId: ProviderInstanceId.make("codex"),
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  providerThreadId: null,
  userMessageId: MessageId.make("message-reducer"),
  rootNodeId: null,
  activeAttemptId: null,
  status: "completed",
  requestedAt: now,
  startedAt: now,
  completedAt: now,
  checkpointId: null,
  contextHandoffId: null,
} satisfies OrchestrationV2Run;

function commandItem(id: string, output = "done", ordinal = 1) {
  return {
    id: TurnItemId.make(id),
    threadId,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed",
    title: null,
    startedAt: now,
    completedAt: now,
    updatedAt: now,
    type: "command_execution",
    input: "pwd",
    output,
    exitCode: 0,
  } satisfies OrchestrationV2TurnItem;
}
const emptyProjection = {
  thread: {
    id: threadId,
    projectId: ProjectId.make("project-reducer"),
    title: "Reducer",
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  },
  runs: [],
  attempts: [],
  nodes: [],
  subagents: [],
  providerSessions: [],
  providerThreads: [],
  providerTurns: [],
  runtimeRequests: [],
  messages: [],
  plans: [],
  turnItems: [],
  checkpointScopes: [],
  checkpoints: [],
  contextHandoffs: [],
  contextTransfers: [],
  visibleTurnItems: [],
  updatedAt: now,
} as OrchestrationV2ThreadProjection;

describe("applyOrchestrationV2ProjectionEvent", () => {
  it.each([ThreadSectionId.make("research"), null])(
    "files the native thread into section %s without activity and retains it on rename",
    (sectionId) => {
      const filed = applyOrchestrationV2ProjectionEvent(emptyProjection, {
        id: "native-section",
        type: "thread.metadata-updated",
        threadId,
        occurredAt: DateTime.add(now, { hours: 1 }),
        payload: { ...emptyProjection.thread, sectionId },
      } as OrchestrationV2DomainEvent);
      expect(filed?.thread.sectionId).toBe(sectionId);
      expect(filed?.thread.updatedAt).toEqual(emptyProjection.thread.updatedAt);
      const renamed = applyOrchestrationV2ProjectionEvent(filed!, {
        id: "native-rename",
        type: "thread.metadata-updated",
        threadId,
        occurredAt: DateTime.add(now, { hours: 2 }),
        payload: { ...filed!.thread, title: "Renamed", updatedAt: DateTime.add(now, { hours: 2 }) },
      } as OrchestrationV2DomainEvent);
      expect(renamed?.thread.sectionId).toBe(sectionId);
      expect(renamed?.thread.title).toBe("Renamed");
    },
  );

  it.each([
    {
      name: "same visible run",
      anchorOrdinal: 2_000_001,
      anchorRunId: runId,
      visibility: "local",
      admitted: true,
    },
    {
      name: "known off-window run",
      anchorOrdinal: 2_000_001,
      anchorRunId: RunId.make("other-run"),
      visibility: "local",
      admitted: false,
    },
    {
      name: "foreign source row sharing the run id",
      anchorOrdinal: 2_000_001,
      anchorRunId: runId,
      visibility: "local",
      sourceThreadId: ThreadId.make("foreign-thread"),
      admitted: false,
    },
    {
      name: "foreign item sharing the run id",
      anchorOrdinal: 2_000_001,
      anchorRunId: runId,
      visibility: "local",
      itemThreadId: ThreadId.make("foreign-thread"),
      admitted: false,
    },
  ] as const)("bounds missing partial items by their $name", (sample) => {
    const { anchorOrdinal, anchorRunId, visibility, admitted } = sample;
    const anchor = {
      ...commandItem("window-anchor", "visible", anchorOrdinal),
      runId: anchorRunId,
      threadId: "itemThreadId" in sample ? sample.itemThreadId : threadId,
    };
    const incoming = commandItem("late-sibling", "late", 2_000_002);
    const projection: OrchestrationV2ThreadProjection = {
      ...emptyProjection,
      runs: [run],
      turnItems: [anchor],
      visibleTurnItems: [
        {
          position: 0,
          visibility,
          sourceThreadId: "sourceThreadId" in sample ? sample.sourceThreadId : threadId,
          sourceItemId: anchor.id,
          item: anchor,
        },
      ],
    };
    const next = applyOrchestrationV2ProjectionEvent(
      projection,
      {
        id: "late-sibling-event",
        type: "turn-item.updated",
        threadId,
        occurredAt: now,
        payload: incoming,
      } as OrchestrationV2DomainEvent,
      { partialTimeline: true, latestLocalTurnOrdinal: 3_000_001 },
    );
    expect(next?.turnItems.some((item) => item.id === incoming.id)).toBe(admitted);
    expect(next?.visibleTurnItems.some((row) => row.sourceItemId === incoming.id)).toBe(admitted);
    if (!admitted) expect(next).toBe(projection);
  });

  it("inserts an active-run answer despite a future queued run's watermark", () => {
    const active = commandItem("active-run-prompt", "active", 2_000_001);
    const queuedRunId = RunId.make("future-queued-run");
    const queued: OrchestrationV2TurnItem = {
      ...commandItem("future-queued-prompt", "queued", 3_000_001),
      runId: queuedRunId,
      type: "user_message",
      messageId: MessageId.make("future-queued-message"),
      createdBy: "user",
      creationSource: "web",
      inputIntent: "queued_turn",
      text: "Send after the active run",
      attachments: [],
    };
    const incoming = commandItem("active-run-answer", "late", 2_000_002);
    const projection: OrchestrationV2ThreadProjection = {
      ...emptyProjection,
      runs: [
        { ...run, status: "running" },
        { ...run, id: queuedRunId, ordinal: 3, status: "queued" },
      ],
      turnItems: [active, queued],
      visibleTurnItems: [active, queued].map((item, position) => ({
        position,
        visibility: "local",
        sourceThreadId: threadId,
        sourceItemId: item.id,
        item,
      })),
    };
    const next = applyOrchestrationV2ProjectionEvent(
      projection,
      {
        id: "active-run-answer-event",
        type: "turn-item.updated",
        threadId,
        occurredAt: now,
        payload: incoming,
      } as OrchestrationV2DomainEvent,
      { partialTimeline: true, latestLocalTurnOrdinal: queued.ordinal },
    );
    expect(next?.visibleTurnItems.map((row) => row.sourceItemId)).toEqual([
      active.id,
      incoming.id,
      queued.id,
    ]);
    expect(next?.runs.find((candidate) => candidate.id === queuedRunId)?.status).toBe("queued");
  });

  it("retains visibility fences when inserting a late partial-window sibling", () => {
    const anchor = commandItem("rolled-back-anchor", "visible", 2_000_001);
    const incoming = commandItem("rolled-back-sibling", "hidden", 2_000_002);
    const projection: OrchestrationV2ThreadProjection = {
      ...emptyProjection,
      runs: [{ ...run, status: "rolled_back" }],
      turnItems: [anchor],
      visibleTurnItems: [
        {
          position: 0,
          visibility: "local",
          sourceThreadId: threadId,
          sourceItemId: anchor.id,
          item: anchor,
        },
      ],
    };
    const next = applyOrchestrationV2ProjectionEvent(
      projection,
      {
        id: "rolled-back-sibling-event",
        type: "turn-item.updated",
        threadId,
        occurredAt: now,
        payload: incoming,
      } as OrchestrationV2DomainEvent,
      { partialTimeline: true, latestLocalTurnOrdinal: 3_000_001 },
    );
    expect(next?.turnItems.some((item) => item.id === incoming.id)).toBe(true);
    expect(next?.visibleTurnItems.some((row) => row.sourceItemId === incoming.id)).toBe(false);
  });
});
