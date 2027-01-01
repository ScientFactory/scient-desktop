import * as NodeUtil from "node:util";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { skillReleaseKey } from "@scientfactory/scient-skills";
import {
  CheckpointScopeId,
  ContextHandoffId,
  ContextTransferId,
  EnvironmentId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ChatAttachmentId, ChatImageAttachment } from "@t3tools/contracts/chatAttachment";
import { GitCommandError } from "@t3tools/contracts/git";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  missingWorkspaceMessage,
  type OrchestrationV2ThreadProjection,
  WORKSPACE_MISSING_ERROR_CODE,
} from "@t3tools/contracts/orchestrationV2";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { PROVIDER_SIGN_IN_REQUIRED_MESSAGE } from "@t3tools/provider-core/server/failure";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as EffectAcpErrors from "effect-acp/errors";
import * as Quiescence from "@t3tools/shared/Quiescence";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as HttpServer from "effect/http/HttpServer";
import * as NetAddress from "effect/net/NetAddress";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import type { McpScientSkillScope } from "../mcp/McpInvocationContext.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import {
  ANTIGRAVITY_SIGN_IN_REQUIRED_MESSAGE,
  isAntigravitySignInRequiredError,
} from "../provider/antigravityAuthSupport.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ProviderAuthService from "../provider/ProviderAuthService.ts";
import { BUILT_IN_SKILL_RELEASES } from "../scient/skills/BuiltInSkillReleases.ts";
import * as ScientSkillSession from "../scient/skills/ScientSkillSession.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProviderUsageAnalytics from "../telemetry/ProviderUsageAnalytics.ts";
import { ThreadWorktreeRestore } from "../workspace/restoreMissingWorktree.ts";
import {
  withCheckpointRestoreReservation,
  withWorkspaceLease,
} from "../workspace/workspaceLease.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import { NativeSessionOperationError } from "./Adapters/NativeSessionAdapterV2.ts";
import { withInlineContext } from "./ContextHandoffDelivery.ts";
import * as ContextHandoffService from "./ContextHandoffService.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderTurnStart from "./ProviderTurnStartService.ts";
import * as BackgroundCompactionService from "./BackgroundCompactionService.ts";
import { makeRun, makeTurnItem } from "../../testkit/PersistenceFixtures.ts";
import { layerNoTaskFolders } from "../../testkit/ProviderTurnStartFixtures.ts";
import * as RunExecutionService from "./RunExecutionService.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import * as TurnItemPositionStore from "./TurnItemPositionStore.ts";
import * as DelegateLaunchesTestkit from "./DelegateLaunches.scient.testkit.ts";

const release = BUILT_IN_SKILL_RELEASES[0]!;
const cwd = "/tmp/scient-skill-start";

// The real registry: `publish` replaces the skill scope of the thread's issued credential.
const registryLayer = McpSessionRegistry.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      NodeServices.layer,
      NodeCrypto.layer,
      Layer.succeed(
        HttpServer.HttpServer,
        HttpServer.HttpServer.of({
          address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 43125),
          serve: (() => Effect.void) as HttpServer.HttpServer["Service"]["serve"],
        }),
      ),
      Layer.succeed(
        ServerEnvironment.ServerEnvironment,
        ServerEnvironment.ServerEnvironment.of({
          getEnvironmentId: Effect.succeed(EnvironmentId.make("skill-start-fixture")),
          getDescriptor: Effect.die("No environment descriptor needed"),
        }),
      ),
    ),
  ),
);

/** What happens to the run between skill preparation and the native offer. */
type PreparationChange = "stop-requested" | "run-interrupted" | "attempt-superseded";

/** What a start scenario changes about the fixture's run, session and services. */
interface StartScenario {
  /** Changes the stored rows before the start reads them. */
  readonly seed?: (rows: OrchestrationV2ThreadProjection) => OrchestrationV2ThreadProjection;
  readonly session?: Partial<ProviderAdapter.ProviderAdapterSessionRuntime>;
  readonly sessions?: Partial<ProviderSessionManager.ProviderSessionManagerV2Shape>;
  readonly onOpen?: () => void;
  readonly projections?: Partial<ProjectionStore.ProjectionStoreV2Shape>;
  /** Services that replace the fixture's own. */
  readonly services?: Layer.Layer<never>;
}

/**
 * One run with a Scient skill. Its skill planner can change the
 * run mid-preparation, after the scope is prepared and before `shouldStartProviderTurn`.
 */
