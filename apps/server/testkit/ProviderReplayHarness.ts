import * as WorktreeSetupTracker from "../src/project/WorktreeSetupTracker.ts";
import * as TextGeneration from "../src/textGeneration/TextGeneration.ts";
import * as ProjectSetupScriptRunner from "../src/project/ProjectSetupScriptRunner.ts";
import * as OtelEnvironment from "@t3tools/shared/otelEnvironment";
import { DEFAULT_SIGNAL_EXPORT } from "@t3tools/shared/observability";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { ProviderInstanceId, ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ResponseStreamingMode } from "@t3tools/contracts/settings";
import type { ManagedPolicyDocument } from "@t3tools/contracts/managedPolicy";
import type { ProviderReplayTranscript } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import type * as Scope from "effect/Scope";
import type * as SqlClient from "effect/sql/SqlClient";

import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
// SCIENT-FORK:START — Scient's options, services and replay workspaces.
import * as ScientReplay from "./ProviderReplayHarness.scient.ts";
import * as ScientReplayWorkspacePolicy from "../src/orchestration-v2/scient-fork/ReplayWorkspacePolicy.testkit.ts";
// SCIENT-FORK:END
import * as CheckpointStore from "../src/checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../src/config.ts";
import * as SqlitePersistence from "../src/persistence/Sqlite.ts";
import * as ServerSettings from "../src/serverSettings.ts";
import * as ManagedPolicy from "../src/policy/ManagedPolicy.ts";
import * as ThreadManagementService from "../src/orchestration-v2/ThreadManagementService.ts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as McpSessionRegistryTestkit from "../src/mcp/McpSessionRegistry.testkit.ts";
import * as VcsDriverRegistry from "../src/vcs/VcsDriverRegistry.ts";
import * as GitVcsDriver from "../src/vcs/GitVcsDriver.ts";
import * as VcsProcess from "../src/vcs/VcsProcess.ts";
import * as CheckpointCaptureService from "../src/orchestration-v2/CheckpointCaptureService.ts";
import * as CheckpointService from "../src/orchestration-v2/CheckpointService.ts";
import * as CheckpointRollbackService from "../src/orchestration-v2/CheckpointRollbackService.ts";
import * as CommandPolicy from "../src/orchestration-v2/CommandPolicy.ts";
import * as CommandReceiptStore from "../src/orchestration-v2/CommandReceiptStore.ts";
import * as ContextHandoffService from "../src/orchestration-v2/ContextHandoffService.ts";
import * as DelegateLaunches from "../src/orchestration-v2/DelegateLaunches.ts";
import * as EffectOutbox from "../src/orchestration-v2/EffectOutbox.ts";
import * as EffectWorker from "../src/orchestration-v2/EffectWorker.ts";
import * as EventSink from "../src/orchestration-v2/EventSink.ts";
import * as ThreadViewers from "../src/orchestration-v2/ThreadViewers.ts";
import * as EventStore from "../src/orchestration-v2/EventStore.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Orchestrator from "../src/orchestration-v2/Orchestrator.ts";
import * as ProjectionMaintenance from "../src/orchestration-v2/ProjectionMaintenance.ts";
import * as ProjectionStore from "../src/orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../src/orchestration-v2/ProjectStore.ts";
import * as ProviderAdapterRegistry from "../src/orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderAuthService from "../src/provider/ProviderAuthService.ts";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as ProviderContinuationService from "../src/orchestration-v2/ProviderContinuationService.ts";
import * as ProviderEventIngestor from "../src/orchestration-v2/ProviderEventIngestor.ts";
import * as ProviderInstallationGate from "../src/provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../src/provider/ProviderInstanceRegistry.ts";
import * as AgentPullRequestEnds from "../src/orchestration-v2/AgentPullRequestEnds.ts";
import * as ProviderRuntimeRecoveryService from "../src/orchestration-v2/ProviderRuntimeRecoveryService.ts";
import * as ProviderSessionManager from "../src/orchestration-v2/ProviderSessionManager.ts";
import type * as CommandOutputHub from "../src/orchestration-v2/CommandOutputHub.ts"; // SCIENT-FORK
import * as CommandOutputRecorder from "./CommandOutputRecorder.ts";
import * as ProviderSwitchService from "../src/orchestration-v2/ProviderSwitchService.ts";
import * as ProviderTurnControlService from "../src/orchestration-v2/ProviderTurnControlService.ts";
import * as ProviderTurnStartService from "../src/orchestration-v2/ProviderTurnStartService.ts";
import * as ProviderTurnStartServiceTestkit from "./ProviderTurnStartFixtures.ts";
import * as McpAppModelContext from "../src/mcpApps/McpAppModelContext.ts";
import * as PreviewAgentActivity from "../src/preview/PreviewAgentActivity.ts";
import * as RunExecutionService from "../src/orchestration-v2/RunExecutionService.ts";
import * as RunFinalizationService from "../src/orchestration-v2/RunFinalizationService.ts";
import * as ThreadTitleRegenerationService from "../src/orchestration-v2/ThreadTitleRegenerationService.ts";
import * as RuntimePolicy from "../src/orchestration-v2/RuntimePolicy.ts";
import * as WorkspaceFolders from "../src/workspace/WorkspaceFolders.ts";
import * as TaskFolderStore from "../src/workspace/TaskFolderStore.ts";
import * as TurnItemPositionStore from "../src/orchestration-v2/TurnItemPositionStore.ts";
import * as RuntimeRequestService from "../src/orchestration-v2/RuntimeRequestService.ts";
import * as ThreadCommandExecutor from "../src/orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadForkService from "../src/orchestration-v2/ThreadForkService.ts";
import { ThreadWorktreeRestore } from "../src/workspace/restoreMissingWorktree.ts";
import {
  runOrchestratorV2Scenario,
  type OrchestratorV2ScenarioStepError,
  type OrchestratorV2Scenario,
  type OrchestratorV2ScenarioResult,
} from "./OrchestratorScenario.ts";
import {
  makeProviderReplayGate,
  type ProviderReplayGate,
} from "@t3tools/provider-testing/replayGate";
import type * as SqlError from "effect/sql/SqlError";
import type * as Migrator from "effect/sql/Migrator";

