import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { layerMemory as SqlitePersistenceMemory } from "../persistence/Sqlite.ts";
import * as ProviderInstances from "../provider/ProviderInstanceRegistry.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapters from "./ProviderAdapterRegistry.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import { layerWithRegistry as makeOrchestratorV2ReplayLayerWithRegistry } from "../../testkit/ProviderReplayHarness.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AgentSourceControlEnvironment from "../sourceControl/AgentSourceControlEnvironment.ts";

const instanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const modelSelection = { instanceId, model: "test-model" };
const database = SqlitePersistenceMemory;
const projectsLayer = ProjectStore.layer.pipe(Layer.provide(database));
const policyLayer = RuntimePolicy.layerFromProjectStore.pipe(
  // SCIENT-FORK: these threads track no other folders.
  Layer.provide(
    Layer.mock(WorkspaceFolders.WorkspaceFolders)({
      forThread: () => Effect.succeed({ folders: [], extraRoots: [] }),
    }),
  ),
  Layer.provide(ServerSettings.layerTest().pipe(Layer.orDie)),
  Layer.provide(AgentSourceControlEnvironment.layerNone),
  Layer.provide(
    Layer.mergeAll(
      projectsLayer,
      Layer.mock(ProviderInstances.ProviderInstanceRegistry)({
        getInstance: () => Effect.undefined,
      }),
    ),
  ),
);
const testLayer = makeOrchestratorV2ReplayLayerWithRegistry(
  { name: "workspace-relocation" },
  ProviderAdapters.layerFromAdapters([
    {
      instanceId,
      driver,
      getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
      planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
      openSession: () => Effect.die("Execution is paused while native admission is inspected"),
    },
  ]),
  {
    databaseLayer: database,
    runEffectWorker: false,
    runtimePolicyLayer: policyLayer.pipe(Layer.orDie),
  },
);

