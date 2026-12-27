/** Native causal preservation cases; no injected provider receipts or scheduling replacements. */
import { stripT3PromptInstructions } from "@t3tools/provider-core/server/orchestrationInstructions";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { assert, it } from "@effect/vitest";
import * as NodeUtil from "node:util";
import * as Logger from "effect/Logger";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  MessageId,
  ProjectId,
  ThreadId,
  type RunId,
  type RunAttemptId,
} from "@t3tools/contracts/baseSchemas";
import { ChatAttachmentId } from "@t3tools/contracts/chatAttachment";
import { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import { DroidSettings } from "@t3tools/contracts/settings";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2Command,
  OrchestrationV2RunJson,
  OrchestrationV2CheckpointScopeJson,
  OrchestrationV2CheckpointJson,
} from "@t3tools/contracts/orchestrationV2";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Fiber from "effect/Fiber";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as SqlClient from "effect/sql/SqlClient";
import type { AcpProtocolLogEvent } from "effect-acp/protocol";
import * as Config from "../config.ts";
import { createDeterministicAttachmentId, resolveAttachmentPath } from "../attachmentStore.ts";
import { layerMemory as SqlitePersistenceMemory } from "../persistence/Sqlite.ts";
import * as ScientTestProviderHost from "../../testkit/ScientTestProviderHost.ts";
import { makeDroidAcpRuntime } from "../provider/acp/DroidAcpSupport.ts";
import { scriptedDroid } from "../provider/testUtils/scriptedDroid.ts";
import { AcpTransportError } from "effect-acp/errors";
import { RuntimePolicyV2 } from "./RuntimePolicy.ts";
import { makeDroidAdapterV2, type DroidAdapterV2Options } from "./Adapters/DroidAdapterV2.ts";
import { CommandReceiptStoreV2 } from "./CommandReceiptStore.ts";
import { EffectOutboxV2 } from "./EffectOutbox.ts";
import { EventStoreV2 } from "./EventStore.ts";
import {
  ThreadCommandExecutor,
  layer as threadCommandExecutorLayer,
} from "./ThreadCommandExecutor.ts";
import {
  ProviderAdapterTurnStartError,
  type ProviderAdapterSessionRuntime,
  type ProviderAdapterTurnInput,
} from "@t3tools/provider-core/server/ProviderAdapter";
import { OrchestrationEffectWorkerV2 } from "./EffectWorker.ts";
import { layer as idAllocatorLayer } from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { ProviderSessionManagerV2 } from "./ProviderSessionManager.ts";
import { OrchestratorV2 } from "./Orchestrator.ts";
import { layerFromAdapters as makeLayer } from "./ProviderAdapterRegistry.ts";
import { layerWithRegistry as makeOrchestratorV2ReplayLayerWithRegistry } from "../../testkit/ProviderReplayHarness.ts";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";

const decodeDroidSettings = Schema.decodeEffect(DroidSettings);
const decodeMessageContext = Schema.decodeUnknownSync(OrchestrationMessageContext);

const decodeRunJson = Schema.decodeSync(Schema.fromJsonString(OrchestrationV2RunJson));
const decodeCheckpointScopeJson = Schema.decodeSync(
  Schema.fromJsonString(OrchestrationV2CheckpointScopeJson),
);
const decodeCheckpointJson = Schema.decodeSync(
  Schema.fromJsonString(OrchestrationV2CheckpointJson),
);
const encodeNativeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
// A run completes when its turn ends; its turn-end checkpoint capture commits afterwards.
const captured = (run: OrchestrationV2Run | undefined) =>
  run?.status === "completed" && run.checkpointId !== null;
const decodeNativePrompt = Schema.decodeUnknownSync(
  Schema.Struct({
    prompt: Schema.Array(Schema.Struct({ text: Schema.String })),
  }),
);

