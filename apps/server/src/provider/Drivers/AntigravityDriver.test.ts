import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  ANTIGRAVITY_DEFAULT_MODEL,
  EnvironmentId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
  ProviderDriverKind,
  type AntigravitySettings,
  type ProviderInstallState,
  type ServerProvider,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { HttpClient, HttpClientResponse } from "effect/http";

import * as BackgroundPolicy from "../../background/BackgroundPolicy.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as AntigravityInstallation from "../AntigravityInstallation.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ProviderHostLive from "../ProviderHostLive.ts";
import {
  ANTIGRAVITY_AUTH_STDOUT_PREFIX,
  resolveAntigravityInstanceDirectories,
} from "../antigravityAuthSupport.ts";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as ModelManifest from "../ModelManifest.ts";
import * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ModelCatalog from "@t3tools/provider-core/server/ModelCatalog";
import {
  AntigravityDriver,
  antigravityCatalogMatching,
  usesLegacyAntigravityBackend,
} from "./AntigravityDriver.ts";
import { bundledAntigravityAcpAsset } from "../../scient/providerLifecycle/antigravityAcpCatalog.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { writeProviderStatusCache } from "../providerStatusCache.ts";

const hostPlatform = HostProcess.Platform.defaultValue();
const windowsHost = hostPlatform === "win32";
const decodeRequest = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      method: Schema.optional(Schema.String),
      params: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
    }),
  ),
);
const blockedCredentialKeys = new Set([
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_GENAI_USE_VERTEXAI",
]);

it("selects legacy agy when explicitly configured or the host has no approved ACP target", () => {
  expect(
    usesLegacyAntigravityBackend({
      binaryPath: "/opt/legacy/agy",
      platform: "darwin",
      arch: "arm64",
    }),
  ).toBe(true);
  expect(
    usesLegacyAntigravityBackend({
      binaryPath: "/opt/scient/provider-runtimes/antigravity/1.1.22/antigravity",
      platform: "darwin",
      arch: "arm64",
    }),
  ).toBe(true);
  expect(
    usesLegacyAntigravityBackend({
      binaryPath: "/opt/antigravity/agy_acp_server.par",
      platform: "darwin",
      arch: "arm64",
    }),
  ).toBe(false);
  expect(usesLegacyAntigravityBackend({ binaryPath: "", platform: "darwin", arch: "x64" })).toBe(
    true,
  );
  expect(usesLegacyAntigravityBackend({ binaryPath: "", platform: "linux", arch: "x64" })).toBe(
    false,
  );
  expect(usesLegacyAntigravityBackend({ binaryPath: "", platform: "win32", arch: "arm64" })).toBe(
    false,
  );
  expect(usesLegacyAntigravityBackend({ binaryPath: "", platform: "freebsd", arch: "x64" })).toBe(
    true,
  );
  expect(
    usesLegacyAntigravityBackend({
      binaryPath: "C:\\legacy\\agy.exe",
      platform: "win32",
      arch: "arm64",
    }),
  ).toBe(true);
  expect(
    usesLegacyAntigravityBackend({
      binaryPath: "/opt/antigravity/agy_acp_server.par",
      platform: "freebsd",
      arch: "x64",
    }),
  ).toBe(false);
});

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

const noManagedRuntime: ProviderInstallState = {
  driver: ProviderDriverKind.make("antigravity"),
  operationId: null,
  phase: "idle",
  downloadedBytes: 0,
  totalBytes: null,
  version: null,
  installedVersion: null,
  canRemove: false,
  message: null,
};

const outdatedManagedRuntime: ProviderInstallState = {
  ...noManagedRuntime,
  version: "1.5.18",
  installedVersion: "1.5.17",
  canRemove: true,
};