const makeStartFixture = Effect.fnUntraced(function* (
  steer?: "unchanged" | "edit" | "cancel",
  command?: {
    text: string;
    context: boolean | "image";
    live: boolean;
    selected?: boolean;
    image?: boolean;
  },
  scenario?: (rows: Ref.Ref<OrchestrationV2ThreadProjection>) => StartScenario,
) {
  const now = DateTime.makeUnsafe("2026-11-18T12:00:00Z");
  const threadId = ThreadId.make("thread:skill-start");
  const runId = RunId.make("run:skill-start");
  const rootNodeId = NodeId.make("node:skill-start");
  const attemptId = RunAttemptId.make("attempt:skill-start");
  const providerThreadId = ProviderThreadId.make("provider-thread:skill-start");
  const providerSessionId = ProviderSessionId.make("session:skill-start");
  const driver = ProviderDriverKind.make(command ? "opencode" : "codex");
  const instanceId = ProviderInstanceId.make(driver);
  const checkpointScopeId = CheckpointScopeId.make("scope:skill-start");
  const messageId = MessageId.make("message:skill-start");
  // The previous provider never answered. The new provider has the history as text,
  // so only the image from the previous request still needs to travel with the prompt.
  const missed = command?.context === "image";
  const priorThread = ProviderThreadId.make("previous");
  const prior = makeRun(threadId, RunId.make("previous"), now, {
    providerThreadId: priorThread,
    status: "failed",
    ordinal: 1,
    completedAt: now,
  });
  const providerThread: OrchestrationV2ThreadProjection["providerThreads"][number] = {
    id: providerThreadId,
    driver,
    providerInstanceId: instanceId,
    providerSessionId,
    appThreadId: threadId,
    ownerNodeId: null,
    nativeThreadRef: null,
    nativeConversationHeadRef: null,
    status: "not_loaded",
    firstRunOrdinal: 1,
    lastRunOrdinal: 1,
    handoffIds: [],
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
  };
  const run: OrchestrationV2ThreadProjection["runs"][number] = {
    id: runId,
    threadId,
    ordinal: missed ? 2 : 1,
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "gpt-5.4" },
    providerThreadId,
    userMessageId: messageId,
    rootNodeId,
    activeAttemptId: attemptId,
    status: "starting",
    requestedAt: now,
    startedAt: null,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  };
  const projection = yield* Ref.make<OrchestrationV2ThreadProjection>({
    thread: {
      id: threadId,
      projectId: ProjectId.make("project:skill-start"),
      title: "Skill start",
      providerInstanceId: instanceId,
      modelSelection: run.modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      createdBy: "user",
      creationSource: "web",
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: threadId,
        sideChat: command?.context === true,
      },
      forkedFrom: null,
      activeProviderThreadId: providerThreadId,
      branch: null,
      worktreePath: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
    runs: missed ? [prior, run] : [run],
    attempts: [
      {
        id: attemptId,
        runId,
        rootNodeId,
        attemptOrdinal: 1,
        providerInstanceId: instanceId,
        providerThreadId,
        providerTurnId: null,
        reason: "initial",
        status: "pending",
        startedAt: null,
        completedAt: null,
      },
    ],
    nodes: [
      {
        id: rootNodeId,
        threadId,
        runId,
        parentNodeId: null,
        rootNodeId,
        kind: "root_turn",
        status: "pending",
        countsForRun: true,
        providerThreadId,
        providerTurnId: null,
        nativeItemRef: null,
        runtimeRequestId: null,
        checkpointScopeId,
        startedAt: null,
        completedAt: null,
      },
    ],
    providerThreads: [providerThread],
    messages: [
      {
        id: messageId,
        threadId,
        runId,
        nodeId: rootNodeId,
        role: "user",
        text: command?.text ?? `Continue $${release.name}`,
        attachments: command?.image
          ? [
              ChatImageAttachment.make({
                id: ChatAttachmentId.make("file-image"),
                type: "image",
                name: "diagram.png",
                mimeType: "image/png",
                sizeBytes: 456,
              }),
            ]
          : [],
        selectedScientSkillNames: command && !command.selected ? [] : [release.name],
        streaming: false,
        createdBy: "user",
        creationSource: "web",
        createdAt: now,
        updatedAt: now,
      },
    ],
    checkpointScopes: [
      {
        id: checkpointScopeId,
        threadId,
        runId,
        nodeId: rootNodeId,
        parentScopeId: null,
        providerThreadId,
        kind: "root_run",
        ordinalWithinParent: 0,
        advancesAppRunCount: true,
        cwd,
        createdAt: now,
      },
    ],
    providerSessions: [],
    providerTurns: [],
    contextHandoffs: command?.context
      ? [
          {
            id: ContextHandoffId.make("side-chat-context"),
            transferId: ContextTransferId.make("side-chat-fork"),
            threadId,
            targetRunId: runId,
            fromProviderThreadIds: missed ? [priorThread] : [],
            ...(missed
              ? { delivery: { status: "injected" as const, nativeThreadId: "native", itemIds: [] } }
              : {}),
            toProviderThreadId: providerThreadId,
            coveredRunOrdinals: { from: 1, to: 1 },
            strategy: "manual_context",
            status: "ready",
            summaryMessageId: null,
            summaryText: "Earlier history",
            createdByProviderInstanceId: null,
            createdAt: now,
            updatedAt: now,
          },
        ]
      : [],
    contextTransfers: [],
    turnItems: [],
    visibleTurnItems: [],
    runtimeRequests: [],
    subagents: [],
    plans: [],
    checkpoints: [],
    updatedAt: now,
  });
  const steerId = MessageId.make("message:skill-steer");
  if (steer !== undefined) {
    // Only the queued message selects this skill.
    const queued = {
      ...run,
      id: RunId.make("run:skill-steer"),
      userMessageId: steerId,
      ordinal: run.ordinal + 1,
      status: "queued" as const,
      steerWhenReadyRunId: runId,
    };
    yield* Ref.update(projection, (current) => ({
      ...current,
      runs: [...current.runs, queued],
      messages: [
        {
          ...current.messages[0]!,
          text: command?.text ?? "Continue",
          selectedScientSkillNames: [],
        },
        {
          ...current.messages[0]!,
          id: steerId,
          runId: queued.id,
          text: "Do this too",
          attachments: [],
        },
      ],
    }));
  }
  const changes = scenario?.(projection) ?? {};
  if (changes.seed !== undefined) yield* Ref.update(projection, changes.seed);
  const initialRows = yield* Ref.get(projection);
  const opens: Array<Parameters<ProviderSessionManager.ProviderSessionManagerV2Shape["open"]>[0]> =
    [];
  const launches: Array<
    Parameters<RunExecutionService.RunExecutionServiceV2Shape["startRootRun"]>[0]
  > = [];
  const writes: Array<Parameters<EventSink.EventSinkV2Shape["writeIfRunCurrent"]>[0]> = [];
  const settled: string[] = [];
  const catalogDelivery: string[] = [];
  const commands: string[] = [];
  const files: string[] = [];
  const offeredText = yield* Ref.make<string | undefined>(undefined);
  const plannedChange = yield* Ref.make<PreparationChange | undefined>(undefined);
  const stopRequested = yield* Ref.make(false);
  /** The credential's skill scope at the moment the provider received each turn. */
  const offeredScopes = yield* Ref.make<ReadonlyArray<McpScientSkillScope | undefined>>([]);
  const deliveryExit = yield* Ref.make<Exit.Exit<void, unknown> | undefined>(undefined);

  const registry = yield* McpSessionRegistry.McpSessionRegistry;
  const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
  const issued = yield* registry.issue({
    threadId,
    providerInstanceId: instanceId,
    capabilities: new Set(["skills:read"]),
  });
  yield* mcpSessions.set(issued.config);
  const token = issued.config.authorizationHeader.replace(/^Bearer\s+/, "");
  const publishedScope = registry.resolve(token).pipe(Effect.map((scope) => scope?.skillScope));

  const applyChange = (change: PreparationChange) =>
    change === "stop-requested"
      ? Ref.set(stopRequested, true)
      : Ref.update(projection, (current) => ({
          ...current,
          runs: current.runs.map((candidate) =>
            candidate.id !== runId
              ? candidate
              : change === "run-interrupted"
                ? { ...candidate, status: "interrupted" as const, completedAt: now }
                : { ...candidate, activeAttemptId: RunAttemptId.make("attempt:skill-start:new") },
          ),
        }));

  const session: ProviderAdapter.ProviderAdapterSessionRuntime = {
    instanceId,
    driver,
    providerSessionId,
    mcpSessionInjection: true,
    providerSession: {
      id: providerSessionId,
      driver,
      providerInstanceId: instanceId,
      status: "ready",
      cwd,
      model: run.modelSelection.model,
      capabilities: CodexProviderCapabilities,
      createdAt: now,
      updatedAt: now,
      lastError: null,
    },
    events: Stream.never,
    ensureThread: () =>
      Effect.succeed(
        missed
          ? {
              ...providerThread,
              nativeThreadRef: { driver, nativeId: "native", strength: "strong" as const },
            }
          : providerThread,
      ),
    resumeThread: () => Effect.die("unused resumeThread"),
    startTurn: ({ message, bareCommand }) =>
      publishedScope.pipe(
        Effect.tap(() => {
          files.push(...message.attachments.map((attachment) => attachment.name));
          if (!bareCommand) return Effect.void;
          commands.push(bareCommand.text);
          return command?.live ? bareCommand.onSend : Effect.void;
        }),
        Effect.tap(() => Ref.set(offeredText, message.text)),
        Effect.flatMap((scope) => Ref.update(offeredScopes, (scopes) => [...scopes, scope])),
      ),
    steerTurn: () => Effect.die("unused steerTurn"),
    interruptTurn: () => Effect.die("unused interruptTurn"),
    respondToRuntimeRequest: () => Effect.die("unused respondToRuntimeRequest"),
    readThreadSnapshot: () => Effect.die("unused readThreadSnapshot"),
    rollbackThread: () => Effect.die("unused rollbackThread"),
    forkThread: () => Effect.die("unused forkThread"),
    ...changes.session,
  };

  const readContext = Ref.get(projection).pipe(
    Effect.map((current) => ({
      ...current,
      hasConversation: true,
      routableSubagents: [],
      omittedCompletedRuns: false,
    })),
  );
  const layer = ProviderTurnStart.layer.pipe(
    Layer.provide(DelegateLaunchesTestkit.layerPassThrough),
    Layer.provide(
      Layer.mergeAll(
        BackgroundCompactionService.layer,
        layerNoTaskFolders,
        Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({
          runForThread: () => Effect.succeed({ status: "no-script" }),
        }),
        Layer.mock(ThreadWorktreeRestore)({ pendingSetup: () => Effect.undefined }),
        Layer.succeed(McpProviderSessions.McpProviderSessions, mcpSessions),
        Layer.mock(ContextHandoffService.ContextHandoffServiceV2)({}),
        Layer.mock(EventSink.EventSinkV2)({
          writeIfRunCurrent: (write) =>
            Ref.modify(projection, (current) => {
              writes.push(write);
              const { events, activeAttemptId, expectedStatus } = write;
              const target = current.runs.find((candidate) => candidate.id === runId);
              const committed =
                target?.activeAttemptId === activeAttemptId && target.status === expectedStatus;
              return [
                { committed, storedEvents: [] },
                committed
                  ? events.reduce(
                      (next, event) => ProjectionStore.applyToProjection(next, event),
                      current,
                    )
                  : current,
              ] as const;
            }),
          latestSequence: () => Effect.succeed(0),
          stream: () => Stream.never,
          write: ({ events }) =>
            Ref.update(projection, (current) =>
              events.reduce(
                (next, event) => ProjectionStore.applyToProjection(next, event),
                current,
              ),
            ).pipe(Effect.as([])),
        }),
        IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
        Layer.mock(TurnItemPositionStore.TurnItemPositionStoreV2)({
          allocate: () => Effect.succeed(1),
        }),
        Path.layer,
        ServerConfig.layerTest(process.cwd(), { prefix: "scient-skill-start-" }).pipe(
          Layer.provide(NodeServices.layer),
        ),
        ServerSettings.layerTest(),
        FileSystem.layerNoop({ exists: () => Effect.succeed(true) }),
        Layer.mock(GitWorkflow.GitWorkflowService)({
          repositoryRoot: () => Effect.succeed(null),
          pruneWorktrees: () => Effect.void,
        }),
        Layer.mock(ProjectStore.ProjectStoreV2)({
          get: () => Effect.succeedSome({ workspaceRoot: cwd, trackedFolders: [] } as never),
        }),
        Layer.mock(ProjectService.ProjectService)({
          getById: () => Effect.succeedSome({ workspaceRoot: cwd } as never),
        }),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getConversationFork: () => Effect.succeed(null),
          getThreadRecords: () => Ref.get(projection),
          getMessagesById: () =>
            Ref.get(projection).pipe(
              Effect.map(
                ({ messages }) => new Map(messages.map((message) => [message.id, message])),
              ),
            ),
          getTurnStartHistory: () =>
            Effect.succeed([
              makeTurnItem(threadId, TurnItemId.make("previous"), now, {
                type: "user_message",
                runId: prior.id,
                providerThreadId: priorThread,
                messageId: prior.userMessageId,
                inputIntent: "turn_start",
                text: "Inspect this",
                createdBy: "user",
                creationSource: "web",
                attachments: [
                  ChatImageAttachment.make({
                    id: ChatAttachmentId.make("missed"),
                    type: "image",
                    name: "missed.png",
                    mimeType: "image/png",
                    sizeBytes: 456,
                  }),
                ],
              }),
            ]),
          getTurnStartContext: () => readContext,
          getProviderWakeUpIds: () => Effect.succeed(new Set<MessageId>()),
          getRuntimeRecoveryProjection: () => readContext,
          getInheritedBackgroundTurnItems: () => Effect.succeed([]),
          getThread: () => Ref.get(projection).pipe(Effect.map((current) => current.thread)),
          getTurnItem: () => Effect.succeed(null),
          getRun: (_threadId, id) =>
            Ref.get(projection).pipe(
              Effect.map((current) => current.runs.find((candidate) => candidate.id === id)),
            ),
          hasUnpairedRunInterruptRequest: () => Ref.get(stopRequested),
          getProviderSwitchHistory: () => Effect.succeed([]),
          getContextHistoryCandidates: () => Effect.succeed([]),
          getForkHistoryItems: () => Effect.succeed([]),
          ...changes.projections,
        }),
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
          ...(scenario === undefined
            ? {}
            : {
                get: () => Effect.succeedSome(session),
                holdForTurnStart: (_hold, effect) => effect,
                forgetLoadedProviderThread: () => Effect.void,
              }),
          ...changes.sessions,
          open: (input) => {
            opens.push(input);
            changes.onOpen?.();
            return changes.sessions?.open?.(input) ?? Effect.succeed(session);
          },
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          rescanWorkspace: () => Effect.void,
          getProviders: Effect.succeed([
            {
              instanceId,
              driver,
              enabled: true,
              installed: true,
              status: "ready" as const,
              version: null,
              auth: { status: "authenticated" as const },
              checkedAt: "2026-01-01T00:00:00Z",
              models: [],
              skills: [],
              slashCommands: [{ name: "git/hello" }],
            },
          ]),
        }),
        Layer.mock(ProviderAuthService.ProviderAuthService)({
          tryHandlePromptCommand: () => Effect.succeed(false),
        }),
        Layer.mock(RunExecutionService.RunExecutionServiceV2)({
          // Native execution offers the turn through the session it receives.
          startRootRun: (runInput) => {
            launches.push(runInput);
            return runInput.session.startTurn(runInput as never).pipe(
              Effect.exit,
              Effect.flatMap((exit) => Ref.set(deliveryExit, exit)),
            );
          },
          forkBaseline: () => Effect.succeed(Effect.void),
        }),
        Layer.succeed(ProviderUsageAnalytics.ProviderTurnAnalytics, {
          observeSkills: (_id, _scope, delivery) => catalogDelivery.push(delivery),
          runStarted: () => Effect.void,
          turnCompleted: () => Effect.void,
          runSettled: ({ status }) => Effect.sync(() => void settled.push(status)),
        }),
        Layer.mock(RuntimePolicy.RuntimePolicyV2)({
          resolve: ({ thread }) =>
            Effect.succeed({
              runtimeMode: thread.runtimeMode,
              interactionMode: "default",
              cwd,
            }),
        }),
        Layer.succeed(ScientSkillSession.ScientSkillSessionPlanner, {
          // Preparation resolves the plan before the native offer's recheck.
          resolve: ({ selectedSkillNames }) =>
            Ref.get(plannedChange).pipe(
              Effect.tap(() => {
                if (!selectedSkillNames?.includes(release.name)) return Effect.void;
                if (steer === "cancel")
                  return Ref.update(projection, (current) => ({
                    ...current,
                    runs: current.runs.filter((candidate) => candidate.userMessageId !== steerId),
                  }));
                if (steer === "edit")
                  return Ref.update(projection, (current) => ({
                    ...current,
                    messages: current.messages.map((message) =>
                      message.id !== steerId
                        ? message
                        : {
                            ...message,
                            text: "Do something else",
                            selectedScientSkillNames: [],
                            updatedAt: DateTime.add(now, { milliseconds: 1 }),
                          },
                    ),
                  }));
                return Effect.void;
              }),
              Effect.flatMap((change) =>
                change === undefined ? Effect.void : applyChange(change),
              ),
              Effect.as({
                delivery: "mcp" as const,
                catalogStatus: "complete" as const,
                skills: [
                  {
                    releaseKey: skillReleaseKey(release),
                    id: release.id,
                    name: release.name,
                    description: release.description,
                    origin: release.origin,
                    activationScope: "user" as const,
                    invocationPolicy: command ? ("automatic" as const) : ("explicit" as const),
                  },
                ],
                releases: new Map([[skillReleaseKey(release), release]]),
                diagnostics: [],
              }),
            ),
        }),
        changes.services ?? Layer.empty,
      ),
    ),
  );
  // Built before any start, so a forked start runs until it really waits for something.
  const service = Context.get(
    yield* Layer.build(layer),
    ProviderTurnStart.ProviderTurnStartServiceV2,
  );
  const startWith = (input: Partial<Parameters<(typeof service)["start"]>[0]> = {}) =>
    service.start({ threadId, runId, ...input });
  return {
    start: startWith(),
    startWith,
    giveUp: service.failStartingRun({ threadId, runId, attemptId, rootNodeId }),
    initialRows,
    rows: Ref.get(projection),
    update: (change: (rows: OrchestrationV2ThreadProjection) => OrchestrationV2ThreadProjection) =>
      Ref.update(projection, change),
    opens,
    launches,
    writes,
    settled,
    commands,
    files,
    catalogDelivery,
    plannedChange,
    publishedScope,
    offeredScopes: Ref.get(offeredScopes),
    offeredText: Ref.get(offeredText),
    deliveryExit: Ref.get(deliveryExit),
  };
});

