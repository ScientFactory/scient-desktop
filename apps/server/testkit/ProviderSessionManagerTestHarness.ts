import type * as PortScanner from "../src/preview/PortScanner.ts";
import * as ThreadViewers from "../src/orchestration-v2/ThreadViewers.ts";
import * as ThreadCommandExecutor from "../src/orchestration-v2/ThreadCommandExecutor.ts";
import * as NetAddress from "effect/net/NetAddress";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  ProviderSessionId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ProviderCapabilities,
  OrchestrationV2ProviderSession,
  OrchestrationV2ProviderThread,
} from "@t3tools/contracts/orchestrationV2";
import type { Project } from "@t3tools/contracts/project";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as HttpServer from "effect/http/HttpServer";
import * as ProviderRegistry from "../src/provider/ProviderRegistry.ts";
import { makeProviderRegistryMock } from "../src/provider/testUtils/providerRegistryMock.ts";
import type {
  ConnectorRuntime,
  ExtensionDeliveryReceipts,
} from "../src/scient/extensions/ExtensionsServices.ts";
import * as ServerEnvironment from "../src/environment/ServerEnvironment.ts";
import * as ProjectService from "../src/project/ProjectService.ts";
import type * as McpProviderSession from "@t3tools/provider-core/server/mcpSession";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as McpSessionRegistry from "../src/mcp/McpSessionRegistry.ts";
import * as LegacyV1ThreadImporter from "../src/orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import { freshMigratedDatabaseLayer } from "../src/testUtils/migratedSqliteTemplate.ts";
import * as ServerSettings from "../src/serverSettings.ts";
import { CodexProviderCapabilities } from "../src/orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as EventSink from "../src/orchestration-v2/EventSink.ts";
import * as EventStore from "../src/orchestration-v2/EventStore.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProjectionStore from "../src/orchestration-v2/ProjectionStore.ts";
import {
  ProviderAdapterEventStreamError,
  type ProviderAdapterEvent,
  ProviderAdapterProtocolError,
  type ProviderAdapterRuntimePolicy,
  type ProviderAdapterSessionRuntime,
  type ProviderAdapter,
} from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderAdapterRegistry from "../src/orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderEventIngestor from "../src/orchestration-v2/ProviderEventIngestor.ts";
import * as ProviderInstanceRegistry from "../src/provider/ProviderInstanceRegistry.ts";
import * as ProviderInstallationGate from "../src/provider/ProviderInstallationGate.ts";
import * as ProviderSessionManager from "../src/orchestration-v2/ProviderSessionManager.ts";
import { layerProviderRuntimeTestServices } from "./ProviderRuntimeTestServices.ts";
import type { WorkspaceBindingResolver } from "../src/scient/projectScope/WorkspaceBindingResolver.ts";

const TestDatabaseLayer = freshMigratedDatabaseLayer("scient-provider-session-db-");

const TestStoresLayer = Layer.merge(EventStore.layer, ProjectionStore.layer).pipe(
  Layer.provide(TestDatabaseLayer),
);

const TestEventSinkLayer = EventSink.layer.pipe(
  Layer.provide(Layer.mergeAll(TestStoresLayer, TestDatabaseLayer)),
);

interface ReleaseWriteFailureControl {
  readonly failing: Ref.Ref<boolean>;
  readonly attempted: Deferred.Deferred<void>;
  readonly persisted: Deferred.Deferred<void>;
}

function failingReleaseEventSinkLayer(control: ReleaseWriteFailureControl) {
  return Layer.effect(
    EventSink.EventSinkV2,
    Effect.gen(function* () {
      const delegate = yield* EventSink.EventSinkV2;
      return EventSink.EventSinkV2.of({
        ...delegate,
        write: Effect.fn("EventSinkV2.write")(function (input) {
          const isRelease = input.events.some(
            (event) =>
              event.type === "provider-session.updated" &&
              (event.payload.status === "stopped" || event.payload.status === "error"),
          );
          if (!isRelease) return delegate.write(input);
          return Effect.gen(function* () {
            if (yield* Ref.get(control.failing)) {
              yield* Deferred.succeed(control.attempted, undefined);
              return yield* new EventSink.EventSinkWriteError({ eventCount: input.events.length });
            }
            const result = yield* delegate.write(input);
            yield* Deferred.succeed(control.persisted, undefined);
            return result;
          });
        }),
      });
    }),
  ).pipe(Layer.provide(TestEventSinkLayer));
}

