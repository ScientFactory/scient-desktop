import * as Fiber from "effect/Fiber";
import * as Deferred from "effect/Deferred";
import * as Option from "effect/Option";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId, ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ProviderInstallState } from "@t3tools/contracts/providerSetup";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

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
import * as ModelManifest from "../ModelManifest.ts";
import { mergeProviderSnapshot } from "../ProviderRegistry.ts";
import * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ModelCatalog from "@t3tools/provider-core/server/ModelCatalog";
import {
  AntigravityDriver,
  antigravityCatalogMatching,
  usesLegacyAntigravityBackend,
} from "./AntigravityDriver.ts";
import {
  AntigravityBrowserRequested,
  canOpenAntigravityBrowser,
} from "../../scient/providerLifecycle/antigravitySignIn.ts";
import { bundledAntigravityAcpAsset } from "../../scient/providerLifecycle/antigravityAcpCatalog.ts";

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

it("keeps explicit paths, existing Intel sessions and unsupported hosts on their original transports", () => {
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
    false,
  );
  expect(
    usesLegacyAntigravityBackend({
      binaryPath: "",
      platform: "darwin",
      arch: "x64",
      legacyIntelInstance: true,
    }),
  ).toBe(true);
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

const makeHarness = Effect.fn("makeAntigravityDriverHarness")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const nodePath = yield* HostProcess.ExecutablePath;
  const baseEnv = yield* HostProcess.Environment;
  const bundledCatalog = yield* ModelCatalog.ModelCatalog;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-antigravity-driver-" });
  const instanceId = ProviderInstanceId.make(path.basename(root));
  const mockAgentPath = yield* path.fromFileUrl(
    new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
  );
  const requestLog = path.join(root, "requests.jsonl");
  const directories = yield* resolveAntigravityInstanceDirectories(config.stateDir, instanceId);
  const profileDirectory = directories.profile;
  // Ends with the vendor CLI folder, so the driver appends nothing whatever the host PATH holds.
  const instancePath = [
    path.join(root, "instance-bin"),
    baseEnv.PATH ?? "",
    path.join(baseEnv.HOME?.trim() || (yield* HostProcess.HomeDirectory), ".local", "bin"),
  ].join(windowsHost ? ";" : ":");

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
    selected: first as AntigravityInstallation.AntigravityExecutable,
    nativeAgent: {} as Record<string, string> | null,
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
  const installation = Layer.succeed(
    AntigravityInstallation.AntigravityInstallation,
    AntigravityInstallation.AntigravityInstallation.of({
      managedDirectory: root,
      latestRelease: Effect.succeed(bundledAntigravityAcpAsset("linux", "x64")),
      refreshLatestRelease: Effect.succeed(bundledAntigravityAcpAsset("linux", "x64")),
      resolve: () => resolveSelected(),
      // Only provider installation routing checks PATH compatibility on its own.
      resolveCompatiblePath: () => Effect.die("Driver tests resolve PATH agy through resolve"),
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
      state: Effect.sync((): ProviderInstallState => ({
        driver: ProviderDriverKind.make("antigravity"),
        operationId: null,
        phase: "idle",
        downloadedBytes: 0,
        totalBytes: null,
        version: controls.selected.version,
        installedVersion: controls.selected.version,
        canRemove: true,
        message: null,
      })),
      changes: Stream.empty,
      supported: true,
      latestVersion: Effect.succeed(null),
      latestVersionChanges: Stream.make(null),
      fetchChannelVersion: Effect.succeed(null),
      start: Effect.die("Installation must not start in driver tests"),
      startRelease: () => Effect.die("Installation must not start in driver tests"),
      checkForUpdate: Effect.void,
      invalidateUpdateCheck: Effect.void,
      cancel: () => Effect.die("Installation must not cancel in driver tests"),
      remove: () => Effect.die("Installation must not remove in driver tests"),
      selectManaged: Effect.die("Installation must not change its runtime in driver tests"),
    }),
  );
  // Run the native login fixtures as ordinary Node children on every OS. Only
  // prepend the script argument so the real pipes, environment and teardown run.
  const loginScript = path.join(root, "בדיקה login fixture.cjs");
  const useLoginFixture = (source: string) =>
    Effect.gen(function* () {
      yield* fs.writeFileString(loginScript, source);
      controls.selected = {
        ...first,
        executablePath: nodePath,
        harnessPath: null,
        version: "1.6.4",
      };
    });
  const observedSpawner = ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      if (command._tag !== "StandardCommand")
        return yield* Effect.die("Unexpected process pipeline.");
      yield* controls.beforeSpawn;
      const fixture =
        controls.selected.executablePath !== nodePath
          ? undefined
          : command.args.includes("--login")
            ? loginScript
            : command.args[0] === "acp"
              ? controls.nativeAgent === null
                ? loginScript
                : mockAgentPath
              : undefined;
      const handle = yield* spawner.spawn(
        fixture
          ? ChildProcess.make(nodePath, [fixture, ...command.args], {
              ...command.options,
              env: {
                ...command.options.env,
                T3_ACP_AGENT_NAME: "Antigravity ACP Server",
                T3_ACP_AGENT_VERSION: controls.selected.version ?? "unknown",
                ...controls.nativeAgent,
              },
            })
          : command,
      );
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
      if (environment.ANTIGRAVITY_HARNESS_PATH !== undefined || fixture === mockAgentPath)
        yield* controls.afterSpawn;
      return handle;
    }),
  );
  const instance = yield* AntigravityDriver.create({
    instanceId,
    displayName: "Google test account",
    enabled: true,
    config: AntigravityDriver.defaultConfig(),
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
    ].map((variable) => ({ ...variable, sensitive: false })),
  }).pipe(
    Effect.provide(installation),
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, observedSpawner),
    Effect.provideService(ModelCatalog.ModelCatalog, bundledCatalog),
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
      // `agy usage` keeps its home so later reads reuse the copied token.
      if (launch.cwd && launch.args[0] !== "usage")
        expect(yield* fs.exists(launch.cwd)).toBe(false);
    }
  });
  return {
    instanceId,
    instance,
    refresh,
    makeExecutable,
    useLoginFixture,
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
    connectors: [],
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
  Layer.provideMerge(IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom))),
  Layer.provideMerge(McpProviderSessions.layer),
  Layer.provideMerge(ProviderLatestVersions.layer),
);
const testLayer = ProviderHostLive.layer.pipe(
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provideMerge(layerDeps),
);

