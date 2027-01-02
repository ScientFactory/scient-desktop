import * as FetchHttpClient from "effect/http/FetchHttpClient";
// oxlint-disable effecttsgo/node-builtin-import -- CLI integration exercises Node HTTP and filesystem boundaries.
import { describe } from "vite-plus/test";
import * as ThreadCommandExecutor from "./orchestration-v2/ThreadCommandExecutor.ts";
import * as ProjectCloneTracker from "./project/ProjectCloneTracker.ts";
import * as NodeHttp from "node:http";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeChildProcess from "node:child_process";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import * as NetService from "@t3tools/shared/Net";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { DEFAULT_SIGNAL_EXPORT } from "@t3tools/shared/observability";
import * as OtelEnvironment from "@t3tools/shared/otelEnvironment";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as TestConsole from "effect/testing/TestConsole";
import * as Command from "effect/cli/Command";
import { makeCli } from "./binCli.ts";
import * as ServiceLauncherClient from "./cloud/serviceLauncherClient.ts";
import {
  SERVICE_LAUNCHER_CONTEXT_ENV,
  SERVICE_LAUNCHER_PROTOCOL,
} from "./cloud/serviceProtocol.ts";
import * as ServerConfig from "./config.ts";
import * as ServerEnvironment from "./environment/ServerEnvironment.ts";
import * as ProjectService from "./project/ProjectService.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as ThreadManagement from "./orchestration-v2/ThreadManagementService.ts";
import * as ProviderAdapterRegistryV2 from "./orchestration-v2/ProviderAdapterRegistry.ts";
import { layerWithRegistry as makeOrchestratorV2ReplayLayerWithRegistry } from "../testkit/ProviderReplayHarness.ts";
import { layerProjectService as ProjectServiceLayerLive } from "./orchestration-v2/runtimeLayer.ts";
import { layer as projectHttpApiLayer } from "./project/http.ts";
import * as ProjectEnrichmentService from "./project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "./project/ProjectFaviconResolver.ts";
import * as T3ProjectFileLoader from "./project/T3ProjectFileLoader.ts";
import * as ServerRuntimeStartup from "./serverRuntimeStartup.ts";
import { layerConfig as SqlitePersistenceLayerLive } from "./persistence/Sqlite.ts";
import * as RepositoryIdentityResolver from "./project/RepositoryIdentityResolver.ts";
import {
  makePersistedServerRuntimeState,
  persistServerRuntimeState,
} from "./serverRuntimeState.ts";
import * as WorkspacePaths from "./workspace/WorkspacePaths.ts";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import * as ServerSettings from "./serverSettings.ts";
import * as EnvironmentAuth from "./auth/EnvironmentAuth.ts";
import { layerAuthenticatedAuth as environmentAuthenticatedAuthLayer } from "./auth/http.ts";
import * as ManagedPolicy from "./policy/ManagedPolicy.ts";
import packageJson from "../package.json" with { type: "json" };

