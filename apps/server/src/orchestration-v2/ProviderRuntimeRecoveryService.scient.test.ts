import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  CheckpointScopeId,
  CommandId,
  MessageId,
  NodeId,
  PlanId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ProviderTurn,
  OrchestrationV2RunAttempt,
  OrchestrationV2Subagent,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { type EventRow, eventsFor } from "../../testkit/EventRows.ts";
import {
  makeDynamicToolItem,
  makeMessage,
  makeNode,
  makeProviderSession,
  makeProviderThread,
  makeRun,
  makeThread,
  makeTurnItem,
  TEST_MODEL_SELECTION,
  TEST_PROVIDER_DRIVER as driver,
  TEST_PROVIDER_INSTANCE_ID as codex,
} from "../../testkit/PersistenceFixtures.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderRuntimeRecovery from "./ProviderRuntimeRecoveryService.ts";

// Recovery over the real stores: each test seeds the rows a dead server left and restarts.
const layerRecovery = ProviderRuntimeRecovery.layer.pipe(
  Layer.provideMerge(
    EventSink.layer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          EventStore.layer,
          ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
          EffectOutbox.layer,
          IdAllocator.layer,
        ).pipe(Layer.provideMerge(SqlitePersistence.layerMemory)),
      ),
    ),
  ),
  Layer.provide(ServerSettings.layerTest()),
  Layer.provide(NodeCrypto.layerSecureRandom),
);

const at = DateTime.makeUnsafe(0);
const threadId = ThreadId.make("thread:recovery");
const runId = RunId.make("run:recovery");
const attemptId = RunAttemptId.make("attempt:recovery");
const rootNodeId = NodeId.make("node:recovery");
const providerThreadId = ProviderThreadId.make("provider-thread:recovery");
const providerSessionId = ProviderSessionId.make("provider-session:recovery");
const providerTurnId = ProviderTurnId.make("provider-turn:recovery");
const userMessageId = MessageId.make("message:recovery");

const attempt = (
  overrides: Partial<OrchestrationV2RunAttempt> = {},
): OrchestrationV2RunAttempt => ({
  id: attemptId,
  runId,
  attemptOrdinal: 1,
  rootNodeId,
  providerInstanceId: codex,
  providerThreadId,
  providerTurnId: null,
  reason: "initial",
  status: "running",
  startedAt: at,
  completedAt: null,
  ...overrides,
});

const providerTurn = (
  overrides: Partial<OrchestrationV2ProviderTurn> = {},
): OrchestrationV2ProviderTurn => ({
  id: providerTurnId,
  providerThreadId,
  nodeId: rootNodeId,
  runAttemptId: attemptId,
  nativeTurnRef: null,
  ordinal: 1,
  status: "running",
  startedAt: at,
  completedAt: null,
  ...overrides,
});

const subagent = (
  id: string,
  overrides: Partial<OrchestrationV2Subagent> = {},
): OrchestrationV2Subagent => ({
  id: NodeId.make(id),
  threadId,
  runId,
  parentNodeId: rootNodeId,
  origin: "provider_native",
  createdBy: "agent",
  driver,
  providerInstanceId: codex,
  providerThreadId: null,
  childThreadId: null,
  nativeTaskRef: null,
  prompt: id,
  title: id,
  model: null,
  status: "running",
  result: null,
  startedAt: at,
  completedAt: null,
  updatedAt: at,
  ...overrides,
});

const subagentRows = (task: OrchestrationV2Subagent): ReadonlyArray<EventRow> => [
  { type: "subagent.updated", payload: task },
  {
    type: "node.updated",
    payload: makeNode(task.threadId, task.id, at, {
      runId: task.runId,
      kind: "subagent",
      status: task.status === "completed" ? "completed" : "running",
    }),
  },
  {
    type: "turn-item.updated",
    payload: makeTurnItem(task.threadId, TurnItemId.make(`item:${task.id}`), at, {
      type: "subagent",
      runId: task.runId,
      nodeId: task.id,
      providerThreadId: task.providerThreadId ?? providerThreadId,
      subagentId: task.id,
      origin: task.origin,
      driver,
      providerInstanceId: task.providerInstanceId,
      childThreadId: task.childThreadId,
      prompt: task.prompt,
      result: task.result,
      title: task.title,
      status: task.status === "completed" ? "completed" : "running",
    }),
  },
];