const provideFixture = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provide(Layer.merge(registryLayer, McpProviderSessions.layer)));

it.effect("publishes a started turn's skill scope before the provider receives it", () =>
  Effect.gen(function* () {
    const fixture = yield* makeStartFixture();
    yield* fixture.start;
    assert.isTrue(Exit.isSuccess((yield* fixture.deliveryExit)!));
    assert.deepEqual(
      (yield* fixture.offeredScopes).map((scope) => scope?.skills.map((skill) => skill.name)),
      [[release.name]],
    );
  }).pipe(provideFixture),
);

it.effect.each(["stop-requested", "run-interrupted", "attempt-superseded"] as const)(
  "never publishes a start's skill scope when the native offer is declined: %s",
  (change) =>
    Effect.gen(function* () {
      const fixture = yield* makeStartFixture();
      yield* Ref.set(fixture.plannedChange, change);
      yield* fixture.start;
      const exit = (yield* fixture.deliveryExit)!;
      assert.isTrue(Exit.isFailure(exit));
      assert.include(String(Exit.isFailure(exit) ? exit.cause : ""), "declined after input");
      assert.deepEqual(yield* fixture.offeredScopes, []);
      assert.isUndefined(yield* fixture.publishedScope);
    }).pipe(provideFixture),
);

it.effect.each(["unchanged", "edit", "cancel"] as const)(
  "offers a joined steer and its selected skill only while current during planning: %s",
  (steer) =>
    Effect.gen(function* () {
      const fixture = yield* makeStartFixture(steer);
      yield* fixture.start;
      assert.isTrue(Exit.isSuccess((yield* fixture.deliveryExit)!));
      assert.equal(
        yield* fixture.offeredText,
        steer === "unchanged" ? "Continue\n\nDo this too" : "Continue",
      );
      assert.deepEqual(
        (yield* fixture.offeredScopes).map((scope) => scope?.skills.map((skill) => skill.name)),
        [steer === "unchanged" ? [release.name] : []],
      );
    }).pipe(provideFixture),
);

it.effect.each([true, "image"] as const)(
  "defers pending context and the skill catalog when OpenCode runs a grouped command: %s",
  (context) =>
    Effect.gen(function* () {
      const text = "/git/hello WORLD";
      const fixture = yield* makeStartFixture(undefined, { text, context, live: true });
      yield* fixture.start;
      assert.isTrue(Exit.isSuccess((yield* fixture.deliveryExit)!));
      assert.deepEqual(fixture.commands, [text]);
      assert.deepEqual(fixture.catalogDelivery, []);
      if (context === "image") assert.deepEqual(fixture.files, ["missed.png"]);
    }).pipe(provideFixture),
);

it.effect.each([
  ["plain", false],
  ["selected", false],
  ["steer", false],
  ["image", false],
  ["plain", true],
  ["selected", true],
  ["steer", true],
  ["image", true],
] as const)(
  "without inline history a cached grouped command loses only the catalog: %s, recovered image: %s",
  ([kind, recovered]) =>
    Effect.gen(function* () {
      const text = "/git/hello WORLD";
      const fixture = yield* makeStartFixture(kind === "steer" ? "unchanged" : undefined, {
        text,
        context: recovered ? "image" : false,
        // Exercise the full prompt when the adapter declines a cached command.
        live: false,
        selected: kind === "selected",
        image: kind === "image",
      });
      yield* fixture.start;
      assert.isTrue(Exit.isSuccess((yield* fixture.deliveryExit)!));
      assert.deepEqual(fixture.commands, recovered && kind === "plain" ? [text] : []);
      assert.deepEqual(fixture.catalogDelivery, ["dropped"]);
      const offered = (yield* fixture.offeredText)!;
      assert.notInclude(offered, "[Scient skills for this turn");
      assert.include(offered, text);
      if (kind === "selected") assert.include(offered, "selected by the user");
      if (kind === "steer") assert.include(offered, "Do this too");
      assert.deepEqual(fixture.files, [
        ...(recovered ? ["missed.png"] : []),
        ...(kind === "image" ? ["diagram.png"] : []),
      ]);
      if (kind === "plain") assert.equal(offered, text);
    }).pipe(provideFixture),
);

it.effect.each([
  { text: "/git/hello WORLD", selected: false, context: true, candidate: true },
  { text: "/tmp/report.pdf", selected: false, context: true, candidate: false },
  { text: "/tmp/report.pdf", selected: false, context: false, candidate: false },
  { text: "/git/fresh WORLD", selected: false, context: false, candidate: false },
  { text: "/git/hello WORLD", selected: true, context: true, candidate: false },
])(
  "keeps the prompt for $text with context=$context and selection=$selected",
  ({ text, selected, context, candidate }) =>
    Effect.gen(function* () {
      const fixture = yield* makeStartFixture(undefined, {
        text,
        context,
        live: false,
        selected,
      });
      yield* fixture.start;
      assert.isTrue(Exit.isSuccess((yield* fixture.deliveryExit)!));
      assert.deepEqual(fixture.commands, candidate ? [text] : []);
      const offered = (yield* fixture.offeredText)!;
      if (context) assert.include(offered, "Earlier history");
      assert.include(offered, text);
      assert.include(offered, "[Scient skills for this turn");
      if (selected) assert.include(offered, "selected by the user");
      assert.deepEqual(fixture.catalogDelivery, ["delivered"]);
    }).pipe(provideFixture),
);

// Everything below starts a plain "Continue" turn and changes one thing about it.
type StartRows = OrchestrationV2ThreadProjection;
const makePlainStart = (
  scenario: (rows: Ref.Ref<StartRows>) => StartScenario = () => ({}),
  text = "Continue",
) => makeStartFixture(undefined, { text, context: false, live: false }, scenario);

const failOpen =
  (
    cause: unknown,
    sessionBusy?: true,
  ): ProviderSessionManager.ProviderSessionManagerV2Shape["open"] =>
  (input) =>
    Effect.fail(
      new ProviderSessionManager.ProviderSessionOpenError({
        instanceId: input.modelSelection.instanceId,
        providerSessionId: input.providerSessionId,
        cause,
        ...(sessionBusy ? { sessionBusy } : {}),
      }),
    );

const openError = (cause: unknown, requiresSignIn = isAntigravitySignInRequiredError(cause)) =>
  new ProviderAdapter.ProviderAdapterOpenSessionError({
    driver: ProviderDriverKind.make("antigravity"),
    providerSessionId: ProviderSessionId.make("provider-session:internal"),
    ...(requiresSignIn ? { requiresSignIn: true as const } : {}),
    cause,
  });

const errorItem = (rows: StartRows) => {
  const item = rows.turnItems.at(-1);
  return item?.type === "error" ? item : assert.fail("the start wrote no error item");
};

/** The run, its attempt and its root all ended, and nothing says they ever started. */
const assertNeverStarted = (rows: StartRows, status: "failed" | "cancelled") => {
  for (const entries of [rows.runs, rows.attempts, rows.nodes])
    assert.deepInclude(entries.at(-1), { status, startedAt: null });
};

const OPEN_FAILED =
  "The provider session could not be opened. Check that the provider is installed and signed in, then retry the turn.";