export function makeReplayServerConfig(
  scenario: string,
): Effect.Effect<
  ServerConfig.ServerConfig["Service"],
  PlatformError.PlatformError,
  FileSystem.FileSystem | Path.Path | Scope.Scope
> {
  const safeScenario = scenario.replace(/[^a-z0-9_-]+/gi, "-");
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({
      prefix: `t3-orchestration-v2-replay-${safeScenario}-`,
    });
    const stateDir = path.join(baseDir, "userdata");
    const logsDir = path.join(stateDir, "logs");
    const providerLogsDir = path.join(logsDir, "provider");
    const terminalLogsDir = path.join(logsDir, "terminals");
    const attachmentsDir = path.join(stateDir, "attachments");
    const environmentThemesDir = path.join(stateDir, "themes");
    const worktreesDir = path.join(baseDir, "worktrees");
    const providerStatusCacheDir = path.join(baseDir, "caches");

    for (const directory of [
      stateDir,
      logsDir,
      providerLogsDir,
      terminalLogsDir,
      attachmentsDir,
      environmentThemesDir,
      worktreesDir,
      providerStatusCacheDir,
    ]) {
      yield* fs.makeDirectory(directory, { recursive: true });
    }

    return {
      logLevel: "Error",
      traceMinLevel: "Info",
      traceTimingEnabled: true,
      traceBatchWindowMs: 200,
      traceMaxBytes: 10 * 1024 * 1024,
      traceMaxFiles: 10,
      otelEnvironment: OtelEnvironment.none,
      otlpTracesUrl: undefined,
      otlpMetricsUrl: undefined,
      otlpLogsUrl: undefined,
      otlpTracesExport: DEFAULT_SIGNAL_EXPORT,
      otlpMetricsExport: DEFAULT_SIGNAL_EXPORT,
      otlpLogsExport: DEFAULT_SIGNAL_EXPORT,
      mode: "web",
      port: 0,
      host: undefined,
      cwd: process.cwd(),
      baseDir,
      staticDir: undefined,
      devUrl: undefined,
      devAllowedOrigins: [],
      noBrowser: false,
      startupPresentation: "browser",
      tailscaleServeEnabled: false,
      tailscaleServePort: 443,
      desktopBootstrapToken: undefined,
      autoBootstrapProjectFromCwd: false,
      logWebSocketEvents: false,
      stateDir,
      dbPath: path.join(stateDir, "state.sqlite"),
      keybindingsConfigPath: path.join(stateDir, "keybindings.json"),
      settingsPath: path.join(stateDir, "settings.json"),
      providerStatusCacheDir,
      worktreesDir,
      worktreeCheckoutCacheDir: path.join(providerStatusCacheDir, "worktree-checkouts"),
      workflowsDir: path.join(baseDir, "workflows"),
      attachmentsDir,
      browserArtifactsDir: path.join(stateDir, "browser-artifacts"),
      environmentThemesDir,
      logsDir,
      serverLogPath: path.join(logsDir, "server.log"),
      serverTracePath: path.join(logsDir, "server.trace.ndjson"),
      providerLogsDir,
      providerEventLogPath: path.join(providerLogsDir, "events.log"),
      terminalLogsDir,
      anonymousIdPath: path.join(stateDir, "anonymous-id"),
      environmentIdPath: path.join(stateDir, "environment-id"),
      serverRuntimeStatePath: path.join(stateDir, "server-runtime.json"),
      secretsDir: path.join(stateDir, "secrets"),
      // SCIENT-FORK: Scient's own state folders.
      ...ScientReplay.scientReplayStatePaths(path, stateDir),
    };
  });
}