const makeHarness = Effect.fn("makeAntigravityDriverHarness")(function* (
  options: {
    readonly config?: Partial<AntigravitySettings>;
    readonly enabled?: boolean;
    /** Extra instance variables, such as ones a parent T3 turn already exported. */
    readonly environment?: ReadonlyArray<{ readonly name: string; readonly value: string }>;
    /** Provider status saved by an earlier server run. */
    readonly statusCache?: (instanceId: ProviderInstanceId) => ServerProvider;
    readonly pathRuntime?: boolean;
    readonly installState?: ProviderInstallState;
    /** The states an install started by `start` passes through, the first one included. */
    readonly installSteps?: ReadonlyArray<ProviderInstallState>;
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const nodePath = yield* HostProcess.ExecutablePath;
  const baseEnv = yield* HostProcess.Environment;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-antigravity-driver-" });
  const instanceId = ProviderInstanceId.make(path.basename(root));
  const mockAgentPath = yield* path.fromFileUrl(
    new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
  );
  const requestLog = path.join(root, "requests.jsonl");
  const directories = yield* resolveAntigravityInstanceDirectories(config.stateDir, instanceId);
  const profileDirectory = directories.profile;
  const instancePath = `${path.join(root, "instance-bin")}:${baseEnv.PATH ?? ""}`;

  const makeExecutable = Effect.fn("AntigravityDriverTest.makeExecutable")(function* (
    name: string,
    options: {
      readonly loginRequired?: boolean;
      readonly stalled?: boolean;
      /** `data` of the agent's "Internal error" response to `session/new`. */
      readonly newSessionErrorData?: unknown;
      readonly initialMode?: string;
      /** The version the agent reports in `initialize`; the directory name is the probed version. */
      readonly agentVersion?: string;
    } = {},
  ) {
    const directory = path.join(root, name);
    const executablePath = path.join(directory, "agy_acp_server.par");
    const harnessPath = path.join(directory, "localharness_external");
    yield* fs.makeDirectory(directory, { recursive: true });
    const authorizationUrl =
      "https://accounts.google.com/o/oauth2/v2/auth?response_type=code&redirect_uri=http%3A%2F%2F127.0.0.1%3A51234%2F&state=fixture-state";
    yield* fs.writeFileString(
      executablePath,
      [
        "#!/bin/sh",
        ...(options.agentVersion === undefined
          ? []
          : [`export T3_ACP_AGENT_VERSION=${shellQuote(options.agentVersion)}`]),
        ...(options.loginRequired
          ? [`printf '%s\\n' ${shellQuote(ANTIGRAVITY_AUTH_STDOUT_PREFIX + authorizationUrl)}`]
          : []),
        ...(options.newSessionErrorData === undefined
          ? []
          : [
              `export T3_ACP_NEW_SESSION_ERROR_DATA=${shellQuote(JSON.stringify(options.newSessionErrorData))}`,
            ]),
        ...(options.initialMode === undefined
          ? []
          : [`export T3_ACP_INITIAL_MODE=${shellQuote(options.initialMode)}`]),
        options.stalled
          ? `exec ${shellQuote(nodePath)} -e 'process.stdin.resume()'`
          : `exec ${shellQuote(nodePath)} ${shellQuote(mockAgentPath)} "$@"`,
        "",
      ].join("\n"),
    );
    yield* fs.writeFileString(harnessPath, "#!/bin/sh\nexit 99\n");
    yield* fs.chmod(executablePath, 0o755);
    yield* fs.chmod(harnessPath, 0o755);
    return {
      executablePath,
      harnessPath,
      source: "managed",
      version: name,
      managedVersionDirectory: directory,
    } satisfies AntigravityInstallation.AntigravityExecutable;
  });

  const first = yield* makeExecutable("runtime 'one");
  const second = yield* makeExecutable("runtime two");
  const signedOut = yield* makeExecutable("runtime signed-out", { loginRequired: true });
  const waiting = yield* makeExecutable("runtime waiting", { loginRequired: true, stalled: true });
  const stalled = yield* makeExecutable("runtime stalled", { stalled: true });
  const controls = {
    selected: (options.pathRuntime
      ? { ...first, source: "path", version: null }
      : first) as AntigravityInstallation.AntigravityExecutable,
    failResolution: false,
    beforeAcquire: Effect.void,
    beforeSpawn: Effect.void,
    afterSpawn: Effect.void,
    beforeRelease: Effect.void,
    /** Versions the test policy rates `broken`; the bundled manifest has none to refuse. */
    brokenVersions: new Set<string>(),
  };
  const acquisitions: Array<{ binaryPath: string | undefined; path: string | undefined }> = [];
  const releases: Array<string | null> = [];
  const launches: Array<{
    command: string;
    args: ReadonlyArray<string>;
    cwd: string | undefined;
    extendEnv: boolean | undefined;
    environment: Record<string, string | undefined>;
    profileDirectory: string | undefined;
    harnessPath: string | undefined;
    forceFileStorage: string | undefined;
    credentialKeys: ReadonlyArray<string>;
    geminiApiKey: string | undefined;
    agent: boolean;
    handle: ChildProcessSpawner.ChildProcessHandle;
  }> = [];

  const resolveSelected = Effect.fn("AntigravityDriverTest.resolveSelected")(function* () {
    if (controls.failResolution) {
      return yield* new AntigravityInstallation.AntigravityInstallationError({
        operation: "resolve",
        detail: "Fixture resolution failed.",
      });
    }
    return controls.selected;
  });
  const installState = yield* SubscriptionRef.make(options.installState ?? noManagedRuntime);
  const updateChecked = yield* Deferred.make<void>();
  let updateCheckInvalidations = 0;
  const installSteps = options.installSteps ?? [];
  const installation = Layer.succeed(
    AntigravityInstallation.AntigravityInstallation,
    AntigravityInstallation.AntigravityInstallation.of({
      managedDirectory: root,
      latestRelease: Effect.succeed(bundledAntigravityAcpAsset("linux", "x64")),
      refreshLatestRelease: Effect.succeed(bundledAntigravityAcpAsset("linux", "x64")),
      resolve: () => resolveSelected(),
      compatibility: (version) =>
        Effect.succeed(
          controls.brokenVersions.has(version)
            ? {
                status: "broken",
                message:
                  "This provider version is known to be incompatible with this Scient release.",
                recommendedVersion: "1.5.1",
                recommendedRange: ">=1.5.1 <2",
              }
            : ModelManifest.providerCompatibility(
                ModelManifest.BUNDLED_MODEL_MANIFEST,
                ProviderDriverKind.make("antigravity"),
                version,
              ),
        ),
      acquire: (binaryPath, environment) =>
        Effect.gen(function* () {
          acquisitions.push({ binaryPath, path: environment?.PATH });
          yield* controls.beforeAcquire;
          const selected = yield* resolveSelected();
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              releases.push(selected.version);
            }).pipe(Effect.andThen(Effect.suspend(() => controls.beforeRelease))),
          );
          return selected;
        }),
      state:
        options.installState === undefined
          ? Effect.sync(() => ({
              driver: ProviderDriverKind.make("antigravity"),
              operationId: null,
              phase: "idle" as const,
              downloadedBytes: 0,
              totalBytes: null,
              version: controls.selected.version,
              installedVersion: controls.selected.version,
              canRemove: true,
              message: null,
            }))
          : SubscriptionRef.get(installState),
      changes:
        installSteps.length > 0
          ? Stream.fromIterable(installSteps)
          : options.installState === undefined
            ? Stream.empty
            : SubscriptionRef.changes(installState),
      start:
        installSteps[0] === undefined
          ? Effect.die("Installation must not start in driver tests")
          : Effect.succeed(installSteps[0]),
      startRelease: () => Effect.die("Installation must not start in driver tests"),
      checkForUpdate: Deferred.succeed(updateChecked, undefined).pipe(Effect.asVoid),
      invalidateUpdateCheck: Effect.sync(() => {
        updateCheckInvalidations += 1;
      }),
      cancel: () => Effect.die("Installation must not cancel in driver tests"),
      remove: () => Effect.die("Installation must not remove in driver tests"),
    }),
  );
  const observedSpawner = ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      if (command._tag !== "StandardCommand")
        return yield* Effect.die("Unexpected process pipeline.");
      yield* controls.beforeSpawn;
      const handle = yield* spawner.spawn(command);
      const environment = command.options.env ?? {};
      const env = (name: string) => {
        const value = environment[name];
        return Redacted.isRedacted(value) ? Redacted.value(value) : value;
      };
      launches.push({
        command: command.command,
        args: command.args.map(String),
        cwd: command.options.cwd,
        extendEnv: command.options.extendEnv,
        environment: Object.fromEntries(Object.keys(environment).map((name) => [name, env(name)])),
        profileDirectory: env("GEMINI_HOME"),
        harnessPath: env("ANTIGRAVITY_HARNESS_PATH"),
        forceFileStorage: env("AGY_ACP_FORCE_FILE_STORAGE"),
        credentialKeys: Object.keys(environment).filter((key) =>
          blockedCredentialKeys.has(key.toUpperCase()),
        ),
        geminiApiKey: env("GEMINI_API_KEY"),
        agent: environment.ANTIGRAVITY_HARNESS_PATH !== undefined,
        handle,
      });
      if (environment.ANTIGRAVITY_HARNESS_PATH !== undefined) yield* controls.afterSpawn;
      return handle;
    }),
  );
  if (options.statusCache) {
    yield* writeProviderStatusCache({
      filePath: path.join(config.providerStatusCacheDir, `${instanceId}.json`),
      provider: options.statusCache(instanceId),
    });
  }
  const instance = yield* AntigravityDriver.create({
    instanceId,
    displayName: "Google test account",
    enabled: options.enabled ?? true,
    config: { ...AntigravityDriver.defaultConfig(), ...options.config },
    environment: [
      { name: "PATH", value: instancePath },
      { name: "T3_ACP_ANTIGRAVITY", value: "1" },
      { name: "T3_ACP_REQUEST_LOG_PATH", value: requestLog },
      { name: "GEMINI_API_KEY", value: "must-not-be-used" },
      { name: "google_api_key", value: "must-not-be-used" },
      { name: "GOOGLE_APPLICATION_CREDENTIALS", value: "/must-not-be-used.json" },
      { name: "GOOGLE_GENAI_USE_VERTEXAI", value: "true" },
      { name: "GEMINI_HOME", value: "/must-not-be-used" },
      { name: "ANTIGRAVITY_HARNESS_PATH", value: "/must-not-be-used" },
      { name: "BROWSER", value: "must-not-run" },
      ...(options.environment ?? []),
    ].map((variable) => ({ ...variable, sensitive: false })),
  }).pipe(
    Effect.provide(installation),
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, observedSpawner),
  );
  const refresh = instance.refreshModels;
  if (!refresh) return yield* Effect.die("Antigravity does not expose model refresh.");
  const readRequests = Effect.gen(function* () {
    if (!(yield* fs.exists(requestLog))) return [];
    const text = yield* fs.readFileString(requestLog);
    return yield* Effect.forEach(text.split(/\r?\n/u).filter(Boolean), (line) =>
      decodeRequest(line),
    );
  });
  const assertClosed = Effect.gen(function* () {
    for (const launch of launches) {
      yield* launch.handle.exitCode.pipe(Effect.ignore);
      expect(yield* launch.handle.isRunning).toBe(false);
      if (launch.cwd) expect(yield* fs.exists(launch.cwd)).toBe(false);
    }
  });
  return {
    instance,
    refresh,
    makeExecutable,
    fs,
    path,
    profileDirectory,
    directories,
    instancePath,
    first,
    second,
    signedOut,
    waiting,
    stalled,
    controls,
    installState,
    updateChecked,
    updateCheckInvalidations: () => updateCheckInvalidations,
    acquisitions,
    releases,
    launches,
    readRequests,
    assertClosed,
  };
});

type DriverHarness = Effect.Success<ReturnType<typeof makeHarness>>;

const nativeLaunches = (h: DriverHarness) =>
  h.launches.filter((launch) => launch.harnessPath !== undefined);