const CodexCapabilities: OrchestrationV2ProviderCapabilities = CodexProviderCapabilities;

const ExclusiveCapabilities: OrchestrationV2ProviderCapabilities = {
  ...CodexCapabilities,
  sessions: {
    ...CodexCapabilities.sessions,
    supportsMultipleProviderThreadsPerSession: false,
  },
};

interface TestProviderRuntimeState {
  readonly openCount: number;
  readonly closeCount: number;
  readonly interruptCount: number;
  readonly resumeCount: number;
  readonly resumedWorkspaces: ReadonlyArray<{
    readonly threadId: ThreadId | null;
    readonly cwd: string | null;
  }>;

  readonly unloadedNativeThreadIds: ReadonlyArray<string>;
  readonly eventQueues: ReadonlyMap<string, Queue.Queue<ProviderAdapterEvent, Cause.Done>>;
}

const emptyState: TestProviderRuntimeState = {
  openCount: 0,
  closeCount: 0,
  interruptCount: 0,
  resumeCount: 0,
  resumedWorkspaces: [],
  unloadedNativeThreadIds: [],
  eventQueues: new Map(),
};

const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;

const CODEX_DRIVER = ProviderDriverKind.make("codex");

const runtimePolicy = {
  runtimeMode: "full-access",
  interactionMode: "default",
  cwd: process.cwd(),
} satisfies ProviderAdapterRuntimePolicy;

function makeProviderSession(input: {
  readonly providerSessionId: ProviderSessionId;
  readonly now: DateTime.Utc;
  readonly capabilities?: OrchestrationV2ProviderCapabilities;
}): OrchestrationV2ProviderSession {
  return {
    id: input.providerSessionId,
    driver: CODEX_DRIVER,
    providerInstanceId: modelSelection.instanceId,
    status: "ready",
    cwd: process.cwd(),
    model: "gpt-5.4",
    capabilities: input.capabilities ?? CodexCapabilities,
    createdAt: input.now,
    updatedAt: input.now,
    lastError: null,
  };
}

const makeThreadCreatedEvent = Effect.fn("makeThreadCreatedEvent")(function* (input: {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly threadId: ThreadId;
  readonly now: DateTime.Utc;
  readonly projectId?: ProjectId;
}) {
  const projectId =
    input.projectId ??
    (yield* input.idAllocator.allocate.project({
      fixtureName: "provider-session-manager",
    }));
  const providerThreadId = input.idAllocator.derive.providerThread({
    driver: CODEX_DRIVER,
    nativeThreadId: "native-thread",
  });
  const thread: OrchestrationV2AppThread = {
    createdBy: "user",
    creationSource: "web",
    id: input.threadId,
    projectId,
    title: "Provider session manager",
    providerInstanceId: modelSelection.instanceId,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: providerThreadId,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: input.threadId,
    },
    forkedFrom: null,
    createdAt: input.now,
    updatedAt: input.now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
  return {
    id: yield* input.idAllocator.allocate.event({ threadId: input.threadId }),
    type: "thread.created" as const,
    threadId: input.threadId,
    occurredAt: input.now,
    payload: thread,
  };
});