it.effect.each([
  {
    name: "a printed sign-in link",
    error: openError(
      new EffectAcpErrors.AcpTransportError({
        detail: ANTIGRAVITY_SIGN_IN_REQUIRED_MESSAGE,
        cause: undefined,
      }),
    ),
    message: PROVIDER_SIGN_IN_REQUIRED_MESSAGE,
  },
  {
    name: "no browser to sign in with",
    error: openError(
      new EffectAcpErrors.AcpRequestError({
        code: -32603,
        errorMessage: "No browser is available here to complete sign-in.",
        method: "authenticate",
      }),
    ),
    message: PROVIDER_SIGN_IN_REQUIRED_MESSAGE,
  },
  {
    name: "an ended input stream",
    error: openError(new EffectAcpErrors.AcpInputStreamEndedError()),
    message: OPEN_FAILED,
  },
  {
    name: "an internal error",
    error: openError(
      new EffectAcpErrors.AcpRequestError({
        code: -32603,
        errorMessage: "internal error",
        method: "session/new",
      }),
    ),
    message: OPEN_FAILED,
  },
  { name: "a timeout", error: openError(new Cause.TimeoutError()), message: OPEN_FAILED },
  {
    name: "a cause that is only text",
    error: openError("The configured provider instance has been retired."),
    message: OPEN_FAILED,
  },
  {
    name: "an error that explains itself",
    error: new Error("DESCRIPTION is not valid ACP JSON"),
    message: "DESCRIPTION is not valid ACP JSON",
  },
  {
    name: "a previous session that would not close",
    error: new ProviderSessionManager.ProviderSessionReleaseError({
      providerSessionId: ProviderSessionId.make("provider-session:internal"),
      reason: "runtime_error",
      cause: new ProviderAdapter.ProviderAdapterCloseSessionError({
        driver: ProviderDriverKind.make("antigravity"),
        providerSessionId: ProviderSessionId.make("provider-session:internal"),
      }),
    }),
    message:
      "The provider's previous session could not be closed. Retry the turn; if it keeps failing, check the provider and server logs.",
  },
])("a failed open says what to do, not which session failed: $name", ({ error, message }) =>
  Effect.gen(function* () {
    const fixture = yield* makePlainStart(() => ({ sessions: { open: failOpen(error) } }));
    // Only signing in helps with a sign-in, so that failure settles without a retry.
    yield* fixture.startWith({ willRetry: message === PROVIDER_SIGN_IN_REQUIRED_MESSAGE });
    const rows = yield* fixture.rows;
    assertNeverStarted(rows, "failed");
    assert.lengthOf(rows.turnItems, 1);
    assert.equal(errorItem(rows).status, "failed");
    assert.deepInclude(errorItem(rows).failure, { class: "provider_error", message });
    assert.lengthOf(fixture.opens, 1);
    assert.deepEqual(fixture.launches, []);
    // Each failure reaches the analytics once, and the write cannot settle another attempt.
    assert.deepEqual(fixture.settled, ["failed"]);
    assert.deepEqual(
      fixture.writes.map((write) => [write.activeAttemptId, write.expectedStatus]),
      [[fixture.initialRows.attempts[0]!.id, "starting"]],
    );
  }).pipe(provideFixture),
);

it.effect("leaves the run untouched while a failed open will be tried again", () =>
  Effect.gen(function* () {
    const fixture = yield* makePlainStart(() => ({
      sessions: { open: failOpen(new Error("provider session rejected")) },
    }));
    const error = yield* Effect.flip(fixture.startWith({ willRetry: true }));
    assert.equal(error._tag, "ProviderTurnStartError");
    assert.deepEqual(fixture.writes, []);
    assert.deepEqual(yield* fixture.rows, fixture.initialRows);
  }).pipe(provideFixture),
);

it.effect("keeps the conversation another client holds, and says who holds it", () =>
  Effect.gen(function* () {
    const detail = "This conversation is open in another Codex client.";
    const fixture = yield* makePlainStart(() => ({
      seed: (rows) => ({
        ...rows,
        providerThreads: rows.providerThreads.map((thread) => ({
          ...thread,
          nativeThreadRef: { driver: thread.driver, nativeId: "held", strength: "strong" },
        })),
      }),
      session: {
        ensureThread: () => Effect.die("must not replace the held conversation"),
        resumeThread: ({ providerThread }) =>
          Effect.fail(
            new ProviderAdapter.ProviderAdapterThreadInUseError({
              driver: providerThread.driver,
              providerThreadId: providerThread.id,
              detail,
              cause: new Error("the thread already has an active writer"),
            }),
          ),
      },
    }));
    yield* fixture.start;
    const rows = yield* fixture.rows;
    assertNeverStarted(rows, "failed");
    assert.lengthOf(rows.turnItems, 1);
    assert.equal(errorItem(rows).title, "Provider turn failed to start");
    assert.deepInclude(errorItem(rows).failure, { class: "provider_error", message: detail });
    assert.equal(rows.providerThreads[0]?.nativeThreadRef?.nativeId, "held");
    assert.deepEqual(rows.contextHandoffs, []);
    assert.deepEqual(fixture.launches, []);
  }).pipe(provideFixture),
);

const busySession = openError(
  new NativeSessionOperationError({
    detail: "This Scient Agent conversation is already open.",
    code: "session_busy",
  }),
);

it.effect.each([
  { name: "locked by another client", open: failOpen(busySession) },
  { name: "still closing", open: failOpen("The prior native close is still pending.", true) },
])("skips an idle compaction whose session is $name", ({ open }) =>
  Effect.gen(function* () {
    const fixture = yield* makePlainStart(
      () => ({
        sessions: { open },
        seed: (rows) => ({
          ...rows,
          messages: rows.messages.map((message) => ({
            ...message,
            createdBy: "agent",
            idleCompaction: "beforeCacheExpires" as const,
          })),
        }),
      }),
      "/compact",
    );
    yield* fixture.startWith({ willRetry: true });
    const rows = yield* fixture.rows;
    assertNeverStarted(rows, "cancelled");
    assert.deepEqual(fixture.settled, ["cancelled"]);
    assert.lengthOf(fixture.opens, 1);
    assert.deepEqual(fixture.launches, []);
    assert.deepEqual(
      rows.turnItems.map((item) => [item.type, item.status]),
      [["compaction", "cancelled"]],
    );
  }).pipe(provideFixture),
);

it.effect("reports a busy session to the user who asked for the compaction", () =>
  Effect.gen(function* () {
    const fixture = yield* makePlainStart(
      () => ({ sessions: { open: failOpen(busySession) } }),
      "/compact",
    );
    yield* fixture.start;
    const rows = yield* fixture.rows;
    assert.equal(rows.runs.at(-1)?.status, "failed");
    assert.lengthOf(fixture.opens, 1);
    assert.lengthOf(rows.turnItems, 1);
    assert.deepInclude(errorItem(rows), {
      status: "failed",
      title: "Provider session failed to open",
    });
    assert.equal(
      errorItem(rows).failure.message,
      "This Scient Agent conversation is already open.",
    );
  }).pipe(provideFixture),
);

it.effect("fails while the session its replacement supersedes is still closing", () =>
  Effect.gen(function* () {
    const superseded = ProviderSessionId.make("superseded-provider-session");
    const opened: Array<ProviderSessionId | undefined> = [];
    const fixture = yield* makePlainStart(() => ({
      sessions: {
        open: (input) => {
          opened.push(input.supersededProviderSessionId);
          return failOpen("The prior native close is still pending.")(input);
        },
      },
    }));
    yield* fixture.startWith({ supersededProviderSessionId: superseded });
    assert.deepEqual(opened, [superseded]);
    assert.equal((yield* fixture.rows).runs.at(-1)?.status, "failed");
  }).pipe(provideFixture),
);

it.effect("a stale start effect leaves the newer attempt to its own start", () =>
  Effect.gen(function* () {
    const fixture = yield* makePlainStart();
    yield* fixture.startWith({ expectedAttemptId: RunAttemptId.make("failed-predecessor") });
    assert.deepEqual(yield* fixture.rows, fixture.initialRows);
    assert.isUndefined(yield* fixture.deliveryExit);

    yield* fixture.startWith({ expectedAttemptId: fixture.initialRows.attempts[0]!.id });
    assert.equal((yield* fixture.rows).runs.at(-1)?.status, "running");
    assert.isTrue(Exit.isSuccess((yield* fixture.deliveryExit)!));
  }).pipe(provideFixture),
);

it.effect("a start that gave up fails its run once and says to send the message again", () =>
  Effect.gen(function* () {
    const fixture = yield* makePlainStart(() => ({
      seed: (current) => afterRun(current, { run: "failed", turn: "running" }),
    }));
    yield* fixture.giveUp;
    yield* fixture.giveUp;
    const rows = yield* fixture.rows;
    // Nobody stopped the earlier turn, so it must not read as stopped.
    assert.deepEqual(rows.providerTurns, fixture.initialRows.providerTurns);
    assertNeverStarted(rows, "failed");
    assert.lengthOf(rows.turnItems, 1);
    assert.deepInclude(errorItem(rows), { status: "failed", title: "Turn failed to start" });
    assert.equal(errorItem(rows).failure.class, "unknown");
    assert.deepEqual(fixture.opens, []);
    assert.equal(
      errorItem(rows).failure.message,
      "Scient could not start this turn. Send the message again; if it keeps failing, check the server logs.",
    );
  }).pipe(provideFixture),
);

it.effect("never shows a run as running when inherited background work cannot be read", () =>
  Effect.gen(function* () {
    const fixture = yield* makePlainStart(() => ({
      projections: {
        getInheritedBackgroundTurnItems: ({ threadId }) =>
          Effect.fail(
            new ProjectionStore.ProjectionStoreReadError({
              threadId,
              cause: "database unavailable",
            }),
          ),
      },
    }));
    yield* fixture.start;
    assertNeverStarted(yield* fixture.rows, "failed");
    // One write settles it, so no reader sees the run running in between.
    assert.deepEqual(
      fixture.writes.map(({ activeAttemptId, expectedStatus, events }) => [
        activeAttemptId,
        expectedStatus,
        events.flatMap((event) => (event.type === "run.updated" ? [event.payload.status] : [])),
      ]),
      [[fixture.initialRows.attempts[0]!.id, "starting", ["failed"]]],
    );
    assert.deepEqual(fixture.opens, []);
    assert.deepEqual(fixture.launches, []);
  }).pipe(provideFixture),
);

it.effect.each([
  { name: "its thread's runtime mode", run: undefined, thread: "approval-required" },
  {
    name: "the runtime mode its message was sent with",
    run: "approval-required",
    thread: "full-access",
  },
] as const)("opens a run's session with $name", ({ run, thread }) =>
  Effect.gen(function* () {
    const modes: string[] = [];
    const fixture = yield* makePlainStart(() => ({
      seed: (rows) => ({
        ...rows,
        thread: { ...rows.thread, runtimeMode: thread },
        runs: rows.runs.map((row) => (run === undefined ? row : { ...row, runtimeMode: run })),
      }),
      sessions: {
        open: (input) => {
          modes.push(input.runtimePolicy.runtimeMode);
          return failOpen("closed")(input);
        },
      },
    }));
    yield* fixture.start;
    assert.deepEqual(modes, ["approval-required"]);
  }).pipe(provideFixture),
);

