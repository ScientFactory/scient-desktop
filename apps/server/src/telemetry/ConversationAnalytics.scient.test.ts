import { expect, it } from "@effect/vitest";
import { normalizeInheritedEvent } from "@scientfactory/analytics";
import {
  EventId,
  RunId,
  ThreadId,
  NodeId,
  TurnItemId,
  ProviderThreadId,
  ProviderTurnId,
  ContextHandoffId,
  ContextTransferId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import {
  makeRun,
  makeNode,
  makeThread,
  makeMessage,
  makeProviderThread,
  makeTurnItem,
} from "../../testkit/PersistenceFixtures.ts";
import { providerTurnProperties } from "./ProviderUsageAnalytics.ts";
import { withoutFullTier } from "./eventProjection.ts";
import { analyticsRunRef } from "./AnalyticsRunRef.ts";
import { createV2AnalyticsEventMapper } from "./AnalyticsEventObserversV2.ts";
import { selectedEffort, contextFailure } from "./ConversationAnalytics.ts";

const now = DateTime.makeUnsafe("2026-12-29T10:00:00Z");
const threadId = ThreadId.make("private-thread");
const runId = RunId.make("private-run");
const nodeId = NodeId.make("private-root");
const providerThreadId = ProviderThreadId.make("private-provider");
const base = {
  id: EventId.make("private-event"),
  threadId,
  occurredAt: now,
  driver: ProviderDriverKind.make("codex"),
};
const run = makeRun(threadId, runId, now, {
  status: "running",
  rootNodeId: nodeId,
  providerThreadId,
});
const release = { appVersion: "0.6.46", buildChannel: "stable" as const };
function fixture(text: string, idle = false) {
  const mapper = createV2AnalyticsEventMapper();
  const emit = mapper.event;
  emit({
    ...base,
    type: "message.updated",
    payload: makeMessage(threadId, run.userMessageId, now, {
      role: "user",
      text,
      runId,
      ...(idle ? { idleCompaction: "onReturn" as const } : {}),
    }),
  });
  emit({
    ...base,
    type: "provider-thread.updated",
    payload: makeProviderThread(threadId, providerThreadId, now, {
      contextUsage: { usedTokens: 919, maxTokens: 1000 },
    }),
  });
  emit({ ...base, type: "run.created", payload: run });
  function end() {
    const result = emit({
      ...base,
      type: "run.updated",
      payload: {
        ...run,
        status: "completed",
        modelSelection: {
          ...run.modelSelection,
          options: [{ id: "reasoningEffort", value: "high" }],
        },
      },
    })[0]!;
    const out = normalizeInheritedEvent(result.name, result.properties, release)?.properties;
    expect(JSON.stringify(out)).not.toContain("private");
    return out;
  }
  return { emit, end, clear: mapper.clear };
}

it("counts new threads but not nested side chats", () => {
  const { event } = createV2AnalyticsEventMapper();
  const thread = makeThread(threadId, now, { createdBy: "user" });
  expect(event({ ...base, type: "thread.created", payload: thread })).toMatchObject([
    { name: "thread.created", properties: { initiator: "user", creationSource: "new" } },
  ]);
  expect(
    event({
      ...base,
      type: "thread.created",
      payload: { ...thread, lineage: { ...thread.lineage, sideChat: true } },
    }),
  ).toEqual([]);
});
it("distinguishes root settings from provider observations, excludes children and bounds context", () => {
  const { emit, end } = fixture("private prompt");
  for (const [node, effort] of [
    [nodeId, "low"],
    [nodeId, "private-variant"],
    [NodeId.make("child"), "high"],
  ] as const) {
    emit({
      ...base,
      runId,
      type: "provider-turn.updated",
      payload: {
        id: ProviderTurnId.make("private-turn"),
        providerThreadId,
        nodeId: node,
        runAttemptId: null,
        nativeTurnRef: null,
        ordinal: 1,
        status: "completed",
        startedAt: now,
        completedAt: now,
        observedEffort: effort,
        tokenUsage: { usedTokens: 100, maxTokens: 1000, updatedAt: "now" },
      },
    });
  }
  expect(end()).toMatchObject({
    initiator: "user",
    selectedEffort: "high",
    observedEffort: "low",
    contextBefore: "90-99",
    contextLast: "under-half",
  });
});
it("distinguishes manual, idle and provider compaction, counts one item through updates", () => {
  for (const mode of ["idle", "manual", "provider"]) {
    const { emit, end } = fixture(
      mode === "provider" ? "private message" : "/compact",
      mode === "idle",
    );
    for (const status of ["running", "failed"] as const)
      emit({
        ...base,
        runId,
        type: "turn-item.updated",
        payload: makeTurnItem(threadId, TurnItemId.make("private-item"), now, {
          type: "compaction",
          nodeId,
          driver: base.driver,
          summary: "private",
          status,
          runId,
        }),
      });
    expect(end()).toMatchObject({
      compactItems: 1,
      compactMode: mode,
      compactStatus: "failed",
      initiator: mode === "idle" ? "automated" : "user",
    });
  }
  expect(fixture("/compact").end()).toMatchObject({ compactStatus: "unobserved" });
});
it("only counts committed native execution or delivery for this exact run", () => {
  for (const status of ["inline", "injected", "pending", "other", "restored"] as const) {
    const { emit, end } = fixture("private");
    const h = {
      id: ContextHandoffId.make("private"),
      threadId,
      targetRunId: runId,
      fromProviderThreadIds: [],
      toProviderThreadId: providerThreadId,
      coveredRunOrdinals: { from: 1, to: 12 },
      strategy: "full_thread_summary" as const,
      status: "ready" as const,
      summaryMessageId: null,
      summaryText: "private",
      createdByProviderInstanceId: null,
      createdAt: now,
      updatedAt: now,
    };
    const entry = { ...base, type: "context-handoff.updated" as const, runId };
    emit({ ...entry, payload: h });
    emit({
      ...entry,
      payload: {
        ...h,
        delivery: {
          nativeThreadId: "private",
          runId: status === "other" ? RunId.make("other") : runId,
          status: status === "other" || status === "restored" ? "inline" : status,
          itemIds: [],
        },
      },
    });
    if (status === "restored") emit({ ...entry, payload: h });
    expect(end()).toMatchObject({
      handoffStrategy: "full_thread_summary",
      handoffDelivery: status === "other" || status === "restored" ? "ready" : status,
    });
  }
  const { emit, end } = fixture("private");
  emit(
    {
      ...base,
      runId,
      type: "context-transfer.updated",
      payload: {
        id: ContextTransferId.make("private"),
        type: "fork",
        sourceThreadId: threadId,
        targetThreadId: threadId,
        sourcePoint: { threadId },
        basePoint: null,
        sourceProviderInstanceId: null,
        targetProviderInstanceId: null,
        targetRunId: runId,
        status: "consumed",
        resolution: {
          strategy: "native_fork",
          providerThreadRef: { nativeId: "private", driver: base.driver, strength: "strong" },
        },
        createdBy: "user",
        error: null,
        createdAt: now,
        updatedAt: now,
        consumedAt: now,
      },
    },
    { sourceProvider: "codex", forkAt: 12 },
  );
  expect(end()).toMatchObject({
    handoffStrategy: "native_fork",
    handoffDelivery: "native",
    forkAtBucket: "11-50",
    sourceProvider: "codex",
  });
});
it("rejects freeform labels and distinguishes message hints from explicit codes", () => {
  const result = normalizeInheritedEvent(
    "provider.turn.failed",
    {
      selectedEffort: "private",
      observedEffort: "private",
      compactMode: "private",
      handoffStrategy: "private",
      contextBefore: "private",
      contextLimitSignal: "private",
    },
    release,
  );
  expect(JSON.stringify(result)).not.toContain("private");
  expect(contextFailure("contextWindowExceeded", undefined)).toBe("code");
  expect(contextFailure("INVALID_ARGUMENT", "The conversation is too long. private")).toBe(
    "message",
  );
  expect(contextFailure("RESOURCE_EXHAUSTED", "Quota exceeded")).toBeUndefined();
});

it("attributes a compaction on its own node with either commit order and excludes subagents", () => {
  for (const nodeFirst of [true, false]) {
    const { emit, end } = fixture("private");
    for (const owner of [nodeId, NodeId.make("child-root")]) {
      const id = NodeId.make("item-" + owner);
      const node = () =>
        emit({
          ...base,
          runId,
          type: "node.updated",
          payload: makeNode(threadId, id, now, {
            kind: "system",
            runId,
            parentNodeId: owner,
            rootNodeId: owner,
          }),
        });
      if (nodeFirst) node();
      emit({
        ...base,
        runId,
        type: "turn-item.updated",
        payload: makeTurnItem(threadId, TurnItemId.make("compact-" + owner), now, {
          type: "compaction",
          nodeId: id,
          driver: base.driver,
          status: owner === nodeId ? "completed" : "failed",
          runId,
        }),
      });
      if (!nodeFirst) node();
    }
    expect(end()).toMatchObject({
      compactItems: 1,
      compactMode: "provider",
      compactStatus: "completed",
    });
  }
});
it("follows the executing selection on steering restart and never mistakes merge-back for a provider switch", () => {
  const { emit } = fixture("private");
  const providerInstanceId = ProviderInstanceId.make("claude-test");
  const next = {
    ...run,
    providerInstanceId,
    rootNodeId: NodeId.make("new-root"),
    modelSelection: {
      instanceId: providerInstanceId,
      model: "sonnet",
      options: [{ id: "effort", value: "high" }],
    },
  };
  const restart = {
    ...base,
    driver: ProviderDriverKind.make("claude"),
    runId,
    type: "run.updated" as const,
  };
  emit({ ...restart, payload: next }, { providerVersion: "2.0.1" });
  for (const type of ["provider_handoff", "merge_back"] as const)
    emit(
      {
        ...base,
        runId,
        type: "context-transfer.created",
        payload: {
          id: ContextTransferId.make(type),
          type,
          sourceThreadId: threadId,
          targetThreadId: threadId,
          sourcePoint: { threadId },
          basePoint: null,
          sourceProviderInstanceId: null,
          targetProviderInstanceId: providerInstanceId,
          targetRunId: runId,
          status: "consumed",
          resolution: null,
          createdBy: "user",
          error: null,
          createdAt: now,
          updatedAt: now,
          consumedAt: now,
        },
      },
      { sourceProvider: type === "merge_back" ? "other" : "codex" },
    );
  const result = emit({ ...restart, payload: { ...next, status: "completed" } })[0]!;
  expect(result.properties).toMatchObject({
    provider: "claude",
    model: "sonnet",
    providerVersion: "2.0.1",
    sourceProvider: "codex",
    selectedEffort: "high",
  });
  expect(result.properties).not.toHaveProperty("contextBefore");
});
it("accepts known provider effort keys and context errors only as bounded categories", () => {
  for (const id of [
    "thinking",
    "thinkingLevel",
    "thinking_level",
    "thought_level",
    "reasoning",
    "reasoning_effort",
    "effort",
    "reasoningEffort",
    "variant",
  ]) {
    const read = (value: string) =>
      selectedEffort({ ...run.modelSelection, options: [{ id, value }] });
    expect(read("high")).toBe("high");
    expect(read("private-variant")).toBeUndefined();
  }
  for (const message of [
    "context_length_exceeded",
    "This model's maximum context length is 128000 tokens.",
  ])
    expect(contextFailure(undefined, message)).toBe("message");
});

it("links individual provider steps without adding a second terminal event or sending raw identifiers", () => {
  const report = providerTurnProperties(
    {
      driver: "pi",
      context: {
        runId,
        modelSelection: {
          ...run.modelSelection,
          model: "example",
          options: [{ id: "thinking", value: "low" }],
        },
        segment: "continuation",
      },
      providerTurn: {
        id: ProviderTurnId.make("private-step"),
        providerThreadId,
        nodeId,
        runAttemptId: null,
        nativeTurnRef: null,
        ordinal: 2,
        status: "completed",
        startedAt: now,
        completedAt: now,
        observedEffort: "medium",
      },
    },
    (_, model) => model,
  );
  const name = "provider.turn.completed";
  const result = normalizeInheritedEvent(name, withoutFullTier(name, report), release);
  expect(result).toMatchObject({
    name: "provider.turn.usage",
    properties: {
      runRef: analyticsRunRef(runId),
      segment: "continuation",
      effort: "low",
      observedEffort: "medium",
      provider: "pi",
    },
  });
  expect(JSON.stringify(result)).not.toContain("private");
});