const actionsFor = (h: DriverHarness) => {
  if (!h.instance.connectionActions || !h.instance.auth) {
    throw new Error(
      "The actual Antigravity factory must expose native auth and lifecycle actions.",
    );
  }
  return { actions: h.instance.connectionActions, auth: h.instance.auth };
};

// Only child processes close here. Workspace and manager/MCP
// lifetimes stay owned by their caller; a native turn can respawn after sign-in.
const assertProcessesClosed = Effect.fn("assertAntigravityProcessesClosed")(function* (
  h: DriverHarness,
  launches: ReadonlyArray<DriverHarness["launches"][number]> = h.launches,
) {
  for (const launch of launches) {
    yield* launch.handle.exitCode.pipe(Effect.ignore);
    expect(yield* launch.handle.isRunning).toBe(false);
  }
}, Effect.orDie);

const openNative = Effect.fn("openFactoryAntigravityNative")(function* (
  h: DriverHarness,
  suffix = "initial",
) {
  const cwd = yield* h.fs.makeTempDirectoryScoped({ prefix: "t3-antigravity-native-" });
  const sessions = yield* McpProviderSessions.McpProviderSessions;
  const threadId = ThreadId.make(`${h.instance.instanceId}:${suffix}`);
  const modelSelection = { instanceId: h.instance.instanceId, model: "gemini-test-low" };
  const runtimePolicy = { runtimeMode: "full-access", interactionMode: "default", cwd } as const;
  const mcp = {
    environmentId: EnvironmentId.make("antigravity-callback-fixture"),
    threadId,
    providerSessionId: `${threadId}:mcp`,
    providerInstanceId: h.instance.instanceId,
    endpoint: "http://127.0.0.1:43123/mcp",
    authorizationHeader: `Bearer synthetic:${threadId}`,
    capabilities: new Set(["threads:read"] as const),
    // SCIENT-FORK:START — Scient Extensions connectors.
    connectors: [],
    // SCIENT-FORK:END
  };
  yield* Effect.acquireRelease(sessions.set(mcp), () => sessions.clear(threadId));
  const session = yield* h.instance.orchestrationAdapter.openSession({
    threadId,
    providerSessionId: ProviderSessionId.make(`${threadId}:native`),
    modelSelection,
    runtimePolicy,
  });
  const providerThread = yield* session.ensureThread({ threadId, modelSelection, runtimePolicy });
  const turn = Effect.fn("turnFactoryAntigravityNative")(function* (ordinal: number) {
    const now = yield* DateTime.now;
    yield* session.startTurn({
      appThread: {
        createdBy: "user",
        creationSource: "web",
        id: threadId,
        projectId: ProjectId.make("antigravity-callback-fixture"),
        title: "Native auth callback fixture",
        providerInstanceId: h.instance.instanceId,
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: cwd,
        activeProviderThreadId: providerThread.id,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      },
      threadId,
      runId: RunId.make(`${threadId}:run:${ordinal}`),
      runOrdinal: ordinal,
      providerTurnOrdinal: ordinal,
      attemptId: RunAttemptId.make(`${threadId}:attempt:${ordinal}`),
      rootNodeId: NodeId.make(`${threadId}:node:${ordinal}`),
      providerThread,
      message: {
        createdBy: "user",
        creationSource: "web",
        messageId: MessageId.make(`${threadId}:message:${ordinal}`),
        text: "Prove the current native process can answer.",
        attachments: [],
      },
      modelSelection,
      runtimePolicy,
    });
    const terminal = yield* session.events.pipe(
      Stream.filter(
        (event) =>
          event.type === "provider_turn.updated" &&
          event.providerTurn.ordinal === ordinal &&
          event.providerTurn.status !== "running" &&
          event.providerTurn.status !== "pending",
      ),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    );
    if (terminal.type !== "provider_turn.updated")
      return yield* Effect.die("Missing native terminal");
    expect(terminal.providerTurn.status).toBe("completed");
  });
  return { session, threadId, mcp, turn };
});

const layerDeps = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-antigravity-driver-config-",
}).pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  Layer.provideMerge(
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make(() => Effect.die("Unexpected quota request")),
    ),
  ),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provideMerge(
    Layer.mock(BackgroundPolicy.BackgroundPolicy)({
      shouldRunScopeWork: () => Effect.succeed(false),
    }),
  ),
  Layer.provideMerge(
    Layer.succeed(
      ProviderEventLoggers.ProviderEventLoggers,
      ProviderEventLoggers.NoOpProviderEventLoggers,
    ),
  ),
  Layer.provideMerge(ModelManifest.layerTest),
  Layer.provideMerge(
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({ version: "0.0.0" }))),
      ),
    ),
  ),
  Layer.provideMerge(
    Layer.succeed(
      PtyAdapter.PtyAdapter,
      PtyAdapter.PtyAdapter.of({
        spawn: () => Effect.die("Legacy Antigravity must remain lazy in ACP driver tests"),
      }),
    ),
  ),
  Layer.provideMerge(IdAllocator.layer),
  Layer.provideMerge(McpProviderSessions.layer),
  Layer.provideMerge(ProviderLatestVersions.layer),
);
const testLayer = ProviderHostLive.layer.pipe(
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provideMerge(layerDeps),
);