/** A run its provider accepted, still going when the server died. */
const acceptedRun: ReadonlyArray<EventRow> = [
  { type: "provider-thread.updated", payload: makeProviderThread(threadId, providerThreadId, at) },
  {
    type: "run.created",
    payload: makeRun(threadId, runId, at, {
      status: "running",
      activeAttemptId: attemptId,
      rootNodeId,
      providerThreadId,
      userMessageId,
    }),
  },
  { type: "run-attempt.created", payload: attempt() },
  {
    type: "node.updated",
    payload: makeNode(threadId, rootNodeId, at, { runId, kind: "root_turn" }),
  },
  { type: "provider-turn.updated", payload: providerTurn() },
];

const seed = Effect.fn("seed")(function* (rows: ReadonlyArray<EventRow>, id = threadId) {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  for (const event of eventsFor(rows, at, id)) yield* projections.apply(event);
});

const thread: EventRow = { type: "thread.created", payload: makeThread(threadId, at) };

const restart = Effect.gen(function* () {
  const recovery = yield* ProviderRuntimeRecovery.ProviderRuntimeRecoveryService;
  const summary = yield* recovery.reconcile("startup");
  const events = yield* (yield* EventStore.EventStoreV2).read({}).pipe(
    Stream.map(({ event }) => event),
    Stream.runCollect,
  );
  return { summary, events };
});

const statuses = (
  events: ReadonlyArray<OrchestrationV2DomainEvent>,
): Array<ReadonlyArray<string | null>> =>
  events.map((event) => [
    event.type,
    "id" in event.payload ? event.payload.id : null,
    "status" in event.payload ? event.payload.status : null,
  ]);

it.effect("a restart retires every effect the lost process owned, and only those", () =>
  Effect.gen(function* () {
    yield* seed([thread, ...acceptedRun]);
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    const owner = { providerSessionId, providerThreadId };
    const lost = [
      {
        type: "provider-session.apply-model-selection",
        ...owner,
        modelSelection: TEST_MODEL_SELECTION,
      },
      { type: "provider-session.apply-thread-title", title: "Renamed" },
      { type: "provider-turn.start", runId },
      { type: "provider-turn.interrupt", ...owner, providerTurnId },
      { type: "provider-run.interrupt", ...owner, runId, expectedAttemptId: attemptId },
      { type: "provider-turn.steer", ...owner, providerTurnId, messageId: userMessageId },
      {
        type: "provider-turn.restart",
        ...owner,
        providerTurnId,
        interruptedAttemptId: attemptId,
        runId,
      },
      {
        type: "runtime-request.respond",
        providerSessionId,
        requestId: RuntimeRequestId.make("request:recovery"),
      },
    ] as const satisfies ReadonlyArray<EffectOutbox.OrchestrationEffectRequestV2>;
    const kept = [
      { type: "provider-session.detach", providerSessionId },
      { type: "checkpoint.capture", runId, scopeId: CheckpointScopeId.make("scope:recovery") },
      { type: "delegated-tasks.stop" },
      { type: "terminal.cleanup" },
    ] as const satisfies ReadonlyArray<EffectOutbox.OrchestrationEffectRequestV2>;
    const commandId = CommandId.make("command:lost");
    yield* outbox.enqueue(
      [...lost, ...kept].map((request) => ({
        id: `effect:${request.type}`,
        commandId,
        threadId,
        request,
      })),
    );

    const { summary } = yield* restart;

    assert.equal(summary.retiredEffects, lost.length);
    const byStatus = Object.groupBy(
      yield* outbox.listByCommandId(commandId),
      (effect) => effect.status,
    );
    // Retired with the thread's recovery. The later sweep of every thread records another reason.
    assert.sameDeepMembers(
      (byStatus.cancelled ?? []).map((effect) => [effect.request.type, effect.lastError]),
      lost.map((request) => [
        request.type,
        "Cancelled because the server restarted before the provider work completed.",
      ]),
    );
    assert.sameMembers(
      (byStatus.pending ?? []).map((effect) => effect.request.type),
      kept.map((request) => request.type),
    );
  }).pipe(Effect.provide(layerRecovery)),
);