export interface OrchestratorV2ProviderReplayScenario<
  Transcript extends ProviderReplayTranscript = ProviderReplayTranscript,
> extends OrchestratorV2Scenario {
  readonly transcript: Transcript;
  readonly runtimePolicyOverride?: RuntimePolicy.RuntimePolicyV2Override;
}

export interface OrchestratorV2ProviderReplayHarness<
  Transcript extends ProviderReplayTranscript = ProviderReplayTranscript,
  Error = never,
> {
  readonly driver: ProviderDriverKind;
  readonly decodeTranscript: (
    transcript: ProviderReplayTranscript,
  ) => Effect.Effect<Transcript, Error>;
  readonly makeProviderAdapterRegistryLayer: (
    transcript: Transcript,
    options?: { readonly replayGate?: ProviderReplayGate },
  ) => Layer.Layer<
    ProviderAdapterRegistry.ProviderAdapterRegistryV2,
    Error,
    McpProviderSessions.McpProviderSessions
  >;
}

/** Settings that enable the instance a replay runs on; drivers such as OpenCode start disabled. */
export const enabledInstanceSettings = (variant: {
  readonly driver: ProviderDriverKind;
  readonly modelSelection: { readonly instanceId: ProviderInstanceId };
}) => ({
  providerInstances: {
    [variant.modelSelection.instanceId]: { driver: variant.driver, enabled: true },
  },
});

export interface ProviderReplayLayerOptions {
  readonly databaseLayer?: Layer.Layer<
    SqlClient.SqlClient,
    | Migrator.MigrationError
    | PlatformError.PlatformError
    | SqlError.SqlError
    | ScientReplay.ScientReplayErrors
  >;
  /** Runs the effect worker's daemon; tests that leave it off claim work with `runOnce`. */
  readonly runEffectWorker?: boolean;
  /** Leave deliveries pending when the test drives or observes the queue itself. */
  readonly runContinuationWorker?: boolean;
  readonly replayGate?: ProviderReplayGate;
  readonly useScenarioWorkspace?: boolean;
  readonly recoverOnStartup?: boolean;
  readonly continueThreadsAfterServerUpdate?: boolean;
  readonly threadGroupsEnabled?: boolean;
  readonly responseStreamingMode?: ResponseStreamingMode;
  /** Server settings over the harness defaults, such as to enable a provider instance. */
  readonly settings?: Parameters<typeof ServerSettings.layerTest>[0];
  /** Lets a test hold a projection read open to order concurrent dispatches. */
  readonly wrapProjectionStore?: (
    store: ProjectionStore.ProjectionStoreV2Shape,
  ) => ProjectionStore.ProjectionStoreV2Shape;
  readonly managedPolicy?: ManagedPolicyDocument;
  readonly worktreeSetup?: {
    readonly pending: ThreadWorktreeRestore["Service"]["pendingSetup"];
    readonly run: ProjectSetupScriptRunner.ProjectSetupScriptRunner["Service"]["runForThread"];
  };
  /** The instances the ingestor reads snapshots from, such as an endpoint behind a hub. */
  readonly providerInstances?: Partial<
    ProviderInstanceRegistry.ProviderInstanceRegistry["Service"]
  >;
  /** Answers title generation; a test that queues one and leaves this out fails loudly. */
  readonly textGeneration?: Partial<TextGeneration.TextGeneration["Service"]>;
  /**
   * Provides `ProviderContinuationRequests` in place of the live queue, such as to record what the
   * orchestrator offers. It is a reference, so the layer's type cannot name it.
   */
  readonly continuationRequests?: Layer.Layer<never>;
}