const fixtureServices = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  idAllocatorLayer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
  McpProviderSessions.layer,
  Config.layerTest(process.cwd(), { prefix: "droid-steer-preservation-" }).pipe(
    Layer.provide(NodeServices.layer),
  ),
);
const outer = ScientTestProviderHost.layer.pipe(Layer.provideMerge(fixtureServices));
const decodePhase = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      text: Schema.String,
      cwd: Schema.String,
      model: Schema.String,
      autonomy: Schema.String,
    }),
  ),
);
const peerBody = `
const controls = process.env.DROID_STEER_CONTROLS;
const pending = [];
const variant = process.env.DROID_STEER_VARIANT;
const task = () => update({ sessionUpdate: "tool_call", toolCallId: "task", title: "Task", kind: "other", status: "pending",
  rawInput: { subagent_type: "explorer", description: "Review the host", prompt: "Review it.", await: variant === "foreground-task" } });
const taskResult = (id, text) => update({ sessionUpdate: "tool_call_update", toolCallId: id, status: "completed",
  rawOutput: { text }, content: [{ type: "content", content: { type: "text", text } }] });
const report = (id, taskId, status) => {
  update({ sessionUpdate: "tool_call", toolCallId: id, title: "TaskOutput", kind: "other", status: "pending",
    rawInput: { task_id: taskId, block: true, timeout: 600000 } });
  taskResult(id, "Task ID: " + taskId + "\\nDescription: Review the host\\nStatus: " + status + "\\nDuration: 1s\\n\\nThe host is sound.");
};
const wire = (toolCallId, sessionUpdate, status) => JSON.stringify({ jsonrpc: "2.0", method: "session/update",
  params: { sessionId: "scripted", update: { sessionUpdate, toolCallId, title: "Run " + toolCallId, kind: "execute", status } } }) + "\\n";
const openSteps = new Map();
const steps = (...calls) => {
  for (const [id, , status] of calls) openSteps.set(id, status);
  process.stdout.write(calls.map(call => wire(...call)).join(""));
};
function onPrompt(message) {
  const full = message.params.prompt[0].text;
  const text = full.match(/^<user_request>\\n([\\s\\S]*)\\n<\\/user_request>/)?.[1] ?? full;
  fs.appendFileSync(controls + "/phases.ndjson", JSON.stringify({text, cwd: process.cwd(), model: state.model, autonomy: state.autonomy}) + "\\n");
  pending.push(message);
  if (text === "ordinary-restart" || text.endsWith("User message:\\nordinary-restart")) fs.writeFileSync("ordinary-restart.txt", JSON.stringify({cwd: process.cwd(), autonomy: state.autonomy}));
  if (text === "first") {
    if (variant === "foreground-task" || variant === "background") {
      task();
      if (variant === "background") taskResult("task", "Task launched in background.\\ntask_id: t-1\\nsession_id: t-1");
    } else steps(["run", "tool_call", "pending"], ["run", "tool_call_update", "in_progress"]);
  }
  if (text === "follow-up" && variant === "reannounce") steps(["run", "tool_call_update", "in_progress"]);
  update({ sessionUpdate: "agent_message_chunk", content: {type: "text", text: variant === "tail" && text === "first" ? "Keep the old answer." : "native prompt: " + text} });
}
onCancel = () => {
  steps(...Array.from(openSteps).filter(([,status]) => status === "pending" || status === "in_progress").map(([id]) => [id, "tool_call_update", "failed"]));
  for (const message of pending.splice(0)) reply(message, {stopReason: "cancelled"});
};
setInterval(() => {
  for (const name of ["handoff", "finish-run", "finish-next", "finish-prompt", "finish-first", "abort-first", "fail-prompt", "fail-first", "bg-running", "bg-unknown", "bg-other", "bg-completed"]) {
    const file = controls + "/" + name;
    if (!fs.existsSync(file)) continue;
    fs.unlinkSync(file);
    if (name === "handoff") steps(["run", "tool_call_update", "completed"], ["next", "tool_call", "in_progress"]);
    if (name === "finish-run") steps(["run", "tool_call_update", "completed"]);
    if (name === "finish-next") steps(["next", "tool_call_update", "completed"]);
    if (name === "finish-prompt") for (const message of pending.splice(0)) reply(message, {stopReason: "end_turn"});
    if (name === "fail-first") { const first = pending.shift(); if (first) fail(first, {code: -32603, message: "Internal error", data: "boom"}); }
    if (name === "fail-prompt") for (const message of pending.splice(0)) fail(message, {code: -32603, message: "Internal error", data: "boom"});
    if (name === "finish-first" || name === "abort-first") {
      const first = pending.shift();
      if (variant === "old-live") steps(["run", "tool_call_update", "in_progress"]);
      if (variant === "late") steps(["late", "tool_call", "pending"]);
      if (first) reply(first, {stopReason: name === "abort-first" ? "cancelled" : "end_turn"});
    }
    if (name === "bg-running") report("check", "t-1", "running");
    if (name === "bg-unknown") report("unknown", "t-other", "completed");
    if (name === "bg-other") process.stdout.write(JSON.stringify({jsonrpc:"2.0", method:"session/update", params:{sessionId:"another", update:{sessionUpdate:"tool_call_update",toolCallId:"task",status:"completed"}}}) + "\\n");
    if (name === "bg-completed") report("wait", "t-1", "completed");
  }
}, 5);
`;

