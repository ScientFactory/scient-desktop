// oxlint-disable effecttsgo/node-builtin-import -- reason not recorded before the move to Oxlint

import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import {
  ManagedScientAgentRuntime,
  resolveScientAgentArtifactPolicy,
} from "@scientfactory/provider-runtime";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as BackgroundPolicy from "../../background/BackgroundPolicy.ts";
import { ServerConfig } from "../../config.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import * as OmpExecutableGate from "../omp/OmpExecutableGate.ts";
import {
  resolveProviderStatusCachePath,
  writeProviderStatusCache,
} from "../providerStatusCache.ts";
import { ScientAgentDriver } from "./ScientAgentDriver.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import { layerConfigConsistentTestProviderHost } from "../testUtils/providerHost.ts";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ModelManifest from "../ModelManifest.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeJsonPath = Schema.decodeSync(Schema.fromJsonString(Schema.String));

const providerDependenciesLayer = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-scient-driver-managed-actions-",
}).pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  Layer.provideMerge(IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom))),
  Layer.provideMerge(ModelManifest.layerTest),
  Layer.provideMerge(ProviderLatestVersions.layer),
  Layer.provideMerge(McpProviderSessions.layer),
  Layer.provideMerge(Layer.succeed(HostProcess.Platform, "darwin")),
  Layer.provideMerge(Layer.succeed(HostProcess.Architecture, "arm64")),
  Layer.provideMerge(OmpExecutableGate.layer),
  Layer.provideMerge(
    Layer.succeed(
      ProviderEventLoggers.ProviderEventLoggers,
      ProviderEventLoggers.NoOpProviderEventLoggers,
    ),
  ),
  Layer.provideMerge(ServerSettingsService.layerTest()),
  Layer.provideMerge(
    Layer.mock(BackgroundPolicy.BackgroundPolicy)({
      shouldRunScopeWork: () => Effect.succeed(false),
    }),
  ),
  Layer.provideMerge(
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response('{"tag_name":"v18.3.1"}\n', {
              headers: { "content-type": "application/json" },
            }),
          ),
        ),
      ),
    ),
  ),
);
const testLayer = layerConfigConsistentTestProviderHost.pipe(
  Layer.provideMerge(providerDependenciesLayer),
);

/**
 * Installs a managed agent that answers `--runtime-info` and has no models. In the other modes the
 * read of what the build can do fails and only Scient's own check reads `--runtime-info`; with
 * `version-unknown` that check fails afterwards too, so it reports no version.
 */
const installAgent = Effect.fn("installAgent")(function* (
  mode: "works" | "capabilities-unread" | "version-unknown" = "works",
  version = "0.1.0",
) {
  const { baseDir } = yield* ServerConfig;
  const marker = NodePath.join(baseDir, "launched-paths.jsonl");
  // Read at each launch: the tests share one installed agent.
  const modeFile = NodePath.join(baseDir, "agent-mode");
  NodeFS.writeFileSync(modeFile, `${mode} ${version}`);
  // And one folder: a case reads only the launches it made itself.
  NodeFS.rmSync(marker, { force: true });
  const artifact = {
    ...resolveScientAgentArtifactPolicy({ platform: "darwin", arch: "arm64" })!,
    version: "0.1.0",
    url: "https://github.com/ScientFactory/scient-agent/releases/download/v0.1.0/scient-agent-darwin-arm64",
    checksum: { algorithm: "sha256" as const, digest: "a".repeat(64) },
    size: 1,
    catalogRevision: "scient:0.1.0:driver-fixture",
  };
  const script = `#!${process.execPath}
const fs = require("node:fs");
fs.appendFileSync(${encodeJson(marker)}, JSON.stringify(process.argv[1]) + "\\n");
const [mode, version] = fs.readFileSync(${encodeJson(modeFile)}, "utf8").split(" ");
if (process.argv.includes("--runtime-info") && (mode === "works" || process.env.SCIENT_AGENT_DISABLE_PLUGIN_HOOKS === "1")) {
  process.stdout.write(JSON.stringify({product:"scient-agent",version,upstream:{name:"oh-my-pi",version:"18.4.8"},rpcProtocolVersions:[1,2]}) + "\\n");
  process.exit(0);
}
process.stderr.write(mode === "version-unknown" ? "Broken.\\n" : "No models available.\\n");
process.exit(1);
`;
  const runtime = new ManagedScientAgentRuntime(baseDir, {
    download: async ({ destination }) => {
      NodeFS.mkdirSync(NodePath.dirname(destination), { recursive: true });
      NodeFS.writeFileSync(destination, "fixture");
    },
    verify: async () => undefined,
    materialize: async ({ destination, executablePath }) => {
      NodeFS.mkdirSync(destination, { recursive: true });
      const binary = NodePath.join(destination, executablePath);
      NodeFS.writeFileSync(binary, script, { mode: 0o755 });
      return binary;
    },
    smoke: async () => undefined,
  });
  yield* Effect.promise(() => runtime.install({ artifact, signal: new AbortController().signal }));
  return { baseDir, marker, artifact, runtime };
});