export function runOrchestratorV2ProviderReplayScenario<
  Transcript extends ProviderReplayTranscript,
  Error,
>(
  scenario: OrchestratorV2ProviderReplayScenario<Transcript>,
  harness: OrchestratorV2ProviderReplayHarness<Transcript, Error>,
  options: ProviderReplayLayerOptions & ScientReplay.ScientReplayOptions = {},
): Effect.Effect<
  OrchestratorV2ScenarioResult,
  | Orchestrator.OrchestratorV2Error
  | OrchestratorV2ScenarioStepError
  | Error
  | Migrator.MigrationError
  | PlatformError.PlatformError
  | SqlError.SqlError
  | ScientReplay.ScientReplayErrors,
  never
> {
  const replayGate = makeProviderReplayGate(
    scenario.steps?.flatMap((step) =>
      step.type === "release_replay_gate" || step.type === "release_replay_gate_after_waiting"
        ? [step.label]
        : [],
    ) ?? [],
  );
  const layer = layerProviderReplay(scenario, harness, {
    ...options,
    replayGate,
  });

  return Effect.gen(function* () {
    const result = yield* runOrchestratorV2Scenario(scenario, { replayGate });
    const recorder = yield* CommandOutputRecorder.CommandOutputRecorder;
    return { ...result, commandOutput: yield* recorder.snapshot };
  }).pipe(Effect.provide(layer));
}

export function layerProviderReplay<Transcript extends ProviderReplayTranscript, Error>(
  scenario: OrchestratorV2ProviderReplayScenario<Transcript>,
  harness: OrchestratorV2ProviderReplayHarness<Transcript, Error>,
  options: ProviderReplayLayerOptions & ScientReplay.ScientReplayOptions = {},
): Layer.Layer<
  | Orchestrator.OrchestratorV2
  | EffectWorker.OrchestrationEffectWorkerV2
  | EventSink.EventSinkV2
  | CommandOutputRecorder.CommandOutputRecorder
  | ProviderSessionManager.ProviderSessionManagerV2
  | ProviderRuntimeRecoveryService.ProviderRuntimeRecoveryService
  | PreviewAgentActivity.PreviewAgentActivity
  | ThreadManagementService.ThreadManagementService
  | ThreadTitleRegenerationService.ThreadTitleRegenerationService
  | WorktreeSetupTracker.WorktreeSetupTracker
  | ScientReplay.ScientReplayServices,
  | Error
  | Migrator.MigrationError
  | PlatformError.PlatformError
  | SqlError.SqlError
  | ScientReplay.ScientReplayErrors
> {
  const layerRegistry = harness.makeProviderAdapterRegistryLayer(
    scenario.transcript,
    options.replayGate === undefined ? {} : { replayGate: options.replayGate },
  );
  return layerWithRegistry(scenario, layerRegistry, options);
}

export function layerWithRegistry<Error>(
  scenario: Pick<OrchestratorV2ProviderReplayScenario, "name" | "runtimePolicyOverride">,
  registryLayer: Layer.Layer<
    ProviderAdapterRegistry.ProviderAdapterRegistryV2,
    Error,
    McpProviderSessions.McpProviderSessions
  >,
  options: ProviderReplayLayerOptions & ScientReplay.ScientReplayOptions = {},
): Layer.Layer<
  | RuntimePolicy.RuntimePolicyV2 // SCIENT-FORK: use the same policy for checkpoint restores.
  | Orchestrator.OrchestratorV2
  | EffectOutbox.EffectOutboxV2
  | EffectWorker.OrchestrationEffectWorkerV2
  | EventSink.EventSinkV2
  | ProviderSessionManager.ProviderSessionManagerV2
  | CommandOutputHub.CommandOutputHub // SCIENT-FORK: expose the recorder’s hub to test consumers.
  | CommandOutputRecorder.CommandOutputRecorder
  | ThreadCommandExecutor.ThreadCommandExecutor
  | ProviderRuntimeRecoveryService.ProviderRuntimeRecoveryService
  | PreviewAgentActivity.PreviewAgentActivity
  | ThreadManagementService.ThreadManagementService
  | ThreadTitleRegenerationService.ThreadTitleRegenerationService
  | WorktreeSetupTracker.WorktreeSetupTracker
  | ScientReplay.ScientReplayServices,
  | Error
  | Migrator.MigrationError
  | PlatformError.PlatformError
  | SqlError.SqlError
  | ScientReplay.ScientReplayErrors