function makeProviderThread(input: {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly threadId: ThreadId;
  readonly providerSessionId: ProviderSessionId;
  readonly now: DateTime.Utc;
  readonly nativeThreadId?: string;
}): OrchestrationV2ProviderThread {
  return {
    id: input.idAllocator.derive.providerThread({
      driver: CODEX_DRIVER,
      nativeThreadId: input.nativeThreadId ?? "native-thread",
    }),
    driver: CODEX_DRIVER,
    providerInstanceId: modelSelection.instanceId,
    providerSessionId: input.providerSessionId,
    appThreadId: input.threadId,
    ownerNodeId: null,
    nativeThreadRef: {
      driver: CODEX_DRIVER,
      nativeId: input.nativeThreadId ?? "native-thread",
      strength: "strong",
    },
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: null,
    lastRunOrdinal: null,
    handoffIds: [],
    forkedFrom: null,
    createdAt: input.now,
    updatedAt: input.now,
  };
}

function unimplemented(detail: string) {
  return Effect.fail(
    new ProviderAdapterProtocolError({
      driver: CODEX_DRIVER,
      detail,
    }),
  );
}

const makeProviderAdapter = Effect.fn("makeProviderAdapter")(function* (
  state: Ref.Ref<TestProviderRuntimeState>,
  options: {
    readonly instanceId?: ProviderInstanceId;
    readonly driver?: ProviderDriverKind;
    readonly failEventStream?: boolean;
    readonly liveStatus?: (openOrdinal: number) => OrchestrationV2ProviderSession["status"];
    readonly mcpSessionInjection?: boolean | "undeclared";
    readonly capabilities?: OrchestrationV2ProviderCapabilities;
    readonly getCapabilities?: ProviderAdapter["Service"]["getCapabilities"];
    readonly mcpConfigs?: Ref.Ref<
      ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
    >;
    readonly spawnBeforeOpen?: boolean;
    readonly beforeOpen?: (input: {
      readonly providerSessionId: ProviderSessionId;
      readonly initialProviderItemIdentityVersion?: 2;
      readonly threadId: ThreadId;
      readonly configureMcp?: boolean;
    }) => Effect.Effect<void, never, McpProviderSessions.McpProviderSessions>;
    readonly hasPendingBackgroundWork?: Effect.Effect<boolean>;
    readonly replacementRequested?: Deferred.Deferred<void>;
    readonly checkReplacement?: Effect.Effect<void>;
    readonly pluginHooksChanged?: Effect.Effect<boolean>;
    readonly hasPendingBackgroundWorkForThread?: Effect.Effect<boolean>;
    readonly closeSession?: (id: ProviderSessionId) => Effect.Effect<void>;
    readonly interruptSession?: (
      id: ProviderSessionId,
      events: Queue.Queue<ProviderAdapterEvent, Cause.Done>,
    ) => Effect.Effect<void>;
    readonly hangSessionScopeClose?: boolean;
    readonly beforeUnload?: Effect.Effect<void>;
    readonly startTurn?: ProviderAdapterSessionRuntime["startTurn"];
    readonly steerTurn?: ProviderAdapterSessionRuntime["steerTurn"];
    readonly invalidateInitiatedWork?: ProviderAdapterSessionRuntime["invalidateInitiatedWork"];
  } = {},
): Effect.fn.Return<ProviderAdapter["Service"], never, McpProviderSessions.McpProviderSessions> {
  const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
  const driver = options.driver ?? CODEX_DRIVER;
  const instanceId = options.instanceId ?? modelSelection.instanceId;
  return {
    instanceId,
    driver,
    ...(options.mcpSessionInjection === "undeclared"
      ? {}
      : { mcpSessionInjection: options.mcpSessionInjection ?? true }),
    getCapabilities:
      options.getCapabilities ?? (() => Effect.succeed(options.capabilities ?? CodexCapabilities)),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: Effect.fn("ProviderSessionManagerTestHarness.openSession")(function* (input) {
      if (options.spawnBeforeOpen !== true && options.beforeOpen !== undefined) {
        yield* options
          .beforeOpen(input)
          .pipe(Effect.provideService(McpProviderSessions.McpProviderSessions, mcpSessions));
      }
      if (options.mcpConfigs !== undefined) {
        const config =
          input.configureMcp === false ? undefined : yield* mcpSessions.read(input.threadId);
        yield* Ref.update(options.mcpConfigs, (configs) => [...configs, config]);
      }
      const now = yield* DateTime.now;
      const openOrdinal = (yield* Ref.get(state)).openCount + 1;
      const events = yield* Queue.unbounded<ProviderAdapterEvent, Cause.Done>();
      const session = makeProviderSession({
        providerSessionId: input.providerSessionId,
        now,
        ...(options.capabilities === undefined ? {} : { capabilities: options.capabilities }),
      });
      yield* Ref.update(state, (current) => {
        const eventQueues = new Map(current.eventQueues);
        eventQueues.set(String(input.providerSessionId), events);
        return {
          ...current,
          openCount: current.openCount + 1,
          eventQueues,
        };
      });
      yield* Effect.addFinalizer(() =>
        Ref.update(state, (current) => ({
          ...current,
          closeCount: current.closeCount + 1,
        })),
      );
      const closeSession = options.closeSession?.(input.providerSessionId);
      if (closeSession) yield* Effect.addFinalizer(() => closeSession);
      if (options.hangSessionScopeClose === true) {
        // Registered last so it runs first on scope close, wedging the
        // close before the closeCount finalizer, like a provider process
        // that never yields its message stream.
        yield* Effect.addFinalizer(() => Effect.never);
      }

      if (options.spawnBeforeOpen === true && options.beforeOpen !== undefined) {
        yield* options
          .beforeOpen(input)
          .pipe(Effect.provideService(McpProviderSessions.McpProviderSessions, mcpSessions));
      }

      return {
        instanceId,
        driver,
        providerSessionId: input.providerSessionId,
        get providerSession() {
          return {
            ...session,
            providerInstanceId: instanceId,
            driver,
            cwd: input.runtimePolicy.cwd ?? session.cwd,
            status: options.liveStatus?.(openOrdinal) ?? session.status,
          };
        },
        events: options.failEventStream
          ? Stream.fail(
              new ProviderAdapterEventStreamError({
                driver,
                providerSessionId: input.providerSessionId,
                cause: "process exited",
              }),
            )
          : Stream.fromQueue(events),
        ...(options.hasPendingBackgroundWork === undefined
          ? {}
          : { hasPendingBackgroundWork: options.hasPendingBackgroundWork }),
        ...(options.replacementRequested === undefined
          ? {}
          : { replacementRequested: options.replacementRequested }),
        ...(options.pluginHooksChanged === undefined
          ? {}
          : { pluginHooksChanged: options.pluginHooksChanged }),
        ...(options.checkReplacement === undefined
          ? {}
          : { checkReplacement: options.checkReplacement }),
        ...(options.hasPendingBackgroundWorkForThread === undefined
          ? {}
          : {
              hasPendingBackgroundWorkForThread: () => options.hasPendingBackgroundWorkForThread!,
            }),
        ...(options.invalidateInitiatedWork === undefined
          ? {}
          : { invalidateInitiatedWork: options.invalidateInitiatedWork }),
        ensureThread: () => unimplemented("ensureThread unused in test"),
        resumeThread: (threadInput) =>
          Ref.update(state, (current) => ({
            ...current,
            resumeCount: current.resumeCount + 1,
            resumedWorkspaces: [
              ...current.resumedWorkspaces,
              {
                threadId: threadInput.threadId ?? threadInput.providerThread.appThreadId,
                cwd: threadInput.runtimePolicy?.cwd ?? null,
              },
            ],
          })).pipe(Effect.as(threadInput.providerThread)),
        startTurn: options.startTurn ?? (() => Effect.void),
        steerTurn: options.steerTurn ?? (() => Effect.void),
        interruptTurn: () =>
          Ref.update(state, (current) => ({
            ...current,
            interruptCount: current.interruptCount + 1,
          })).pipe(
            Effect.andThen(
              options.interruptSession?.(input.providerSessionId, events) ?? Effect.void,
            ),
          ),
        unloadThread: ({ providerThread }) =>
          (options.beforeUnload ?? Effect.void).pipe(
            Effect.andThen(
              Ref.update(state, (current) => ({
                ...current,
                unloadedNativeThreadIds: [
                  ...current.unloadedNativeThreadIds,
                  providerThread.nativeThreadRef?.nativeId ?? "",
                ],
              })),
            ),
          ),
        respondToRuntimeRequest: () => Effect.void,
        readThreadSnapshot: () => unimplemented("readThreadSnapshot unused in test"),
        rollbackThread: () => unimplemented("rollbackThread unused in test"),
        forkThread: () => unimplemented("forkThread unused in test"),
      } satisfies ProviderAdapterSessionRuntime;
    }),
  };
});