type NativeHooks = {
  batchBegin?: Effect.Effect<void> | undefined;
  afterReserve?: Effect.Effect<void> | undefined;
  beforeConsume?: Effect.Effect<void> | undefined;
  promptReturn?: Effect.Effect<void> | undefined;
  cancel?: Effect.Effect<void> | undefined;
  afterCancel?: Effect.Effect<void> | undefined;
  failAfterCancel?: boolean;
  afterStart?: (
    input: ProviderAdapterTurnInput,
  ) => Effect.Effect<void, ProviderAdapterTurnStartError>;
  ownerConfigured?: Effect.Effect<void>;
  terminalProbe?: (input: {
    attemptId: RunAttemptId;
    status: Parameters<NonNullable<ProviderAdapterSessionRuntime["droidSteerTerminalHeld"]>>[1];
    held: boolean;
  }) => Effect.Effect<void>;
  lockRequested?: Effect.Effect<void>;
  lockAcquired?: Effect.Effect<void>;
};
const fixture = Effect.fnUntraced(function* (name: string, variant = "normal") {
  const fs = yield* FileSystem.FileSystem;
  const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
  // Optional synthetic receipts survive the test reporter suppressing successful stdout.
  const receiptDirectory = (yield* HostProcess.Environment).DROID_STEER_RECEIPTS;
  if (receiptDirectory !== undefined)
    yield* fs.makeDirectory(receiptDirectory, { recursive: true });
  const record = (phase: string, value: unknown) =>
    receiptDirectory === undefined
      ? Effect.void
      : fs
          .writeFileString(
            `${receiptDirectory}/${name}-${phase}.json`,
            JSON.stringify(value, null, 2) + "\n",
          )
          .pipe(Effect.orDie);
  const controls = yield* fs.makeTempDirectoryScoped({ prefix: "droid-steer-controls-" });
  const workspace = yield* checkpointWorkspace(`droid-steer-${name}`);
  const cwd = yield* fs.realPath(workspace);
  const peer = yield* scriptedDroid(peerBody, {
    DROID_STEER_CONTROLS: controls,
    DROID_STEER_VARIANT: variant,
  });
  const hooks: NativeHooks = {};
  const nativeSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const pids: number[] = [];
  const exits: Array<Fiber.Fiber<unknown>> = [];
  const spawner = ChildProcessSpawner.make((command) =>
    nativeSpawner.spawn(command).pipe(
      Effect.tap((handle) =>
        Effect.gen(function* () {
          pids.push(Number(handle.pid));
          exits.push(yield* handle.exitCode.pipe(Effect.exit, Effect.forkDetach));
        }),
      ),
    ),
  );
  // Layer disposal precedes these witnesses and then the fixture directory finalizers.
  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      const exitResults = yield* Effect.forEach(exits, (exit) =>
        Fiber.join(exit).pipe(Effect.timeout("5 seconds"), Effect.orDie),
      );
      for (const pid of pids) assert.throws(() => process.kill(pid, 0), /ESRCH/u);
      const cleanup = { name, pids, exitResults, gone: true };
      yield* record("cleanup", cleanup);
      yield* Effect.log("DROID_STEER_CLEANUP", encodeNativeJson(cleanup));
    }),
  );
  const protocol: AcpProtocolLogEvent[] = [];
  const decodedQueue = yield* Queue.unbounded<AcpProtocolLogEvent>();
  const instanceId = ProviderInstanceId.make(`droid-steer-${name}`);
  const threadId = ThreadId.make(`droid-steer:${name}`);
  const stoppedDelegatedTaskParents: Array<ThreadId> = [];
  const selection = { instanceId, model: "droid-native" };
  const otherSelection = {
    instanceId: ProviderInstanceId.make(`droid-steer-other-${name}`),
    model: "droid-other",
    options: [],
  };
  let policyCwd = cwd;
  const policyLayer = Layer.succeed(RuntimePolicyV2, {
    resolve: ({ thread }) =>
      Effect.sync(() => ({
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        cwd: policyCwd,
      })),
  });
  const config = yield* Config.ServerConfig;
  const adapterOptions = {
    testHooks: {
      afterDroidDecodedBatchBegin: () => hooks.batchBegin ?? Effect.void,
      afterDroidSteerReserved: () => hooks.afterReserve ?? Effect.void,
      beforeDroidSteerConsume: () => hooks.beforeConsume ?? Effect.void,
      afterPromptRpcSucceeded: () => hooks.promptReturn ?? Effect.void,
    },
    instanceId,
    settings: yield* decodeDroidSettings({
      enabled: true,
      binaryPath: peer.binaryPath,
    }),
    environment: { PATH: (yield* HostProcess.Environment).PATH },
    sensitiveEnvironmentValues: [],
    makeRuntime: (input: Parameters<DroidAdapterV2Options["makeRuntime"]>[0]) =>
      makeDroidAcpRuntime({
        ...input,
        // Teardown sleeps this whole grace after SIGTERM (1 s by default).
        processGroupTerminationGrace: "100 millis",
        protocolLogging: {
          logIncoming: true,
          logOutgoing: true,
          logger: (event) =>
            Effect.sync(() => {
              protocol.push(event);
              Queue.offerUnsafe(decodedQueue, event);
            }),
        },
      }).pipe(
        Effect.map((runtime) => ({
          ...runtime,
          cancel: Effect.suspend(() =>
            (hooks.cancel ?? Effect.void).pipe(
              Effect.andThen(runtime.cancel),
              Effect.andThen(hooks.afterCancel ?? Effect.void),
              Effect.andThen(
                hooks.failAfterCancel
                  ? Effect.fail(
                      new AcpTransportError({
                        operation: "call-rpc",
                        method: "session/cancel",
                        cause: "Synthetic uncertainty after actual cancel",
                      }),
                    )
                  : Effect.void,
              ),
            ),
          ),
        })),
      ),
    childProcessSpawner: spawner,
    selfInvocation: yield* resolveSelfInvocation(),
    onAuthenticationRejected: () => Effect.die("Synthetic Droid must not authenticate"),
  } satisfies DroidAdapterV2Options;
  const nativeAdapter = yield* makeDroidAdapterV2(adapterOptions);
  const terminalProbes: Array<{
    attemptId: RunAttemptId;
    status: Parameters<NonNullable<ProviderAdapterSessionRuntime["droidSteerTerminalHeld"]>>[1];
    held: boolean;
  }> = [];
  const adapter = {
    ...nativeAdapter,
    openSession: (input: Parameters<typeof nativeAdapter.openSession>[0]) =>
      nativeAdapter.openSession(input).pipe(
        Effect.map((runtime) => ({
          ...runtime,
          startTurn: (turn: ProviderAdapterTurnInput) =>
            runtime
              .startTurn(turn)
              .pipe(Effect.andThen(Effect.suspend(() => hooks.afterStart?.(turn) ?? Effect.void))),
          ...(runtime.configureDroidSteerOwner === undefined
            ? {}
            : {
                configureDroidSteerOwner: (
                  owner: Parameters<
                    NonNullable<ProviderAdapterSessionRuntime["configureDroidSteerOwner"]>
                  >[0],
                ) =>
                  runtime.configureDroidSteerOwner!(owner).pipe(
                    Effect.andThen(Effect.suspend(() => hooks.ownerConfigured ?? Effect.void)),
                  ),
              }),
          ...(runtime.droidSteerTerminalHeld === undefined
            ? {}
            : {
                droidSteerTerminalHeld: (
                  attemptId: RunAttemptId,
                  status: Parameters<
                    NonNullable<ProviderAdapterSessionRuntime["droidSteerTerminalHeld"]>
                  >[1],
                ) =>
                  runtime.droidSteerTerminalHeld!(attemptId, status).pipe(
                    Effect.tap((held) =>
                      Effect.suspend(() => {
                        const probe = { attemptId, status, held };
                        terminalProbes.push(probe);
                        return hooks.terminalProbe?.(probe) ?? Effect.void;
                      }),
                    ),
                  ),
              }),
        })),
      ),
  };
  const otherAdapter = yield* makeDroidAdapterV2({
    ...adapterOptions,
    instanceId: otherSelection.instanceId,
  });
  const databaseLayer = SqlitePersistenceMemory;
  const services = yield* Layer.build(
    makeOrchestratorV2ReplayLayerWithRegistry(
      { name: `droid-steer-${name}`, runtimePolicyOverride: { cwd } },
      makeLayer([adapter, otherAdapter]),
      {
        configureMcp: false,
        mcpProviderSessionsLayer: Layer.succeed(
          McpProviderSessions.McpProviderSessions,
          mcpSessions,
        ),
        runEffectWorker: false,
        databaseLayer: databaseLayer,
        runtimePolicyLayer: policyLayer,
        layerServerConfig: Layer.succeed(Config.ServerConfig, config),
        ...(name === "policy"
          ? {
              threads: {
                // The captured-policy case has no children; preserve native Stop's outbox seam.
                stopDelegatedTasks: (input: {
                  readonly threadId: ThreadId;
                  readonly commandId: CommandId;
                }) =>
                  Effect.sync(() => {
                    assert.equal(input.threadId, threadId);
                    assert.equal(input.commandId, CommandId.make(`${name}:stop`));
                    stoppedDelegatedTaskParents.push(input.threadId);
                  }),
              },
            }
          : {}),
      },
    ).pipe(Layer.provideMerge(Layer.merge(databaseLayer, threadCommandExecutorLayer))),
  );
  const locks = Context.get(services, ThreadCommandExecutor);
  const actualWithLock = locks.withLock;
  const lockTrace: Array<{ phase: string; id: number; key: ThreadId }> = [];
  let nextLockId = 0;
  const observeWithLock: ThreadCommandExecutor["Service"]["withLock"] = (key, effect) =>
    Effect.suspend(() => {
      const id = ++nextLockId;
      lockTrace.push({ phase: "requested", id, key });
      return (hooks.lockRequested ?? Effect.void).pipe(
        Effect.andThen(
          actualWithLock(
            key,
            Effect.sync(() => {
              lockTrace.push({ phase: "acquired", id, key });
            }).pipe(
              Effect.andThen(Effect.suspend(() => hooks.lockAcquired ?? Effect.void)),
              Effect.andThen(effect),
            ),
          ),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            lockTrace.push({ phase: "released", id, key });
          }),
        ),
      );
    });
  // Observe the exact shared executor object; every acquisition still delegates
  // to its real nonrecursive keyed semaphore.
  Object.assign(locks, { withLock: observeWithLock });
  const orchestrator = Context.get(services, OrchestratorV2);
  const rawWorker = Context.get(services, OrchestrationEffectWorkerV2);
  const awaitClaimable = Effect.gen(function* () {
    const deadline = yield* rawWorker.nextClaimableAt();
    if (Option.isNone(deadline)) return false;
    const wait =
      DateTime.toEpochMillis(deadline.value) - DateTime.toEpochMillis(yield* DateTime.now);
    if (wait > 0) yield* TestClock.adjust(wait);
    return true;
  });
  const worker = {
    ...rawWorker,
    drain: (maxEffects = 12) =>
      Effect.gen(function* () {
        yield* awaitClaimable;
        let drained = yield* rawWorker.drain(maxEffects);
        // An admitted cancel may settle natively before its canonical turn update is ingested.
        for (let remaining = maxEffects; remaining > 0; remaining--) {
          const p = yield* Context.get(services, OrchestratorV2).getThreadProjection(threadId);
          if (!p.runs.some((run) => run.heldDroidSteer?.phase === "pre_admission")) break;
          if (!(yield* awaitClaimable)) break;
          drained += yield* rawWorker.drain(maxEffects);
        }
        return drained;
      }),
  };
  const receipts = Context.get(services, CommandReceiptStoreV2);
  const outbox = Context.get(services, EffectOutboxV2);
  const sql = Context.get(services, SqlClient.SqlClient);
  const eventStore = Context.get(services, EventStoreV2);
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`${name}:create`),
    threadId,
    projectId: ProjectId.make(`project:${name}`),
    title: name,
    modelSelection: selection,
    runtimeMode: "approval-required",
    interactionMode: "default",
    branch: null,
    worktreePath: cwd,
    createdBy: "user",
    creationSource: "web",
  });
  const waitFor = Effect.fnUntraced(function* (
    predicate: (p: OrchestrationV2ThreadProjection) => boolean,
  ) {
    const afterSequence = yield* orchestrator.getThreadEventSequence(threadId);
    return yield* Stream.concat(
      Stream.fromEffect(orchestrator.getThreadProjection(threadId)),
      orchestrator
        .streamStoredEventsFrom({ threadId, afterSequence })
        .pipe(Stream.mapEffect(() => orchestrator.getThreadProjection(threadId))),
    ).pipe(
      Stream.filter(predicate),
      Stream.runHead,
      Effect.timeout("15 seconds"),
      Effect.map((found) => {
        assert.ok(Option.isSome(found));
        return found.value;
      }),
      Effect.tapError(() =>
        orchestrator
          .getThreadProjection(threadId)
          .pipe(Effect.tap((p) => Effect.log("DROID_STEER_TIMEOUT", encodeNativeJson(p)))),
      ),
    );
  });
  type DispatchOverrides = Partial<
    Pick<
      Extract<OrchestrationV2Command, { type: "message.dispatch" }>,
      | "modelSelection"
      | "runtimeMode"
      | "interactionMode"
      | "context"
      | "attachments"
      | "selectedScientSkillNames"
      | "dispatchMode"
    >
  >;
  const send = Effect.fnUntraced(function* (
    text: string,
    target?: RunId,
    queued = false,
    overrides: DispatchOverrides = {},
  ) {
    const commandId = CommandId.make(`${name}:send:${text}`);
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId,
      threadId,
      messageId: MessageId.make(`${name}:message:${text}`),
      text,
      attachments: [],
      modelSelection: selection,
      runtimeMode: "approval-required",
      interactionMode: "default",
      dispatchMode: target
        ? { type: "steer_active", targetRunId: target }
        : { type: queued ? "queue_after_active" : "start_immediately" },
      createdBy: "user",
      creationSource: "web",
      ...overrides,
    });
    const receipt = yield* receipts.getByCommandId(commandId);
    assert.ok(Option.isSome(receipt));
    assert.equal(receipt.value.status, "accepted");
    return commandId;
  });
  const wire = peer
    .readLog()
    .pipe(
      Effect.map((log) =>
        log.flatMap((row) =>
          row.method === "session/cancel"
            ? ["cancel"]
            : row.method === "session/prompt"
              ? [stripT3PromptInstructions(decodeNativePrompt(row.params).prompt[0]!.text)]
              : [],
        ),
      ),
    );
  const observe = Effect.fnUntraced(function* (phase: string, commandId: CommandId) {
    const projection = yield* orchestrator.getThreadProjection(threadId);
    const commandEffects = yield* outbox.listByCommandId(commandId);
    const runs = yield* sql<{
      run_id: string;
      status: string;
      payload_json: string;
    }>`SELECT run_id, status, payload_json FROM orchestration_v2_projection_runs WHERE thread_id = ${threadId} ORDER BY ordinal`;
    const attempts =
      yield* sql`SELECT attempt_id, run_id, status FROM orchestration_v2_projection_run_attempts WHERE thread_id = ${threadId} ORDER BY attempt_ordinal`;
    const scopes = yield* sql<{
      scope_id: string;
      payload_json: string;
    }>`SELECT scope_id, payload_json FROM orchestration_v2_projection_checkpoint_scopes WHERE thread_id = ${threadId} ORDER BY scope_id`;
    for (const row of runs) {
      const persisted = decodeRunJson(row.payload_json);
      const projected = projection.runs.find((run) => run.id === row.run_id)!;
      assert.equal(persisted.status, row.status);
      assert.equal(persisted.activeAttemptId, projected.activeAttemptId);
      assert.deepEqual(persisted.heldDroidSteer, projected.heldDroidSteer);
    }
    const nodes =
      yield* sql`SELECT node_id, status, payload_json FROM orchestration_v2_projection_nodes WHERE thread_id = ${threadId} ORDER BY node_id`;
    const allEffects =
      yield* sql`SELECT effect_id, command_id, status, payload_json FROM orchestration_v2_effect_outbox WHERE thread_id = ${threadId} ORDER BY effect_id`;
    const events = yield* eventStore.read({ threadId }).pipe(Stream.runCollect);
    const phases = (yield* fs.readFileString(`${controls}/phases.ndjson`))
      .trim()
      .split("\n")
      .map((line) => decodePhase(line));
    const trace = yield* wire;
    const snapshot = {
      name,
      phase,
      commandId,
      commandEffects,
      runs,
      attempts,
      scopes,
      nodes,
      allEffects,
      events,
      pids,
      terminalProbes,
      lockTrace,
      projection,
      outgoing: protocol.filter((event) => event.direction === "outgoing"),
      trace,
      phases,
      tools: projection.turnItems.filter((item) => item.type === "command_execution"),
      decoded: protocol.filter(
        (event) => event.direction === "incoming" && event.stage === "decoded",
      ),
    };
    yield* record(phase, snapshot);
    yield* Effect.log("DROID_STEER_CAUSAL", encodeNativeJson(snapshot));
    if (name !== "policy")
      assert.isTrue(
        phases.every(
          (native) =>
            native.cwd === cwd && native.model === selection.model && native.autonomy === "normal",
        ),
      );
    return {
      projection,
      commandEffects,
      trace,
      runs,
      scopes,
      phases,
      nodes,
      allEffects,
      events,
      lockTrace,
      terminalProbes,
    };
  });
  const release = (gate: string) => fs.writeFileString(`${controls}/${gate}`, "release");
  const start = Effect.fnUntraced(function* () {
    const commandId = yield* send("first");
    yield* worker.drain(12);
    const initial = yield* waitFor((p) =>
      variant === "background" || variant === "foreground-task"
        ? p.subagents.some((agent) => agent.status === "running")
        : p.turnItems.some(
            (item) =>
              item.type === "command_execution" &&
              item.nativeItemRef?.nativeId === "run" &&
              item.status === "running",
          ),
    );
    assert.lengthOf(initial.runs, 1);
    assert.lengthOf(initial.attempts, 1);
    assert.equal(initial.runs[0]!.status, "running");
    assert.equal(initial.runs[0]!.runtimeMode, "approval-required");
    assert.equal(initial.providerTurns[0]!.runAttemptId, initial.attempts[0]!.id);
    assert.isTrue(
      protocol.some(
        (event) =>
          event.direction === "incoming" &&
          event.stage === "decoded" &&
          JSON.stringify(event.payload).includes(
            variant === "background" || variant === "foreground-task" ? '"Task"' : '"in_progress"',
          ),
      ),
    );
    assert.isTrue(
      (yield* outbox.listByCommandId(commandId)).some(
        (effect) => effect.request.type === "provider-turn.start" && effect.status === "succeeded",
      ),
    );
    yield* observe("native-tool-observed-before-steer", commandId);
    return initial;
  });
  const waitDecoded = (predicate: (event: AcpProtocolLogEvent) => boolean) =>
    Stream.concat(Stream.fromIterable(protocol), Stream.fromQueue(decodedQueue)).pipe(
      Stream.filter(predicate),
      Stream.runHead,
      Effect.timeout("15 seconds"),
      Effect.tapError(() =>
        Effect.gen(function* () {
          yield* Effect.log(
            "DROID_DECODE_TIMEOUT",
            encodeNativeJson({
              projection: yield* orchestrator.getThreadProjection(threadId),
              wire: yield* wire,
              native: yield* peer.readLog(),
              phases: yield* fs.readFileString(`${controls}/phases.ndjson`),
            }),
          );
        }),
      ),
    );
  const manager = Context.get(services, ProviderSessionManagerV2);
  const stop = (runId: RunId) =>
    orchestrator.dispatch({
      type: "run.interrupt",
      commandId: CommandId.make(`${name}:stop`),
      threadId,
      runId,
      holdQueue: true,
    });
  const native = (initial: OrchestrationV2ThreadProjection) =>
    Effect.gen(function* () {
      const sessionId = initial.providerThreads.find(
        (thread) => thread.id === initial.runs[0]!.providerThreadId,
      )!.providerSessionId!;
      const owner = yield* manager.get(sessionId);
      assert.ok(Option.isSome(owner));
      return owner.value;
    });
  return {
    name,
    threadId,
    cwd,
    fs,
    config,
    nativePrompts: peer
      .readLog()
      .pipe(Effect.map((log) => log.filter((row) => row.method === "session/prompt"))),
    selection,
    otherSelection,
    setPolicyCwd: (next: string) => {
      policyCwd = next;
    },
    orchestrator,
    worker,
    outbox,
    receipts,
    sql,
    manager,
    hooks,
    pids,
    terminalProbes,
    lockTrace,
    stoppedDelegatedTaskParents,
    send,
    waitFor,
    waitDecoded,
    wire,
    protocol,
    release,
    observe,
    record,
    start,
    stop,
    native,
  };
});