it.effect.each([
  { name: "a person's", sender: {}, sentByPerson: true },
  { name: "an agent's", sender: { createdBy: "agent" as const }, sentByPerson: false },
  // A scheduled delivery keeps its task author's createdBy.
  {
    name: "a scheduled",
    sender: { scheduledTaskId: ScheduledTaskId.make("task") },
    sentByPerson: false,
  },
])("$name sign-out goes to the provider the thread last used, once", ({ sender, sentByPerson }) =>
  Effect.gen(function* () {
    const previousInstance = ProviderInstanceId.make("previous-instance");
    const commands: Array<unknown> = [];
    const fixture = yield* makePlainStart(
      () => ({
        seed: (rows) => ({
          ...rows,
          messages: rows.messages.map((message) => ({ ...message, ...sender })),
          runs: [
            makeRun(rows.thread.id, RunId.make("previous"), rows.updatedAt, {
              ordinal: 1,
              providerInstanceId: previousInstance,
              providerThreadId: ProviderThreadId.make("previous"),
              status: "completed",
              completedAt: rows.updatedAt,
            }),
            { ...rows.runs[0]!, ordinal: 2 },
          ],
          providerThreads: [
            {
              ...rows.providerThreads[0]!,
              id: ProviderThreadId.make("previous"),
              providerInstanceId: previousInstance,
              providerSessionId: ProviderSessionId.make("previous"),
              nativeThreadRef: {
                driver: rows.providerThreads[0]!.driver,
                nativeId: "previous-native",
                strength: "strong",
              },
            },
            ...rows.providerThreads,
          ],
        }),
        services: Layer.mock(ProviderAuthService.ProviderAuthService)({
          tryHandlePromptCommand: (input) =>
            Effect.sync(() => {
              commands.push(input);
              return true;
            }),
        }),
      }),
      "/logout",
    );
    yield* fixture.start;
    yield* fixture.start;
    assert.deepEqual(commands, [
      { instanceId: previousInstance, text: "/logout", hasAttachments: false, sentByPerson },
    ]);
    const rows = yield* fixture.rows;
    assert.deepEqual(
      [rows.runs, rows.attempts, rows.nodes].map((entries) => entries.at(-1)?.status),
      ["completed", "completed", "completed"],
    );
    assert.deepEqual(
      rows.turnItems.map((item) => [
        item.type,
        item.title,
        item.status,
        item.type === "command_execution" && item.output,
      ]),
      [["command_execution", "Provider signed out", "completed", "Provider signed out"]],
    );
    // Nothing reached the newly picked provider, so nothing there may look used.
    assert.deepEqual(fixture.opens, []);
    assert.deepEqual(fixture.launches, []);
    assert.deepEqual(rows.providerTurns, []);
    assert.deepEqual(rows.checkpoints, []);
    assert.equal(rows.providerThreads.at(-1)?.status, "not_loaded");
  }).pipe(provideFixture),
);

// regression: #15784 superseded provider startups kept running
it.effect.each([
  { boundary: "policy resolution", loss: "replaced" },
  { boundary: "session opening", loss: "interrupted" },
] as const)("does not continue a start $loss during $boundary", ({ boundary, loss }) =>
  Effect.gen(function* () {
    let lost: StartRows | undefined;
    const fixture = yield* makePlainStart((rows) => {
      const lose = Ref.updateAndGet(rows, (current) => ({
        ...current,
        runs: current.runs.map((run) =>
          loss === "replaced"
            ? { ...run, activeAttemptId: RunAttemptId.make("replacement") }
            : { ...run, status: "interrupted" as const, completedAt: current.updatedAt },
        ),
      })).pipe(Effect.tap((current) => Effect.sync(() => void (lost = current))));
      const providerThread = () => Effect.die("a lost start must not reach the provider");
      return {
        session: {
          ensureThread: providerThread,
          resumeThread: providerThread,
          forkThread: providerThread,
        },
        ...(boundary === "policy resolution"
          ? {
              services: Layer.mock(RuntimePolicy.RuntimePolicyV2)({
                resolve: ({ thread }) =>
                  lose.pipe(
                    Effect.as({
                      runtimeMode: thread.runtimeMode,
                      interactionMode: "default" as const,
                      cwd,
                    }),
                  ),
              }),
            }
          : {}),
        sessions: {
          open: () =>
            lose.pipe(
              Effect.as({
                driver: ProviderDriverKind.make("opencode"),
                ensureThread: providerThread,
                resumeThread: providerThread,
                forkThread: providerThread,
              } as never),
            ),
        },
      };
    });
    yield* fixture.start;
    assert.lengthOf(fixture.opens, boundary === "session opening" ? 1 : 0);
    // Not even a declined write: whoever took the run over owns its rows now.
    assert.deepEqual(fixture.writes, []);
    assert.isDefined(lost);
    assert.deepEqual(yield* fixture.rows, lost);
    assert.deepEqual(fixture.launches, []);
  }).pipe(provideFixture),
);

const previousTurnId = ProviderTurnId.make("previous-turn");
/** Puts an ended run before the starting one, on the same native conversation. */
const afterRun = (
  current: StartRows,
  previous: {
    readonly run: "completed" | "failed" | "interrupted";
    readonly turn: "running" | "completed" | "interrupted";
    readonly superseded?: boolean;
  },
): StartRows => {
  const now = current.updatedAt;
  const thread = {
    ...current.providerThreads[0]!,
    nativeThreadRef: {
      driver: current.providerThreads[0]!.driver,
      nativeId: "native",
      strength: "strong" as const,
    },
  };
  const previousRunId = RunId.make("previous");
  const attempt = {
    ...current.attempts[0]!,
    id: RunAttemptId.make("previous"),
    runId: previousRunId,
    providerTurnId: previousTurnId,
    status: previous.run,
    nativeThreadId: "native",
    startedAt: now,
    completedAt: now,
  };
  const replacement = {
    ...attempt,
    id: RunAttemptId.make("previous-replacement"),
    attemptOrdinal: 2,
    providerTurnId: null,
  };
  return {
    ...current,
    runs: [
      makeRun(current.thread.id, previousRunId, now, {
        ordinal: 1,
        providerInstanceId: thread.providerInstanceId,
        modelSelection: current.runs[0]!.modelSelection,
        providerThreadId: thread.id,
        activeAttemptId: previous.superseded ? replacement.id : attempt.id,
        status: previous.run,
        startedAt: now,
        completedAt: now,
      }),
      { ...current.runs[0]!, ordinal: 2 },
    ],
    attempts: [
      previous.superseded ? { ...attempt, status: "superseded" as const } : attempt,
      ...(previous.superseded ? [replacement] : []),
      ...current.attempts,
    ],
    providerThreads: [thread],
    providerTurns: [
      {
        id: previousTurnId,
        providerThreadId: thread.id,
        nodeId: current.nodes[0]!.id,
        runAttemptId: attempt.id,
        nativeTurnRef: null,
        ordinal: 1,
        status: previous.turn,
        startedAt: now,
        completedAt: previous.turn === "running" ? null : now,
      },
    ],
  };
};

it.effect("asks for a new message when the provider cannot continue a stopped turn", () =>
  Effect.gen(function* () {
    const fixture = yield* makePlainStart(
      (rows) => ({
        seed: (current) => {
          const next = afterRun(current, { run: "interrupted", turn: "interrupted" });
          return {
            ...next,
            runs: next.runs.map((run) =>
              run.status === "starting"
                ? { ...run, manualContinuationOfRunId: RunId.make("previous") }
                : run,
            ),
          };
        },
        session: {
          resumeThread: () =>
            Ref.get(rows).pipe(Effect.map((current) => current.providerThreads[0]!)),
        },
      }),
      "",
    );
    yield* fixture.start;
    const rows = yield* fixture.rows;
    assert.equal(rows.runs.at(-1)?.status, "failed");
    assert.deepEqual(fixture.settled, ["failed"]);
    assert.equal(
      errorItem(rows).failure.message,
      "This provider cannot resume without a new message. Send a message to continue.",
    );
    assert.deepEqual(fixture.launches, []);
  }).pipe(provideFixture),
);

// A run can end while its provider turn is still going. The next message must not land in that
// turn, and the turn must not stay running forever.
it.effect.each([
  { name: "a failed run's live turn", run: "failed", turn: "running", stops: true },
  {
    name: "a live turn on an interrupted run's superseded attempt",
    run: "interrupted",
    turn: "running",
    superseded: true,
    stops: true,
  },
  {
    name: "a live turn that cannot be stopped",
    run: "failed",
    turn: "running",
    stops: true,
    fails: true,
  },
  { name: "a failed run's settled turn", run: "failed", turn: "completed", stops: false },
  { name: "a completed run", run: "completed", turn: "completed", stops: false },
  {
    name: "a completed run whose turn still works in the background",
    run: "completed",
    turn: "running",
    stops: false,
  },
  {
    name: "a turn whose session is gone",
    run: "failed",
    turn: "running",
    liveSession: false,
    stops: false,
  },
] as const)("before the next turn, settles what was left behind: $name", (scenario) =>
  Effect.gen(function* () {
    const interrupted: string[] = [];
    const fixture = yield* makePlainStart((rows) => ({
      seed: (current) => afterRun(current, scenario),
      session: {
        resumeThread: () =>
          Ref.get(rows).pipe(Effect.map((current) => current.providerThreads[0]!)),
        interruptTurn: ({ providerThread, providerTurnId }) => {
          interrupted.push(providerTurnId);
          return "fails" in scenario
            ? Effect.fail(
                new ProviderAdapter.ProviderAdapterInterruptError({
                  driver: providerThread.driver,
                  providerThreadId: providerThread.id,
                  providerTurnId,
                  cause: "interrupt failed",
                }),
              )
            : Effect.void;
        },
      },
      ...("liveSession" in scenario ? { sessions: { get: () => Effect.succeedNone } } : {}),
    }));
    yield* fixture.start;
    const rows = yield* fixture.rows;
    assert.deepEqual(interrupted, scenario.stops ? [previousTurnId] : []);
    const turn = rows.providerTurns.find(({ id }) => id === previousTurnId);
    if ("fails" in scenario) {
      assert.equal(rows.runs.at(-1)?.status, "failed");
      assert.isUndefined(yield* fixture.deliveryExit);
      return;
    }
    if (scenario.stops) {
      assert.equal(turn?.status, "interrupted");
      assert.isNotNull(turn?.completedAt);
    }
    assert.equal(rows.runs.at(-1)?.status, "running");
    assert.isTrue(Exit.isSuccess((yield* fixture.deliveryExit)!));
    assert.deepEqual(
      fixture.launches.map(({ providerThread }) => providerThread.nativeThreadRef?.nativeId),
      ["native"],
    );
  }).pipe(provideFixture),
);