it.layer(testLayer)("AntigravityDriver", (it) => {
  it.effect("starts a PATH agy from the version and commands in the saved provider status", () =>
    Effect.gen(function* () {
      const saved = (instanceId: ProviderInstanceId, type = "oauth-personal") =>
        ({
          instanceId,
          driver: ProviderDriverKind.make("antigravity"),
          status: "ready",
          enabled: true,
          installed: true,
          auth: { status: "authenticated", type },
          checkedAt: "2026-11-30T00:00:00.000Z",
          version: "1.5.20",
          models: [],
          slashCommands: [{ name: "compact" }],
          skills: [],
        }) satisfies ServerProvider;

      const h = yield* makeHarness({ statusCache: saved, pathRuntime: true });
      expect(yield* h.instance.snapshot.refresh).toMatchObject({
        installed: true,
        version: "1.5.20",
        slashCommands: [{ name: "compact" }],
      });
      expect(h.launches.filter((launch) => launch.agent)).toEqual([]);

      const otherSignIn = yield* makeHarness({
        statusCache: (instanceId) => saved(instanceId, "gemini-api-key"),
        pathRuntime: true,
      });
      expect(yield* otherSignIn.instance.snapshot.refresh).toMatchObject({
        version: null,
        slashCommands: [],
      });
    }),
  );

  it.effect.skipIf(windowsHost)(
    "classifies low, medium and high native variants by their Antigravity catalog family",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        const draft = yield* h.instance.snapshot.getSnapshot;
        const classified = ModelCatalog.applyModelCatalog(
          {
            ...draft,
            models: ["low", "medium", "high"].flatMap((level) => [
              {
                slug: `gemini-current-${level}`,
                name: `Current ${level}`,
                isCustom: false,
                isLegacy: true,
                capabilities: null,
              },
              {
                slug: `gemini-old-${level}`,
                name: `Old ${level}`,
                isCustom: false,
                capabilities: null,
              },
            ]),
          },
          {
            defaultChatModel: undefined,
            models: [
              {
                slug: "gemini-current",
                name: "Current",
                status: "current",
                capabilities: null,
                adapter: null,
                profileAdapter: null,
              },
              {
                slug: "gemini-old",
                name: "Old",
                status: "legacy",
                capabilities: null,
                adapter: null,
                profileAdapter: null,
              },
            ],
          },
          antigravityCatalogMatching,
        );
        expect(classified.models.map(({ slug, isLegacy }) => [slug, isLegacy === true])).toEqual([
          ["gemini-current-low", false],
          ["gemini-old-low", true],
          ["gemini-current-medium", false],
          ["gemini-old-medium", true],
          ["gemini-current-high", false],
          ["gemini-old-high", true],
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)(
    "awaits native target teardown before sign-in and logout while a peer survives and a turn respawns",
    () =>
      Effect.gen(function* () {
        const sessions = yield* McpProviderSessions.McpProviderSessions;
        const target = yield* makeHarness();
        const peer = yield* makeHarness();
        const targetNative = yield* openNative(target);
        const peerNative = yield* openNative(peer);
        for (const [h, native] of [
          [target, targetNative],
          [peer, peerNative],
        ] as const) {
          const create = (yield* h.readRequests).find(
            (request) => request.method === "session/new",
          );
          expect(create?.params?.mcpServers).toEqual([
            expect.objectContaining({
              name: "scient",
              env: expect.arrayContaining([
                { name: "T3_ACP_MCP_ENDPOINT", value: native.mcp.endpoint },
                { name: "T3_ACP_MCP_AUTHORIZATION", value: native.mcp.authorizationHeader },
              ]),
            }),
          ]);
        }
        yield* targetNative.turn(1);
        const beforeSignIn = (yield* target.readRequests).length;
        const oldLaunches = [...nativeLaunches(target)];
        const { actions } = actionsFor(target);
        let authSpawnObserved = false;
        target.controls.beforeSpawn = Effect.gen(function* () {
          yield* assertProcessesClosed(target, oldLaunches);
          for (const launch of nativeLaunches(peer))
            expect(yield* launch.handle.isRunning).toBe(true);
          expect(yield* sessions.read(peerNative.threadId)).toEqual(peerNative.mcp);
          authSpawnObserved = true;
        }).pipe(Effect.orDie);
        const connection = yield* actions.start("antigravity_google");
        yield* connection.waitForCompletion;
        expect(authSpawnObserved).toBe(true);
        const signInRequests = (yield* target.readRequests).slice(beforeSignIn);
        expect(signInRequests.map((request) => request.method)).toContain("auth/login");
        expect(signInRequests.map((request) => request.method)).toContain("session/new");
        expect(
          signInRequests.find((request) => request.method === "session/new")?.params?.mcpServers,
        ).toEqual([]);
        expect((yield* target.instance.snapshot.getSnapshot).auth.status).toBe("authenticated");
        yield* assertProcessesClosed(target);

        target.controls.beforeSpawn = Effect.void;
        yield* targetNative.turn(2);
        expect(nativeLaunches(target)).toHaveLength(oldLaunches.length + 2);
        expect(yield* nativeLaunches(target).at(-1)!.handle.isRunning).toBe(true);
        const reopened = [...nativeLaunches(target)];
        let logoutSpawnObserved = false;
        target.controls.beforeSpawn = Effect.gen(function* () {
          yield* assertProcessesClosed(target, reopened);
          for (const launch of nativeLaunches(peer))
            expect(yield* launch.handle.isRunning).toBe(true);
          expect(yield* sessions.read(targetNative.threadId)).toEqual(targetNative.mcp);
          logoutSpawnObserved = true;
        }).pipe(Effect.orDie);
        const beforeLogout = (yield* target.readRequests).length;
        yield* actions.disconnect;
        expect(logoutSpawnObserved).toBe(true);
        expect(
          (yield* target.readRequests).slice(beforeLogout).map((request) => request.method),
        ).toEqual(["initialize", "auth/logout"]);
        const signedOut = yield* target.instance.snapshot.getSnapshot;
        expect(signedOut.auth.status).toBe("unauthenticated");
        expect(signedOut.models).toEqual([]);
        yield* assertProcessesClosed(target);
        yield* peerNative.turn(1);
        expect(nativeLaunches(peer)).toHaveLength(1);
        expect(yield* sessions.read(peerNative.threadId)).toEqual(peerNative.mcp);
      }).pipe(Effect.scoped),
  );

  for (const startupKind of ["native", "generation", "refresh"] as const) {
    for (const operation of ["sign-in", "logout"] as const) {
      it.effect.skipIf(windowsHost)(
        `${operation} interrupts registered ${startupKind} startup and refuses every competing factory launch`,
        () =>
          Effect.gen(function* () {
            const h = yield* makeHarness();
            const { actions } = actionsFor(h);
            const entered = yield* Deferred.make<void>();
            const lateRelease = yield* Deferred.make<void>();
            const authEntered = yield* Deferred.make<void>();
            const authRelease = yield* Deferred.make<void>();
            yield* Effect.addFinalizer(() => Deferred.succeed(lateRelease, undefined));
            yield* Effect.addFinalizer(() => Deferred.succeed(authRelease, undefined));
            let acquisitions = 0;
            h.controls.beforeAcquire = Effect.suspend(() =>
              ++acquisitions === 1
                ? Deferred.succeed(entered, undefined).pipe(
                    Effect.andThen(Deferred.await(lateRelease)),
                  )
                : Deferred.succeed(authEntered, undefined).pipe(
                    Effect.andThen(Deferred.await(authRelease)),
                  ),
            );
            const generate = h.instance.textGeneration.generateThreadTitle({
              cwd: h.profileDirectory,
              message: "Registered helper startup",
              modelSelection: { instanceId: h.instance.instanceId, model: "gemini-test-low" },
            });
            const pending = yield* Effect.gen(function* () {
              if (startupKind === "native") yield* openNative(h);
              else if (startupKind === "generation") yield* generate;
              else yield* h.refresh();
            }).pipe(Effect.exit, Effect.forkScoped);
            yield* Deferred.await(entered);
            const credential = yield* (
              operation === "sign-in"
                ? actions
                    .start("antigravity_google")
                    .pipe(Effect.flatMap((connection) => connection.waitForCompletion))
                : actions.disconnect
            ).pipe(Effect.exit, Effect.forkScoped);
            yield* Deferred.await(authEntered);
            const interrupted = yield* Fiber.join(pending);
            expect(Exit.isFailure(interrupted)).toBe(true);
            const deniedNative = yield* openNative(h, "denied").pipe(Effect.exit);
            const deniedGeneration = yield* generate.pipe(Effect.exit);
            const deniedRefresh = yield* h.refresh().pipe(Effect.exit);
            expect(Exit.isFailure(deniedNative)).toBe(true);
            expect(Exit.isFailure(deniedGeneration)).toBe(true);
            expect(Exit.isFailure(deniedRefresh)).toBe(true);
            expect(h.acquisitions).toHaveLength(2);
            expect(nativeLaunches(h)).toEqual([]);
            yield* Deferred.succeed(lateRelease, undefined);
            yield* Deferred.succeed(authRelease, undefined);
            const credentialResult = yield* Fiber.join(credential);
            if (Exit.isFailure(credentialResult)) return yield* credentialResult;
            expect(Exit.isSuccess(credentialResult)).toBe(true);
            expect(h.acquisitions).toHaveLength(2);
            expect(nativeLaunches(h)).toHaveLength(1);
            const requests = yield* h.readRequests;
            expect(requests.map((request) => request.method)).toEqual(
              operation === "sign-in"
                ? ["initialize", "auth/login", "session/new"]
                : ["initialize", "auth/logout"],
            );
            h.controls.beforeAcquire = Effect.void;
            yield* h.refresh();
            expect(nativeLaunches(h)).toHaveLength(2);
            yield* assertProcessesClosed(h);
          }).pipe(Effect.scoped),
      );
    }
  }

  for (const operation of ["sign-in", "logout"] as const) {
    it.effect.skipIf(windowsHost)(
      `${operation} refuses credential mutation after defective native teardown without clearing the catalog`,
      () =>
        Effect.gen(function* () {
          const sessions = yield* McpProviderSessions.McpProviderSessions;
          const h = yield* makeHarness();
          const peer = yield* makeHarness();
          yield* openNative(h);
          const peerNative = yield* openNative(peer);
          const before = yield* h.instance.snapshot.getSnapshot;
          const requestsBefore = yield* h.readRequests;
          h.controls.beforeRelease = Effect.die("Fixture owned installation lease close failed");
          const { actions } = actionsFor(h);
          const result = yield* (
            operation === "sign-in"
              ? actions
                  .start("antigravity_google")
                  .pipe(Effect.flatMap((connection) => connection.waitForCompletion))
              : actions.disconnect
          ).pipe(Effect.result);
          expect(result._tag).toBe("Failure");
          if (result._tag === "Failure") {
            if (operation === "logout")
              expect(result.failure.cause).toMatchObject({ operation: "stopSessions" });
          }
          expect(yield* h.readRequests).toEqual(requestsBefore);
          expect(nativeLaunches(h)).toHaveLength(1);
          yield* assertProcessesClosed(h);
          const after = yield* h.instance.snapshot.getSnapshot;
          expect(after.models).toEqual(before.models);
          expect(after.auth).toEqual(before.auth);
          expect(yield* sessions.read(peerNative.threadId)).toEqual(peerNative.mcp);
          yield* peerNative.turn(1);
          expect(nativeLaunches(peer)).toHaveLength(1);
          h.controls.beforeRelease = Effect.void;
          yield* h.refresh();
          expect(nativeLaunches(h)).toHaveLength(2);
        }).pipe(Effect.scoped),
    );
  }

  it.effect.skipIf(windowsHost)(
    "completes factory logout after the requesting client disconnects from blocked physical teardown",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        yield* openNative(h);
        const { actions, auth } = actionsFor(h);
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        yield* Effect.addFinalizer(() => Deferred.succeed(release, undefined));
        h.controls.beforeRelease = Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
        );
        const previous = yield* h.readRequests;
        const request = yield* actions.disconnect.pipe(Effect.forkScoped);
        yield* Deferred.await(entered);
        yield* assertProcessesClosed(h);
        yield* Fiber.interrupt(request);
        expect(yield* h.readRequests).toEqual(previous);
        h.controls.beforeRelease = Effect.void;
        yield* Deferred.succeed(release, undefined);
        const state = yield* auth.subscribe("native-callback-observer").pipe(
          Stream.filter((value) => value.message === "Signed out of Google."),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        );
        expect(state.phase).toBe("idle");
        expect((yield* h.readRequests).slice(previous.length).map((value) => value.method)).toEqual(
          ["initialize", "auth/logout"],
        );
        expect((yield* h.instance.snapshot.getSnapshot).models).toEqual([]);
        yield* assertProcessesClosed(h);
        yield* h.refresh();
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)(
    "cancels a factory browser flow and retires its real pending ACP child before native reopen",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        yield* openNative(h);
        const before = yield* h.instance.snapshot.getSnapshot;
        const oldLaunches = [...nativeLaunches(h)];
        h.controls.selected = h.waiting;
        const { actions } = actionsFor(h);
        const flow = yield* actions.start("antigravity_google");
        expect(flow.initialStatus).toBe("waiting_for_browser");
        yield* assertProcessesClosed(h, oldLaunches);
        expect(nativeLaunches(h)).toHaveLength(2);
        expect(yield* nativeLaunches(h)[1]!.handle.isRunning).toBe(true);
        yield* flow.cancel;
        expect(Exit.isFailure(yield* flow.waitForCompletion.pipe(Effect.exit))).toBe(true);
        yield* assertProcessesClosed(h);
        expect((yield* h.instance.snapshot.getSnapshot).models).toEqual(before.models);
        h.controls.selected = h.first;
        yield* openNative(h, "after-cancel");
        expect(nativeLaunches(h)).toHaveLength(3);
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)(
    "times out factory logout, closes its stalled child and reopens admission without clearing the catalog",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        yield* openNative(h);
        const before = yield* h.instance.snapshot.getSnapshot;
        const oldLaunches = [...nativeLaunches(h)];
        const { actions } = actionsFor(h);
        h.controls.selected = h.stalled;
        const spawned = yield* Deferred.make<void>();
        h.controls.beforeSpawn = assertProcessesClosed(h, oldLaunches);
        h.controls.afterSpawn = Deferred.succeed(spawned, undefined).pipe(Effect.asVoid);
        const logout = yield* actions.disconnect.pipe(Effect.exit, Effect.forkScoped);
        // Observe the actual stalled child, not merely the auth admission receipt.
        yield* Deferred.await(spawned);
        expect(nativeLaunches(h)).toHaveLength(2);
        expect(yield* nativeLaunches(h)[1]!.handle.isRunning).toBe(true);
        yield* TestClock.adjust("5 minutes");
        expect(Exit.isFailure(yield* Fiber.join(logout))).toBe(true);
        yield* assertProcessesClosed(h, oldLaunches);
        yield* assertProcessesClosed(h);
        expect((yield* h.instance.snapshot.getSnapshot).models).toEqual(before.models);
        expect((yield* h.readRequests).some((request) => request.method === "auth/logout")).toBe(
          false,
        );
        h.controls.selected = h.first;
        yield* openNative(h, "after-timeout");
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)(
    "reports an incompatible managed runtime during a health check",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        yield* h.refresh();
        const installed = yield* h.makeExecutable("1.5.0", { agentVersion: "1.5.0" });
        h.controls.selected = installed;
        h.controls.brokenVersions.add("1.5.0");
        const rejected = yield* h.refresh().pipe(Effect.flip);
        expect(rejected.detail).toContain("Update it in Antigravity setup");

        expect(yield* h.instance.snapshot.refresh).toMatchObject({
          status: "error",
          version: "1.5.0",
          message: rejected.detail,
        });
      }),
  );

  // SCIENT-FORK:START — both supported ACP capability policies use the acquired version.
  it.effect.skipIf(windowsHost)("identifies the executable version to the runtime it starts", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const modern = yield* h.makeExecutable("1.5.1", { agentVersion: "1.5.1" });
      h.controls.selected = modern;
      yield* openNative(h, "modern-runtime");
      const initialize = (yield* h.readRequests).find((request) => request.method === "initialize");
      expect(initialize?.params).toMatchObject({
        clientInfo: { name: "scient", title: "Scient" },
        clientCapabilities: { fs: { readTextFile: true } },
      });
    }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)("keeps the qualified 1.4.5 runtime on its native file reads", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const qualified = yield* h.makeExecutable("1.4.5", { agentVersion: "1.4.5" });
      h.controls.selected = qualified;
      yield* openNative(h, "qualified-runtime");
      const initialize = (yield* h.readRequests).find((request) => request.method === "initialize");
      expect(initialize?.params).toMatchObject({
        clientInfo: { name: "zed" },
        clientCapabilities: { fs: { readTextFile: false } },
      });
    }).pipe(Effect.scoped),
  );

  // SCIENT-FORK:END

  it.effect.skipIf(windowsHost)(
    "refreshes the selected executable and limits form capabilities to chat",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        yield* h.refresh();
        const snapshot = yield* h.instance.snapshot.getSnapshot;
        expect(snapshot.status).toBe("ready");
        expect(snapshot.auth.status).toBe("authenticated");
        expect(snapshot.models.map((model) => model.slug)).toEqual([
          "gemini-test-low",
          "gemini-test-high",
        ]);
        expect(snapshot.models[0]?.aliases).toContain(ANTIGRAVITY_DEFAULT_MODEL);
        // Unknown runtime discoveries remain visible unless explicitly
        // classified as legacy by the manifest or provider.
        expect(snapshot.models.every((model) => !model.isLegacy)).toBe(true);
        expect(snapshot.slashCommands.map((command) => command.name)).toEqual(["plan", "logout"]);
        expect(snapshot.supportsTextGeneration).toBe(true);
        h.controls.selected = h.second;
        yield* h.refresh();

        expect(h.acquisitions).toEqual([
          { binaryPath: "", path: h.instancePath },
          { binaryPath: "", path: h.instancePath },
        ]);
        const nativeLaunches = h.launches.filter((launch) => launch.harnessPath !== undefined);
        expect(nativeLaunches.map((launch) => launch.command)).toEqual([
          h.first.executablePath,
          h.second.executablePath,
        ]);
        expect(nativeLaunches.map((launch) => launch.harnessPath)).toEqual([
          h.first.harnessPath,
          h.second.harnessPath,
        ]);
        for (const launch of nativeLaunches) {
          expect(launch.args).toEqual([
            ...(hostPlatform === "linux" ? ["--uid="] : []),
            "--alsologtostderr",
          ]);
          expect(launch.profileDirectory).toBe(h.profileDirectory);
          expect(launch.forceFileStorage).toBe("1");
          expect(launch.extendEnv).toBe(false);
        }
        for (const launch of h.launches) expect(launch.credentialKeys).toEqual([]);
        expect(h.releases).toEqual([h.first.version, h.second.version]);
        const requests = yield* h.readRequests;
        expect(requests.map((request) => request.method)).toEqual([
          "initialize",
          "auth/login",
          "session/new",
          "initialize",
          "auth/login",
          "session/new",
        ]);
        expect(
          requests
            .filter((request) => request.method === "auth/login")
            .map((request) => request.params?.methodId),
        ).toEqual(["oauth-personal", "oauth-personal"]);
        expect(
          requests
            .filter((request) => request.method === "session/new")
            .map((request) => request.params?.mcpServers),
        ).toEqual([[], []]);
        yield* h.assertClosed;
        yield* h.instance.textGeneration
          .generateThreadTitle({
            cwd: h.profileDirectory,
            message: "Name this thread",
            modelSelection: { instanceId: h.instance.instanceId, model: "gemini-test-low" },
          })
          .pipe(Effect.ignore);
        const workspace = yield* h.fs.makeTempDirectoryScoped({ prefix: "t3-ag-chat-" });
        const threadId = ThreadId.make("thread-antigravity-capabilities");
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "approval-required",
          interactionMode: "default",
          cwd: workspace,
        });
        const modelSelection = { instanceId: h.instance.instanceId, model: "gemini-test-low" };
        const session = yield* h.instance.orchestrationAdapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-antigravity-capabilities"),
          modelSelection,
          runtimePolicy,
        });
        yield* session.ensureThread({ threadId, modelSelection, runtimePolicy });

        const helper = {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
          session: { notices: {}, compaction: {} },
        };
        expect(
          (yield* h.readRequests)
            .filter((request) => request.method === "initialize")
            .map((request) => request.params?.clientCapabilities),
        ).toEqual([
          // Two model refreshes, then thread title generation.
          helper,
          helper,
          helper,
          {
            fs: { readTextFile: true, writeTextFile: false },
            terminal: false,
            session: { notices: {}, compaction: {} },
            elicitation: { form: {} },
          },
        ]);

        // The agy CLI rejects `yolo` and `auto_edit`; it stays in `default` and T3 answers its requests.
        h.controls.selected = {
          ...(yield* h.makeExecutable("runtime cli", { initialMode: "auto_edit" })),
          harnessPath: null,
        };
        for (const runtimeMode of ["full-access", "auto-accept-edits"] as const) {
          const requestsBefore = (yield* h.readRequests).length;
          const cliThreadId = ThreadId.make(`thread-antigravity-cli-${runtimeMode}`);
          const cliPolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
            runtimeMode,
            interactionMode: "default",
            cwd: workspace,
          });
          const cliSession = yield* h.instance.orchestrationAdapter.openSession({
            threadId: cliThreadId,
            providerSessionId: ProviderSessionId.make(`provider-session-cli-${runtimeMode}`),
            modelSelection,
            runtimePolicy: cliPolicy,
          });
          yield* cliSession.ensureThread({
            threadId: cliThreadId,
            modelSelection,
            runtimePolicy: cliPolicy,
          });
          expect(h.launches.at(-1)?.args).toEqual([
            "acp",
            "--gemini-dir",
            h.profileDirectory,
            "--app-data-dir",
            "antigravity-acp",
          ]);
          expect(
            (yield* h.readRequests)
              .slice(requestsBefore)
              .filter(
                (request) =>
                  request.method === "session/set_config_option" &&
                  request.params?.configId === "mode",
              )
              .map((request) => request.params?.value),
          ).toEqual(["default"]);
        }
      }),
  );

  it.effect.skipIf(windowsHost)(
    "gives a thread session its own T3 thread and MCP fallback environment",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          environment: [
            { name: "T3CODE_THREAD_ID", value: "thread-antigravity-ambient" },
            { name: "T3_ACP_MCP_ENDPOINT", value: "http://127.0.0.1:9/ambient" },
            { name: "T3_ACP_MCP_AUTHORIZATION", value: "Bearer ambient-token" },
            { name: "T3_ACP_MCP_NODE", value: "/ambient/node" },
            { name: "T3_ACP_MCP_ENTRYPOINT", value: "/ambient/entrypoint.mjs" },
          ],
        });
        yield* h.refresh();
        const endpoint = "http://127.0.0.1:43126/mcp";
        const threadId = ThreadId.make("thread-antigravity-process-environment");
        yield* (yield* McpProviderSessions.McpProviderSessions).set({
          environmentId: EnvironmentId.make("environment-antigravity-process-environment"),
          threadId,
          providerSessionId: "mcp-session-antigravity-process-environment",
          providerInstanceId: h.instance.instanceId,
          endpoint,
          authorizationHeader: "Bearer antigravity-thread-token",
          capabilities: new Set(),
          connectors: [],
        });
        // Running from source, the fallback entrypoint is this process's script.
        const entrypoint = h.path.resolve(process.argv[1]!);
        yield* Effect.scoped(
          Effect.gen(function* () {
            const workspace = yield* h.fs.makeTempDirectoryScoped({ prefix: "t3-ag-environment-" });
            const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
              runtimeMode: "approval-required",
              interactionMode: "default",
              cwd: workspace,
            });
            const modelSelection = { instanceId: h.instance.instanceId, model: "gemini-test-low" };
            const session = yield* h.instance.orchestrationAdapter.openSession({
              threadId,
              providerSessionId: ProviderSessionId.make(
                "provider-session-antigravity-process-environment",
              ),
              modelSelection,
              runtimePolicy,
            });
            yield* session.ensureThread({ threadId, modelSelection, runtimePolicy });
          }),
        );

        // Gemini Enterprise can strip the native MCP servers, and the documented `acp-mcp-call`
        // fallback reads these from the shell.
        const agentLaunches = h.launches.filter(
          (launch) => launch.command === h.first.executablePath,
        );
        expect(agentLaunches).toHaveLength(2);
        expect(agentLaunches[1]?.environment).toMatchObject({
          T3CODE_THREAD_ID: threadId,
          T3_ACP_MCP_ENDPOINT: endpoint,
          T3_ACP_MCP_AUTHORIZATION: "Bearer antigravity-thread-token",
          T3_ACP_MCP_NODE: process.execPath,
          T3_ACP_MCP_ENTRYPOINT: entrypoint,
        });
        // Model refresh and sign-in launches are not part of a thread.
        expect(agentLaunches[0]?.environment).toMatchObject({
          T3CODE_THREAD_ID: "thread-antigravity-ambient",
          T3_ACP_MCP_ENDPOINT: "http://127.0.0.1:9/ambient",
          T3_ACP_MCP_AUTHORIZATION: "Bearer ambient-token",
          T3_ACP_MCP_NODE: "/ambient/node",
          T3_ACP_MCP_ENTRYPOINT: "/ambient/entrypoint.mjs",
        });
        yield* h.assertClosed;
      }),
  );

  it.effect.skipIf(windowsHost)(
    "closes refresh processes and clears account metadata when Google sign-in is required",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        yield* h.refresh();
        h.controls.selected = h.signedOut;
        const error = yield* h.refresh().pipe(Effect.flip);
        expect(error.detail).toContain("Sign in to Antigravity");
        const snapshot = yield* h.instance.snapshot.getSnapshot;
        expect(snapshot.auth.status).toBe("unauthenticated");
        expect(snapshot.models).toEqual([]);
        expect(snapshot.slashCommands).toEqual([]);
        expect(snapshot.supportsTextGeneration).toBe(false);
        expect(h.acquisitions).toHaveLength(2);
        expect(h.releases).toEqual([h.first.version, h.signedOut.version]);
        yield* h.assertClosed;
      }),
  );

  it.effect.skipIf(windowsHost)(
    "reports an outdated managed runtime as a provider update (#43402)",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({ installState: outdatedManagedRuntime });
        h.controls.selected = yield* h.makeExecutable("1.5.17", { agentVersion: "1.5.17" });
        yield* h.refresh();
        const snapshot = yield* h.instance.snapshot.getSnapshot;
        expect(snapshot.versionAdvisory?.status).toBe("behind_latest");
        expect(snapshot.versionAdvisory?.latestVersion).toBe("1.5.18");
        expect(snapshot.versionAdvisory?.canUpdate).toBe(true);
        // An install replaces the runtime before the next probe reads its version.
        yield* SubscriptionRef.set(h.installState, {
          ...outdatedManagedRuntime,
          installedVersion: "1.5.18",
        });
        expect((yield* h.instance.snapshot.getSnapshot).versionAdvisory?.status).toBe("current");
        yield* h.instance.invalidateCaches ?? Effect.void;
        expect(h.updateCheckInvalidations()).toBe(1);
        yield* h.assertClosed;
      }),
  );

  it.effect.skipIf(windowsHost)(
    "clears and restores the managed version advisory when update checks are toggled",
    () =>
      Effect.gen(function* () {
        const host = yield* ProviderHost.ProviderHost;
        const baseSettings = yield* host.settings.get;
        const settingsRef = yield* SubscriptionRef.make(baseSettings);
        const h = yield* makeHarness({ installState: outdatedManagedRuntime }).pipe(
          Effect.provideService(ProviderHost.ProviderHost, {
            ...host,
            settings: {
              ...host.settings,
              get: SubscriptionRef.get(settingsRef),
              changes: SubscriptionRef.changes(settingsRef),
            },
          }),
        );
        h.controls.selected = yield* h.makeExecutable("1.5.17", { agentVersion: "1.5.17" });
        yield* h.instance.snapshot.refresh;
        expect((yield* h.instance.snapshot.getSnapshot).versionAdvisory?.status).toBe(
          "behind_latest",
        );

        const waitChange = (
          trigger: Effect.Effect<void>,
          predicate: (snapshot: ServerProvider) => boolean,
        ) =>
          Effect.gen(function* () {
            const fiber = yield* h.instance.snapshot.streamChanges.pipe(
              Stream.filter(predicate),
              Stream.runHead,
              Effect.forkScoped,
            );
            yield* Effect.yieldNow;
            yield* trigger;
            yield* Fiber.join(fiber);
          });

        yield* waitChange(
          SubscriptionRef.set(settingsRef, { ...baseSettings, enableProviderUpdateChecks: false }),
          (snapshot) => snapshot.versionAdvisory === undefined,
        );
        expect((yield* h.instance.snapshot.getSnapshot).versionAdvisory).toBeUndefined();

        yield* waitChange(
          SubscriptionRef.set(settingsRef, { ...baseSettings, enableProviderUpdateChecks: true }),
          (snapshot) => snapshot.versionAdvisory?.status === "behind_latest",
        );
        expect((yield* h.instance.snapshot.getSnapshot).versionAdvisory?.status).toBe(
          "behind_latest",
        );
      }),
  );

  it.effect.skipIf(windowsHost)(
    "checks for an update and offers it when the managed runtime cannot resolve",
    () =>
      Effect.gen(function* () {
        // A pre-CLI install: the installer refuses it but keeps its version.
        const h = yield* makeHarness({
          installState: { ...outdatedManagedRuntime, phase: "failed", installedVersion: "1.4.5" },
        });
        h.controls.failResolution = true;
        yield* h.instance.snapshot.refresh;
        yield* Deferred.await(h.updateChecked);
        expect((yield* h.instance.snapshot.getSnapshot).versionAdvisory).toMatchObject({
          status: "behind_latest",
          currentVersion: "1.4.5",
          latestVersion: "1.5.18",
          canUpdate: true,
        });
      }),
  );

  for (const finished of [
    { phase: "succeeded", message: null },
    { phase: "failed", message: "The download failed its checksum check." },
  ] as const) {
    it.effect.skipIf(windowsHost)(
      `updates the managed runtime through its installer and reports each phase: ${finished.phase}`,
      () =>
        Effect.gen(function* () {
          const step = (
            phase: ProviderInstallState["phase"],
            message: string | null,
            downloadedBytes = 0,
          ) => ({
            ...outdatedManagedRuntime,
            operationId: "install-1",
            phase,
            message,
            downloadedBytes,
          });
          const h = yield* makeHarness({
            installState: outdatedManagedRuntime,
            installSteps: [
              step("downloading", "Downloading.", 1),
              step("downloading", "Downloading.", 2),
              step("verifying", "Checking."),
              step(finished.phase, finished.message),
            ],
          });
          const update = (yield* h.instance.snapshot.resolveMaintenance()).managedUpdate;
          if (!update) return yield* Effect.die("The managed runtime has no update action.");
          const progress: Array<string> = [];
          const exit = yield* update
            .run((message) => Effect.sync(() => void progress.push(message)))
            .pipe(Effect.exit);
          expect(progress).toEqual(["Downloading.", "Checking."]);
          expect(Exit.isSuccess(exit)).toBe(finished.phase === "succeeded");
          if (Exit.isFailure(exit)) {
            expect(Cause.squash(exit.cause)).toMatchObject({ message: finished.message });
          }
        }),
    );
  }

  it.effect.skipIf(windowsHost)("keeps the previous catalog when executable resolution fails", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      yield* h.refresh();
      const before = yield* h.instance.snapshot.getSnapshot;
      h.controls.failResolution = true;
      const error = yield* h.refresh().pipe(Effect.flip);
      expect(error.detail).toBe("Fixture resolution failed.");
      const after = yield* h.instance.snapshot.getSnapshot;
      expect(after.models).toEqual(before.models);
      expect(after.auth).toEqual(before.auth);
      expect(h.acquisitions).toHaveLength(2);
      expect(h.releases).toEqual([h.first.version]);
      yield* h.assertClosed;
    }),
  );

  it.effect.skipIf(windowsHost)(
    "reports the missing SOCKS dependency when session creation fails and keeps the catalog",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        yield* h.refresh();
        const before = yield* h.instance.snapshot.getSnapshot;
        h.controls.selected = yield* h.makeExecutable("runtime socks", {
          newSessionErrorData: { details: "python-socks is required to use a SOCKS proxy" },
        });
        const error = yield* h.refresh().pipe(Effect.flip);
        expect(error.detail).toBe(
          "Could not refresh Antigravity models. The previous model list is unchanged. Antigravity reported: python-socks is required to use a SOCKS proxy",
        );
        const after = yield* h.instance.snapshot.getSnapshot;
        expect(after.models).toEqual(before.models);
        expect(after.auth).toEqual(before.auth);
        yield* h.assertClosed;
      }),
  );

  it.effect.skipIf(windowsHost)(
    "never copies unrecognized agent error details into the refresh error",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        yield* h.refresh();
        const before = yield* h.instance.snapshot.getSnapshot;
        const generic =
          "Could not refresh Antigravity models. The previous model list is unchanged.";
        const secret = "https://accounts.example.test/o/oauth2?code=sk-secret-123";
        h.controls.selected = yield* h.makeExecutable("runtime socks with extra", {
          newSessionErrorData: {
            details: `Traceback (most recent call last):\n  proxy ${secret}\npython-socks is required to use a SOCKS proxy`,
          },
        });
        const known = yield* h.refresh().pipe(Effect.flip);
        expect(known.detail).toBe(
          `${generic} Antigravity reported: python-socks is required to use a SOCKS proxy`,
        );

        for (const [name, data] of [
          ["runtime unknown details", { details: `Token refresh failed for ${secret}` }],
          ["runtime object details", { details: { stack: "secret frame", env: { HOME: "/" } } }],
          ["runtime no details", ["python-socks is required to use a SOCKS proxy"]],
        ] as const) {
          h.controls.selected = yield* h.makeExecutable(name, { newSessionErrorData: data });
          const error = yield* h.refresh().pipe(Effect.flip);
          expect(error.detail).toBe(generic);
        }
        const after = yield* h.instance.snapshot.getSnapshot;
        expect(after.models).toEqual(before.models);
        expect(after.auth).toEqual(before.auth);
        expect(JSON.stringify(after)).not.toContain("sk-secret-123");
        yield* h.assertClosed;
      }),
  );

  it.effect.skipIf(windowsHost)(
    "removes runtime temp directories left by a previous server on create",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const config = yield* ServerConfig.ServerConfig;
        const instanceId = ProviderInstanceId.make("antigravity-orphan-sweep");
        const directories = yield* resolveAntigravityInstanceDirectories(
          config.stateDir,
          instanceId,
        );
        const legacyRoot = path.join(directories.profile, "antigravity-acp", "tmp");
        for (const root of [directories.runtimeTemp, legacyRoot]) {
          const orphan = path.join(root, "run-orphan", "_MEI123", "google3");
          yield* fs.makeDirectory(orphan, { recursive: true });
          yield* fs.writeFileString(path.join(orphan, "payload.bin"), "stale");
        }
        yield* AntigravityDriver.create({
          instanceId,
          displayName: "Sweep",
          enabled: false,
          config: AntigravityDriver.defaultConfig(),
          environment: [],
        }).pipe(
          Effect.provide(
            Layer.mock(AntigravityInstallation.AntigravityInstallation)({
              managedDirectory: config.stateDir,
              latestRelease: Effect.succeed(null),
              state: Effect.succeed({
                driver: ProviderDriverKind.make("antigravity"),
                operationId: null,
                phase: "idle",
                downloadedBytes: 0,
                totalBytes: null,
                version: null,
                installedVersion: null,
                canRemove: false,
                message: null,
              }),
              resolve: () =>
                Effect.fail(
                  new AntigravityInstallation.AntigravityInstallationError({
                    operation: "resolve",
                    detail: "No runtime is needed for orphan cleanup.",
                  }),
                ),
              acquire: () => Effect.die("unused"),
            }),
          ),
        );
        expect(yield* fs.exists(directories.runtimeTemp)).toBe(false);
        expect(yield* fs.exists(legacyRoot)).toBe(false);
      }),
  );

  it.effect.skipIf(windowsHost)(
    "keeps catalog default thinking levels when a chat session selects another level",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          environment: [
            { name: "T3_ACP_ANTIGRAVITY_THOUGHT_LEVEL", value: "1" },
            { name: "T3_ACP_RESUME_THOUGHT_LEVEL", value: "xhigh" },
          ],
        });
        yield* h.refresh();
        const levelOf = (snapshot: ServerProvider, slug: string) => {
          const option = snapshot.models
            .find((model) => model.slug === slug)
            ?.capabilities?.optionDescriptors?.find(
              (descriptor) => descriptor.id === "thought_level",
            );
          return option?.type === "select" ? option.currentValue : undefined;
        };

        const refreshed = yield* h.instance.snapshot.getSnapshot;
        expect(levelOf(refreshed, "gemini-test-low")).toBe("high");
        expect(levelOf(refreshed, "gemini-test-high")).toBe("medium");

        const threadId = ThreadId.make("thread-antigravity-thought-level");
        const xhighSelection = {
          instanceId: h.instance.instanceId,
          model: "gemini-test-low",
          options: [{ id: "thought_level", value: "xhigh" }],
        };
        const nativeSessionId = yield* Effect.scoped(
          Effect.gen(function* () {
            const workspace = yield* h.fs.makeTempDirectoryScoped({ prefix: "t3-ag-thought-" });
            const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
              runtimeMode: "approval-required",
              interactionMode: "default",
              cwd: workspace,
            });
            const session = yield* h.instance.orchestrationAdapter.openSession({
              threadId,
              providerSessionId: ProviderSessionId.make(
                "provider-session-antigravity-thought-level",
              ),
              modelSelection: xhighSelection,
              runtimePolicy,
            });
            const providerThread = yield* session.ensureThread({
              threadId,
              modelSelection: xhighSelection,
              runtimePolicy,
            });
            const now = yield* DateTime.now;
            yield* session.startTurn({
              appThread: {
                createdBy: "user",
                creationSource: "web",
                id: threadId,
                projectId: ProjectId.make("project-antigravity-thought-level"),
                title: "Antigravity thought level",
                providerInstanceId: h.instance.instanceId,
                modelSelection: xhighSelection,
                runtimeMode: "approval-required",
                interactionMode: "default",
                branch: null,
                worktreePath: null,
                activeProviderThreadId: providerThread.id,
                lineage: {
                  parentThreadId: null,
                  relationshipToParent: null,
                  rootThreadId: threadId,
                },
                forkedFrom: null,
                createdAt: now,
                updatedAt: now,
                archivedAt: null,
                settledOverride: null,
                settledAt: null,
                lastVisitedAt: null,
                deletedAt: null,
              },
              threadId,
              runId: RunId.make("run-antigravity-thought-level"),
              runOrdinal: 1,
              providerTurnOrdinal: 1,
              attemptId: RunAttemptId.make("attempt-antigravity-thought-level"),
              rootNodeId: NodeId.make("node-antigravity-thought-level"),
              providerThread,
              message: {
                createdBy: "user",
                creationSource: "web",
                messageId: MessageId.make("message-antigravity-thought-level"),
                text: "Say ok.",
                attachments: [],
              },
              modelSelection: xhighSelection,
              runtimePolicy,
            });
            yield* session.events.pipe(
              Stream.takeUntil((event) => event.type === "turn.terminal"),
              Stream.runDrain,
            );
            const nativeId = providerThread.nativeThreadRef?.nativeId;
            if (!nativeId) {
              return yield* Effect.die("Expected Antigravity session to have a native thread id");
            }
            return nativeId;
          }),
        );

        const afterLiveSession = yield* h.instance.snapshot.getSnapshot;
        expect(levelOf(afterLiveSession, "gemini-test-low")).toBe("high");
        expect(levelOf(afterLiveSession, "gemini-test-high")).toBe("medium");
        expect(
          afterLiveSession.models.find((model) => model.slug === "gemini-test-low")?.isDefault,
        ).toBe(true);
        expect(
          (yield* h.readRequests)
            .filter(
              (request) =>
                request.method === "session/set_config_option" &&
                request.params?.configId === "thought_level",
            )
            .map((request) => request.params?.value),
        ).toEqual(["xhigh"]);

        // Resuming a session whose saved level is xhigh must also keep the catalog default.
        yield* Effect.scoped(
          Effect.gen(function* () {
            const workspace = yield* h.fs.makeTempDirectoryScoped({
              prefix: "t3-ag-thought-resume-",
            });
            const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
              runtimeMode: "approval-required",
              interactionMode: "default",
              cwd: workspace,
            });
            const resumed = yield* h.instance.orchestrationAdapter.openSession({
              threadId,
              providerSessionId: ProviderSessionId.make(
                "provider-session-antigravity-thought-level-resumed",
              ),
              modelSelection: xhighSelection,
              runtimePolicy,
              initialNativeThreadId: nativeSessionId,
            });
            yield* resumed.ensureThread({
              threadId,
              modelSelection: xhighSelection,
              runtimePolicy,
            });
          }),
        );
        expect(levelOf(yield* h.instance.snapshot.getSnapshot, "gemini-test-low")).toBe("high");
        yield* h.assertClosed;
      }),
  );
});