const AGENT_PLUGINS = { versions: ["1.1.0"], components: ["skills", "mcp", "hooks"] };

/** The first check after a restart, with a status saved for `version` that supported hooks. */
const firstCheckAfterRestart = Effect.fn("firstCheckAfterRestart")(function* (
  name: string,
  version: string | null,
) {
  const { baseDir, providerStatusCacheDir } = yield* ServerConfig;
  const instanceId = ProviderInstanceId.make(name);
  yield* writeProviderStatusCache({
    filePath: yield* resolveProviderStatusCachePath({
      cacheDir: providerStatusCacheDir,
      instanceId,
    }),
    provider: {
      instanceId,
      driver: ScientAgentDriver.driverKind,
      enabled: true,
      installed: true,
      version,
      status: "ready",
      auth: { status: "unknown" },
      checkedAt: "2026-12-26T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
      agentPlugins: AGENT_PLUGINS,
    },
  });
  const instance = yield* ScientAgentDriver.create({
    instanceId,
    displayName: "Scient test",
    enabled: true,
    environment: [],
    config: ScientAgentDriver.defaultConfig(),
  });
  return { instance, snapshot: yield* instance.snapshotForCwd!(baseDir) };
});

it.layer(testLayer)("ScientAgentDriver", (it) => {
  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "keeps the Agent Plugins support of the same build, and no other, when a check fails",
    () =>
      Effect.gen(function* () {
        yield* installAgent("capabilities-unread");
        const { instance, snapshot } = yield* firstCheckAfterRestart(
          "scient-saved-capabilities",
          "0.1.0",
        );
        expect(snapshot.version).toBe("0.1.0");
        expect(snapshot.agentPlugins).toEqual(AGENT_PLUGINS);

        // A later check that fails before it sees a version says nothing about another build.
        const { baseDir } = yield* installAgent("version-unknown");
        const failed = yield* instance.snapshotForCwd!(baseDir);
        expect(failed).toMatchObject({ installed: true, version: null });
        expect(failed.agentPlugins).toEqual(AGENT_PLUGINS);

        // Another build does, even when what it can do could not be read: the first is forgotten.
        yield* installAgent("capabilities-unread", "0.2.0");
        expect((yield* instance.snapshotForCwd!(baseDir)).version).toBe("0.2.0");
        yield* installAgent("version-unknown", "0.2.0");
        const later = yield* instance.snapshotForCwd!(baseDir);
        expect(later.version).toBeNull();
        expect(later.agentPlugins).toBeUndefined();
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "takes no saved Agent Plugins support for a build whose version it does not know",
    () =>
      Effect.gen(function* () {
        yield* installAgent("version-unknown");
        const { snapshot } = yield* firstCheckAfterRestart("scient-unversioned-capabilities", null);
        // Installed, but which build is unknown, and so is whether the saved support is its own.
        expect(snapshot).toMatchObject({ installed: true, version: null });
        expect(snapshot.agentPlugins).toBeUndefined();
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "launches a durably selected managed binary without a current catalog release",
    () =>
      Effect.gen(function* () {
        const { baseDir, marker, artifact, runtime } = yield* installAgent();
        const instance = yield* ScientAgentDriver.create({
          instanceId: ProviderInstanceId.make("scient-managed-launch"),
          displayName: "Scient test",
          enabled: true,
          environment: [],
          config: ScientAgentDriver.defaultConfig(),
        });
        const snapshot = yield* instance.snapshotForCwd!(baseDir);
        expect(snapshot.version).toBe("0.1.0");
        expect(snapshot.status).toBe("warning");
        expect(snapshot.message).toContain("has no models yet");
        expect(snapshot.connection?.runtime).toMatchObject({
          source: "scient_managed",
          managedVersion: "0.1.0",
        });
        const launched = NodeFS.readFileSync(marker, "utf8")
          .trim()
          .split("\n")
          .map((line) => decodeJsonPath(line));
        expect(launched.length).toBeGreaterThan(0);
        expect(new Set(launched)).toEqual(new Set([runtime.launchPath(artifact)]));
      }).pipe(Effect.scoped),
  );
});