> {
  const layerServerConfig = Layer.effect(
    ServerConfig.ServerConfig,
    makeReplayServerConfig(scenario.name).pipe(Effect.orDie),
  ).pipe(
    Layer.provide(NodeServices.layer),
    // SCIENT-FORK: a test may keep one disposable profile across restarts.
    ScientReplay.replaceWith(options.layerServerConfig),
  );
  // A thread without a worktree would otherwise fall back to process.cwd(), so checkpoints
  // would run git against the checkout running the tests and race its other users.
  const layerScenarioWorkspacePolicy = Layer.effect(
    RuntimePolicy.RuntimePolicyV2,
    Effect.gen(function* () {
      const workspace = yield* checkpointWorkspace(
        scenario.name.replace(/[^a-z0-9_-]+/gi, "-"),
      ).pipe(Effect.orDie);
      return {
        resolve: (input) =>
          Effect.succeed({
            runtimeMode: input.thread.runtimeMode,
            interactionMode: input.thread.interactionMode,
            cwd: input.thread.worktreePath ?? workspace,
          }),
      };
    }),
  ).pipe(
    // SCIENT-FORK: a local thread checkpoints its project as production resolves it.
    ScientReplay.replaceWith(
      options.useScenarioWorkspace === true
        ? undefined
        : Layer.suspend(() =>
            ScientReplayWorkspacePolicy.layer.pipe(
              Layer.provide(Layer.merge(layerStores, layerServerConfig)),
            ),
          ),
    ),
  );
  const layerRuntimeBase =
    scenario.runtimePolicyOverride === undefined
      ? layerScenarioWorkspacePolicy
      : RuntimePolicy.layerWithOverride(scenario.runtimePolicyOverride).pipe(
          Layer.provide(layerScenarioWorkspacePolicy),
        );
  const layerDatabase = options.databaseLayer ?? SqlitePersistence.layerMemory;
  // Share one continuation queue across adapters, orchestrator, and worker through layer memoization.
  const layerContinuationRequests =
    options.continuationRequests ?? ProviderContinuationRequests.layer;
  // SCIENT-FORK: one MCP session store, which a test may supply.
  const layerMcpProviderSessions = options.mcpProviderSessionsLayer ?? McpProviderSessions.layer;
  const layerProvidedRegistry = registryLayer.pipe(
    Layer.provide(Layer.merge(layerContinuationRequests, layerMcpProviderSessions)),
  );
  // SCIENT-FORK:START — the real launch gate, shared by turn start, run execution and recovery as in
  // the runtime graph, over the instances the test supplies.
  const layerDelegateLaunches = DelegateLaunches.layer.pipe(
    Layer.provide(
      options.providerInstances === undefined
        ? ProviderInstanceRegistry.layerEmpty
        : Layer.effect(
            ProviderInstanceRegistry.ProviderInstanceRegistry,
            Effect.map(ProviderInstanceRegistry.ProviderInstanceRegistry, (empty) =>
              ProviderInstanceRegistry.ProviderInstanceRegistry.of({
                ...empty,
                ...options.providerInstances,
              }),
            ),
          ).pipe(Layer.provide(ProviderInstanceRegistry.layerEmpty)),
    ),
  );
  // SCIENT-FORK:END
  const layerServerSettings = Layer.unwrap(
    Effect.gen(function* () {
      const policy = yield* ManagedPolicy.fromDocument("/test/policy.json", options.managedPolicy);
      // The real thread service checks the instance on every redispatch, including a late steer.
      const registry = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
      const instances = yield* Effect.forEach(yield* registry.list(), (id) =>
        registry.get(id).pipe(Effect.map(({ driver }) => [id, { driver, enabled: true }] as const)),
      );
      return ServerSettings.layerTest(
        {
          // SCIENT-FORK: a test may choose the streaming mode.
          promptSuggestionsEnabled: false,
          responseStreamingMode: options.responseStreamingMode ?? "turn",
          ...(options.continueThreadsAfterServerUpdate === undefined
            ? {}
            : { continueThreadsAfterServerUpdate: options.continueThreadsAfterServerUpdate }),
          ...(options.threadGroupsEnabled === undefined
            ? {}
            : { threadGroupsEnabled: options.threadGroupsEnabled }),
          providerInstances: Object.fromEntries(instances),
          ...options.settings,
        },
        policy.summary,
      );
    }),
  ).pipe(
    Layer.provide(layerProvidedRegistry),
    Layer.orDie,
    // SCIENT-FORK: a test may supply its own settings.
    ScientReplay.replaceWith(options.layerServerSettings),
  );
  const layerEffectOutboxProvided = EffectOutbox.layer.pipe(Layer.provide(layerDatabase));
  const wrapProjectionStore = options.wrapProjectionStore;
  const layerProjectionStore =
    wrapProjectionStore === undefined
      ? ProjectionStore.layer
      : Layer.effect(
          ProjectionStore.ProjectionStoreV2,
          Effect.gen(function* () {
            return wrapProjectionStore(yield* ProjectionStore.ProjectionStoreV2);
          }),
        ).pipe(Layer.provide(ProjectionStore.layer));
  const layerStores = Layer.mergeAll(
    EventStore.layer,
    layerProjectionStore,
    ProjectStore.layer,
    CommandReceiptStore.layer,
    layerEffectOutboxProvided,
    TurnItemPositionStore.layer,
  ).pipe(Layer.provide(Layer.merge(layerDatabase, NodeCrypto.layer)));
  // One viewer registry for the writer and the run, as in the server.
  const layerThreadViewers = ThreadViewers.layer;
  const layerEventSinkProvided = EventSink.layerFromStores.pipe(
    Layer.provide(Layer.mergeAll(layerStores, layerDatabase, layerThreadViewers)),
    // SCIENT-FORK: observe or gate the real canonical writer.
    ScientReplay.decorateEventSink(options.decorateEventSink),
  );
  const layerRuntime = RuntimePolicy.layerEnforcingCeiling.pipe(
    // SCIENT-FORK: a test policy replaces the replay workspace and any scenario override.
    Layer.provide(Layer.merge(options.runtimePolicyLayer ?? layerRuntimeBase, layerServerSettings)),
  );
  const layerCommandReceiptStoreProvided = CommandReceiptStore.layer.pipe(
    Layer.provide(layerDatabase),
  );
  const layerProviderEventIngestorProvided = ProviderEventIngestor.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)(
          options.providerInstances ?? { getInstance: () => Effect.undefined },
        ),
        layerStores,
        layerEventSinkProvided,
        IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
        ThreadCommandExecutor.layer,
        GitVcsDriver.layer.pipe(
          Layer.provide(layerServerConfig),
          Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );
  const layerVcsDriverRegistry = VcsDriverRegistry.layer.pipe(
    // SCIENT-FORK: a test may inject an external Git process failure.
    Layer.provide(options.vcsProcessLayer ?? VcsProcess.layer),
    Layer.provide(layerServerConfig),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  const layerCheckpointStore = CheckpointStore.layer.pipe(
    Layer.provide(layerVcsDriverRegistry),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  const layerCheckpointServiceProvided = CheckpointService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerCheckpointStore,
        IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
        WorkspaceFolders.layer.pipe(
          Layer.provide(layerStores),
          Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
          Layer.provide(TaskFolderStore.layer.pipe(Layer.provide(layerDatabase))),
        ),
      ),
    ),
  );
  const layerContextHandoffServiceProvided = ContextHandoffService.layer.pipe(
    Layer.provide(layerServerConfig),
    Layer.provide(IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom))),
  );
  const layerPersistence = Layer.mergeAll(
    layerStores,
    layerEventSinkProvided,
    layerCommandReceiptStoreProvided,
    IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
    layerProviderEventIngestorProvided,
  );
  const layerCommandOutputHubProvided = CommandOutputRecorder.layer.pipe(
    Layer.provide(Layer.merge(layerEventSinkProvided, layerStores)),
  );
  const layerProviderSessionManagerProvided = ProviderSessionManager.layerWithOptions({
    // SCIENT-FORK:START — production credential issuance and idle timeouts, when asked.
    configureMcp: options.configureMcp ?? false,
    ...(options.providerSessionIdleTimeoutMs === undefined
      ? {}
      : { idleTimeoutMs: options.providerSessionIdleTimeoutMs }),
    // SCIENT-FORK:END
  }).pipe(
    Layer.provide(
      Layer.mergeAll(
        AgentPullRequestEnds.layer,
        layerCommandOutputHubProvided,
        layerProvidedRegistry,
        layerEventSinkProvided,
        IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
        // SCIENT-FORK:START — the shared store, and a test's session registry.
        layerThreadViewers,
        layerMcpProviderSessions,
        options.mcpSessionRegistryLayer ?? McpSessionRegistryTestkit.layer,
        // SCIENT-FORK:END
        layerProviderEventIngestorProvided,
        layerStores,
        ProviderInstallationGate.layer,
        ThreadCommandExecutor.layer,
      ),
    ),
  );
  const layerProviderSwitchServiceProvided = ProviderSwitchService.layer.pipe(
    // SCIENT-FORK: Scient's switch service reads the runtime policy.
    Layer.provide(Layer.merge(layerProvidedRegistry, layerRuntime)),
  );
  const layerRunExecutionServiceProvided = RunExecutionService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerDelegateLaunches,
        McpAppModelContext.layerEmpty,
        PreviewAgentActivity.layer,
        layerCheckpointServiceProvided,
        layerEventSinkProvided,
        IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
        layerProviderEventIngestorProvided,
        layerServerSettings,
        layerStores,
        ThreadCommandExecutor.layer,
        layerThreadViewers,
      ),
    ),
  );
  const layerProviderTurnStartServiceProvided = ProviderTurnStartService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerDelegateLaunches,
        layerContextHandoffServiceProvided,
        layerEventSinkProvided,
        IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
        layerStores,
        layerProviderSessionManagerProvided,
        Layer.mock(ProviderAuthService.ProviderAuthService)({
          tryHandlePromptCommand: () => Effect.succeed(false),
        }),
        layerRunExecutionServiceProvided,
        layerRuntime,
        layerServerConfig,
        layerServerSettings,
        Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({
          runForThread:
            options.worktreeSetup?.run ?? (() => Effect.succeed({ status: "no-script" })),
        }),
        Layer.mock(ThreadWorktreeRestore)({
          markSetupPending: () => Effect.void,
          pendingSetup: options.worktreeSetup?.pending ?? (() => Effect.undefined),
          setupDone: () => Effect.void,
          runSetupOnce: (_worktreePath, setup) => setup,
        }),
        layerDatabase, // SCIENT-FORK: turn start reads persisted model windows from this database.
      ),
    ),
  );
  const layerProviderTurnControlServiceProvided = ProviderTurnControlService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerEventSinkProvided,
        McpAppModelContext.layerEmpty,
        layerStores,
        layerProviderSessionManagerProvided,
      ),
    ),
  );
  const layerRuntimeRequestServiceProvided = RuntimeRequestService.layer.pipe(
    Layer.provide(Layer.merge(layerStores, layerProviderSessionManagerProvided)),
  );
  const layerCheckpointRollbackServiceProvided = CheckpointRollbackService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerCheckpointServiceProvided,
        layerEventSinkProvided,
        IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
        layerStores,
        layerProviderSessionManagerProvided,
        ThreadCommandExecutor.layer,
        layerRuntime,
        layerServerConfig,
        layerServerSettings,
      ),
    ),
  );
  const layerCheckpointCaptureServiceProvided = CheckpointCaptureService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerCheckpointServiceProvided,
        layerEventSinkProvided,
        IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
        layerStores,
        ThreadCommandExecutor.layer,
      ),
    ),
  );
  const layerRunFinalizationServiceProvided = RunFinalizationService.layer.pipe(
    Layer.provide(Layer.merge(layerCheckpointCaptureServiceProvided, layerStores)),
  );
  const layerOrchestratorProvided = Orchestrator.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerCheckpointServiceProvided,
        CommandPolicy.layer,
        layerContextHandoffServiceProvided,
        layerPersistence,
        layerProvidedRegistry,
        layerContinuationRequests,
        layerRuntime,
        layerProviderSessionManagerProvided,
        layerProviderSwitchServiceProvided,
        layerRunExecutionServiceProvided,
        layerServerSettings,
        TaskFolderStore.layer.pipe(Layer.provide(layerDatabase)),
        ThreadForkService.layer,
      ),
    ),
  );
  const layerThreads = ThreadManagementService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerOrchestratorProvided,
        layerProviderSessionManagerProvided,
        layerServerSettings,
        layerCommandReceiptStoreProvided,
      ),
    ),
  );
  const layerThreadManagementProvided =
    options.threads === undefined
      ? layerThreads
      : Layer.effect(
          ThreadManagementService.ThreadManagementService,
          Effect.map(ThreadManagementService.ThreadManagementService, (threads) => ({
            ...threads,
            ...options.threads,
          })),
        ).pipe(Layer.provide(layerThreads));
  const layerThreadTitleRegenerationTest = ThreadTitleRegenerationService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerThreadManagementProvided,
        layerStores,
        layerServerSettings,
        Layer.mock(TextGeneration.TextGeneration)(options.textGeneration ?? {}),
      ),
    ),
  );
  const layerContinuationWorkerProvided = ProviderContinuationService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerContinuationRequests,
        layerEffectOutboxProvided,
        layerThreadManagementProvided,
        IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
      ),
    ),
  );
  const layerEffectExecutorProvided = EffectWorker.layerExecutor.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerRunFinalizationServiceProvided,
        layerCheckpointRollbackServiceProvided,
        layerProviderSessionManagerProvided,
        layerProviderTurnControlServiceProvided,
        layerProviderTurnStartServiceProvided,
        layerRuntimeRequestServiceProvided,
        layerThreadTitleRegenerationTest,
        layerServerSettings,
        layerThreadManagementProvided,
        layerStores,
        ProjectionMaintenance.layer.pipe(Layer.provide(layerDatabase)),
      ),
    ),
  );
  const layerEffectWorkerProvided = EffectWorker.layer.pipe(
    Layer.provide(Layer.merge(layerStores, layerEffectExecutorProvided)),
  );
  const layerReplayRuntime = Layer.mergeAll(
    layerRuntime, // SCIENT-FORK: the policy used by the replay session.
    ProviderRuntimeRecoveryService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          layerDatabase,
          layerDelegateLaunches,
          layerStores,
          layerEventSinkProvided,
          IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
          layerServerSettings,
        ),
      ),
    ),
    layerThreadTitleRegenerationTest,
    layerThreadManagementProvided,
    PreviewAgentActivity.layer,
    WorktreeSetupTracker.layer,
    layerEffectOutboxProvided,
    layerOrchestratorProvided,
    layerProviderSessionManagerProvided,
    layerEffectWorkerProvided,
    layerEventSinkProvided,
    layerContinuationRequests,
    options.runContinuationWorker === false ? Layer.empty : layerContinuationWorkerProvided,
    layerCommandOutputHubProvided,
    ThreadCommandExecutor.layer,
  ).pipe(
    // SCIENT-FORK:START — Scient's orchestration services, from this harness's own layers.
    ScientReplay.withScientServices(
      {
        leaves: Layer.mergeAll(
          layerStores,
          layerServerConfig,
          layerServerSettings,
          layerEventSinkProvided,
        ),
        database: layerDatabase,
        shared: layerMcpProviderSessions,
        upper: Layer.mergeAll(
          layerProviderSessionManagerProvided,
          layerProviderTurnStartServiceProvided,
          layerCheckpointServiceProvided,
          layerCheckpointStore,
          layerCommandReceiptStoreProvided,
          ThreadCommandExecutor.layer,
        ),
      },
      options,
    ),
    // SCIENT-FORK:END
    Layer.provide(ProviderTurnStartServiceTestkit.layer),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

  if (options.runEffectWorker === false) {
    return layerReplayRuntime;
  }
  // Build recovery before runtime so it commits before the effect worker claims work.
  const layerStartupRecovery: Layer.Layer<
    never,
    | Migrator.MigrationError
    | PlatformError.PlatformError
    | SqlError.SqlError
    | ScientReplay.ScientReplayErrors
  > =
    options.recoverOnStartup === true
      ? Layer.effectDiscard(
          ProviderRuntimeRecoveryService.ProviderRuntimeRecoveryService.use(
            (recovery) => recovery.recover,
          ).pipe(Effect.orDie),
        ).pipe(
          Layer.provide(ProviderRuntimeRecoveryService.layer),
          Layer.provide(
            Layer.mergeAll(
              layerDatabase,
              layerDelegateLaunches,
              layerStores,
              layerEventSinkProvided,
              IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
              layerServerSettings,
            ),
          ),
        )
      : Layer.empty;
  return Layer.effect(
    Orchestrator.OrchestratorV2,
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* orchestrator.recoverDelegatedTasks;
      yield* EffectWorker.runDaemon.pipe(Effect.forkScoped);
      return orchestrator;
    }),
  ).pipe(Layer.provideMerge(layerReplayRuntime), Layer.provide(layerStartupRecovery));
}