const heldOwner = (
  p: OrchestrationV2ThreadProjection,
  initial: OrchestrationV2ThreadProjection,
) => {
  const run = p.runs.find((run) => run.id === initial.runs[0]!.id)!;
  assert.equal(run.status, "running");
  assert.equal(
    run.activeAttemptId,
    initial.runs[0]!.activeAttemptId,
    "Live native work must keep its current attempt while Steer is held",
  );
  assert.lengthOf(
    p.attempts.filter((attempt) => attempt.runId === run.id),
    1,
  );
  assert.equal(run.userMessageId, initial.runs[0]!.userMessageId);
  assert.equal(run.rootNodeId, initial.runs[0]!.rootNodeId);
  assert.equal(run.providerThreadId, initial.runs[0]!.providerThreadId);
  assert.deepEqual(run.modelSelection, initial.runs[0]!.modelSelection);
  assert.equal(p.attempts.find((attempt) => attempt.id === run.activeAttemptId)!.status, "running");
  assert.lengthOf(
    p.turnItems.filter(
      (item) =>
        item.type === "system_notice" &&
        item.message === "Follow-up held until Droid reaches a safe boundary.",
    ),
    1,
  );
};

it.effect(
  "holds explicit native Droid Steer through current tool completion without cancelling live work",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* fixture("g1");
        const initial = yield* h.start();
        const command = yield* h.send("follow-up", initial.runs[0]!.id);
        yield* h.worker.drain(12);
        const held = yield* h.observe("steer-effect-ingested-tool-still-open", command);
        assert.isTrue(
          held.commandEffects.some(
            (effect) => effect.status === "succeeded" || effect.status === "pending",
          ),
        );
        assert.deepEqual(
          held.trace,
          ["first"],
          "No cancel or follow-up while the native tool is unfinished",
        );
        heldOwner(held.projection, initial);
        assert.isTrue(
          held.projection.turnItems.some(
            (item) =>
              item.type === "user_message" &&
              item.inputIntent === "steer" &&
              item.inputAlreadyAdmitted === false,
          ),
        );
        yield* h.release("finish-run");
        yield* h.waitFor((p) =>
          p.turnItems.some(
            (item) => item.nativeItemRef?.nativeId === "run" && item.status === "completed",
          ),
        );
        yield* h.worker.drain(12);
        yield* h.waitFor((p) => p.attempts.length === 2 && p.runs[0]?.status === "running");
        yield* h.waitDecoded(
          (event) =>
            event.direction === "incoming" &&
            event.stage === "decoded" &&
            JSON.stringify(event.payload).includes("native prompt: follow-up"),
        );
        assert.deepEqual(yield* h.wire, ["first", "cancel", "follow-up"]);
        const delivered = yield* h.orchestrator.getThreadProjection(h.threadId);
        assert.isTrue(
          delivered.turnItems.some(
            (item) =>
              item.type === "user_message" &&
              item.inputIntent === "steer" &&
              item.inputAlreadyAdmitted === true,
          ),
        );
        yield* h.release("finish-prompt");
        yield* h.waitFor((p) => p.runs[0]?.status === "completed");
        yield* h.worker.drain(12);
        const settled = yield* h.waitFor((p) => captured(p.runs[0]));
        assert.lengthOf(settled.runs, 1);
        assert.equal(settled.runs[0]!.id, initial.runs[0]!.id);
        assert.deepEqual(
          settled.attempts.map((attempt) => attempt.status),
          ["superseded", "completed"],
        );
      }),
    ).pipe(Effect.provide(outer)),
);

