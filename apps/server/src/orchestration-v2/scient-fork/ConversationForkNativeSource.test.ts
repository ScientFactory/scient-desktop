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
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { emptyProjection } from "../ProjectionStore.ts";
import {
  freezeConversationForkNativeSource,
  frozenForkClonesHead,
  frozenForkDecisionSource,
  frozenForkPortableReason,
  frozenForkSourceChanged,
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
  const turns = frozenForkDecisionSource(frozen, {
    ...input.projection,
    providerTurns: liveTurns,
  }).providerTurns;
  assert.deepEqual(
    turns.map((turn) => turn.id),
    [ProviderTurnId.make("turn-1"), ProviderTurnId.make("turn-2")],
  );
  assert.equal(turns[0]?.nativeTurnRef?.nativeId, "native-turn-1");
  assert.deepEqual(
    frozenForkDecisionSource(frozen, {
      runs: [],
      attempts: [],
      providerTurns: [],
      providerThreads: [],
    }).providerTurns,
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
    providerThreads: input.projection.providerThreads,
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
    frozenForkDecisionSource(result.frozenSource, liveSource).providerTurns.map((turn) => turn.id),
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
    decisionSource: frozenForkDecisionSource(decision.frozenSource, source.projection),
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
        threads: { ...input.capabilities.threads, canForkThread: false },
      },
    }),
  );
});

it("forks the source head without turn-level forks only while the boundary is its latest turn", () => {
  const source = fixture();
  const decision = freezeConversationForkNativeSource(source);
  if (decision.strategy !== "native_fork") return assert.fail(decision.reason);
  const headOnly = {
    ...CodexProviderCapabilitiesV2,
    threads: { ...CodexProviderCapabilitiesV2.threads, canForkFromTurn: false },
  };
  const input = {
    frozenSource: decision.frozenSource,
    sourceThreadId: threadId,
    sourceRunId: source.boundaryRunId,
    targetInstanceId: instanceId,
    targetDriver: driver,
    capabilities: headOnly,
    decisionSource: frozenForkDecisionSource(decision.frozenSource, source.projection),
  };
  assert.isUndefined(frozenForkPortableReason(input));
  const laterRun: OrchestrationV2Run = {
    ...source.projection.runs[1]!,
    id: RunId.make("run-3"),
    ordinal: 3,
    activeAttemptId: RunAttemptId.make("attempt-3"),
  };
  const laterAttempt = {
    ...source.projection.attempts[1]!,
    id: RunAttemptId.make("attempt-3"),
    runId: laterRun.id,
  };
  const laterTurn = {
    ...source.projection.providerTurns[1]!,
    id: ProviderTurnId.make("turn-3"),
    runAttemptId: laterAttempt.id,
    ordinal: 3,
  };
  const advanced = {
    providerThreads: source.projection.providerThreads,
    runs: [...source.projection.runs, laterRun],
    attempts: [...source.projection.attempts, laterAttempt],
    providerTurns: [...source.projection.providerTurns, laterTurn],
  };
  // The source moved on: the boundary is an earlier point, which needs an exact turn fork.
  assert.isString(
    frozenForkPortableReason({
      ...input,
      decisionSource: frozenForkDecisionSource(decision.frozenSource, advanced),
    }),
  );
  assert.isUndefined(
    frozenForkPortableReason({
      ...input,
      capabilities: CodexProviderCapabilitiesV2,
      decisionSource: frozenForkDecisionSource(decision.frozenSource, advanced),
    }),
  );
  // An undo that truncated the native conversation leaves the boundary at its head again.
  const undone = {
    ...advanced,
    runs: [...source.projection.runs, { ...laterRun, status: "rolled_back" as const }],
  };
  assert.isUndefined(
    frozenForkPortableReason({
      ...input,
      decisionSource: frozenForkDecisionSource(decision.frozenSource, undone),
    }),
  );
  // Without truncation the undone turn stays in the native conversation.
  const keepsUndone = {
    ...headOnly,
    checkpointing: {
      ...headOnly.checkpointing,
      providerCanRollbackConversation: false,
    },
  };
  assert.isString(
    frozenForkPortableReason({
      ...input,
      capabilities: keepsUndone,
      decisionSource: frozenForkDecisionSource(decision.frozenSource, undone),
    }),
  );
  assert.isUndefined(frozenForkPortableReason({ ...input, capabilities: keepsUndone }));
  // An unreadable source leaves later turns unknown, so the boundary is not proven to be the head.
  assert.isString(frozenForkPortableReason({ ...input, decisionSource: undefined }));
});