it.effect("after a rewind into a new session, hands over only the kept turns", () =>
  Effect.gen(function* () {
    const handoffs: Array<{ covered: unknown; items: ReadonlyArray<unknown> }> = [];
    const fixture = yield* makePlainStart((rows) => {
      const resumed = Ref.get(rows).pipe(Effect.map((current) => current.providerThreads[0]!));
      const priorTurns = (["completed", "rolled_back"] as const).map((status, index) => ({
        status,
        ordinal: index + 1,
        runId: RunId.make(`prior:${status}`),
        attemptId: RunAttemptId.make(`prior:${status}`),
        turnId: ProviderTurnId.make(`prior:${status}`),
      }));
      const history = (current: StartRows) =>
        priorTurns.map(({ runId, status, ordinal }) =>
          makeTurnItem(current.thread.id, TurnItemId.make(`prior:${status}`), current.updatedAt, {
            type: "user_message",
            runId,
            providerThreadId: current.providerThreads[0]!.id,
            messageId: MessageId.make(`prior:${status}`),
            inputIntent: "turn_start",
            text: status,
            createdBy: "user",
            creationSource: "web",
            attachments: [],
            ordinal,
          }),
        );
      return {
        seed: (current) => {
          const now = current.updatedAt;
          const providerThread = current.providerThreads[0]!;
          return {
            ...current,
            runs: [
              ...priorTurns.map(({ runId, attemptId, status, ordinal }) =>
                makeRun(current.thread.id, runId, now, {
                  ordinal,
                  status,
                  providerInstanceId: providerThread.providerInstanceId,
                  modelSelection: current.runs[0]!.modelSelection,
                  providerThreadId: providerThread.id,
                  activeAttemptId: attemptId,
                  completedAt: now,
                }),
              ),
              { ...current.runs[0]!, ordinal: 3 },
            ],
            attempts: [
              ...priorTurns.map(({ runId, attemptId, turnId }) => ({
                ...current.attempts[0]!,
                id: attemptId,
                runId,
                providerTurnId: turnId,
                status: "completed" as const,
                nativeThreadId: "before-the-rewind",
                startedAt: now,
                completedAt: now,
              })),
              ...current.attempts,
            ],
            providerTurns: priorTurns.map(({ attemptId, turnId, ordinal }) => ({
              id: turnId,
              providerThreadId: providerThread.id,
              nodeId: current.nodes[0]!.id,
              runAttemptId: attemptId,
              nativeTurnRef: {
                driver: providerThread.driver,
                nativeId: turnId,
                strength: "strong" as const,
              },
              ordinal,
              status: "completed" as const,
              startedAt: now,
              completedAt: now,
            })),
            // The rewind already opened this session, which holds none of the kept turns.
            providerThreads: [
              {
                ...providerThread,
                nativeThreadRef: {
                  driver: providerThread.driver,
                  nativeId: "after-the-rewind",
                  strength: "strong",
                },
              },
            ],
            turnItems: history(current),
          };
        },
        session: {
          providerSession: {
            id: ProviderSessionId.make("session:skill-start"),
            driver: ProviderDriverKind.make("opencode"),
            providerInstanceId: ProviderInstanceId.make("opencode"),
            status: "ready",
            cwd,
            model: "gpt-5.4",
            capabilities: {
              ...CodexProviderCapabilities,
              checkpointing: {
                ...CodexProviderCapabilities.checkpointing,
                providerCanRollbackConversation: false,
              },
            },
            createdAt: DateTime.makeUnsafe(0),
            updatedAt: DateTime.makeUnsafe(0),
            lastError: null,
          },
          resumeThread: () => resumed,
        },
        projections: {
          getProviderSwitchHistory: () => Ref.get(rows).pipe(Effect.map(history)),
          getForkHistoryItems: (_threadId, items) => Effect.succeed(items ?? []),
          sumNativeHistoryEstimates: () => Effect.succeed(0),
          resolveContextHistory: ({ coverage }) =>
            Effect.succeed({
              messages: [],
              context: coverage,
              omittedItems: 0,
              omittedItemIds: [],
              itemIdsByHandoff: new Map(),
            }),
        },
        services: Layer.mock(ContextHandoffService.ContextHandoffServiceV2)({
          prepareProviderHandoff: (handoff) =>
            Effect.sync(() => {
              handoffs.push({
                covered: handoff.coveredRunOrdinals,
                items: handoff.items.map((item) => item.id),
              });
              return {
                ...handoff,
                id: ContextHandoffId.make("rewound-context"),
                createdByProviderInstanceId: handoff.toProviderInstanceId,
                status: "ready" as const,
                summaryMessageId: null,
                summaryText: "KEPT_HISTORY",
                updatedAt: handoff.createdAt,
              };
            }),
        }),
      };
    });
    yield* fixture.start;
    assert.deepEqual(handoffs, [{ covered: { from: 1, to: 1 }, items: ["prior:completed"] }]);
    assert.deepEqual(
      (yield* fixture.rows).contextHandoffs.map((handoff) => handoff.coveredRunOrdinals),
      [{ from: 1, to: 1 }],
    );
    assert.lengthOf(fixture.launches, 1);
    assert.include((yield* fixture.offeredText)!, "KEPT_HISTORY");
  }).pipe(provideFixture),
);

it.effect.each([true, false])(
  "a lost session's history that cannot be read ends the run only on the last attempt (retry=%s)",
  (willRetry) =>
    Effect.gen(function* () {
      const fixture = yield* makePlainStart((rows) => {
        const withNative = (nativeId: string) => (current: StartRows) => ({
          ...current.providerThreads[0]!,
          nativeThreadRef: {
            driver: current.providerThreads[0]!.driver,
            nativeId,
            strength: "strong" as const,
          },
        });
        return {
          seed: (current) => ({ ...current, providerThreads: [withNative("lost")(current)] }),
          session: {
            resumeThread: ({ providerThread }) =>
              Effect.fail(
                new ProviderAdapter.ProviderAdapterResumeThreadError({
                  driver: providerThread.driver,
                  providerThreadId: providerThread.id,
                  providerSessionId: ProviderSessionId.make("session:skill-start"),
                }),
              ),
            ensureThread: () => Ref.get(rows).pipe(Effect.map(withNative("fresh"))),
          },
          projections: {
            getProviderSwitchHistory: (threadId) =>
              Effect.fail(
                new ProjectionStore.ProjectionStoreReadError({
                  threadId,
                  cause: new Error("database unavailable"),
                }),
              ),
          },
        };
      });
      const exit = yield* fixture.startWith({ willRetry }).pipe(Effect.exit);
      const rows = yield* fixture.rows;
      assert.deepEqual(fixture.launches, []);
      if (willRetry) {
        const error = Option.getOrThrow(Exit.findErrorOption(exit));
        assert.equal(error._tag, "ProviderTurnStartError");
        assert.propertyVal(error.cause, "_tag", "ProjectionStoreReadError");
        // The failed session is retired; nothing about the run or a handoff is stored.
        const { providerThreads, thread, updatedAt } = fixture.initialRows;
        assert.deepEqual({ ...rows, providerThreads, thread, updatedAt }, fixture.initialRows);
        assert.deepEqual(
          rows.providerThreads.map(({ status }) => status),
          ["error"],
        );
        return;
      }
      assert.isTrue(Exit.isSuccess(exit));
      assertNeverStarted(rows, "failed");
      assert.lengthOf(rows.turnItems, 1);
      assert.deepInclude(errorItem(rows), {
        status: "failed",
        title: "Provider history could not be prepared",
      });
    }).pipe(provideFixture),
);

const worktreePath = "/tmp/scient-start-worktrees/project/restore";
const seedWorktree = (rows: StartRows): StartRows => ({
  ...rows,
  thread: { ...rows.thread, branch: "feature/restore", worktreePath },
});

/** The services a start needs to recreate a managed worktree that is missing. */
const layerMissingWorktree = (
  present: () => boolean,
  git: Partial<GitWorkflow.GitWorkflowService["Service"]>,
) =>
  Layer.mergeAll(
    FileSystem.layerNoop({
      exists: (path) => Effect.sync(() => !path.startsWith(worktreePath) || present()),
      realPath: (path) => Effect.succeed(path),
    }),
    Layer.mock(ServerConfig.ServerConfig)({
      worktreesDir: "/tmp/scient-start-worktrees",
      stateDir: "/tmp/scient-start-state",
    } as ServerConfig.ServerConfig["Service"]),
    Layer.mock(GitWorkflow.GitWorkflowService)({
      repositoryRoot: () => Effect.succeed(null),
      findSavedWorktreeHead: () => Effect.succeed(null),
      pruneWorktrees: () => Effect.void,
      listLocalBranchNames: () => Effect.succeed(["feature/restore"]),
      ...git,
    }),
    Layer.mock(ThreadWorktreeRestore)({
      pendingSetup: () => Effect.undefined,
      markSetupPending: () => Effect.void,
      runSetupOnce: (_worktreePath, setup) => setup,
      setupDone: () => Effect.void,
    }),
  );