type Harness = Effect.Success<ReturnType<typeof fixture>>;
const advance = Effect.fnUntraced(function* (
  h: Harness,
  initial: OrchestrationV2ThreadProjection,
  command: CommandId,
  nativeWitness?: (event: AcpProtocolLogEvent) => boolean,
) {
  for (let remaining = 8; remaining > 0; remaining--) {
    yield* h.worker.drain(12);
    if (!(yield* h.outbox.listByCommandId(command)).some((effect) => effect.status === "pending"))
      break;
  }
  const adopted = yield* h.waitFor(
    (p) =>
      p.runs.find((run) => run.id === initial.runs[0]!.id)?.activeAttemptId !==
        initial.runs[0]!.activeAttemptId &&
      p.runs.find((run) => run.id === initial.runs[0]!.id)?.status === "running",
  );
  const message = adopted.messages.find(
    (message) =>
      message.id === adopted.runs.find((run) => run.id === initial.runs[0]!.id)!.userMessageId,
  )!;
  yield* h.waitDecoded(
    (event) =>
      event.direction === "incoming" &&
      event.stage === "decoded" &&
      (nativeWitness?.(event) ??
        JSON.stringify(event.payload).includes(`native prompt: ${message.text}`)),
  );
  assert.isTrue(
    (yield* h.outbox.listByCommandId(command)).some((effect) => effect.status === "succeeded"),
  );
  return adopted;
});
const nativeCase = <E, R>(
  name: string,
  variant: string,
  test: (h: Harness) => Effect.Effect<void, E, R>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      yield* test(yield* fixture(name, variant));
    }),
  ).pipe(
    Effect.provide(outer),
    Effect.withLogger(
      Logger.withConsoleLog(
        Logger.make(
          ({ message }) => `DROID_STEER_DIAGNOSTIC ${NodeUtil.inspect(message, { depth: 12 })}`,
        ),
      ),
    ),
  );