it.effect("a restart ends everything a cut run left open, and its session, once", () =>
  Effect.gen(function* () {
    const open = { runId, nodeId: rootNodeId, status: "running" as const };
    yield* seed([
      thread,
      {
        type: "provider-session.attached",
        payload: makeProviderSession(providerSessionId, at, {
          extensionStatuses: [{ key: "watch", text: "Watching" }],
        }),
      },
      ...acceptedRun,
      {
        type: "provider-thread.updated",
        payload: makeProviderThread(threadId, providerThreadId, at, {
          providerSessionId,
          status: "active",
        }),
      },
      {
        type: "message.updated",
        payload: makeMessage(threadId, MessageId.make("message:reply"), at, {
          runId,
          streaming: true,
        }),
      },
      {
        type: "turn-item.updated",
        payload: makeTurnItem(threadId, TurnItemId.make("item:command"), at, {
          ...open,
          type: "command_execution",
          input: "npm test",
        }),
      },
      {
        type: "turn-item.updated",
        payload: makeTurnItem(threadId, TurnItemId.make("item:reply"), at, {
          ...open,
          type: "assistant_message",
          messageId: MessageId.make("message:reply"),
          text: "Partial",
          streaming: true,
        }),
      },
      {
        type: "turn-item.updated",
        payload: makeTurnItem(threadId, TurnItemId.make("item:reasoning"), at, {
          ...open,
          type: "reasoning",
          text: "Partial",
          streaming: true,
        }),
      },
      {
        type: "turn-item.updated",
        payload: makeTurnItem(threadId, TurnItemId.make("item:plan"), at, {
          ...open,
          type: "proposed_plan",
          planId: PlanId.make("plan:recovery"),
          markdown: "Partial",
          streaming: true,
        }),
      },
    ]);

    const { summary, events } = yield* restart;

    assert.equal(summary.terminalizedRuns, 1);
    assert.equal(summary.stoppedSessions, 1);
    // Children settle with their run before the provider lets go of the thread.
    assert.deepEqual(
      statuses(events).map(([type, id, status]) => [
        type,
        String(id).includes("server-recovery") ? "the notice" : id,
        status,
      ]),
      [
        ["run.updated", runId, "cancelled"],
        ["run-attempt.updated", attemptId, "cancelled"],
        ["node.updated", rootNodeId, "cancelled"],
        ["provider-turn.updated", providerTurnId, "cancelled"],
        ["message.updated", "message:reply", null],
        ["turn-item.updated", "item:command", "cancelled"],
        ["turn-item.updated", "item:plan", "cancelled"],
        ["turn-item.updated", "item:reasoning", "cancelled"],
        ["turn-item.updated", "item:reply", "cancelled"],
        ["turn-item.updated", "the notice", "completed"],
        ["provider-thread.updated", providerThreadId, "idle"],
        ["provider-session.updated", providerSessionId, "stopped"],
      ],
    );
    const projection = yield* (yield* ProjectionStore.ProjectionStoreV2).getThreadProjection(
      threadId,
    );
    assert.deepEqual(projection.providerSessions[0]?.extensionStatuses, []);
    assert.isTrue(projection.messages.every((message) => !message.streaming));
    assert.deepEqual(
      projection.turnItems.flatMap((item) => ("streaming" in item ? [item.streaming] : [])),
      [false, false, false],
    );
    assert.deepEqual(
      projection.turnItems.flatMap((item) => (item.type === "system_notice" ? [item.status] : [])),
      ["completed"],
    );
    assert.lengthOf((yield* restart).events, events.length, "a second restart finds nothing open");
  }).pipe(Effect.provide(layerRecovery)),
);