describe("Restored bin.test.ts", () => {
  const CliRuntimeLayer = Layer.mergeAll(
    ManagedPolicy.layerTest(),
    Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
    NetService.layer,
    FetchHttpClient.layer,
    ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
  );

  const DisconnectedLauncherChildLayer = Layer.mergeAll(
    Layer.succeed(HostProcess.Environment, {
      ...process.env,
      [SERVICE_LAUNCHER_CONTEXT_ENV]: JSON.stringify({
        protocol: SERVICE_LAUNCHER_PROTOCOL,
        childVersion: packageJson.version,
      }),
    }),
    Layer.succeed(ServiceLauncherClient.ServiceLauncherHostProcess, {
      connected: false,
      send: () => false,
      on: () => undefined,
      off: () => undefined,
    }),
  );

  class ProjectCliHttpApi extends HttpApi.make("environment").add(
    EnvironmentHttpApi.groups.projects,
  ) {}

  const connectCli = makeCli({ cloudEnabled: true });

  const runCli = (args: ReadonlyArray<string>, command = makeCli()) =>
    Effect.flatMap(command, (cli) => Command.runWith(cli, { version: "0.0.0" })(args));

  const runConnectCli = (args: ReadonlyArray<string>) => runCli(args, connectCli);

  const runCliWithRuntime = (args: ReadonlyArray<string>) =>
    runCli(args).pipe(Effect.provide(CliRuntimeLayer));

  const captureStdout = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const result = yield* effect;
      const output =
        (yield* TestConsole.logLines).findLast(
          (line): line is string => typeof line === "string",
        ) ?? "";
      return { result, output };
    }).pipe(Effect.provide(Layer.mergeAll(CliRuntimeLayer, TestConsole.layer)));

  const makeCliTestServerConfig = (baseDir: string) =>
    Effect.gen(function* () {
      const derivedPaths = yield* ServerConfig.deriveServerPaths(baseDir, undefined);
      return {
        logLevel: "Info",
        traceMinLevel: "Info",
        traceTimingEnabled: true,
        traceBatchWindowMs: 200,
        traceMaxBytes: 10 * 1024 * 1024,
        traceMaxFiles: 10,
        otlpTracesUrl: undefined,
        otlpMetricsUrl: undefined,
        otlpLogsUrl: undefined,
        otlpTracesExport: DEFAULT_SIGNAL_EXPORT,
        otlpMetricsExport: DEFAULT_SIGNAL_EXPORT,
        otlpLogsExport: DEFAULT_SIGNAL_EXPORT,
        otelEnvironment: OtelEnvironment.none,
        mode: "web",
        port: 0,
        host: "127.0.0.1",
        cwd: process.cwd(),
        baseDir,
        ...derivedPaths,
        staticDir: undefined,
        devUrl: undefined,
        devAllowedOrigins: [],
        noBrowser: true,
        startupPresentation: "browser",
        desktopBootstrapToken: undefined,
        autoBootstrapProjectFromCwd: false,
        logWebSocketEvents: false,
        tailscaleServeEnabled: false,
        tailscaleServePort: 443,
      } satisfies ServerConfig.ServerConfig["Service"];
    });

  const makeProjectPersistenceLayer = (config: ServerConfig.ServerConfig["Service"]) => {
    const database = SqlitePersistenceLayerLive.pipe(
      Layer.provide(ServerConfig.layer(config)),
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );
    const replay = makeOrchestratorV2ReplayLayerWithRegistry(
      { name: "project-cli" },
      ProviderAdapterRegistryV2.layerFromAdapters([]),
      { databaseLayer: database, runEffectWorker: false },
    );
    return Layer.mergeAll(
      ProjectServiceLayerLive,
      ProjectStore.layer,
      ProjectionStore.layer,
      ThreadManagement.layer.pipe(Layer.provide(replay)),
    ).pipe(
      Layer.provideMerge(ProjectEnrichmentService.layer),
      Layer.provideMerge(
        Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({ discard: () => Effect.void }),
      ),
      Layer.provideMerge(RepositoryIdentityResolver.layer),
      Layer.provideMerge(
        ProjectFaviconResolver.layer.pipe(
          Layer.provide(WorkspacePaths.layer),
          Layer.provide(T3ProjectFileLoader.layer),
        ),
      ),
      Layer.provideMerge(WorkspacePaths.layer),
      Layer.provideMerge(
        ServerSettings.layer.pipe(
          Layer.provide(Layer.merge(ServerSecretStore.layer, ManagedPolicy.layerTest())),
        ),
      ),
      Layer.provideMerge(database),
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      Layer.provide(ServerConfig.layer(config)),
      Layer.provide(ThreadCommandExecutor.layer),
    );
  };

  const readPersistedSnapshot = (baseDir: string) =>
    Effect.gen(function* () {
      const config = yield* makeCliTestServerConfig(baseDir);
      return yield* Effect.gen(function* () {
        const projects = yield* (yield* ProjectService.ProjectService).snapshot;
        const storedProjects = yield* (yield* ProjectStore.ProjectStoreV2).list({
          includeDeleted: true,
        });
        return {
          ...projects,
          projects: storedProjects.map(({ projectId, ...project }) => ({
            ...project,
            id: projectId,
          })),
        };
      }).pipe(Effect.provide(makeProjectPersistenceLayer(config)));
    });

  const makeProjectLookupFixture = Effect.fn("makeProjectLookupFixture")(function* () {
    const baseDir = NodeFS.mkdtempSync(
      NodePath.join(NodeOS.tmpdir(), "t3-cli-project-lookup-state-"),
    );
    const workspaceRoot = NodeFS.mkdtempSync(
      NodePath.join(NodeOS.tmpdir(), "t3-cli-project-lookup-git-"),
    );
    NodeChildProcess.execFileSync("git", ["init", "--initial-branch=main", workspaceRoot], {
      stdio: "ignore",
    });
    yield* runCliWithRuntime(["project", "add", workspaceRoot, "--base-dir", baseDir]);
    const snapshot = yield* readPersistedSnapshot(baseDir);
    const project = snapshot.projects.find(
      (candidate) => candidate.workspaceRoot === workspaceRoot,
    )!;
    assert.isDefined(project);
    return { baseDir, workspaceRoot, project };
  });

  it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))(
    "project lookup with unavailable workspaces",
    (it) => {
      // regression: 9cb40178a5 fix(cli): resolve projects with missing workspace directories (#9885)

      it.effect("preserves normalized paths and distinct symlink project entries", () =>
        Effect.gen(function* () {
          const { baseDir, workspaceRoot, project } = yield* makeProjectLookupFixture();
          const normalizedInput = `${workspaceRoot}${NodePath.sep}.`;
          yield* runCliWithRuntime([
            "project",
            "rename",
            normalizedInput,
            "Normalized",
            "--base-dir",
            baseDir,
          ]);
          const renamed = yield* readPersistedSnapshot(baseDir);
          assert.equal(
            renamed.projects.find((candidate) => candidate.id === project.id)!.title,
            "Normalized",
          );
          const aliasPath = `${workspaceRoot}-alias`;
          NodeFS.symlinkSync(workspaceRoot, aliasPath, "junction");
          // A path that resolves to a project's folder finds that project, as in T3.
          yield* runCliWithRuntime([
            "project",
            "rename",
            aliasPath,
            "Through alias",
            "--base-dir",
            baseDir,
          ]);
          const renamedThroughAlias = yield* readPersistedSnapshot(baseDir);
          assert.equal(
            renamedThroughAlias.projects.find((candidate) => candidate.id === project.id)!.title,
            "Through alias",
          );
          yield* runCliWithRuntime(["project", "add", aliasPath, "--base-dir", baseDir]);
          const added = yield* readPersistedSnapshot(baseDir);
          const aliasProject = added.projects.find(
            (candidate) => candidate.workspaceRoot === aliasPath,
          )!;
          assert.notEqual(aliasProject.id, project.id);
          yield* runCliWithRuntime([
            "project",
            "remove",
            `${aliasPath}${NodePath.sep}.`,
            "--base-dir",
            baseDir,
          ]);
          const after = yield* readPersistedSnapshot(baseDir);
          assert.isNotNull(
            after.projects.find((candidate) => candidate.id === aliasProject.id)!.deletedAt,
          );
          assert.isNull(after.projects.find((candidate) => candidate.id === project.id)!.deletedAt);
          assert.isTrue(NodeFS.existsSync(workspaceRoot));
        }),
      );
    },
  );

  const withLiveProjectCliServer = <A, E, R>(baseDir: string, run: () => Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const config = yield* makeCliTestServerConfig(baseDir);
      const routesLayer = HttpApiBuilder.layer(ProjectCliHttpApi).pipe(
        Layer.provide(projectHttpApiLayer),
        Layer.provide(
          Layer.succeed(ServerRuntimeStartup.ServerRuntimeStartup, {
            awaitCommandReady: Effect.void,
            markHttpListening: Effect.void,
            enqueueCommand: (operation) => operation,
          }),
        ),
        Layer.provide(environmentAuthenticatedAuthLayer),
        Layer.provide(ManagedPolicy.layerTest()),
      );
      const appLayer = HttpRouter.serve(routesLayer, {
        disableListenLog: true,
        disableLogger: true,
      }).pipe(
        Layer.provideMerge(
          EnvironmentAuth.layer.pipe(
            Layer.provideMerge(SqlitePersistenceLayerLive),
            Layer.provide(ServerEnvironment.layerIdentity),
            Layer.provide(ServerSecretStore.layer),
            Layer.provide(ManagedPolicy.layerTest()),
          ),
        ),
        Layer.provideMerge(makeProjectPersistenceLayer(config)),
        Layer.provideMerge(
          NodeHttpServer.layer(NodeHttp.createServer, {
            host: "127.0.0.1",
            port: 0,
          }),
        ),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        Layer.provide(ServerConfig.layer(config)),
      );

      return yield* Effect.scoped(
        Effect.gen(function* () {
          const server = yield* HttpServer.HttpServer;
          const address = server.address;
          if (typeof address === "string" || !("port" in address)) {
            assert.fail(`Expected TCP address, got ${address}`);
          }
          yield* persistServerRuntimeState({
            path: config.serverRuntimeStatePath,
            state: yield* makePersistedServerRuntimeState({
              config,
              port: address.port,
            }),
          });
          return yield* run();
        }).pipe(
          Effect.provide(
            Layer.mergeAll(appLayer, Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      );
    });

  it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("bin cli parsing", (it) => {
    it.effect("exposes the background service lifecycle but not T3's standalone install", () =>
      Effect.gen(function* () {
        const registered = new Set(
          (yield* makeCli()).subcommands
            .flatMap((group) => group.commands)
            .map((command) => command.name),
        );
        for (const command of [
          "service",
          "up",
          "status",
          "update",
          "__service-preflight",
          "__service-launcher",
        ]) {
          assert.isTrue(registered.has(command), command);
        }
        const { output } = yield* captureStdout(runCli(["service", "--help"]));
        for (const subcommand of ["install", "status", "uninstall"]) {
          assert.match(output, new RegExp(`\\b${subcommand}\\b`), subcommand);
        }
        const connect = yield* captureStdout(runConnectCli(["connect", "--help"]));
        assert.include(connect.output, "Same as `scient up --connect`.");

        for (const command of ["install", "uninstall"]) {
          assert.isFalse(registered.has(command), command);
          // The root accepts a positional cwd, so an unknown name alone is a
          // directory argument. --help exercises parsing without starting a server.
          const help = yield* captureStdout(
            runCli([command, "--help"], makeCli({ cloudEnabled: false })),
          );
          assert.include(help.output, "Run the Scient server.", command);
        }
      }),
    );

    it.effect("answers a staged update's service preflight as this Scient release", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "scient-service-preflight-" });
        const preflight = (launcherProtocol: number) =>
          captureStdout(
            runCli([
              "__service-preflight",
              "--database-path",
              path.join(baseDir, "statev2.sqlite"),
              "--launcher-protocol",
              String(launcherProtocol),
            ]),
          ).pipe(Effect.map(({ output }) => JSON.parse(output) as Record<string, unknown>));

        assert.deepEqual(yield* preflight(SERVICE_LAUNCHER_PROTOCOL), {
          status: "ready",
          version: packageJson.version,
          launcherProtocol: SERVICE_LAUNCHER_PROTOCOL,
        });
        const blocked = yield* preflight(0);
        assert.equal(blocked.status, "blocked");
        assert.include(String(blocked.reason), `Scient ${packageJson.version} requires protocol`);
      }).pipe(Effect.scoped),
    );

    // regression: 22f9f3058b [codex] Rebrand T3 Cloud as T3 Connect (#3011)

    it.effect("logs out of headless connect and removes the stored CLI authorization", () =>
      Effect.gen(function* () {
        const baseDir = NodeFS.mkdtempSync(
          NodePath.join(NodeOS.tmpdir(), "t3-cli-cloud-logout-test-"),
        );
        const { secretsDir } = yield* ServerConfig.deriveServerPaths(baseDir, undefined);
        const tokenPath = NodePath.join(secretsDir, "cloud-cli-oauth-token.bin");
        NodeFS.mkdirSync(secretsDir, { recursive: true });
        NodeFS.writeFileSync(tokenPath, "invalid persisted token");

        const { output } = yield* captureStdout(
          runConnectCli(["connect", "logout", "--base-dir", baseDir]),
        );

        assert.equal(
          output,
          "Signed out of Scient Connect locally.\nThe background service is managed separately with `scient service`.",
        );
        assert.isFalse(NodeFS.existsSync(tokenPath));
      }),
    );
    // regression: 499f1463d5 Split server CLI into focused submodules (#2545)

    it.effect(
      "executes auth pairing and session subcommands and redacts secrets from list output",
      () =>
        Effect.gen(function* () {
          const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-cli-auth-test-"));

          const createdOutput = yield* captureStdout(
            runCli(["auth", "pairing", "create", "--base-dir", baseDir, "--json"]),
          );
          const created = JSON.parse(createdOutput.output) as {
            readonly id: string;
            readonly credential: string;
          };
          const listedPairingOutput = yield* captureStdout(
            runCli(["auth", "pairing", "list", "--base-dir", baseDir, "--json"]),
          );
          const listedPairing = JSON.parse(listedPairingOutput.output) as ReadonlyArray<{
            readonly id: string;
            readonly credential?: string;
          }>;

          assert.isTrue(created.credential.length > 0);
          assert.equal(listedPairing.length, 1);
          assert.equal(listedPairing[0]?.id, created.id);
          assert.equal("credential" in (listedPairing[0] ?? {}), false);

          const issuedOutput = yield* captureStdout(
            runCli(["auth", "session", "issue", "--base-dir", baseDir, "--json"]),
          );
          const issued = JSON.parse(issuedOutput.output) as {
            readonly sessionId: string;
            readonly token: string;
            readonly scopes: ReadonlyArray<string>;
          };
          const listedSessionOutput = yield* captureStdout(
            runCli(["auth", "session", "list", "--base-dir", baseDir, "--json"]),
          );
          const listedSession = JSON.parse(listedSessionOutput.output) as ReadonlyArray<{
            readonly sessionId: string;
            readonly token?: string;
            readonly scopes: ReadonlyArray<string>;
          }>;

          assert.isTrue(issued.token.length > 0);
          assert.deepEqual(issued.scopes, [
            "orchestration:read",
            "orchestration:operate",
            "settings:write",
            "providers:manage",
            "environment:maintain",
            "preview:operate",
            "diagnostics:read",
            "terminal:read",
            "terminal:operate",
            "source-control:write",
            "filesystem:read",
            "filesystem:write",
            "relay:read",
            "access:read",
            "access:write",
            "relay:write",
          ]);
          assert.equal(listedSession.length, 1);
          assert.equal(listedSession[0]?.sessionId, issued.sessionId);
          assert.deepEqual(listedSession[0]?.scopes, issued.scopes);
          assert.equal("token" in (listedSession[0] ?? {}), false);
        }).pipe(Effect.provide(DisconnectedLauncherChildLayer)),
    );
    // regression: 499f1463d5 Split server CLI into focused submodules (#2545)

    it.effect(
      "routes project commands through a running server when runtime state is present",
      () =>
        Effect.gen(function* () {
          const baseDir = NodeFS.mkdtempSync(
            NodePath.join(NodeOS.tmpdir(), "t3-cli-projects-live-test-"),
          );
          const workspaceRoot = NodeFS.mkdtempSync(
            NodePath.join(NodeOS.tmpdir(), "t3-cli-projects-live-workspace-"),
          );

          yield* withLiveProjectCliServer(baseDir, () =>
            Effect.gen(function* () {
              yield* runCliWithRuntime([
                "project",
                "add",
                workspaceRoot,
                "--title",
                "Live Project",
                "--base-dir",
                baseDir,
              ]);
              const projects = yield* ProjectService.ProjectService;
              const readModel = yield* projects.snapshot;
              const addedProject = readModel.projects.find(
                (project) => project.workspaceRoot === workspaceRoot && project.deletedAt === null,
              );
              assert.isTrue(addedProject !== undefined);
              assert.equal(addedProject?.title, "Live Project");
            }),
          );
        }),
    );
  });
});
