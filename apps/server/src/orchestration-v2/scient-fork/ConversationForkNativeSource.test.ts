import { assert, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
  OrchestrationV2FrozenForkSource,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { emptyProjection } from "../ProjectionStore.ts";
import {
  freezeConversationForkNativeSource,
  frozenForkPortableReason,
  frozenForkSourceTurns,
} from "./ConversationForkNativeSource.ts";
import { CodexProviderCapabilitiesV2 } from "../Adapters/CodexAdapterV2.ts";
import type { ConversationForkSource } from "./ConversationForkPlan.ts";

const now = DateTime.makeUnsafe("2026-10-04T00:00:00.000Z");
const threadId = ThreadId.make("native-source");
const instanceId = ProviderInstanceId.make("native-codex");
const driver = ProviderDriverKind.make("codex");
const providerThreadId = ProviderThreadId.make("native-provider-thread");
const modelSelection = { instanceId, model: "fixture" };
function fixture() {
  const projection = emptyProjection({
    id: EventId.make("native-source-created"),
    type: "thread.created",
    threadId,
    occurredAt: now,
    payload: {
      id: threadId,
      projectId: ProjectId.make("native-project"),
      title: "Native source",
      createdBy: "user",
      creationSource: "web",
      providerInstanceId: instanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: providerThreadId,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
      historyOrigin: "native",
    },
  });
  const runs: OrchestrationV2Run[] = [1, 2].map((ordinal) => ({
    id: RunId.make(`run-${ordinal}`),
    threadId,
    ordinal,
    providerInstanceId: instanceId,
    modelSelection,
    providerThreadId,
    userMessageId: MessageId.make(`user-${ordinal}`),
    rootNodeId: NodeId.make(`root-${ordinal}`),
    activeAttemptId: RunAttemptId.make(`attempt-${ordinal}`),
    status: "completed",
    requestedAt: now,
    startedAt: now,
    completedAt: now,
    checkpointId: null,
    contextHandoffId: null,
  }));
  const attempts: OrchestrationV2RunAttempt[] = runs.map((run) => ({
    id: run.activeAttemptId!,
    runId: run.id,
    attemptOrdinal: 1,
    rootNodeId: run.rootNodeId!,
    providerInstanceId: instanceId,
    providerThreadId,
    providerTurnId: ProviderTurnId.make(`turn-${run.ordinal}`),
    nativeThreadId: "native-thread",
    reason: "initial",
    status: "completed",
    startedAt: now,
    completedAt: now,
  }));
  const providerTurns: OrchestrationV2ProviderTurn[] = runs.map((run) => ({
    id: ProviderTurnId.make(`turn-${run.ordinal}`),
    providerThreadId,
    nodeId: run.rootNodeId!,
    runAttemptId: run.activeAttemptId,
    ordinal: run.ordinal,
    nativeTurnRef: { driver, nativeId: `native-turn-${run.ordinal}`, strength: "strong" },
    status: "completed",
    startedAt: now,
    completedAt: now,
  }));
  const providerThread: OrchestrationV2ProviderThread = {
    id: providerThreadId,
    driver,
    providerInstanceId: instanceId,
    providerSessionId: null,
    appThreadId: threadId,
    ownerNodeId: null,
    nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: 1,
    lastRunOrdinal: 2,
    handoffIds: [],
    forkedFrom: null,
    pendingBackgroundTasks: [],
    contextUsage: null,
    nativeMetadata: null,
    createdAt: now,
    updatedAt: now,
  };
  const items: OrchestrationV2TurnItem[] = runs.map((run) => ({
    id: TurnItemId.make(`item-${run.ordinal}`),
    threadId,
    runId: run.id,
    nodeId: run.rootNodeId,
    providerThreadId,
    providerTurnId: providerTurns[run.ordinal - 1]!.id,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: run.ordinal,
    status: "completed",
    title: null,
    startedAt: now,
    completedAt: now,
    updatedAt: now,
    type: "assistant_message",
    messageId: MessageId.make(`answer-${run.ordinal}`),
    text: `Answer ${run.ordinal}`,
    streaming: false,
  }));
  return {
    projection: {
      ...projection,
      runs,
      attempts,
      providerTurns,
      providerThreads: [providerThread],
      turnItems: items,
      visibleTurnItems: items.map((item, position) => ({
        item,
        position,
        visibility: "local" as const,
        sourceThreadId: threadId,
        sourceItemId: item.id,
      })),
    },
    retainedSourceItems: items,
    boundaryRunId: runs[1]!.id,
    sourceKind: "assistant-response" as ConversationForkSource["kind"],
  };
}

it("freezes inclusive native identity independently of later source mutation", () => {
  const input = fixture();
  const result = freezeConversationForkNativeSource(input);
  assert.equal(result.strategy, "native_fork");
  if (result.strategy !== "native_fork") return assert.fail(result.reason);
  const frozen = result.frozenSource;
  input.projection.providerThreads[0] = {
    ...input.projection.providerThreads[0]!,
    nativeThreadRef: { driver, nativeId: "mutated-thread", strength: "strong" },
  };
  input.projection.providerTurns[1] = {
    ...input.projection.providerTurns[1]!,
    nativeTurnRef: { driver, nativeId: "mutated-turn", strength: "strong" },
  };
  input.projection.runs.splice(0);
  assert.equal(frozen.sourceProviderThread.nativeThreadRef?.nativeId, "native-thread");
  assert.equal(frozen.sourceProviderTurns[1]?.nativeTurnRef?.nativeId, "native-turn-2");
  assert.equal(frozen.sourceRun.id, input.boundaryRunId);
  assert.equal(frozen.providerTurnId, ProviderTurnId.make("turn-2"));
});

it("hands the native clone the source's live turns after the frozen boundary", () => {
  const input = fixture();
  const result = freezeConversationForkNativeSource({
    ...input,
    retainedSourceItems: input.retainedSourceItems.slice(0, 1),
    boundaryRunId: RunId.make("run-1"),
  });
  if (result.strategy !== "native_fork") return assert.fail(result.reason);
  const frozen = result.frozenSource;
  assert.deepEqual(
    frozen.sourceProviderTurns.map((turn) => turn.id),
    [ProviderTurnId.make("turn-1")],
  );
  // Adapters read a turn with nothing after it as the session head and fork everything.
  const otherThreadTurn = {
    ...input.projection.providerTurns[1]!,
    id: ProviderTurnId.make("other-thread-turn"),
    providerThreadId: ProviderThreadId.make("other-provider-thread"),
  };
  const liveTurns = [
    { ...input.projection.providerTurns[0]!, nativeTurnRef: null },
    input.projection.providerTurns[1]!,
    otherThreadTurn,
  ];
  const turns = frozenForkSourceTurns(frozen, { ...input.projection, providerTurns: liveTurns });
  assert.deepEqual(
    turns.map((turn) => turn.id),
    [ProviderTurnId.make("turn-1"), ProviderTurnId.make("turn-2")],
  );
  assert.equal(turns[0]?.nativeTurnRef?.nativeId, "native-turn-1");
  assert.deepEqual(
    frozenForkSourceTurns(frozen, { runs: [], attempts: [], providerTurns: [] }),
    frozen.sourceProviderTurns,
  );
});

it("leaves out the live turns of runs an undo rolled back after the fork was frozen", () => {
  const input = fixture();
  const result = freezeConversationForkNativeSource({
    ...input,
    retainedSourceItems: input.retainedSourceItems.slice(0, 1),
    boundaryRunId: RunId.make("run-1"),
  });
  if (result.strategy !== "native_fork") return assert.fail(result.reason);
  // The source undid run 2 after the fork froze run 1, then ran run 3.
  const liveRun3: OrchestrationV2Run = {
    ...input.projection.runs[1]!,
    id: RunId.make("run-3"),
    ordinal: 3,
    activeAttemptId: RunAttemptId.make("attempt-3"),
  };
  const liveSource = {
    runs: [
      input.projection.runs[0]!,
      { ...input.projection.runs[1]!, status: "rolled_back" as const },
      liveRun3,
    ],
    attempts: [
      ...input.projection.attempts,
      { ...input.projection.attempts[1]!, id: RunAttemptId.make("attempt-3"), runId: liveRun3.id },
    ],
    providerTurns: [
      ...input.projection.providerTurns,
      {
        ...input.projection.providerTurns[1]!,
        id: ProviderTurnId.make("turn-3"),
        runAttemptId: RunAttemptId.make("attempt-3"),
        ordinal: 3,
      },
    ],
  };
  assert.deepEqual(
    frozenForkSourceTurns(result.frozenSource, liveSource).map((turn) => turn.id),
    [ProviderTurnId.make("turn-1"), ProviderTurnId.make("turn-3")],
  );
});

it("uses the unique root turn's durable reverse attempt link when the forward link is absent", () => {
  const input = fixture();
  input.projection.attempts = input.projection.attempts.map((attempt) => ({
    ...attempt,
    providerTurnId: null,
  }));
  assert.equal(freezeConversationForkNativeSource(input).strategy, "native_fork");
  input.projection.providerTurns.push({
    ...input.projection.providerTurns[1]!,
    id: ProviderTurnId.make("ambiguous-root-turn"),
  });
  assert.equal(freezeConversationForkNativeSource(input).strategy, "portable_context");
});

it("rechecks exact source boundary and destination instance, driver and native capabilities", () => {
  const source = fixture();
  const decision = freezeConversationForkNativeSource(source);
  assert.ok(decision.strategy === "native_fork");
  const input = {
    frozenSource: decision.frozenSource,
    sourceThreadId: threadId,
    sourceRunId: source.boundaryRunId,
    targetInstanceId: instanceId,
    targetDriver: driver,
    capabilities: CodexProviderCapabilitiesV2,
  };
  assert.isUndefined(frozenForkPortableReason(input));
  assert.isString(
    frozenForkPortableReason({ ...input, sourceRunId: RunId.make("other-boundary") }),
  );
  assert.isString(
    frozenForkPortableReason({
      ...input,
      targetInstanceId: ProviderInstanceId.make("other-instance"),
    }),
  );
  assert.isString(
    frozenForkPortableReason({ ...input, targetDriver: ProviderDriverKind.make("pi") }),
  );
  assert.isString(
    frozenForkPortableReason({
      ...input,
      capabilities: {
        ...input.capabilities,
        threads: { ...input.capabilities.threads, canForkFromTurn: false },
      },
    }),
  );
});

it("keeps uncertain, imported, restarted, incomplete and foreign ownership portable", () => {
  const mutations = [
    (input: ReturnType<typeof fixture>) => {
      input.sourceKind = "running-turn";
    },
    (input: ReturnType<typeof fixture>) => {
      input.projection.thread = { ...input.projection.thread, historyOrigin: "v1_import" };
    },
    (input: ReturnType<typeof fixture>) => {
      input.retainedSourceItems[0] = { ...input.retainedSourceItems[0]!, runId: null };
    },
    (input: ReturnType<typeof fixture>) => {
      input.projection.providerTurns[1] = {
        ...input.projection.providerTurns[1]!,
        nativeTurnRef: { driver, nativeId: "native-turn-2", strength: "weak" },
      };
    },
    (input: ReturnType<typeof fixture>) => {
      input.projection.providerTurns[1] = {
        ...input.projection.providerTurns[1]!,
        nativeTurnRef: { driver, nativeId: null, strength: "strong" },
      };
    },
    (input: ReturnType<typeof fixture>) => {
      input.projection.providerTurns[1] = {
        ...input.projection.providerTurns[1]!,
        nativeTurnRef: { driver, nativeId: " ", strength: "strong" },
      };
    },
    (input: ReturnType<typeof fixture>) => {
      input.projection.providerThreads[0] = {
        ...input.projection.providerThreads[0]!,
        ownerNodeId: NodeId.make("child"),
      };
    },
    (input: ReturnType<typeof fixture>) => {
      input.projection.runs[0] = {
        ...input.projection.runs[0]!,
        providerInstanceId: ProviderInstanceId.make("another-instance"),
      };
    },
    (input: ReturnType<typeof fixture>) => {
      input.projection.runs[0] = { ...input.projection.runs[0]!, status: "waiting" };
    },
    (input: ReturnType<typeof fixture>) => {
      input.projection.attempts.push({
        ...input.projection.attempts[0]!,
        id: RunAttemptId.make("retry"),
        attemptOrdinal: 2,
      });
    },
    (input: ReturnType<typeof fixture>) => {
      input.retainedSourceItems = input.retainedSourceItems.slice(1);
    },
    (input: ReturnType<typeof fixture>) => {
      input.retainedSourceItems[0] = {
        ...input.retainedSourceItems[0]!,
        providerThreadId: ProviderThreadId.make("child-provider"),
      };
    },
  ];
  for (const mutate of mutations) {
    const input = fixture();
    mutate(input);
    const result = freezeConversationForkNativeSource(input);
    assert.equal(result.strategy, "portable_context");
    if (result.strategy === "portable_context") assert.isAbove(result.reason.length, 0);
  }
});

const claudeDriver = ProviderDriverKind.make("claudeAgent");
const encodeFrozenSource = Schema.encodeSync(OrchestrationV2FrozenForkSource);
const decodeFrozenSource = Schema.decodeUnknownSync(OrchestrationV2FrozenForkSource);
const claudeCursor = (index: number) => `00000000-0000-4000-8000-00000000000${index + 1}`;

/** Live Claude: replies stream as `msg_…:text:N` items; the turn keeps its last reply's SDK uuid. */
function claudeFixture() {
  const input = fixture();
  const items = input.retainedSourceItems.map((item, index) => ({
    ...item,
    nativeItemRef: {
      driver: claudeDriver,
      nativeId: `msg_0${index + 1}:text:0`,
      strength: "strong" as const,
    },
  }));
  return {
    ...input,
    retainedSourceItems: items,
    projection: {
      ...input.projection,
      turnItems: items,
      visibleTurnItems: items.map((item, position) => ({
        item,
        position,
        visibility: "local" as const,
        sourceThreadId: threadId,
        sourceItemId: item.id,
      })),
      providerThreads: input.projection.providerThreads.map((thread) => ({
        ...thread,
        driver: claudeDriver,
        nativeThreadRef: {
          driver: claudeDriver,
          nativeId: "claude-native-session",
          strength: "strong" as const,
        },
      })),
      attempts: input.projection.attempts.map((attempt) => ({
        ...attempt,
        nativeThreadId: "claude-native-session",
      })),
      providerTurns: input.projection.providerTurns.map(
        (turn, index): OrchestrationV2ProviderTurn => ({
          ...turn,
          nativeTurnRef: {
            driver: claudeDriver,
            nativeId: claudeCursor(index),
            strength: "weak" as const,
          },
        }),
      ),
    },
  };
}

it("freezes Claude turns at their reply cursors, whatever ids the reply items carry", () => {
  const input = claudeFixture();
  const decision = freezeConversationForkNativeSource(input);
  if (decision.strategy !== "native_fork") return assert.fail(decision.reason);
  assert.equal(decision.frozenSource.providerTurnId, ProviderTurnId.make("turn-2"));
  assert.isUndefined(
    frozenForkPortableReason({
      frozenSource: decision.frozenSource,
      sourceThreadId: threadId,
      sourceRunId: input.boundaryRunId,
      targetInstanceId: instanceId,
      targetDriver: claudeDriver,
      capabilities: CodexProviderCapabilitiesV2,
    }),
  );
  // Sources frozen before this change still carry the proof record they no longer need.
  const stored = {
    ...encodeFrozenSource(decision.frozenSource),
    claudeBoundaryEvidence: [{ kind: "claude_root_assistant_uuid" }],
  };
  assert.deepStrictEqual(decodeFrozenSource(stored), decision.frozenSource);
});

it.each(
  (
    [
      ["synthetic", "turn:attempt-2", claudeDriver],
      ["not a uuid", "msg_02", claudeDriver],
      ["non-Claude", claudeCursor(1), driver],
    ] as const
  ).map(([invalid, nativeId, cursorDriver]) => ({
    caseTitle: `keeps a weak cursor from forking natively: ${invalid}`,
    nativeId,
    cursorDriver,
  })),
)("$caseTitle", ({ nativeId, cursorDriver }) => {
  const input = claudeFixture();
  const turn = input.projection.providerTurns[1]!;
  input.projection.providerTurns[1] = {
    ...turn,
    nativeTurnRef: { driver: cursorDriver, nativeId, strength: "weak" },
  };
  if (cursorDriver === driver) {
    input.projection.providerThreads[0] = {
      ...input.projection.providerThreads[0]!,
      driver,
      nativeThreadRef: { driver, nativeId: "claude-native-session", strength: "strong" },
    };
    input.projection.providerTurns[0] = {
      ...input.projection.providerTurns[0]!,
      nativeTurnRef: { driver, nativeId: "native-turn-1", strength: "strong" },
    };
  }
  assert.equal(freezeConversationForkNativeSource(input).strategy, "portable_context");
});