function makeTestLayer(input: {
  readonly state: Ref.Ref<TestProviderRuntimeState>;
  readonly adapterRegistryLayer?: Layer.Layer<
    ProviderAdapterRegistry.ProviderAdapterRegistryV2,
    never,
    McpProviderSessions.McpProviderSessions
  >;
  readonly mcpProviderSessionsLayer?: Layer.Layer<McpProviderSessions.McpProviderSessions>;
  readonly idleTimeoutMs: number;
  readonly driver?: ProviderDriverKind;
  readonly maxIdlePinMs?: number;
  readonly failEventStream?: boolean;
  readonly liveStatus?: (openOrdinal: number) => OrchestrationV2ProviderSession["status"];
  readonly mcpSessionInjection?: boolean | "undeclared";
  readonly mcpInjectionEnabled?: Ref.Ref<boolean>;
  readonly configureMcp?: boolean;
  readonly capabilities?: OrchestrationV2ProviderCapabilities;
  readonly getCapabilities?: ProviderAdapter["Service"]["getCapabilities"];
  readonly mcpConfigs?: Ref.Ref<
    ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
  >;
  readonly spawnBeforeOpen?: boolean;
  readonly beforeOpen?: (input: {
    readonly providerSessionId: ProviderSessionId;
    readonly initialProviderItemIdentityVersion?: 2;
    readonly threadId: ThreadId;
    readonly configureMcp?: boolean;
  }) => Effect.Effect<void, never, McpProviderSessions.McpProviderSessions>;
  readonly releaseWriteFailure?: ReleaseWriteFailureControl;
  readonly onAuthenticationFailure?: ProviderRegistry.ProviderRegistry["Service"]["setProviderAuthenticationFailure"];
  readonly hasPendingBackgroundWork?: Effect.Effect<boolean>;
  readonly replacementRequested?: Deferred.Deferred<void>;
  readonly checkReplacement?: Effect.Effect<void>;
  readonly pluginHooksChanged?: Effect.Effect<boolean>;
  readonly hasPendingBackgroundWorkForThread?: Effect.Effect<boolean>;
  readonly closeSession?: (id: ProviderSessionId) => Effect.Effect<void>;
  readonly interruptSession?: (
    id: ProviderSessionId,
    events: Queue.Queue<ProviderAdapterEvent, Cause.Done>,
  ) => Effect.Effect<void>;
  readonly hangSessionScopeClose?: boolean;
  readonly beforeUnload?: Effect.Effect<void>;
  readonly startTurn?: ProviderAdapterSessionRuntime["startTurn"];
  readonly steerTurn?: ProviderAdapterSessionRuntime["steerTurn"];
  readonly invalidateInitiatedWork?: ProviderAdapterSessionRuntime["invalidateInitiatedWork"];
  readonly serverSettingsLayer?: Layer.Layer<
    ServerSettings.ServerSettingsService,
    Layer.Error<ReturnType<typeof ServerSettings.layerTest>>
  >;
  readonly projectServiceLayer?: Layer.Layer<ProjectService.ProjectService>;
  readonly portDiscoveryLayer?: Layer.Layer<PortScanner.PortDiscovery>;
  /** Optional Scient Extensions services the manager reads with `serviceOption`. */
  readonly extensionsLayer?: Layer.Layer<ConnectorRuntime | ExtensionDeliveryReceipts>;
  /** The workspace check awareness follows; without one every grant is described. */
  readonly workspaceResolverLayer?: Layer.Layer<WorkspaceBindingResolver>;
  /** Provider snapshots returned by the registry (native MCP servers, etc.). */
  readonly providers?: ReadonlyArray<ServerProvider>;
}) {
  const configuredEventSinkLayer =
    input.releaseWriteFailure === undefined
      ? TestEventSinkLayer
      : failingReleaseEventSinkLayer(input.releaseWriteFailure);
  const configuredAdapter = makeProviderAdapter(input.state, {
    failEventStream: input.failEventStream ?? false,
    ...(input.liveStatus === undefined ? {} : { liveStatus: input.liveStatus }),
    ...(input.driver === undefined ? {} : { driver: input.driver }),
    ...(input.mcpSessionInjection === undefined
      ? {}
      : { mcpSessionInjection: input.mcpSessionInjection }),
    ...(input.capabilities === undefined ? {} : { capabilities: input.capabilities }),
    ...(input.getCapabilities === undefined ? {} : { getCapabilities: input.getCapabilities }),
    ...(input.mcpConfigs === undefined ? {} : { mcpConfigs: input.mcpConfigs }),
    ...(input.beforeOpen === undefined ? {} : { beforeOpen: input.beforeOpen }),
    ...(input.spawnBeforeOpen === undefined ? {} : { spawnBeforeOpen: input.spawnBeforeOpen }),
    ...(input.hasPendingBackgroundWork === undefined
      ? {}
      : { hasPendingBackgroundWork: input.hasPendingBackgroundWork }),
    ...(input.replacementRequested === undefined
      ? {}
      : { replacementRequested: input.replacementRequested }),
    ...(input.pluginHooksChanged === undefined
      ? {}
      : { pluginHooksChanged: input.pluginHooksChanged }),
    ...(input.checkReplacement === undefined ? {} : { checkReplacement: input.checkReplacement }),
    ...(input.hasPendingBackgroundWorkForThread === undefined
      ? {}
      : { hasPendingBackgroundWorkForThread: input.hasPendingBackgroundWorkForThread }),
    ...(input.closeSession === undefined ? {} : { closeSession: input.closeSession }),
    ...(input.interruptSession === undefined ? {} : { interruptSession: input.interruptSession }),
    ...(input.hangSessionScopeClose === undefined
      ? {}
      : { hangSessionScopeClose: input.hangSessionScopeClose }),
    ...(input.beforeUnload === undefined ? {} : { beforeUnload: input.beforeUnload }),
    ...(input.startTurn === undefined ? {} : { startTurn: input.startTurn }),
    ...(input.steerTurn === undefined ? {} : { steerTurn: input.steerTurn }),
    ...(input.invalidateInitiatedWork === undefined
      ? {}
      : { invalidateInitiatedWork: input.invalidateInitiatedWork }),
  });
  const injectionEnabled = input.mcpInjectionEnabled;
  const registryLayer =
    input.adapterRegistryLayer ??
    Layer.effect(
      ProviderAdapterRegistry.ProviderAdapterRegistryV2,
      Effect.gen(function* () {
        const adapter = yield* configuredAdapter;
        return ProviderAdapterRegistry.ProviderAdapterRegistryV2.of({
          get: Effect.fn("ProviderAdapterRegistryV2.get")(function () {
            return injectionEnabled === undefined
              ? Effect.succeed(adapter)
              : Ref.get(injectionEnabled).pipe(
                  Effect.map((enabled) => ({ ...adapter, mcpSessionInjection: enabled })),
                );
          }),
          list: Effect.fn("ProviderAdapterRegistryV2.list")(function () {
            return Effect.succeed([adapter.instanceId]);
          }),
        });
      }),
    );
  const providerEventIngestorTestLayer = ProviderEventIngestor.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
          getInstance: () => Effect.undefined,
        }),
        configuredEventSinkLayer,
        IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
        TestStoresLayer,
      ),
    ),
  );
  return Layer.mergeAll(
    TestStoresLayer,
    configuredEventSinkLayer,
    IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
    TestMcpRegistryLayer,
    ProviderSessionManager.layerWithOptions({
      ...(input.configureMcp === undefined ? {} : { configureMcp: input.configureMcp }),
      idleTimeoutMs: input.idleTimeoutMs,
      ...(input.maxIdlePinMs === undefined ? {} : { maxIdlePinMs: input.maxIdlePinMs }),
    }).pipe(
      Layer.provide(
        Layer.mergeAll(
          registryLayer,
          Layer.succeed(ProviderRegistry.ProviderRegistry, {
            ...makeProviderRegistryMock(input.providers),
            setProviderAuthenticationFailure:
              input.onAuthenticationFailure ??
              (() =>
                Effect.die("Unexpected authentication invalidation in scripted manager test.")),
          }),
          configuredEventSinkLayer,
          IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
          providerEventIngestorTestLayer,
          TestMcpRegistryLayer,
          TestStoresLayer,
          ProviderInstallationGate.layer,
          ...(input.serverSettingsLayer === undefined ? [] : [input.serverSettingsLayer]),
          ...(input.projectServiceLayer === undefined ? [] : [input.projectServiceLayer]),
          ...(input.portDiscoveryLayer === undefined ? [] : [input.portDiscoveryLayer]),
          ...(input.extensionsLayer === undefined ? [] : [input.extensionsLayer]),
          ...(input.workspaceResolverLayer === undefined ? [] : [input.workspaceResolverLayer]),
        ),
      ),
    ),
  ).pipe(
    Layer.provide(
      layerProviderRuntimeTestServices(Layer.merge(configuredEventSinkLayer, TestStoresLayer)),
    ),
    Layer.provide(ThreadCommandExecutor.layer),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    Layer.provideMerge(input.mcpProviderSessionsLayer ?? McpProviderSessions.layer),
    Layer.provideMerge(ThreadViewers.layer),
  );
}