it("ignores rollbacks outside the frozen native conversation", () => {
  const source = fixture();
  const decision = freezeConversationForkNativeSource(source);
  if (decision.strategy !== "native_fork") return assert.fail(decision.reason);
  const keepsUndone = {
    ...CodexProviderCapabilitiesV2,
    checkpointing: {
      ...CodexProviderCapabilitiesV2.checkpointing,
      providerCanRollbackConversation: false,
    },
  };
  const otherProviderThreadId = ProviderThreadId.make("other-provider-thread");
  const undoneRun: OrchestrationV2Run = {
    ...source.projection.runs[1]!,
    id: RunId.make("run-3"),
    ordinal: 3,
    providerThreadId: otherProviderThreadId,
    activeAttemptId: RunAttemptId.make("attempt-3"),
    status: "rolled_back",
  };
  const undoneAttempt: OrchestrationV2RunAttempt = {
    ...source.projection.attempts[1]!,
    id: RunAttemptId.make("attempt-3"),
    runId: undoneRun.id,
    providerThreadId: otherProviderThreadId,
    nativeThreadId: "other-native-thread",
  };
  const withUndone = (run: OrchestrationV2Run, attempt: OrchestrationV2RunAttempt) => ({
    providerThreads: source.projection.providerThreads,
    runs: [...source.projection.runs, run],
    attempts: [...source.projection.attempts, attempt],
    providerTurns: source.projection.providerTurns,
  });
  const reason = (liveSource: ReturnType<typeof withUndone>) =>
    frozenForkPortableReason({
      frozenSource: decision.frozenSource,
      sourceThreadId: threadId,
      sourceRunId: source.boundaryRunId,
      targetInstanceId: instanceId,
      targetDriver: driver,
      capabilities: keepsUndone,
      decisionSource: frozenForkDecisionSource(decision.frozenSource, liveSource),
    });
  // The source switched to another provider thread and undid a run there.
  assert.isUndefined(reason(withUndone(undoneRun, undoneAttempt)));
  // The same provider thread, after its native conversation was replaced.
  assert.isUndefined(
    reason(withUndone({ ...undoneRun, providerThreadId }, { ...undoneAttempt, providerThreadId })),
  );
  // An undo inside the frozen native conversation still leaves its turns there.
  assert.isString(
    reason(
      withUndone(
        { ...undoneRun, providerThreadId },
        { ...undoneAttempt, providerThreadId, nativeThreadId: "native-thread" },
      ),
    ),
  );
});

it("keeps undone turns for the clone once an undo moved the source to a new session", () => {
  const source = fixture();
  const decision = freezeConversationForkNativeSource({
    ...source,
    retainedSourceItems: source.retainedSourceItems.slice(0, 1),
    boundaryRunId: RunId.make("run-1"),
  });
  if (decision.strategy !== "native_fork") return assert.fail(decision.reason);
  const undone = {
    ...source.projection,
    runs: [
      source.projection.runs[0]!,
      { ...source.projection.runs[1]!, status: "rolled_back" as const },
    ],
  };
  const turnIds = (live: typeof undone) =>
    frozenForkDecisionSource(decision.frozenSource, live).providerTurns.map((turn) => turn.id);
  // Undone in place: turn 2 left the frozen session.
  assert.deepEqual(turnIds(undone), [ProviderTurnId.make("turn-1")]);
  // Pi undoes by moving to a new session file; the frozen file still holds turn 2, so the clone
  // must cut before it.
  const moved = {
    ...undone,
    providerThreads: [
      {
        ...source.projection.providerThreads[0]!,
        nativeThreadRef: {
          driver,
          nativeId: "native-thread-after-undo",
          strength: "strong" as const,
        },
      },
    ],
  };
  assert.deepEqual(turnIds(moved), [ProviderTurnId.make("turn-1"), ProviderTurnId.make("turn-2")]);
});