it.effect(
  "lets canonical Stop win while held without delivering the held native Droid prompt",
  () =>
    nativeCase("stop-held", "normal", (h) =>
      Effect.gen(function* () {
        const initial = yield* h.start();
        const command = yield* h.send("follow-up", initial.runs[0]!.id);
        yield* h.worker.drain(12);
        yield* h.stop(initial.runs[0]!.id);
        const stopped = yield* h.orchestrator.getThreadProjection(h.threadId);
        assert.isUndefined(stopped.runs[0]!.heldDroidSteer);
        assert.isTrue(
          (yield* h.outbox.listByCommandId(command)).every(
            (effect) => effect.status === "cancelled" || effect.status === "succeeded",
          ),
        );
        yield* h.worker.drain(12);
        const final = yield* h.waitFor((p) => p.runs[0]?.status === "interrupted");
        assert.lengthOf(final.attempts, 1);
        assert.equal(final.attempts[0]!.status, "interrupted");
        assert.lengthOf(
          final.turnItems.filter(
            (item) =>
              item.type === "system_notice" &&
              item.message === "Your waiting message was not delivered. Send it again to continue.",
          ),
          1,
        );
        assert.isFalse((yield* h.wire).includes("follow-up"));
        yield* h.release("finish-run");
        yield* h.worker.drain(12);
        assert.isFalse((yield* h.wire).includes("follow-up"));
        yield* h.observe("stop-held-settled", command);
      }),
    ),
);

it.effect(
  "does not replay a persisted Droid held intent after process-bound reconciliation or into a fresh native session",
  () =>
    nativeCase("replay", "normal", (h) =>
      Effect.gen(function* () {
        const initial = yield* h.start();
        const command = yield* h.send("follow-up", initial.runs[0]!.id);
        const persisted = yield* h.observe("persisted-held-before-process-loss", command);
        const revision = persisted.projection.runs[0]!.heldDroidSteer!.revision;
        const recovery = yield* h.outbox.reconcileAfterProcessLoss;
        assert.isAtLeast(recovery.cancelled, 1);
        yield* h.worker.drain(12);
        assert.deepEqual(yield* h.wire, ["first"]);
        const sessionId = initial.providerThreads[0]!.providerSessionId!;
        const old = yield* h.native(initial);
        yield* h.manager.close(sessionId);
        const fresh = yield* h.manager.open({
          threadId: h.threadId,
          providerSessionId: sessionId,
          modelSelection: h.selection,
          runtimePolicy: {
            cwd: h.cwd,
            runtimeMode: "approval-required",
            interactionMode: "default",
          },
        });
        assert.notEqual(fresh, old);
        assert.isUndefined(
          yield* fresh.reserveDroidSteer!({
            attemptId: initial.attempts[0]!.id,
            providerTurnId: initial.providerTurns[0]!.id,
            revision,
          }),
        );
        assert.isFalse(old.validateDroidSteer?.("retired-token") ?? false);
        yield* h.worker.drain(12);
        assert.deepEqual(yield* h.wire, ["first"]);
        assert.isTrue(
          (yield* h.outbox.listByCommandId(command)).every(
            (effect) => effect.status === "cancelled",
          ),
        );
        yield* h.observe("fresh-owner-has-no-replay-authority", command);
      }),
    ),
);