const fakeHttpServer = HttpServer.HttpServer.of({
  address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 43123),
  serve: (() => Effect.void) as HttpServer.HttpServer["Service"]["serve"],
});

const fakeEnvironment = ServerEnvironment.ServerEnvironment.of({
  getEnvironmentId: Effect.succeed(EnvironmentId.make("environment-provider-session-manager")),
  getDescriptor: Effect.die("unused"),
});

const TestMcpRegistryLayer = McpSessionRegistry.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      Layer.succeed(HttpServer.HttpServer, fakeHttpServer),
      Layer.succeed(ServerEnvironment.ServerEnvironment, fakeEnvironment),
      NodeServices.layer,
      NodeCrypto.layer,
    ),
  ),
);

const TestLegacyImporterLayer = LegacyV1ThreadImporter.layer.pipe(
  Layer.provide(Layer.merge(TestDatabaseLayer, TestEventSinkLayer)),
);

function makeBrowserAccessProject(projectId: ProjectId): Project {
  return {
    id: projectId,
    title: "Browser access project",
    workspaceRoot: process.cwd(),
    repositoryIdentity: null,
    faviconPath: null,
    projectIcon: null,
    defaultModelSelection: null,
    defaultThreadEnvMode: null,
    autoPull: false,
    scripts: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    deletedAt: null,
  };
}