it.effect("a restart ends native work and leaves delegated work to its own thread", () =>
  Effect.gen(function* () {
    const settledRunId = RunId.make("run:settled");
    const delegated = {
      origin: "app_owned" as const,
      childThreadId: ThreadId.make("thread:child"),
    };
    yield* seed([
      thread,
      ...acceptedRun,
      {
        type: "run.created",
        payload: makeRun(threadId, settledRunId, at, { ordinal: 2, providerThreadId }),
      },
      ...subagentRows(subagent("delegated:settled", { ...delegated, runId: settledRunId })),
      ...subagentRows(subagent("delegated:running", delegated)),
      ...subagentRows(subagent("native:settled", { runId: settledRunId })),
      ...subagentRows(subagent("native:running")),
      ...subagentRows(
        subagent("native:done", { runId: settledRunId, status: "completed", result: "done" }),
      ),
    ]);

    const { events } = yield* restart;

    assert.sameDeepMembers(
      statuses(events).filter(([, id]) => /delegated|native/.test(String(id))),
      ["native:settled", "native:running"].flatMap((id) => [
        ["turn-item.updated", `item:${id}`, "cancelled"],
        ["node.updated", id, "cancelled"],
        ["subagent.updated", id, "cancelled"],
      ]),
    );
    assert.deepInclude(statuses(events), ["run.updated", runId, "cancelled"]);
    // The note tells the agent only about work nothing else will finish.
    assert.sameMembers(
      events.flatMap((event) =>
        event.type === "run.background-work-cancelled"
          ? event.payload.restartCancelledBackgroundWork.map((work) => work.label)
          : [],
      ),
      ["native:settled", "native:running"],
    );
  }).pipe(Effect.provide(layerRecovery)),
);

it.effect("a restart ends workflow members and child roots that belong to no run", () =>
  Effect.gen(function* () {
    const childThreadId = ThreadId.make("thread:member-child");
    const member = subagent("member", { runId: null, childThreadId });
    yield* seed([
      thread,
      { type: "subagent.updated", payload: member },
      {
        type: "node.updated",
        payload: makeNode(threadId, member.id, at, { kind: "subagent" }),
      },
    ]);
    yield* seed(
      [
        {
          type: "thread.created",
          payload: makeThread(childThreadId, at, {
            lineage: {
              parentThreadId: threadId,
              relationshipToParent: "subagent",
              rootThreadId: threadId,
            },
          }),
        },
        {
          type: "node.updated",
          payload: makeNode(childThreadId, NodeId.make("child-root"), at, { kind: "root_turn" }),
        },
      ],
      childThreadId,
    );

    const { events } = yield* restart;
    assert.deepEqual(
      statuses(events).map((status, index) => [events[index]?.threadId, ...status]),
      [
        [childThreadId, "node.updated", "child-root", "cancelled"],
        [threadId, "subagent.updated", "member", "cancelled"],
        [threadId, "node.updated", "member", "cancelled"],
      ],
    );
  }).pipe(Effect.provide(layerRecovery)),
);