const regularDesktop = { SCIENT_DESKTOP_ANTIGRAVITY_BROWSER: "1" };
const isolatedDesktop = {
  SCIENT_DEV_ANTIGRAVITY_BROWSER: "1",
  SCIENT_DEV_FRESH_USER: "1",
  SCIENT_LOCAL_DEV_APP_MANAGED: "1",
  SCIENT_NEXT_DEVELOPMENT_STATE: "true",
  SCIENT_DEV_IDENTITY: "off",
};

it.each(["darwin", "win32"] as const)(
  "limits automatic return on %s to compatible local desktop sign-ins",
  (platform) => {
    expect(
      canOpenAntigravityBrowser(
        platform,
        { ...regularDesktop, SCIENT_NEXT_DEVELOPMENT_STATE: "true" },
        {},
        "1.6.5",
      ),
    ).toBe(false);
    for (const host of [regularDesktop, isolatedDesktop]) {
      for (const version of ["1.6.4", "1.6.5", "1.6.6", "1.6.10", "1.10.0"]) {
        expect(canOpenAntigravityBrowser(platform, host, {}, version)).toBe(
          platform === "darwin" || version !== "1.6.4",
        );
        for (const key of Object.keys(host)) {
          expect(
            canOpenAntigravityBrowser(platform, { ...host, [key]: undefined }, host, version),
          ).toBe(false);
        }
        expect(canOpenAntigravityBrowser("linux", host, {}, version)).toBe(false);
        for (const key of ["SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY", "Ssh_Connection"]) {
          expect(canOpenAntigravityBrowser(platform, host, { [key]: "remote" }, version)).toBe(
            false,
          );
          expect(
            canOpenAntigravityBrowser(platform, { ...host, [key]: "remote" }, {}, version),
          ).toBe(false);
        }
      }
      for (const version of [
        null,
        "unknown",
        "1.5.30",
        "1.6.3",
        "1.6.5-beta",
        "1.7",
        "2.0.0",
        "1.7.0+custom",
      ])
        expect(canOpenAntigravityBrowser(platform, host, {}, version)).toBe(false);
    }
  },
);

