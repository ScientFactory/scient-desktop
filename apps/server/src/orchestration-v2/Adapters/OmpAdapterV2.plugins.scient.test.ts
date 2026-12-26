import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { EnvironmentId, ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as ServerConfig from "../../config.ts";
import { scriptedOmpRpc } from "../../provider/testUtils/scriptedOmpRpc.ts";
import { scientAgentTarget } from "../../provider/scient/ScientAgentTarget.ts";
import { makeOmpAdapterV2 } from "./OmpAdapterV2.ts";

import * as Routing from "../../scient/extensions/plugins/AgentPluginRouting.ts";
import { isReplacementRequested } from "../scient-provider/SessionRetirement.ts";
import type { ServerProvider } from "@t3tools/contracts/server";
const TestLayer = Layer.mergeAll(
  NodeServices.layer,
  Routing.layer,
  NodeCrypto.layer,
  Layer.succeed(HostProcess.Platform, "darwin"),
  IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
  McpProviderSessions.layer,
  ServerConfig.layerTest(process.cwd(), { prefix: "scient-omp-plugins-" }).pipe(
    Layer.provide(NodeServices.layer),
  ),
);

const plugin = {
  pluginId: "guard",
  root: "/packages/guard",
  data: "/data/guard",
  identity: { name: "guard", specVersion: "1.1.0" },
  digest: "first",
  connectorByServer: new Map(),
  hookEvents: ["Stop"],
};
const supported = {
  driver: "scient",
  agentPlugins: { versions: ["1.1.0"], components: ["hooks", "skills", "mcp"] },
} as unknown as ServerProvider;
const open = Effect.fnUntraced(function* (
  enabled: boolean,
  provider: Effect.Effect<ServerProvider> = Effect.succeed(supported),
) {
  const target = scientAgentTarget;
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const peer = scriptedOmpRpc({
    models: [],
    initial: { provider: "test", id: "selected" },
    version: "0.1.2",
  });
  const instanceId = ProviderInstanceId.make("scient-test");
  const threadId = ThreadId.make("hook-thread");
  const routing = yield* Routing.AgentPluginRouting;
  yield* routing.publish(enabled ? [plugin] : []);
  const plan = yield* routing.plan(provider);
  const sessions = yield* McpProviderSessions.McpProviderSessions;
  yield* sessions.set({
    threadId,
    providerInstanceId: instanceId,
    environmentId: EnvironmentId.make("test"),
    providerSessionId: "hook-session",
    endpoint: "http://127.0.0.1:43123/mcp",
    authorizationHeader: "Bearer synthetic",
    capabilities: new Set(["orchestration"]),
    connectors: [],
    agentPluginHooks: plan,
  });
  let launch: Parameters<typeof peer.makeProcess>[0] | undefined;
  const adapter = yield* makeOmpAdapterV2({
    target,
    instanceId,
    settings: { binaryPath: target.driverKind },
    environment: { SCIENT_AGENT_PLUGIN_DATA_DIRS: "stale" },
    homePath: path.join(config.stateDir, "home"),
    spawner: yield* ChildProcessSpawner.ChildProcessSpawner,
    fileSystem: fs,
    path,
    random: yield* SecureRandom.SecureRandom,
    serverConfig: config,
    idAllocator: yield* IdAllocator.IdAllocatorV2,
    continuations: { offer: () => Effect.void },
    makeProcess: (options) => {
      launch = options;
      return peer.makeProcess(options);
    },
  });
  const runtime = yield* adapter.openSession({
    threadId,
    providerSessionId: ProviderSessionId.make("hook-session"),
    modelSelection: { instanceId, model: "test/selected" },
    runtimePolicy: { cwd: config.stateDir, runtimeMode: "full-access", interactionMode: "default" },
  });
  return { launch, runtime, routing };
});
it.layer(TestLayer)("plugin launch policy", (it) => {
  it.effect(
    "hands hooks their data directories only, never the whole package or inherited roots",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { launch } = yield* open(true);
          assert.equal(
            launch?.env?.SCIENT_AGENT_PLUGIN_DATA_DIRS,
            JSON.stringify({ [plugin.root]: plugin.data }),
          );
          assert.isFalse(launch?.extraArgs?.includes("--plugin-dir") ?? false);
        }),
      ),
  );
  it.effect(
    "replaces an idle owner that started before the agent's first check after a restart",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          // Restored from the cache of a build that did not save what the agent supports.
          let known = { driver: "scient" } as unknown as ServerProvider;
          const { launch, runtime } = yield* open(
            true,
            Effect.sync(() => known),
          );
          assert.isUndefined(launch?.env?.SCIENT_AGENT_PLUGIN_DATA_DIRS);
          assert.isFalse(yield* runtime.pluginHooksChanged!);
          known = supported;
          assert.isTrue(yield* runtime.pluginHooksChanged!);
        }),
      ),
  );
  it.effect(
    "replaces an idle owner when hooks are installed, updated or turned off, not for other plugins",
    () =>
      Effect.gen(function* () {
        yield* Effect.gen(function* () {
          const { runtime, routing, launch } = yield* open(false);
          assert.isUndefined(launch?.env?.SCIENT_AGENT_PLUGIN_DATA_DIRS);
          yield* routing.publish([plugin]);
          assert.isFalse(yield* isReplacementRequested(runtime));
          assert.isTrue(yield* runtime.pluginHooksChanged!);
        }).pipe(Effect.scoped);
        yield* Effect.gen(function* () {
          const { runtime, routing } = yield* open(true);
          yield* routing.publish([plugin, { ...plugin, root: "/other", hookEvents: [] }]);
          assert.isFalse(yield* isReplacementRequested(runtime));
          assert.isFalse(yield* runtime.pluginHooksChanged!);
          for (const next of [[{ ...plugin, digest: "second" }], []]) {
            yield* routing.publish([plugin]);
            assert.isFalse(yield* runtime.pluginHooksChanged!);
            yield* routing.publish(next);
            assert.isFalse(yield* isReplacementRequested(runtime));
            assert.isTrue(yield* runtime.pluginHooksChanged!);
          }
        }).pipe(Effect.scoped);
      }),
  );
});
