import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { McpServerName } from "@t3tools/contracts/agentTools";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as McpSignInNotices from "../mcp/McpSignInNotices.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpSignIn from "./McpSignIn.ts";

const logs = {
  enabled: true,
  transport: { type: "http" as const, url: "https://logs.example/mcp", headers: [] },
};

/** Sign-in as Scient's server composes it: without T3's gateway or its sign-in store. */
const layerWithoutGateway = Effect.sync(() => {
  const layerSettings = ServerSettings.ServerSettingsService.layerTest({
    mcpServers: { logs },
  }).pipe(Layer.orDie);
  const layerCore = ProviderReplayHarness.layerWithRegistry(
    { name: "mcp-sign-in-without-gateway" },
    ProviderAdapterRegistry.layerFromAdapters([]),
    {
      databaseLayer: SqlitePersistence.layerMemory,
      runEffectWorker: false,
      layerServerSettings: layerSettings,
    },
  );
  const layerNotices = Layer.fresh(McpSignInNotices.layer).pipe(
    Layer.provide(
      Layer.mergeAll(
        layerCore,
        layerSettings,
        IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layer)),
      ),
    ),
  );
  return Layer.fresh(McpSignIn.layer).pipe(
    Layer.provide(
      Layer.mergeAll(
        McpProviderSessions.layer,
        layerNotices,
        layerSettings,
        layerCore,
        ProviderRegistry.layerEmpty,
      ),
    ),
  );
}).pipe(Layer.unwrap);

it.effect("lets a settings server be moved or removed without T3's gateway", () =>
  Effect.gen(function* () {
    const service = yield* McpSignIn.McpSignIn;
    const server = McpServerName.make("logs");
    // Forms sign out first, so a failure here would stop the save that follows.
    yield* service.gatewaySignOut({ server, expected: logs });
    const stale = { ...logs, transport: { ...logs.transport, url: "https://old.example/mcp" } };
    const refused = yield* Effect.flip(service.gatewaySignOut({ server, expected: stale }));
    assert.include(refused.detail, "changed elsewhere");
    assert.include((yield* Effect.flip(service.gatewaySignInStart({ server }))).server, "logs");
    // Nothing asked the server about a sign-in, so clients must learn that the gateway is off.
    const listed = yield* service.gatewayServers({});
    assert.isFalse(listed.enabled);
    assert.deepStrictEqual(
      listed.servers.map(({ name, unavailable }) => ({ name, unavailable })),
      [{ name: server, unavailable: "labs-off" as const }],
    );
  }).pipe(Effect.provide(layerWithoutGateway)),
);