it("checks the source after a clone only when the clone copies the whole session", () => {
  const source = fixture();
  const view = (projection: typeof source.projection) => ({
    runs: projection.runs,
    attempts: projection.attempts,
    providerThreads: projection.providerThreads,
    providerTurns: projection.providerTurns,
  });
  const latest = freezeConversationForkNativeSource(source);
  const first = freezeConversationForkNativeSource({
    ...source,
    retainedSourceItems: source.retainedSourceItems.slice(0, 1),
    boundaryRunId: RunId.make("run-1"),
  });
  if (latest.strategy !== "native_fork") return assert.fail(latest.reason);
  if (first.strategy !== "native_fork") return assert.fail(first.reason);
  const live = view(source.projection);
  // Turn 2 follows the first response, so every agent cuts the clone before it.
  assert.isFalse(frozenForkClonesHead(first.frozenSource, live));
  assert.isTrue(frozenForkClonesHead(latest.frozenSource, live));
  const started = {
    ...live,
    runs: [
      ...live.runs,
      { ...live.runs[1]!, id: RunId.make("run-3"), ordinal: 3, status: "starting" as const },
    ],
  };
  const settled = {
    ...live,
    runs: [live.runs[0]!, { ...live.runs[1]!, status: "rolled_back" as const }],
  };
  assert.isFalse(frozenForkSourceChanged(live, view(source.projection)));
  assert.isTrue(frozenForkSourceChanged(live, started));
  assert.isTrue(frozenForkSourceChanged(live, settled));
});