it.effect.each(
  [false, true].map((detached) => ({
    caseTitle: `replaces the exact native session after project relocation for held delivery (${detached ? "detached" : "live"} binding)`,
    detached,
  })),
)("$caseTitle", ({ detached }) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const projects = yield* ProjectStore.ProjectStoreV2;
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    const threadId = ThreadId.make("relocate:held");
    const projectId = ProjectId.make("relocate-project:held");
    const providerThreadId = ProviderThreadId.make("relocate-native:held");
    const oldSessionId = ProviderSessionId.make("relocate-session:held");
    const peerSessionId = ProviderSessionId.make("relocate-peer:held");
    const nativeThreadRef = {
      driver,
      nativeId: "native-history",
      strength: "strong" as const,
    };
    const now = yield* DateTime.now;
    const applyProject = (workspaceRoot: string, sequence: number) =>
      projects.apply({
        sequence,
        eventId: EventId.make(`project:held:${sequence}`),
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: DateTime.formatIso(now),
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "project.created",
        payload: {
          projectId,
          title: "Project",
          workspaceRoot,
          defaultModelSelection: modelSelection,
          scripts: [],
          createdAt: DateTime.formatIso(now),
          updatedAt: DateTime.formatIso(now),
        },
      });
    yield* applyProject("/tmp/workspace-before", 1);
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create:held"),
      threadId,
      projectId,
      title: "Authored title",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* projections.apply({
      id: EventId.make("native:held"),
      type: "provider-thread.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: providerThreadId,
        driver,
        providerInstanceId: instanceId,
        providerSessionId: oldSessionId,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef,
        nativeMetadata: { cwd: "/tmp/workspace-before" },
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: null,
        lastRunOrdinal: null,
        handoffIds: [],
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
      },
    });
    yield* projections.apply({
      id: EventId.make("active:held"),
      type: "thread.metadata-updated",
      threadId,
      occurredAt: now,
      payload: {
        ...(yield* projections.getThread(threadId)),
        activeProviderThreadId: providerThreadId,
      },
    });
    for (const sessionId of [oldSessionId, peerSessionId]) {
      const updatedAt = sessionId === peerSessionId ? DateTime.add(now, { seconds: 1 }) : now;
      yield* projections.apply({
        id: EventId.make(`session:${sessionId}`),
        type: "provider-session.attached",
        threadId,
        occurredAt: updatedAt,
        payload: {
          id: sessionId,
          driver,
          providerInstanceId: instanceId,
          status: "ready",
          cwd: sessionId === peerSessionId ? "/tmp/peer-workspace" : "/tmp/workspace-before",
          model: modelSelection.model,
          capabilities: CodexProviderCapabilities,
          createdAt: now,
          updatedAt,
          lastError: null,
        },
      });
    }
    if (detached) {
      yield* projections.apply({
        id: EventId.make("detach:held"),
        type: "provider-session.detached",
        threadId,
        occurredAt: now,
        payload: {
          providerSessionId: oldSessionId,
          detachedAt: now,
          reason: "Previously detached process",
        },
      });
    }
    const commandId = CommandId.make("send:held");
    for (const id of ["first", "second"]) {
      yield* orchestrator.dispatch({
        type: "legacy-queue.import",
        commandId: CommandId.make(`held:${id}`),
        threadId,
        queueItemId: `qitem_relocate-${id}`,
        messageId: MessageId.make(`held:${id}`),
        text: id,
        attachments: [],
        modelSelection,
        selectedScientSkillNames: ["analysis"],
        createdAt: now,
      });
    }

    yield* projects.apply({
      sequence: 2,
      eventId: EventId.make("relocate-project:held"),
      aggregateKind: "project",
      aggregateId: projectId,
      occurredAt: DateTime.formatIso(now),
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "project.meta-updated",
      payload: {
        projectId,
        workspaceRoot: "/tmp/workspace-after",
        updatedAt: DateTime.formatIso(now),
      },
    });
    yield* orchestrator.dispatch({ type: "queue.resume", commandId, threadId });
    const projection = yield* projections.getThreadProjection(threadId);
    const firstRun = projection.runs[0];
    assert.ok(firstRun);
    assert.equal(firstRun.status, "starting");
    const native = projection.providerThreads.find(
      (candidate) => candidate.id === firstRun.providerThreadId,
    );
    assert.ok(native);
    assert.deepEqual(native.nativeThreadRef, nativeThreadRef);
    assert.notEqual(native.providerSessionId, oldSessionId);
    assert.notEqual(native.providerSessionId, peerSessionId);
    assert.isUndefined(projection.providerSessions.find((session) => session.id === oldSessionId));
    assert.equal(
      projection.providerSessions.find((session) => session.id === peerSessionId)?.status,
      "ready",
    );
    assert.equal(projection.thread.title, "Authored title");
    const firstAttempt = projection.attempts.find(
      (candidate) => candidate.id === firstRun.activeAttemptId,
    );
    assert.ok(firstAttempt);
    const effects = yield* outbox.listByCommandId(
      CommandId.make(`command:system:start-queued:${firstRun.id}:${firstAttempt.id}`),
    );
    assert.deepEqual(
      effects.map((effect) => effect.request.type),
      detached ? ["provider-turn.start"] : ["provider-session.detach", "provider-turn.start"],
    );
    assert.equal(
      (yield* (yield* RuntimePolicy.RuntimePolicyV2).resolve({
        thread: projection.thread,
        modelSelection,
      })).cwd,
      "/tmp/workspace-after",
    );
    assert.deepEqual(
      projection.runs.map((run) => run.status),
      ["starting", "queued"],
    );
    assert.deepEqual(
      projection.messages.map((message) => message.text),
      ["first", "second"],
    );
    assert.deepEqual(projection.messages[0]?.selectedScientSkillNames, ["analysis"]);
  }).pipe(Effect.provide(Layer.mergeAll(testLayer, policyLayer, database))),
);