const runBrowserAccessScenario = Effect.fn("runBrowserAccessScenario")(function* (input: {
  readonly enableAgentBrowserAccess: boolean;
  readonly enableAgentDeviceAccess?: boolean;
  readonly enableDeviceSupport?: boolean;
  readonly projectOverride?: boolean;
  readonly deviceOverride?: boolean;
  readonly createThread?: boolean;
  readonly projectExists?: boolean;
}) {
  const state = yield* Ref.make(emptyState);
  const mcpConfigs = yield* Ref.make<
    ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
  >([]);
  const createAfterPolicyCapture = yield* Ref.make<Effect.Effect<void>>(
    Effect.die("The missing-thread fixture must install its durable creation before open."),
  );
  const projectId = ProjectId.make("project-provider-session-manager-browser-access");
  const threadId = ThreadId.make("thread-provider-session-manager-browser-access");
  const projectServiceLayer = Layer.mock(ProjectService.ProjectService)({
    getById: (requestedProjectId) =>
      Effect.succeed(
        input.projectExists === false
          ? Option.none()
          : Option.some(makeBrowserAccessProject(requestedProjectId)),
      ),
  });

  yield* Effect.gen(function* () {
    const eventSink = yield* EventSink.EventSinkV2;
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
    const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
    const now = yield* DateTime.now;
    const providerSessionId = yield* idAllocator.allocate.providerSession({
      providerInstanceId: modelSelection.instanceId,
      threadId,
    });
    const created = yield* makeThreadCreatedEvent({ idAllocator, threadId, now, projectId });
    if (input.createThread !== false) {
      yield* eventSink.write({ events: [created] });
    } else {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      yield* Ref.set(
        createAfterPolicyCapture,
        Effect.gen(function* () {
          // openSession starts after capability capture. The thread is genuinely
          // absent for that capture, then becomes durable for native retirement.
          const absent = yield* projections.getThreadProjection(threadId).pipe(Effect.flip);
          assert.equal(absent._tag, "ProjectionStoreThreadNotFoundError");
          const captured = yield* mcpSessions.read(threadId);
          assert.isDefined(captured);
          assert.isFalse(captured!.capabilities.has("preview"));
          yield* eventSink.write({ events: [created] });
        }).pipe(Effect.orDie),
      );
    }
    yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
    if (input.createThread === false) {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      assert.equal((yield* projections.getThreadProjection(threadId)).thread.id, threadId);
    }
    const captured = (yield* Ref.get(mcpConfigs))[0];
    assert.isDefined(captured);
    const registry = yield* McpSessionRegistry.McpSessionRegistry;
    const scope = yield* registry.resolve(captured!.authorizationHeader.replace(/^Bearer\s+/, ""));
    assert.isDefined(scope);
    assert.deepEqual(scope!.capabilities, captured!.capabilities);
  }).pipe(
    Effect.provide(
      makeTestLayer({
        state,
        idleTimeoutMs: 1_000,
        mcpConfigs,
        ...(input.createThread === false
          ? {
              beforeOpen: () => Ref.get(createAfterPolicyCapture).pipe(Effect.flatten),
            }
          : {}),
        projectServiceLayer,
        serverSettingsLayer: ServerSettings.layerTest({
          enableAgentBrowserAccess: input.enableAgentBrowserAccess,
          ...(input.enableAgentDeviceAccess === undefined
            ? {}
            : { enableAgentDeviceAccess: input.enableAgentDeviceAccess }),
          ...(input.enableDeviceSupport === undefined
            ? {}
            : { enableDeviceSupport: input.enableDeviceSupport }),
          projectSettingsOverrides: {
            [projectId]: {
              ...(input.projectOverride === undefined
                ? {}
                : { enableAgentBrowserAccess: input.projectOverride }),
              ...(input.deviceOverride === undefined
                ? {}
                : { enableAgentDeviceAccess: input.deviceOverride }),
            },
          },
        }),
      }),
    ),
  );

  return (yield* Ref.get(mcpConfigs))[0];
});
export {
  CodexCapabilities,
  ExclusiveCapabilities,
  emptyState,
  modelSelection,
  CODEX_DRIVER,
  runtimePolicy,
  makeProviderSession,
  makeThreadCreatedEvent,
  makeProviderThread,
  makeProviderAdapter,
  makeTestLayer,
  TestLegacyImporterLayer,
  runBrowserAccessScenario,
};
export type { TestProviderRuntimeState };