it.effect("a restart ends stale background items under the instance that ran them", () =>
  Effect.gen(function* () {
    const settledRunId = RunId.make("run:settled");
    const secondary = ProviderInstanceId.make("codex-secondary");
    const third = ProviderInstanceId.make("codex-subagent");
    const secondaryThreadId = ProviderThreadId.make("provider-thread:secondary");
    const quietThreadId = ProviderThreadId.make("provider-thread:quiet");
    yield* seed([
      thread,
      ...acceptedRun,
      {
        type: "provider-thread.updated",
        payload: makeProviderThread(threadId, secondaryThreadId, at, {
          providerInstanceId: secondary,
          pendingBackgroundTasks: [{ taskId: "task", kind: "command", description: "sleep 30" }],
        }),
      },
      {
        type: "provider-thread.updated",
        payload: makeProviderThread(threadId, providerThreadId, at, {
          status: "active",
          pendingBackgroundTasks: [{ taskId: "other", kind: "command", description: "npm test" }],
        }),
      },
      {
        type: "provider-thread.updated",
        payload: makeProviderThread(threadId, quietThreadId, at, {
          providerInstanceId: third,
          pendingBackgroundTasks: [],
        }),
      },
      {
        type: "run.created",
        payload: makeRun(threadId, settledRunId, at, { ordinal: 2, providerThreadId }),
      },
      {
        type: "turn-item.updated",
        payload: makeTurnItem(threadId, TurnItemId.make("item:settled"), at, {
          type: "command_execution",
          input: "sleep 30",
          status: "running",
          runId: settledRunId,
          providerThreadId,
        }),
      },
      {
        type: "turn-item.updated",
        payload: makeDynamicToolItem(threadId, TurnItemId.make("item:active"), at, {
          status: "running",
          runId,
          nodeId: rootNodeId,
          providerThreadId,
        }),
      },
      {
        type: "turn-item.updated",
        payload: makeTurnItem(threadId, TurnItemId.make("item:runless-command"), at, {
          type: "command_execution",
          input: "sleep 30",
          status: "running",
          providerThreadId: secondaryThreadId,
        }),
      },
      ...subagentRows(
        subagent("runless-subagent", {
          runId: null,
          providerInstanceId: third,
          providerThreadId: quietThreadId,
        }),
      ),
    ]);

    const { summary, events } = yield* restart;

    assert.equal(summary.terminalizedRuns, 1);
    assert.sameDeepMembers(
      events.flatMap((event) =>
        event.type === "turn-item.updated" && event.payload.status === "cancelled"
          ? [[String(event.payload.id), event.providerInstanceId]]
          : [],
      ),
      [
        ["item:settled", codex],
        ["item:active", codex],
        ["item:runless-command", secondary],
        ["item:runless-subagent", third],
      ],
    );
    // Each is written once, and an idle one with nothing listed not at all.
    assert.sameDeepMembers(
      events.flatMap((event) =>
        event.type === "provider-thread.updated"
          ? [[event.payload.id, event.payload.status, event.payload.pendingBackgroundTasks]]
          : [],
      ),
      [
        [providerThreadId, "idle", []],
        [secondaryThreadId, "idle", []],
      ],
    );
  }).pipe(Effect.provide(layerRecovery)),
);

it.effect("a restart closes a secret card, and keeps what the user can still answer", () =>
  Effect.gen(function* () {
    const waiting = { runId, status: "waiting" as const };
    yield* seed([
      thread,
      ...acceptedRun,
      {
        type: "turn-item.updated",
        payload: makeTurnItem(threadId, TurnItemId.make("item:secret"), at, {
          ...waiting,
          type: "secret_request",
          label: "GitHub token",
          reason: "Used as GH_TOKEN.",
          secretStatus: "pending",
        }),
      },
      {
        type: "turn-item.updated",
        payload: makeTurnItem(threadId, TurnItemId.make("item:link"), at, {
          ...waiting,
          type: "link_request",
          url: "https://box.example.ts.net",
          reason: "Run the suite there.",
          linkStatus: "pending",
        }),
      },
      {
        type: "turn-item.updated",
        payload: makeTurnItem(threadId, TurnItemId.make("item:feedback"), at, {
          ...waiting,
          type: "feedback_request",
          preview: {
            kind: "bug",
            subject: "Subject",
            expected: "",
            actual: "",
            workaround: "",
            trace: null,
          },
          feedbackStatus: "pending",
        }),
      },
      {
        // The provider never reported reading it, so the orchestrator queues it.
        type: "turn-item.updated",
        payload: makeTurnItem(threadId, TurnItemId.make("item:steer"), at, {
          type: "user_message",
          runId,
          status: "pending",
          inputIntent: "steer",
          messageId: MessageId.make("message:steer"),
          text: "Also this",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
        }),
      },
    ]);

    const { events } = yield* restart;

    assert.deepEqual(
      events.flatMap((event) =>
        event.type === "turn-item.updated" && event.payload.type !== "system_notice"
          ? [event.payload.id]
          : [],
      ),
      ["item:secret"],
    );
    const { turnItems } = yield* (yield* ProjectionStore.ProjectionStoreV2).getThreadRecords(
      threadId,
      ["turnItems"],
    );
    const cards = new Map(turnItems.map((item) => [String(item.id), item]));
    const secret = cards.get("item:secret");
    assert.deepEqual(
      [secret?.status, secret?.type === "secret_request" && secret.secretStatus],
      ["cancelled", "cancelled"],
    );
    assert.deepEqual(
      ["item:link", "item:feedback", "item:steer"].map((id) => cards.get(id)?.status),
      ["waiting", "waiting", "pending"],
    );
  }).pipe(Effect.provide(layerRecovery)),
);