it("forks a busy source natively only when the agent can fork while its conversation runs", () => {
  const source = fixture();
  const decision = freezeConversationForkNativeSource(source);
  if (decision.strategy !== "native_fork") return assert.fail(decision.reason);
  const runningRun: OrchestrationV2Run = {
    ...source.projection.runs[1]!,
    id: RunId.make("run-3"),
    ordinal: 3,
    activeAttemptId: RunAttemptId.make("attempt-3"),
    status: "running",
    completedAt: null,
  };
  const runningAttempt: OrchestrationV2RunAttempt = {
    ...source.projection.attempts[1]!,
    id: RunAttemptId.make("attempt-3"),
    runId: runningRun.id,
    status: "running",
    completedAt: null,
  };
  const busy = (run: OrchestrationV2Run, attempt: OrchestrationV2RunAttempt) => ({
    providerThreads: source.projection.providerThreads,
    runs: [...source.projection.runs, run],
    attempts: [...source.projection.attempts, attempt],
    providerTurns: source.projection.providerTurns,
  });
  const reason = (live: ReturnType<typeof busy>, canForkWhileSourceRunning: boolean) =>
    frozenForkPortableReason({
      frozenSource: decision.frozenSource,
      sourceThreadId: threadId,
      sourceRunId: source.boundaryRunId,
      targetInstanceId: instanceId,
      targetDriver: driver,
      capabilities: {
        ...CodexProviderCapabilitiesV2,
        threads: { ...CodexProviderCapabilitiesV2.threads, canForkWhileSourceRunning },
      },
      decisionSource: frozenForkDecisionSource(decision.frozenSource, live),
    });
  assert.isUndefined(reason(busy(runningRun, runningAttempt), true));
  assert.isString(reason(busy(runningRun, runningAttempt), false));
  // A run busy in another native conversation leaves the frozen one quiet.
  assert.isUndefined(
    reason(
      busy(runningRun, { ...runningAttempt, nativeThreadId: "replaced-native-thread" }),
      false,
    ),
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

function claudeFixture() {
  const input = fixture();
  const claudeDriver = ProviderDriverKind.make("claudeAgent");
  const nodes: OrchestrationV2ExecutionNode[] = [];
  const items: OrchestrationV2TurnItem[] = input.retainedSourceItems.map((item, index) => {
    assert.ok(item.type === "assistant_message");
    const run = input.projection.runs[index]!;
    assert.ok(run.rootNodeId);
    const nativeId = `00000000-0000-4000-8000-00000000000${index + 1}`;
    const nodeId = NodeId.make(`assistant-${index}`);
    const nativeItemRef = { driver: claudeDriver, nativeId, strength: "strong" as const };
    nodes.push({
      id: nodeId,
      threadId,
      runId: run.id,
      rootNodeId: run.rootNodeId,
      parentNodeId: run.rootNodeId,
      kind: "assistant_message",
      status: "completed",
      countsForRun: false,
      providerThreadId,
      providerTurnId: input.projection.providerTurns[index]!.id,
      nativeItemRef,
      runtimeRequestId: null,
      checkpointScopeId: null,
      startedAt: now,
      completedAt: now,
    });
    return { ...item, nodeId, nativeItemRef };
  });
  return {
    ...input,
    retainedSourceItems: items,
    projection: {
      ...input.projection,
      nodes,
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
      providerTurns: input.projection.providerTurns.map((turn, index) => ({
        ...turn,
        nativeTurnRef: {
          driver: claudeDriver,
          nativeId: `00000000-0000-4000-8000-00000000000${index + 1}`,
          strength: "weak" as const,
        },
      })),
    },
  };
}

it("freezes weak Claude UUIDs only with completed root-owned strong assistant evidence", () => {
  const input = claudeFixture();
  const decision = freezeConversationForkNativeSource(input);
  assert.equal(decision.strategy, "native_fork");
  if (decision.strategy !== "native_fork") return assert.fail(decision.reason);
  assert.lengthOf(decision.frozenSource.claudeBoundaryEvidence ?? [], 2);
  assert.isUndefined(
    frozenForkPortableReason({
      frozenSource: decision.frozenSource,
      sourceThreadId: threadId,
      sourceRunId: input.boundaryRunId,
      targetInstanceId: instanceId,
      targetDriver: ProviderDriverKind.make("claudeAgent"),
      capabilities: CodexProviderCapabilitiesV2,
      decisionSource: frozenForkDecisionSource(decision.frozenSource, input.projection),
    }),
  );
  const lastProof = decision.frozenSource.claudeBoundaryEvidence?.at(-1);
  assert.ok(lastProof);
  assert.isString(
    frozenForkPortableReason({
      frozenSource: {
        ...decision.frozenSource,
        claudeBoundaryEvidence: [{ ...lastProof, runId: RunId.make("foreign-run") }],
      },
      sourceThreadId: threadId,
      sourceRunId: input.boundaryRunId,
      targetInstanceId: instanceId,
      targetDriver: ProviderDriverKind.make("claudeAgent"),
      capabilities: CodexProviderCapabilitiesV2,
      decisionSource: frozenForkDecisionSource(decision.frozenSource, input.projection),
    }),
  );
});

it.each(
  (
    [
      "nested",
      "foreign-thread",
      "foreign-turn",
      "synthetic",
      "missing-node",
      "weak-item",
      "running-item",
      "non-Claude",
    ] as const
  ).map((invalid) => ({
    caseTitle: `rejects weak cursor evidence outside the exact root boundary: ${invalid}`,
    invalid,
  })),
)("$caseTitle", ({ invalid }) => {
  const input = claudeFixture();
  const node = input.projection.nodes[1]!;
  if (invalid === "nested")
    input.projection.nodes[1] = { ...node, parentNodeId: NodeId.make("task-root") };
  if (invalid === "foreign-thread")
    input.projection.nodes[1] = { ...node, threadId: ThreadId.make("foreign") };
  if (invalid === "foreign-turn")
    input.projection.nodes[1] = { ...node, providerTurnId: ProviderTurnId.make("foreign") };
  if (invalid === "synthetic")
    input.projection.providerTurns[1] = {
      ...input.projection.providerTurns[1]!,
      nativeTurnRef: {
        driver: ProviderDriverKind.make("claudeAgent"),
        nativeId: "synthetic-uuid",
        strength: "weak",
      },
    };
  if (invalid === "missing-node") input.projection.nodes.splice(1, 1);
  if (invalid === "weak-item")
    input.retainedSourceItems[1] = {
      ...input.retainedSourceItems[1]!,
      nativeItemRef: {
        driver: ProviderDriverKind.make("claudeAgent"),
        nativeId: "00000000-0000-4000-8000-000000000002",
        strength: "weak",
      },
    };
  if (invalid === "running-item")
    input.retainedSourceItems[1] = { ...input.retainedSourceItems[1]!, status: "running" };
  if (invalid === "non-Claude")
    input.projection.providerThreads[0] = { ...input.projection.providerThreads[0]!, driver };
  assert.equal(freezeConversationForkNativeSource(input).strategy, "portable_context");
});