it.effect.each([
  {
    name: "a finished script",
    async: false,
    exitCode: 0,
    after: ["finished", "recorded", "provider"],
  },
  { name: "a failed script", async: false, exitCode: 1, after: ["finished"] },
  {
    name: "a script that runs in the background",
    async: true,
    exitCode: 0,
    after: ["recorded", "provider"],
  },
  {
    name: "a finished script that could not be recorded",
    async: false,
    exitCode: 0,
    fails: true,
    after: ["finished", "recorded"],
  },
])("sets a restored worktree up before its turn: $name", ({ async, exitCode, after, ...rest }) =>
  Effect.gen(function* () {
    const order: string[] = [];
    const fixture = yield* makePlainStart(() => ({
      seed: seedWorktree,
      onOpen: () => order.push("provider"),
      services: Layer.mergeAll(
        Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({
          runForThread: (input) =>
            // The script's terminal takes the checkout's lease itself.
            withWorkspaceLease(
              worktreePath,
              Effect.sync(() => {
                order.push(`setup ${input.worktreePath}`);
                return {
                  status: "started" as const,
                  scriptId: "setup",
                  scriptName: "Setup",
                  scriptCommand: "setup",
                  terminalId: "setup",
                  cwd: worktreePath,
                  async,
                  // A background script never finishes here, so the turn cannot be waiting for it.
                  completion: async
                    ? Effect.never
                    : Effect.sync(() => {
                        order.push("finished");
                        return { exitCode, durationMs: 0 };
                      }),
                };
              }),
            ),
        }),
        Layer.mock(ThreadWorktreeRestore)({
          pendingSetup: () =>
            Effect.succeed(
              order.length === 0
                ? { project: { workspaceRoot: cwd } as never, worktreePath }
                : undefined,
            ),
          runSetupOnce: (_path, setup) => setup,
          setupDone: () =>
            Effect.suspend(() => {
              order.push("recorded");
              return "fails" in rest
                ? Effect.fail(
                    PlatformError.systemError({
                      _tag: "PermissionDenied",
                      module: "FileSystem",
                      method: "remove",
                    }),
                  )
                : Effect.void;
            }),
        }),
      ),
    }));
    yield* fixture.start;
    assert.deepEqual(order, [`setup ${worktreePath}`, ...after]);
    const rows = yield* fixture.rows;
    if (after.includes("provider")) {
      assert.equal(rows.runs.at(-1)?.status, "running");
      return;
    }
    assert.equal(rows.runs.at(-1)?.status, "failed");
    assert.lengthOf(rows.turnItems, 1);
    const item = errorItem(rows);
    assert.equal(item.title, "Couldn't set up restored workspace");
    if (exitCode === 1)
      assert.equal(item.failure.message, `Setup script exited with 1 in '${worktreePath}'.`);
  }).pipe(provideFixture),
);

it.effect("keeps a start whose worktree could not be restored until its last attempt", () =>
  Effect.gen(function* () {
    const restores: Array<Effect.Effect<never, GitCommandError>> = [
      Effect.interrupt,
      ...Array.from({ length: 2 }, () =>
        Effect.fail(
          new GitCommandError({
            operation: "worktree-add",
            command: "git worktree add",
            cwd,
            detail: "fatal: private git diagnostic",
          }),
        ),
      ),
    ];
    const fixture = yield* makePlainStart(() => ({
      seed: seedWorktree,
      services: layerMissingWorktree(() => false, { createWorktree: () => restores.shift()! }),
    }));

    const stopped = yield* Effect.exit(fixture.startWith({ willRetry: true }));
    assert.isTrue(Exit.isFailure(stopped) && Cause.hasInterruptsOnly(stopped.cause));
    const retried = yield* Effect.flip(fixture.startWith({ willRetry: true }));
    assert.equal(retried._tag, "ProviderTurnStartError");
    assert.deepEqual(fixture.writes, []);
    assert.deepEqual(yield* fixture.rows, fixture.initialRows);

    yield* fixture.start;
    const rows = yield* fixture.rows;
    assert.deepEqual(restores, []);
    assertNeverStarted(rows, "failed");
    assert.lengthOf(rows.turnItems, 1);
    assert.lengthOf(fixture.writes, 1);
    assert.deepInclude(errorItem(rows).failure, {
      code: WORKSPACE_MISSING_ERROR_CODE,
      message: missingWorkspaceMessage(worktreePath),
    });
    assert.notInclude(NodeUtil.inspect(rows, { depth: null }), "private git diagnostic");
    assert.deepEqual(fixture.opens, []);
    assert.deepEqual(fixture.launches, []);
  }).pipe(provideFixture),
);

it.effect("waits for the checkout, then reads the run again", () =>
  Effect.gen(function* () {
    const held = yield* Deferred.make<void>();
    const reached = yield* Deferred.make<void>();
    const fixture = yield* makePlainStart((rows) => ({
      seed: seedWorktree,
      projections: {
        getThreadRecords: () =>
          Deferred.succeed(reached, undefined).pipe(Effect.andThen(Ref.get(rows))),
      },
    }));
    const cleanup = yield* withWorkspaceLease(worktreePath, Deferred.await(held)).pipe(
      Effect.forkChild({ startImmediately: true }),
    );
    const start = yield* fixture.start.pipe(Effect.forkChild({ startImmediately: true }));
    yield* Deferred.await(reached);
    assert.deepEqual(fixture.opens, []);
    yield* fixture.update((rows) => ({
      ...rows,
      runs: rows.runs.map((run) => ({ ...run, status: "interrupted" as const })),
    }));
    const settled = yield* fixture.rows;
    yield* Deferred.succeed(held, undefined);
    yield* Fiber.join(cleanup);
    yield* Fiber.join(start);
    assert.deepEqual(fixture.opens, []);
    assert.deepEqual(fixture.launches, []);
    assert.deepEqual(yield* fixture.rows, settled);
  }).pipe(provideFixture),
);

it.effect("recreates the checkout a cleanup removed, then opens and launches in it", () =>
  Effect.gen(function* () {
    const held = yield* Deferred.make<void>();
    const reached = yield* Deferred.make<void>();
    const created: Array<unknown> = [];
    const resolvedFor: Array<unknown> = [];
    let present = true;
    let presentAtOpen = false;
    const fixture = yield* makePlainStart((rows) => ({
      seed: seedWorktree,
      onOpen: () => {
        presentAtOpen = present;
      },
      projections: {
        getThreadRecords: () =>
          Deferred.succeed(reached, undefined).pipe(Effect.andThen(Ref.get(rows))),
      },
      services: Layer.mergeAll(
        layerMissingWorktree(() => present, {
          createWorktree: (input) =>
            Effect.sync(() => {
              created.push(input);
              present = true;
              return {} as never;
            }),
        }),
        Layer.mock(RuntimePolicy.RuntimePolicyV2)({
          resolve: ({ thread }) => {
            resolvedFor.push(thread.worktreePath);
            return Effect.succeed({
              runtimeMode: thread.runtimeMode,
              interactionMode: "default" as const,
              cwd: thread.worktreePath ?? cwd,
            });
          },
        }),
      ),
    }));
    const cleanup = yield* withWorkspaceLease(
      worktreePath,
      Deferred.await(held).pipe(
        Effect.andThen(
          Effect.sync(() => {
            present = false;
          }),
        ),
      ),
    ).pipe(Effect.forkChild({ startImmediately: true }));
    const start = yield* fixture.start.pipe(Effect.forkChild({ startImmediately: true }));
    yield* Deferred.await(reached);
    assert.deepEqual(fixture.opens, []);
    yield* Deferred.succeed(held, undefined);
    yield* Fiber.join(cleanup);
    yield* Fiber.join(start);
    assert.deepEqual(created, [{ cwd, refName: "feature/restore", path: worktreePath }]);
    assert.isTrue(presentAtOpen);
    assert.include(resolvedFor, worktreePath);
    assert.deepEqual(
      fixture.opens.map(({ runtimePolicy }) => runtimePolicy.cwd),
      [worktreePath],
    );
    assert.deepEqual(
      fixture.launches.map(({ appThread, runtimePolicy }) => [
        appThread.worktreePath,
        runtimePolicy.cwd,
      ]),
      [[worktreePath, worktreePath]],
    );
    assert.equal((yield* fixture.rows).runs.at(-1)?.status, "running");
  }).pipe(provideFixture),
);

it.effect("keeps storage cleanup out of the checkout until the run owns it", () =>
  Effect.gen(function* () {
    const opening = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const fixture = yield* makePlainStart((rows) => ({
      seed: seedWorktree,
      session: {
        ensureThread: () =>
          Deferred.succeed(opening, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.andThen(Ref.get(rows)),
            Effect.map((current) => current.providerThreads[0]!),
          ),
      },
    }));
    const start = yield* fixture.start.pipe(Effect.forkChild({ startImmediately: true }));
    yield* Deferred.await(opening);
    const seenByCleanup = yield* withWorkspaceLease(worktreePath, fixture.rows).pipe(
      Effect.forkChild({ startImmediately: true }),
    );
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(start);
    const rows = yield* Fiber.join(seenByCleanup);
    assert.equal(rows.runs.at(-1)?.status, "running");
    assert.lengthOf(rows.providerSessions, 1);
  }).pipe(provideFixture),
);

// regression: #12341 a turn start overlapping a checkpoint restore wrote into the checkout
it.effect.each([
  { name: "the project checkout", restoring: cwd, worktree: null },
  {
    name: "a checkout its worktree is inside",
    restoring: "/tmp/scient-restore/checkout",
    worktree: "/tmp/scient-restore/checkout/packages/app",
  },
])("does not reach the provider while a checkpoint restores $name", ({ restoring, worktree }) =>
  Effect.gen(function* () {
    const order: string[] = [];
    const opened = yield* Deferred.make<void>();
    const waiting = yield* Deferred.make<void>();
    const fileSystem = FileSystem.makeNoop({
      exists: () => Effect.succeed(true),
      realPath: (path) => Effect.succeed(path),
    });
    const fixture = yield* makePlainStart(() => ({
      seed: (rows) => ({
        ...rows,
        thread: { ...rows.thread, branch: worktree && "feature/restore", worktreePath: worktree },
      }),
      services: Layer.succeed(FileSystem.FileSystem, fileSystem),
      sessions: {
        open: (input) => {
          order.push("session opened");
          return Deferred.succeed(opened, undefined).pipe(
            Effect.andThen(failOpen("only the order matters")(input)),
          );
        },
      },
    }));
    const entered = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const restore = yield* withCheckpointRestoreReservation(
      fileSystem,
      yield* Path.Path,
      restoring,
      Deferred.succeed(entered, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
        Effect.andThen(Effect.sync(() => order.push("files restored"))),
      ),
    ).pipe(Effect.forkChild({ startImmediately: true }));
    yield* Deferred.await(entered);
    const start = yield* fixture.start.pipe(
      // Reports the start's own wait, so the restore cannot end before the start gets there.
      Effect.provideService(Quiescence.Quiescence, {
        busy: (effect) => effect,
        waiting: (effect) => Deferred.succeed(waiting, undefined).pipe(Effect.andThen(effect)),
        enqueue: () => () => {},
      }),
      Effect.forkChild({ startImmediately: true }),
    );
    yield* Effect.raceFirst(Deferred.await(waiting), Deferred.await(opened));
    assert.deepEqual(order, []);
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(restore);
    yield* Fiber.join(start);
    assert.deepEqual(order, ["files restored", "session opened"]);
  }).pipe(provideFixture, Effect.provide(Path.layer)),
);