it.effect.each([
  { capture: "still to replay", replayable: true },
  { capture: "gone", replayable: false },
])("a run waiting on a checkpoint capture $capture", ({ replayable }) =>
  Effect.gen(function* () {
    yield* seed([
      thread,
      {
        type: "provider-thread.updated",
        payload: makeProviderThread(threadId, providerThreadId, at, {
          pendingBackgroundTasks: [
            { taskId: "item:background", kind: "command", description: "Finish" },
          ],
        }),
      },
      {
        type: "run.created",
        payload: makeRun(threadId, runId, at, { status: "waiting", providerThreadId }),
      },
      {
        type: "turn-item.updated",
        payload: makeTurnItem(threadId, TurnItemId.make("item:background"), at, {
          type: "command_execution",
          input: "sleep 30",
          status: "running",
          runId,
          providerThreadId,
        }),
      },
    ]);
    if (replayable) {
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      yield* outbox.enqueue([
        {
          id: "effect:capture",
          commandId: CommandId.make(`command:effect:checkpoint.capture:${runId}`),
          threadId,
          request: {
            type: "checkpoint.capture",
            runId,
            scopeId: CheckpointScopeId.make("scope:recovery"),
          },
        },
      ]);
      // The dead worker had started it.
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE orchestration_v2_effect_outbox SET status = 'running', attempt_count = 1`;
    }

    const { summary, events } = yield* restart;

    assert.equal(summary.terminalizedRuns, replayable ? 0 : 1);
    assert.equal(summary.requeuedEffects, replayable ? 1 : 0);
    assert.equal(
      events.some((event) => event.type === "run.updated"),
      !replayable,
    );
    const projection = yield* (yield* ProjectionStore.ProjectionStoreV2).getThreadProjection(
      threadId,
    );
    assert.equal(projection.runs[0]?.status, replayable ? "waiting" : "cancelled");
    // The background command died with its process either way, and the next turn is told so.
    assert.equal(projection.turnItems[0]?.status, "cancelled");
    assert.deepEqual(projection.providerThreads[0]?.pendingBackgroundTasks, []);
    assert.deepEqual(
      events.flatMap((event) =>
        event.type === "run.background-work-cancelled"
          ? [
              [
                event.payload.runId,
                event.payload.restartCancelledBackgroundWork.map((work) => work.kind),
              ],
            ]
          : [],
      ),
      [[runId, ["shell"]]],
    );
  }).pipe(Effect.provide(layerRecovery)),
);

interface UnstartedCase {
  readonly name: string;
  readonly status: "queued" | "preparing" | "starting" | "running";
  /** What the restart does with the run: holds it for the user, sends it again, or ends it. An
   * interrupted setup can be retried; a cancelled one would start in the project checkout. */
  readonly ends: "held" | "resent" | "cancelled" | "interrupted";
  readonly message?: Partial<Parameters<typeof makeMessage>[3]>;
  readonly run?: Partial<Parameters<typeof makeRun>[3]>;
  readonly thread?: Partial<Parameters<typeof makeThread>[2]>;
  readonly rows?: ReadonlyArray<EventRow>;
  readonly earlierResends?: number;
}

const delegatedMessage = { createdBy: "agent", creationSource: "mcp" } as const;
const limitedRunId = RunId.make("run:limited");
const pendingQuestion = (nodeId: NodeId, questionRunId: RunId): ReadonlyArray<EventRow> => [
  {
    type: "runtime-request.updated",
    payload: {
      id: RuntimeRequestId.make("request:question"),
      nodeId,
      providerTurnId: null,
      nativeRequestRef: null,
      kind: "user_input",
      status: "pending",
      responseCapability: { type: "message" },
      createdAt: at,
      resolvedAt: null,
    },
  },
  {
    type: "turn-item.updated",
    payload: makeTurnItem(threadId, TurnItemId.make("item:question"), at, {
      type: "user_input_request",
      requestId: RuntimeRequestId.make("request:question"),
      questions: [],
      runId: questionRunId,
      nodeId,
      status: "waiting",
    }),
  },
];
const steeredAttemptId = RunAttemptId.make("attempt:steered");

it.effect.each<UnstartedCase>([
  { name: "a queued message", status: "queued", ends: "held" },
  {
    name: "a run still preparing its new worktree",
    status: "preparing",
    ends: "interrupted",
    run: {
      workspacePreparation: {
        type: "worktree",
        baseRef: "parent-local-commit",
        startFromOrigin: false,
      },
    },
  },
  { name: "a user's message whose provider was starting", status: "starting", ends: "held" },
  {
    name: "a starting message beside an earlier run's question",
    status: "starting",
    ends: "held",
    rows: [
      {
        type: "node.updated",
        payload: makeNode(threadId, NodeId.make("node:earlier"), at, {
          runId: RunId.make("run:earlier"),
          status: "waiting",
        }),
      },
      ...pendingQuestion(NodeId.make("node:earlier"), RunId.make("run:earlier")),
    ],
  },
  {
    name: "a starting run that already asked a question",
    status: "starting",
    ends: "cancelled",
    rows: pendingQuestion(rootNodeId, runId),
  },
  {
    name: "a scheduled prompt whose provider was starting",
    status: "starting",
    ends: "resent",
    message: { scheduledTaskId: "scheduled-task" } as never,
  },
  {
    name: "a run restarting for a steer its provider had taken",
    status: "starting",
    ends: "cancelled",
    run: { startedAt: at },
    rows: [
      {
        type: "run-attempt.created",
        payload: attempt({ id: steeredAttemptId, status: "interrupted", completedAt: at }),
      },
      {
        type: "provider-turn.updated",
        payload: providerTurn({
          runAttemptId: steeredAttemptId,
          status: "interrupted",
          completedAt: at,
        }),
      },
    ],
  },
  { name: "a running message no provider accepted", status: "running", ends: "held" },
  {
    name: "a delegated prompt no provider accepted",
    status: "running",
    ends: "resent",
    message: delegatedMessage,
  },
  {
    name: "a delegated prompt three restarts already cut",
    status: "running",
    ends: "cancelled",
    message: delegatedMessage,
    earlierResends: 3,
  },
  {
    name: "a delegated prompt in a snoozed thread",
    status: "running",
    ends: "cancelled",
    message: delegatedMessage,
    thread: { snoozedUntil: DateTime.makeUnsafe("2099-07-25T09:00:00.000Z") },
  },
  {
    name: "a delegated prompt its parent stopped",
    status: "running",
    ends: "cancelled",
    message: delegatedMessage,
    rows: [
      {
        type: "turn-item.updated",
        payload: makeTurnItem(threadId, TurnItemId.make("item:stop"), at, {
          type: "run_interrupt_request",
          message: "Stop",
          runId,
          nodeId: rootNodeId,
        }),
      },
    ],
  },
  {
    name: "an automatic resume after a usage limit",
    status: "running",
    ends: "cancelled",
    message: { createdBy: "agent", creationSource: "server" },
    run: { usageLimitContinuationOfRunId: limitedRunId },
    thread: {
      limitRecovery: {
        runId: limitedRunId,
        resetAt: "1970-01-01T00:00:00.000Z",
        autoResume: true,
      },
    },
  },
])("after a restart, $name", (scenario) =>
  Effect.gen(function* () {
    const { status, ends } = scenario;
    const ended = ends === "cancelled" || ends === "interrupted";
    const started = status === "running";
    const startedAt = started ? at : null;
    yield* seed([
      { type: "thread.created", payload: makeThread(threadId, at, scenario.thread) },
      {
        type: "provider-thread.updated",
        payload: makeProviderThread(threadId, providerThreadId, at),
      },
      {
        type: "run.created",
        payload: makeRun(threadId, runId, at, {
          status,
          startedAt,
          activeAttemptId: attemptId,
          rootNodeId,
          providerThreadId,
          userMessageId,
          queuePosition: scenario.status === "queued" ? 1 : null,
          ...scenario.run,
        }),
      },
      {
        type: "run-attempt.created",
        payload: attempt({ attemptOrdinal: 2, status: started ? "running" : "pending", startedAt }),
      },
      {
        type: "node.updated",
        payload: makeNode(threadId, rootNodeId, at, {
          runId,
          kind: "root_turn",
          status: started ? "running" : "pending",
          startedAt,
          completedAt: null,
        }),
      },
      {
        type: "message.updated",
        payload: makeMessage(threadId, userMessageId, at, {
          role: "user",
          runId,
          ...scenario.message,
        }),
      },
      ...(scenario.rows ?? []),
    ]);
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    const resendCommandId = CommandId.make(`command:restart-resend:${runId}`);
    const earlier = Array.from({ length: scenario.earlierResends ?? 0 }, (_, index) => ({
      id: `effect:earlier-resend:${index}`,
      commandId: resendCommandId,
      threadId,
      request: { type: "provider-turn.start" as const, runId },
    }));
    yield* outbox.enqueue(earlier);
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE orchestration_v2_effect_outbox SET status = 'cancelled', attempt_count = 1`;

    const { summary, events } = yield* restart;
    const pending = yield* sql<{ id: string }>`
      SELECT effect_id AS id FROM orchestration_v2_effect_outbox WHERE status = 'pending'`;

    assert.equal(summary.terminalizedRuns, ended ? 1 : 0);
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const projection = yield* projections.getThreadProjection(threadId);
    const [run] = projection.runs;
    assert.deepInclude(run, {
      status: ended ? ends : ends === "resent" ? "starting" : "queued",
      // Nothing was accepted, so the next start is this run's first.
      startedAt: scenario.run?.startedAt ?? null,
      ...(ends === "held" ? { queuePosition: 1, queueHeld: true } : {}),
    });
    const asked = scenario.rows?.some(
      (row) => row.type === "runtime-request.updated" && row.payload.nodeId === rootNodeId,
    );
    // Only rows that change are written.
    const end = ended ? ends : "pending";
    assert.deepEqual(
      statuses(events).filter(
        ([type]) => type === "run-attempt.updated" || type === "node.updated",
      ),
      [
        ...(ended || started ? [["run-attempt.updated", attemptId, end]] : []),
        ...((ended && !asked) || started ? [["node.updated", rootNodeId, end]] : []),
      ],
    );
    const current = projection.attempts.find((row) => row.id === attemptId);
    const root = projection.nodes.find((row) => row.id === rootNodeId);
    if (ended) {
      assert.equal(current?.status, ends);
      // A question the user can still answer keeps its node open.
      assert.equal(root?.status, asked ? "pending" : ends);
    } else {
      assert.deepInclude(current, { status: "pending", startedAt: null });
      assert.deepInclude(root, { status: "pending", startedAt: null });
    }
    assert.deepEqual(
      (yield* outbox.listByCommandId(resendCommandId)).flatMap((effect) =>
        effect.status === "pending" ? [effect.request] : [],
      ),
      ends === "resent" ? [{ type: "provider-turn.start", runId }] : [],
    );
    assert.lengthOf(pending, ends === "resent" ? 1 : 0, "the restart asks for nothing else");
    if (scenario.thread?.limitRecovery) {
      // A fresh request id lets the limit worker send the resume again.
      const rearmed = events.flatMap((event) =>
        event.type === "thread.metadata-updated" ? [event.payload.limitRecovery?.requestId] : [],
      );
      const receipts = yield* sql<{ command_id: CommandId }>`
        SELECT command_id FROM orchestration_command_receipts
        WHERE command_type = 'provider-runtime.reconcile'`;
      assert.deepEqual(
        rearmed,
        receipts.map((receipt) => receipt.command_id),
      );
      assert.lengthOf(rearmed, 1);
      assert.equal(projection.thread.limitRecovery?.autoResume, true);
    }
  }).pipe(Effect.provide(layerRecovery)),
);