it.layer(testLayer)("AntigravityDriver", (it) => {
  it.effect.each([
    { version: windowsHost ? "1.7.0" : "1.6.4", host: regularDesktop },
    { version: "1.6.5", host: regularDesktop },
    { version: "1.7.0", host: isolatedDesktop },
  ])(
    "lets agy $version handle both browser paths, then verifies with a fresh normal runtime (#$#)",
    ({ version, host }) =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        const ordinary = yield* resolveAntigravityInstanceDirectories(
          (yield* ServerConfig.ServerConfig).stateDir,
          h.instanceId,
        ).pipe(Effect.provideService(HostProcess.Environment, {}));
        expect(h.profileDirectory === ordinary.profile).toBe(host === regularDesktop);
        const { actions } = actionsFor(h);
        h.controls.selected = {
          ...h.first,
          executablePath: yield* HostProcess.ExecutablePath,
          version,
          harnessPath: null,
        };
        const attempt = yield* actions
          .start("antigravity_google")
          .pipe(
            Effect.provideService(AntigravityBrowserRequested, true),
            Effect.provideService(HostProcess.Environment, host),
          );
        expect(attempt.initialStatus).toBe("waiting_for_browser");
        expect(attempt.authorizationUrl).toBeUndefined();
        expect(attempt.submitAuthorizationCode).toBeUndefined();
        expect(attempt.responseExpiresAt).toBeDefined();
        yield* attempt.waitForCompletion;
        const sessions = h.launches.filter((launch) => launch.args[0] === "acp");
        expect(sessions).toHaveLength(2);
        const [interactive, verify] = sessions;
        expect(interactive!.environment.SSH_CONNECTION).toBeUndefined();
        expect(interactive!.environment.BROWSER).toBeUndefined();
        expect(verify!.environment.SSH_CONNECTION).toBeTruthy();
        for (const session of sessions) {
          expect(session.forceFileStorage).toBe("1");
          expect(session.environment.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe("1");
          expect(session.profileDirectory).toBe(h.profileDirectory);
          expect(session.args).not.toContain("--login");
        }
        yield* assertProcessesClosed(h, sessions);
        const requests = yield* h.readRequests;
        expect(requests.map((request) => request.method).slice(0, 5)).toEqual([
          "initialize",
          "auth/login",
          "initialize",
          "auth/login",
          "session/new",
        ]);
        expect(requests.filter((request) => request.method === "session/new")).toHaveLength(1);
      }).pipe(
        Effect.scoped,
        Effect.provideService(HostProcess.Platform, windowsHost ? "win32" : "darwin"),
        Effect.provideService(HostProcess.Environment, {
          ...HostProcess.Environment.defaultValue(),
          ...host,
        }),
      ),
  );

  it.effect.each([
    { name: "older CLI", version: "1.5.30", agent: {}, probe: "skip" },
    { name: "failed initialization", version: "1.6.6", agent: null, probe: "exit" },
    { name: "unverified CLI", version: null, agent: {}, probe: "skip" },
    {
      name: "stalled initialization",
      version: "1.6.6",
      agent: { T3_ACP_INITIALIZE_DELAY_MS: "300000" },
      probe: "timeout",
    },
    {
      name: "launcher switched versions",
      version: "1.6.6",
      agent: { T3_ACP_AGENT_VERSION: "1.5.30" },
      probe: "initialize",
    },
    {
      name: "missing Google method",
      version: "1.6.6",
      agent: { T3_ACP_AUTH_METHOD_ID: "gemini-api-key" },
      probe: "initialize",
    },
    {
      name: "unexpected agent",
      version: "1.6.6",
      agent: { T3_ACP_AGENT_NAME: "other" },
      probe: "initialize",
    },
  ] as const)("opens exactly one code flow for $name", ({ version, agent, probe }) =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const { actions } = actionsFor(h);
      yield* h.useLoginFixture(`
          if (!process.argv.includes("--login") || !process.env.SSH_CONNECTION) process.exit(12);
          console.log("https://accounts.google.com/o/oauth2/auth?response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=synthetic-state");
          process.stdin.resume();
        `);
      h.controls.selected = { ...h.controls.selected, version };
      h.controls.nativeAgent = agent;
      const spawned = yield* Deferred.make<void>();
      h.controls.afterSpawn = Deferred.succeed(spawned, undefined).pipe(Effect.asVoid);
      const start = actions
        .start("antigravity_google")
        .pipe(
          Effect.provideService(AntigravityBrowserRequested, true),
          Effect.provideService(HostProcess.Environment, regularDesktop),
        );
      const pending = yield* start.pipe(Effect.forkScoped);
      if (probe === "timeout") {
        yield* Deferred.await(spawned);
        const previous = h.launches.filter((launch) => launch.args[0] === "acp");
        expect(previous).toHaveLength(1);
        expect(yield* previous[0]!.handle.isRunning).toBe(true);
        h.controls.beforeSpawn = Effect.gen(function* () {
          expect(yield* previous[0]!.handle.isRunning.pipe(Effect.orDie)).toBe(false);
        });
        yield* TestClock.adjust("2 minutes");
      }
      const attempt = yield* Fiber.join(pending);
      expect(attempt.authorizationResponseKind).toBe("code");
      expect(attempt.submitAuthorizationCode).toBeDefined();
      expect(h.launches.filter((launch) => launch.args[0] === "acp")).toHaveLength(
        probe === "skip" ? 1 : 2,
      );
      expect(h.launches.filter((launch) => launch.args.includes("--login"))).toHaveLength(1);
      const methods = (yield* h.readRequests).map((r) => r.method);
      if (probe === "timeout") expect(methods).not.toContain("auth/login");
      else expect(methods).toEqual(probe === "initialize" ? ["initialize"] : []);
      for (const launch of h.launches.filter(
        (l) => l.args[0] === "acp" && !l.args.includes("--login"),
      ))
        expect(yield* launch.handle.isRunning).toBe(false);
      yield* attempt.cancel;
      yield* assertProcessesClosed(h);
    }).pipe(
      Effect.scoped,
      Effect.provideService(HostProcess.Platform, windowsHost ? "win32" : "darwin"),
    ),
  );

  it.effect.each([
    { stderr: "dial tcp: i/o timeout", guidance: "network" },
    { stderr: "Error: flags provided but not defined: -login", guidance: "Update Antigravity" },
  ])(
    "keeps the $guidance explanation when the CLI exits before input with stderr still open",
    ({ stderr, guidance }) =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        const { actions } = actionsFor(h);
        // A descendant holds stderr briefly after the parent closes stdin.
        yield* h.useLoginFixture(`
          console.error(${JSON.stringify(stderr)});
          require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 300)"], {
            stdio: ["ignore", "ignore", "inherit"],
          }).unref();
          process.exitCode = 1;
        `);
        const failure = yield* Effect.flip(actions.start("antigravity_google"));
        expect(failure.message).toContain(guidance);
        expect(failure.message).not.toContain("read the code");
        yield* assertProcessesClosed(h);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "classifies a native CLI proxy failure after reading the code and closes the login process",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        const { actions } = actionsFor(h);
        yield* h.useLoginFixture(`
          if (!process.argv.includes("--login")) process.exit(12);
          console.log("https://accounts.google.com/o/oauth2/auth?response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=synthetic-state");
          const lines = require("node:readline").createInterface({ input: process.stdin });
          lines.once("line", response => {
            if (response !== "4/fixture") process.exit(9);
            console.error("proxyconnect tcp: connection refused " + response);
            process.exitCode = 1;
            lines.close();
          });
        `);
        const attempt = yield* actions.start("antigravity_google");
        expect(attempt.authorizationResponseKind).toBe("code");
        expect(attempt.responseExpiresAt).toBeDefined();
        yield* attempt.submitAuthorizationCode!("4/fixture");
        const failure = yield* Effect.flip(attempt.waitForCompletion);
        expect(failure.message).toContain("proxy");
        expect(failure.message).not.toContain("4/fixture");
        expect(failure.afterSignIn).not.toBe(true);
        expect(h.launches.filter((launch) => launch.args.includes("--login"))).toHaveLength(1);
        yield* assertProcessesClosed(h);
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(windowsHost)(
    "advertises the host MCP channel and podcast writing before the ACP adapter loads",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        // ProviderSessionManager reads this before opening a session to decide on MCP credentials.
        expect(h.instance.orchestrationAdapter.mcpSessionInjection).toBe(true);
        // The registry advertises podcast writing from the presence of this operation.
        expect(typeof h.instance.textGeneration.generatePodcastText).toBe("function");
        expect(nativeLaunches(h)).toEqual([]);
      }).pipe(Effect.scoped),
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

  it.effect.skipIf(windowsHost)(
    "keeps sign-out available for a restored sign-in that a health check did not verify",
    () =>
      Effect.gen(function* () {
        const signedIn = yield* makeHarness();
        const { actions } = actionsFor(signedIn);
        yield* (yield* actions.start("antigravity_google")).waitForCompletion;
        const verified = yield* signedIn.instance.snapshot.getSnapshot;
        expect(verified.auth.status).toBe("authenticated");
        expect(verified.connection?.canDisconnect).toBe(true);

        // After a restart, the health check only initializes and cannot see the sign-in.
        const unchecked = yield* (yield* makeHarness()).instance.snapshot.getSnapshot;
        expect(unchecked.auth.status).toBe("unknown");
        const restored = mergeProviderSnapshot(verified, unchecked);
        expect(restored.auth.status).toBe("authenticated");
        expect(restored.connection?.canDisconnect).toBe(true);
      }).pipe(Effect.scoped),
  );

  for (const [operation, startupKind] of [
    ["sign-in", "native"],
    ["logout", "generation"],
    ["sign-in", "refresh"],
  ] as const) {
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
          // Sign-in completes when the account is usable. Wait for the same disposable
          // process to finish its model probes before asserting the complete request list.
          yield* assertProcessesClosed(h, nativeLaunches(h));
          const requests = yield* h.readRequests;
          expect(requests.map((request) => request.method)).toEqual(
            operation === "sign-in"
              ? [
                  "initialize",
                  "auth/login",
                  "session/new",
                  // The refresh after sign-in reads the other model's levels, then restores.
                  "session/set_config_option",
                  "session/set_config_option",
                ]
              : ["initialize", "auth/logout"],
          );
          h.controls.beforeAcquire = Effect.void;
          yield* h.refresh();
          expect(nativeLaunches(h)).toHaveLength(2);
          yield* assertProcessesClosed(h);
        }).pipe(Effect.scoped),
    );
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
});