it.effect(
  "admits the captured Droid instance, model, modes, workspace and exact submitted input despite later defaults",
  () =>
    nativeCase("policy", "normal", (h) =>
      Effect.gen(function* () {
        const initial = yield* h.start();
        const targetCwd = yield* h.fs.realPath(
          yield* checkpointWorkspace("droid-steer-policy-target"),
        );
        const futureCwd = yield* h.fs.realPath(
          yield* checkpointWorkspace("droid-steer-policy-future"),
        );
        h.setPolicyCwd(targetCwd);
        const context = decodeMessageContext({
          version: 1,
          records: [
            {
              version: 1,
              contextId: "terminal-proof",
              kind: "terminal",
              label: "Captured terminal",
              terminalId: "terminal-proof",
              terminalLabel: "Captured terminal",
              lineStart: 1,
              lineEnd: 1,
              text: "CAPTURED_CONTEXT_ONLY",
            },
          ],
        });
        const attachment = {
          type: "file" as const,
          id: ChatAttachmentId.make(createDeterministicAttachmentId(h.threadId, "captured-file")!),
          name: "captured.txt",
          mimeType: "text/plain",
          sizeBytes: 14,
        };
        const file = resolveAttachmentPath({
          attachmentsDir: h.config.attachmentsDir,
          attachment,
        })!;
        yield* h.fs.makeDirectory(h.config.attachmentsDir, { recursive: true });
        yield* h.fs.writeFileString(file, "captured bytes");
        const beforeScopes = (yield* h.observe(
          "scope-before-held-policy",
          CommandId.make("policy:send:first"),
        )).scopes;
        const submittedText =
          "follow-up [Captured terminal](t3-context://v1/terminal/terminal-proof)";
        const command = yield* h.send(submittedText, initial.runs[0]!.id, false, {
          modelSelection: h.otherSelection,
          runtimeMode: "full-access",
          interactionMode: "plan",
          context,
          attachments: [attachment],
          selectedScientSkillNames: [],
        });
        const held = yield* h.observe("captured-target-before-default-change", command);
        heldOwner(held.projection, initial);
        assert.deepEqual(held.scopes, beforeScopes);
        assert.deepEqual(held.projection.runs[0]!.heldDroidSteer!.modelSelection, h.otherSelection);
        assert.equal(held.projection.runs[0]!.heldDroidSteer!.runtimePolicy.cwd, targetCwd);
        const message = held.projection.messages.find(
          (message) => message.id === MessageId.make(`policy:message:${submittedText}`),
        )!;
        h.setPolicyCwd(futureCwd);
        yield* h.orchestrator.dispatch({
          type: "thread.model-selection.set",
          commandId: CommandId.make("policy:defaults"),
          threadId: h.threadId,
          modelSelection: { ...h.selection, model: "droid-future" },
        });
        yield* h.orchestrator.dispatch({
          type: "thread.runtime-mode.set",
          commandId: CommandId.make("policy:future-mode"),
          threadId: h.threadId,
          runtimeMode: "approval-required",
        });
        yield* h.orchestrator.dispatch({
          type: "thread.interaction-mode.set",
          commandId: CommandId.make("policy:future-interaction"),
          threadId: h.threadId,
          interactionMode: "default",
        });
        yield* h.release("finish-run");
        yield* h.waitFor((p) =>
          p.turnItems.some(
            (item) => item.nativeItemRef?.nativeId === "run" && item.status === "completed",
          ),
        );
        const adopted = yield* advance(h, initial, command, (event) =>
          JSON.stringify(event.payload).includes("CAPTURED_CONTEXT_ONLY"),
        );
        const target = adopted.runs[0]!;
        assert.deepEqual(target.modelSelection, h.otherSelection);
        assert.equal(target.providerInstanceId, h.otherSelection.instanceId);
        assert.equal(target.runtimeMode, "full-access");
        assert.equal(target.interactionMode, "plan");
        assert.equal(target.steeringRuntimePolicy!.cwd, targetCwd);
        const native = yield* h.observe("captured-target-actually-written", command);
        const targetRoot = adopted.nodes.find((node) => node.id === target.rootNodeId)!;
        const targetScope = native.scopes.find(
          (scope) => scope.scope_id === targetRoot.checkpointScopeId,
        )!;
        assert.equal(decodeCheckpointScopeJson(targetScope.payload_json).cwd, targetCwd);
        assert.deepEqual(
          native.phases.map((phase) => [phase.cwd, phase.model, phase.autonomy]),
          [
            [h.cwd, "droid-native", "normal"],
            [targetCwd, "droid-other", "spec"],
          ],
        );
        const rebound = adopted.messages.find((candidate) => candidate.id === message.id)!;
        assert.deepEqual(rebound.attachments, message.attachments);
        assert.deepEqual(rebound.context, message.context);
        assert.deepEqual(rebound.selectedScientSkillNames, []);
        assert.deepEqual(rebound.createdAt, message.createdAt);
        const nativePrompt = encodeNativeJson((yield* h.nativePrompts).at(-1)!.params);
        assert.include(nativePrompt, "CAPTURED_CONTEXT_ONLY");
        assert.include(nativePrompt, "captured.txt");
        assert.notEqual(
          adopted.providerThreads.find((thread) => thread.id === target.providerThreadId)!
            .providerSessionId,
          initial.providerThreads[0]!.providerSessionId,
        );
        yield* h.send("fifo-1", undefined, true);
        yield* h.send("fifo-2", undefined, true);
        const queued = yield* h.orchestrator.getThreadProjection(h.threadId);
        const fifo = queued.runs.filter((run) => run.status === "queued");
        const fifoMessages = queued.messages.filter((candidate) =>
          fifo.some((run) => run.userMessageId === candidate.id),
        );
        const ordinaryCommand = yield* h.send("ordinary-restart", target.id, false, {
          dispatchMode: { type: "restart_active", targetRunId: target.id },
          modelSelection: h.selection,
          runtimeMode: "approval-required",
          interactionMode: "default",
        });
        const replacementStarted = yield* advance(h, adopted, ordinaryCommand, (event) =>
          JSON.stringify(event.payload).includes("ordinary-restart"),
        );
        const ordinary = replacementStarted.runs.find((run) => run.id === target.id)!;
        const restarted = yield* h.waitFor((p) =>
          p.providerTurns.some(
            (turn) => turn.runAttemptId === ordinary.activeAttemptId && turn.status === "running",
          ),
        );
        const ordinaryNative = yield* h.observe("ordinary-restart-native-and-sql", ordinaryCommand);
        const ordinaryRoot = restarted.nodes.find((node) => node.id === ordinary.rootNodeId)!;
        const ordinaryScope = decodeCheckpointScopeJson(
          ordinaryNative.scopes.find((scope) => scope.scope_id === ordinaryRoot.checkpointScopeId)!
            .payload_json,
        );
        assert.equal(ordinaryScope.cwd, futureCwd);
        const ordinaryPhase = ordinaryNative.phases.at(-1)!;
        assert.match(ordinaryPhase.text, /(?:^|User message:\n)ordinary-restart$/u);
        assert.deepEqual(
          [ordinaryPhase.cwd, ordinaryPhase.model, ordinaryPhase.autonomy],
          [futureCwd, h.selection.model, "normal"],
          "The public ordinary restart must use its own workspace and supervised permissions",
        );
        assert.equal(ordinary.runtimeMode, "approval-required");
        assert.equal(ordinary.interactionMode, "default");
        assert.deepEqual(ordinary.modelSelection, h.selection);
        assert.equal(ordinary.providerInstanceId, h.selection.instanceId);
        assert.isUndefined(ordinary.heldDroidSteer);
        assert.isUndefined(ordinary.steeringRuntimePolicy);
        assert.deepEqual(
          decodeRunJson(ordinaryNative.runs.find((run) => run.run_id === target.id)!.payload_json),
          ordinary,
        );
        assert.notEqual(ordinary.activeAttemptId, target.activeAttemptId);
        assert.notEqual(ordinary.rootNodeId, target.rootNodeId);
        assert.equal(
          restarted.attempts.find((attempt) => attempt.id === target.activeAttemptId)!.status,
          "superseded",
        );
        assert.equal(
          restarted.attempts.find((attempt) => attempt.id === ordinary.activeAttemptId)!.status,
          "running",
        );
        assert.equal(
          restarted.providerTurns.find((turn) => turn.runAttemptId === ordinary.activeAttemptId)!
            .nodeId,
          ordinary.rootNodeId,
        );
        assert.deepEqual(
          restarted.attempts.find((entry) => entry.id === adopted.attempts[0]!.id),
          adopted.attempts[0],
        );
        assert.deepEqual(
          restarted.nodes.find((node) => node.id === initial.runs[0]!.rootNodeId),
          adopted.nodes.find((node) => node.id === initial.runs[0]!.rootNodeId),
        );
        assert.deepEqual(
          restarted.providerTurns.find((entry) => entry.id === adopted.providerTurns[0]!.id),
          adopted.providerTurns[0],
        );
        assert.deepEqual(
          restarted.messages.find((candidate) => candidate.id === message.id),
          rebound,
        );
        assert.deepEqual(
          restarted.runs.filter((run) => run.status === "queued"),
          fifo,
        );
        assert.deepEqual(
          restarted.messages.filter((candidate) =>
            fifoMessages.some((old) => old.id === candidate.id),
          ),
          fifoMessages,
        );
        assert.deepEqual(yield* h.wire, [
          "first",
          "cancel",
          native.phases[1]!.text,
          "cancel",
          ordinaryPhase.text,
        ]);
        assert.isEmpty(restarted.subagents);
        yield* h.stop(target.id);
        yield* h.worker.drain(12);
        assert.deepEqual(h.stoppedDelegatedTaskParents, [h.threadId]);
        yield* h.waitFor((p) => p.runs[0]?.status === "interrupted");
        yield* h.worker.drain(12);
        const stopped = yield* h.waitFor((p) =>
          p.checkpoints.some(
            (checkpoint) =>
              checkpoint.scopeId === ordinaryScope.id &&
              checkpoint.nodeId === ordinary.rootNodeId &&
              checkpoint.status === "ready" &&
              checkpoint.ordinalWithinScope > 0,
          ),
        );
        const checkpoint = stopped.checkpoints.find(
          (candidate) => candidate.scopeId === ordinaryScope.id && candidate.ordinalWithinScope > 0,
        )!;
        const checkpointRows = yield* h.sql<{
          payload_json: string;
        }>`SELECT payload_json FROM orchestration_v2_projection_checkpoints WHERE checkpoint_id = ${checkpoint.id}`;
        assert.deepEqual(decodeCheckpointJson(checkpointRows[0]!.payload_json), checkpoint);
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const actualCheckpoint = yield* spawner.string(
          ChildProcess.make("git", ["show", `${checkpoint.ref}:ordinary-restart.txt`], {
            cwd: futureCwd,
          }),
        );
        assert.equal(actualCheckpoint, encodeNativeJson({ cwd: futureCwd, autonomy: "normal" }));
        assert.isFalse(yield* h.fs.exists(`${targetCwd}/ordinary-restart.txt`));
        assert.deepEqual(
          stopped.runs.filter((run) => run.status === "queued"),
          fifo.map((run) => ({ ...run, queueHeld: true })),
        );
        assert.deepEqual(
          stopped.messages.filter((candidate) =>
            fifoMessages.some((old) => old.id === candidate.id),
          ),
          fifoMessages,
        );
        yield* h.observe("ordinary-restart-stopped-with-checkpoint", ordinaryCommand);
        yield* h.record("ordinary-checkpoint-ref-proof", {
          checkpointRows,
          checkpoint,
          ordinaryScope,
          actualCheckpoint,
        });
      }),
    ),
);
