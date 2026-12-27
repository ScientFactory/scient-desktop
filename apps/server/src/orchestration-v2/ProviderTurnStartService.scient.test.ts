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
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ChatAttachmentId, ChatImageAttachment } from "@t3tools/contracts/chatAttachment";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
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
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ProviderAuthService from "../provider/ProviderAuthService.ts";
import { BUILT_IN_SKILL_RELEASES } from "../scient/skills/BuiltInSkillReleases.ts";
import * as ScientSkillSession from "../scient/skills/ScientSkillSession.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProviderUsageAnalytics from "../telemetry/ProviderUsageAnalytics.ts";
import { ThreadWorktreeRestore } from "../workspace/restoreMissingWorktree.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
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
      ordinal: 2,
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
          writeIfRunCurrent: ({ events, activeAttemptId, expectedStatus }) =>
            Ref.modify(projection, (current) => {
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
        Layer.mock(TurnItemPositionStore.TurnItemPositionStoreV2)({}),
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
        }),
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
          open: () => Effect.succeed(session),
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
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
          startRootRun: (runInput) =>
            runInput.session.startTurn(runInput as never).pipe(
              Effect.exit,
              Effect.flatMap((exit) => Ref.set(deliveryExit, exit)),
            ),
          forkBaseline: () => Effect.succeed(Effect.void),
        }),
        Layer.succeed(ProviderUsageAnalytics.ProviderTurnAnalytics, {
          observeSkills: (_id, _scope, delivery) => catalogDelivery.push(delivery),
          runStarted: () => Effect.void,
          turnCompleted: () => Effect.void,
          runSettled: () => Effect.void,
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
      ),
    ),
  );
  return {
    start: Effect.gen(function* () {
      yield* (yield* ProviderTurnStart.ProviderTurnStartServiceV2).start({ threadId, runId });
    }).pipe(Effect.provide(layer)),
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

it.effect("defers history and the skill catalog when OpenCode runs a grouped command", () =>
  Effect.gen(function* () {
    const text = "/git/hello WORLD";
    const fixture = yield* makeStartFixture(undefined, { text, context: true, live: true });
    yield* fixture.start;
    assert.isTrue(Exit.isSuccess((yield* fixture.deliveryExit)!));
    assert.deepEqual(fixture.commands, [text]);
    assert.deepEqual(fixture.catalogDelivery, []);
  }).pipe(provideFixture),
);

it.effect.each(["plain", "selected", "steer", "image"] as const)(
  "without pending history a cached grouped command loses only the catalog: %s",
  (kind) =>
    Effect.gen(function* () {
      const text = "/git/hello WORLD";
      const fixture = yield* makeStartFixture(kind === "steer" ? "unchanged" : undefined, {
        text,
        context: false,
        live: true,
        selected: kind === "selected",
        image: kind === "image",
      });
      yield* fixture.start;
      assert.isTrue(Exit.isSuccess((yield* fixture.deliveryExit)!));
      assert.deepEqual(fixture.commands, []);
      assert.deepEqual(fixture.catalogDelivery, ["dropped"]);
      const offered = (yield* fixture.offeredText)!;
      assert.notInclude(offered, "[Scient skills for this turn");
      assert.include(offered, text);
      if (kind === "selected") assert.include(offered, "selected by the user");
      if (kind === "steer") assert.include(offered, "Do this too");
      if (kind === "image") assert.deepEqual(fixture.files, ["diagram.png"]);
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

it.effect.each([false, true])(
  "a recovered image without inline history preserves grouped command delivery, selection: %s",
  (selected) =>
    Effect.gen(function* () {
      const text = "/git/hello WORLD";
      const fixture = yield* makeStartFixture(undefined, {
        text,
        context: "image",
        live: true,
        selected,
      });
      yield* fixture.start;
      assert.isTrue(Exit.isSuccess((yield* fixture.deliveryExit)!));
      assert.deepEqual(fixture.files, ["missed.png"]);
      assert.deepEqual(fixture.commands, selected ? [] : [text]);
      if (selected) {
        const offered = (yield* fixture.offeredText)!;
        assert.include(offered, "selected by the user");
        assert.notInclude(offered, "[Scient skills for this turn");
        assert.deepEqual(fixture.catalogDelivery, ["dropped"]);
      }
    }).pipe(provideFixture),
);