// A turn can end while its native children go on. A run that does not route them loses their output.
it.effect("launches with the native children the thread's earlier turns left running", () =>
  Effect.gen(function* () {
    const childThreadId = ThreadId.make("thread:native-child");
    const providerThreadId = ProviderThreadId.make("provider-thread:native-child");
    const fixture = yield* makePlainStart((rows) => ({
      projections: {
        getTurnStartContext: () =>
          Ref.get(rows).pipe(
            Effect.map((current) => ({
              ...current,
              hasConversation: true,
              routableSubagents: [
                { childThreadId, providerThreadId },
                // One the provider has not named a thread for yet.
                { childThreadId: null, providerThreadId: null },
              ],
              omittedCompletedRuns: false,
            })),
          ),
      },
    }));
    yield* fixture.start;
    assert.deepEqual(
      fixture.launches.map(({ relatedThreadIds, relatedProviderThreadIds }) => [
        relatedThreadIds,
        relatedProviderThreadIds,
      ]),
      [[[childThreadId], [providerThreadId]]],
    );
  }).pipe(provideFixture),
);

/** What a resumed side chat's provider gets: its native resume, or a prompt. */
it.effect.each([
  { name: "context no turn has carried", contextRun: "current", sends: "context" },
  { name: "context a failed turn never delivered", contextRun: "failed", sends: "context" },
  { name: "context already delivered", contextRun: "delivered", sends: "resume" },
  { name: "a request that never arrived", contextRun: "delivered", sends: "request" },
  { name: "a request another session accepted", contextRun: "delivered", sends: "resume" },
] as const)("continues a stopped side chat with $name", ({ name, contextRun, sends }) =>
  Effect.gen(function* () {
    const resent = name === "a request that never arrived";
    const accepted = name === "a request another session accepted";
    let resumes = 0;
    const fixture = yield* makeStartFixture(
      undefined,
      { text: "", context: true, live: false },
      (rows) => {
        const loaded = () =>
          Ref.get(rows).pipe(
            Effect.map((current) => ({
              ...current.providerThreads[0]!,
              nativeThreadRef: {
                driver: current.providerThreads[0]!.driver,
                nativeId: "side-chat-native",
                strength: "strong" as const,
              },
            })),
          );
        return {
          session: {
            ensureThread: loaded,
            resumeThread: loaded,
            resumeTurn: () => Effect.sync(() => void (resumes += 1)),
          },
          seed: (current) => {
            const run = current.runs[0]!;
            const message = current.messages[0]!;
            const earlier = {
              ...run,
              id: RunId.make("earlier"),
              userMessageId: MessageId.make("earlier"),
              activeAttemptId: RunAttemptId.make("earlier"),
              status: contextRun === "failed" ? ("failed" as const) : ("completed" as const),
              completedAt: current.updatedAt,
            };
            const stopped = {
              ...earlier,
              id: RunId.make("stopped"),
              userMessageId: MessageId.make("original"),
              status: "interrupted" as const,
            };
            return {
              ...current,
              runs: [
                ...(contextRun === "current" ? [] : [earlier]),
                ...(resent || accepted ? [{ ...stopped, ordinal: 2 }] : []),
                { ...run, ordinal: 3, manualContinuationOfRunId: stopped.id },
              ],
              messages: [
                ...(resent || accepted
                  ? [{ ...message, id: stopped.userMessageId, text: "Original request" }]
                  : []),
                message,
              ],
              attempts: accepted
                ? [
                    ...current.attempts,
                    {
                      ...current.attempts[0]!,
                      id: RunAttemptId.make("accepted"),
                      runId: stopped.id,
                      providerThreadId: ProviderThreadId.make("another-session"),
                      status: "interrupted" as const,
                    },
                  ]
                : current.attempts,
              providerTurns: accepted
                ? [
                    {
                      id: previousTurnId,
                      runAttemptId: RunAttemptId.make("accepted"),
                      providerThreadId: ProviderThreadId.make("another-session"),
                      nodeId: current.nodes[0]!.id,
                      ordinal: 1,
                      nativeTurnRef: null,
                      status: "interrupted" as const,
                      startedAt: current.updatedAt,
                      completedAt: current.updatedAt,
                    },
                  ]
                : [],
              contextHandoffs: current.contextHandoffs.map((handoff) => ({
                ...handoff,
                targetRunId: contextRun === "current" ? run.id : earlier.id,
                ...(contextRun === "delivered"
                  ? {
                      delivery: {
                        nativeThreadId: "side-chat-native",
                        status: "inline" as const,
                        itemIds: [],
                      },
                    }
                  : {}),
              })),
            };
          },
        };
      },
    );
    yield* fixture.start;
    assert.lengthOf(fixture.launches, 1);
    const text = yield* fixture.offeredText;
    assert.equal(resumes, sends === "resume" ? 1 : 0);
    if (sends === "resume") assert.isUndefined(text);
    else {
      const [context, request] =
        sends === "context"
          ? [withInlineContext("Earlier history", ""), "Continue where you left off."]
          : ["", "Original request"];
      assert.isTrue(text!.startsWith(context));
      // Without a request the agent would get context and nothing to do.
      assert.include(text!.slice(context.length), request);
      if (sends === "request") assert.notInclude(text!, "Earlier history");
    }
    assert.deepEqual(
      (yield* fixture.rows).contextHandoffs.map((handoff) => [
        handoff.id,
        handoff.toProviderThreadId,
        handoff.delivery?.nativeThreadId,
        handoff.delivery?.status,
      ]),
      [
        [
          "side-chat-context",
          fixture.initialRows.providerThreads[0]!.id,
          "side-chat-native",
          "inline",
        ],
      ],
    );
  }).pipe(provideFixture),
);

// A Scient fork's frozen history sits outside its runs and is read by reference.
it.effect.each([
  { name: "a busy Scient fork still gets the fork's frozen history", busy: true },
  { name: "an idle Scient fork is cloned onto the side chat's own conversation row", busy: false },
])("a side chat of $name", ({ busy }) =>
  Effect.gen(function* () {
    const parentId = ThreadId.make("thread:parent");
    const parentRunId = RunId.make("run:parent");
    const parentProviderThreadId = ProviderThreadId.make("provider-thread:parent");
    const frozen = {
      sourceOnly: true as const,
      id: TurnItemId.make("frozen-parent-item"),
      threadId: parentId,
      runId: null,
      nodeId: null,
      type: "user_message" as const,
      partialSnapshot: false,
    };
    const reads: Array<unknown> = [];
    const handoffs: Array<{ purpose: unknown; items: unknown }> = [];
    const clonedOnto: Array<unknown> = [];
    const fixture = yield* makePlainStart((rows) => {
      const parent = Ref.get(rows).pipe(
        Effect.map((current) => ({
          ...current,
          thread: {
            ...current.thread,
            id: parentId,
            historyOrigin: "scient_fork" as const,
            lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: parentId },
          },
          runs: [
            {
              ...current.runs[0]!,
              id: parentRunId,
              threadId: parentId,
              providerThreadId: parentProviderThreadId,
              status: "completed" as const,
              completedAt: current.updatedAt,
            },
            ...(busy
              ? [
                  {
                    ...current.runs[0]!,
                    id: RunId.make("run:parent-busy"),
                    threadId: parentId,
                    ordinal: 2,
                    providerThreadId: parentProviderThreadId,
                    status: "running" as const,
                  },
                ]
              : []),
          ],
          attempts: [],
          providerThreads: [
            {
              ...current.providerThreads[0]!,
              id: parentProviderThreadId,
              appThreadId: parentId,
              status: "active" as const,
            },
          ],
        })),
      );
      return {
        session: {
          forkThread: ({ targetProviderThreadId }) => {
            clonedOnto.push(targetProviderThreadId);
            return Ref.get(rows).pipe(Effect.map((current) => current.providerThreads[0]!));
          },
        },
        seed: (current) => ({
          ...current,
          thread: {
            ...current.thread,
            lineage: {
              parentThreadId: parentId,
              relationshipToParent: "fork",
              rootThreadId: parentId,
              sideChat: true,
            },
          },
          providerThreads: [
            {
              ...current.providerThreads[0]!,
              forkedFrom: { providerThreadId: parentProviderThreadId },
            },
          ],
          contextTransfers: [
            {
              id: ContextTransferId.make("side-chat-fork"),
              type: "fork",
              sourceThreadId: parentId,
              targetThreadId: current.thread.id,
              sourcePoint: { threadId: parentId, runId: parentRunId },
              basePoint: null,
              targetRunId: current.runs[0]!.id,
              targetProviderInstanceId: current.runs[0]!.providerInstanceId,
              sourceProviderInstanceId: current.runs[0]!.providerInstanceId,
              resolution: null,
              status: "pending",
              createdBy: "user",
              createdAt: current.updatedAt,
              updatedAt: current.updatedAt,
              consumedAt: null,
              error: null,
            },
          ],
        }),
        projections: {
          getThreadRecords: (id) => (id === parentId ? parent : Ref.get(rows)),
          getForkSourceRunIds: () => Effect.succeed([parentRunId]),
          sumNativeHistoryEstimates: () => Effect.succeed(0),
          resolveContextHistory: ({ coverage }) =>
            Effect.succeed({
              messages: [],
              context: coverage,
              omittedItems: 0,
              omittedItemIds: [],
              itemIdsByHandoff: new Map(),
            }),
          getContextHistoryCandidates: (id, runIds) =>
            Effect.sync(() => {
              reads.push([id, runIds]);
              return [frozen];
            }),
        },
        services: Layer.mock(ContextHandoffService.ContextHandoffServiceV2)({
          prepareProviderHandoff: (handoff) =>
            Effect.sync(() => {
              handoffs.push({ purpose: handoff.purpose, items: handoff.items });
              return {
                ...handoff,
                id: ContextHandoffId.make("fork-context"),
                createdByProviderInstanceId: handoff.toProviderInstanceId,
                status: "ready" as const,
                summaryMessageId: null,
                summaryText: "PARENT_HISTORY",
                updatedAt: handoff.createdAt,
              };
            }),
        }),
      };
    });
    yield* fixture.start;
    if (!busy) {
      assert.deepEqual(clonedOnto, [fixture.initialRows.providerThreads[0]!.id]);
      assert.deepEqual(handoffs, []);
      return;
    }
    assert.deepEqual(clonedOnto, []);
    assert.deepEqual(reads, [[parentId, [parentRunId, null]]]);
    assert.deepEqual(handoffs, [{ purpose: "scient_fork", items: [frozen] }]);
    assert.include((yield* fixture.offeredText)!, "PARENT_HISTORY");
    assert.isNull((yield* fixture.rows).providerThreads[0]?.forkedFrom);
  }).pipe(provideFixture),
);
