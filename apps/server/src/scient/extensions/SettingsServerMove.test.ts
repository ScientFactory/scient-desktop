import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  type ConnectorAddInput,
  ConnectorId,
  ExtensionsError,
} from "@t3tools/contracts/scient/extensions";
import type { McpServerConfig } from "@t3tools/contracts/agentTools";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId, ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ServerSettingsError, ServerSettingsPatch } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as SqlClient from "effect/sql/SqlClient";
import * as Layer from "effect/Layer";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import { redactMcpServerSecrets } from "../../mcpServerSecrets.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import { layer as settingsLayer, ServerSettingsService } from "../../serverSettings.ts";
import type { ConnectorRuntimeShape } from "./ExtensionsServices.ts";
import { moveSettingsServer } from "./SettingsServerMove.ts";

const connectorId = ConnectorId.make("con_moved_fixture");

const settings = (locked?: McpServerConfig) =>
  settingsLayer.pipe(
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(
      ManagedPolicy.layerTest(
        locked && {
          schemaVersion: 1,
          organization: "Example",
          settings: { mcpServers: { locked: true, value: { docs: locked } } },
        },
      ),
    ),
    Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
    Layer.provideMerge(
      Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "scient-settings-move-" })),
    ),
  );

const http = (
  url: string,
  headers: ReadonlyArray<{
    name: string;
    value: string;
    sensitive: boolean;
    valueRedacted?: boolean;
  }> = [],
  oauth?: Extract<McpServerConfig["transport"], { type: "http" }>["oauth"],
): McpServerConfig => ({
  enabled: true,
  transport: { type: "http", url, headers, ...(oauth === undefined ? {} : { oauth }) },
});
const stdio = (
  command: string,
  args: ReadonlyArray<string>,
  env: ReadonlyArray<{ name: string; value: string; sensitive: boolean }> = [],
): McpServerConfig => ({ enabled: true, transport: { type: "stdio", command, args, env } });

/** Saves `mcpServers`, then moves `name` as a client that sees it now would. */
const setup = Effect.fn("setup")(function* (
  patch: ServerSettingsPatch | undefined,
  options: {
    readonly providers?: readonly ServerProvider[];
    readonly activationFails?: boolean;
    readonly afterSwitch?: ServerSettingsPatch;
    readonly add?: Effect.Effect<never, ExtensionsError>;
    /** Runs once the connector is added, before the entry is turned off. */
    readonly added?: Effect.Effect<unknown, ServerSettingsError, ServerSettingsService>;
  } = {},
) {
  const service = yield* ServerSettingsService;
  const sql = yield* SqlClient.SqlClient;
  if (patch) yield* service.updateSettings(patch);
  const asked: Array<ConnectorAddInput & { readonly serverName?: string }> = [];
  const calls: string[] = [];
  const connectors = {
    add: (input, move) =>
      Effect.gen(function* () {
        if (options.add) return yield* options.add;
        asked.push(input);
        if (options.added)
          yield* options.added.pipe(
            Effect.provideService(ServerSettingsService, service),
            Effect.orDie,
          );
        if (move) {
          yield* move.turnOff;
          if (options.afterSwitch)
            yield* service.updateSettings(options.afterSwitch).pipe(Effect.orDie);
          if (options.activationFails)
            return yield* new ExtensionsError({ reason: "not-found", message: "Gone." });
          calls.push("publish " + move.enabled);
        }
        return {
          connector: { connectorId, enabled: move?.enabled ?? true } as never,
          nextStep: "ready" as const,
        };
      }),
  } satisfies Pick<ConnectorRuntimeShape, "add">;
  const seen = Effect.map(service.getSettings, (all) => redactMcpServerSecrets(all).mcpServers);
  const move = (name: string, server?: McpServerConfig) =>
    Effect.flatMap(seen, (servers) =>
      moveSettingsServer(
        { name, server: server ?? servers[name]! },
        { settings: service, connectors, sql, providers: Effect.succeed(options.providers ?? []) },
      ),
    );
  const saved = Effect.map(service.getSettings, (all) => all.mcpServers);
  return { service, asked, calls, move, saved, seen };
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("moving a settings server", (it) => {
  it.effect("adds a connector with its name and keys, then turns the entry off and keeps it", () =>
    Effect.gen(function* () {
      const tracker = http("https://tracker.example/mcp", [
        { name: "Authorization", value: "Bearer t-1", sensitive: true },
        { name: "X-Org", value: "acme", sensitive: false },
      ]);
      const { asked, calls, move, saved } = yield* setup({ mcpServers: { tracker } });
      yield* move("tracker");
      expect(asked).toEqual([
        {
          target: { type: "url", url: "https://tracker.example/mcp" },
          displayName: "tracker",
          serverName: "tracker",
          credential: { type: "entered", strategy: "bearer", value: "t-1" },
          headers: [{ name: "X-Org", value: "acme", secret: false }],
        },
      ]);
      expect(calls).toEqual(["publish true"]);
      // Going back needs only Turn on: the key is still there.
      expect((yield* saved).tracker).toMatchObject({
        enabled: false,
        transport: { headers: [{ value: "Bearer t-1" }, { value: "acme" }] },
      });
    }).pipe(Effect.provide(settings())),
  );

  it.effect("moves a command, keeping a server that was off turned off", () =>
    Effect.gen(function* () {
      const local = stdio(
        "npx",
        ["-y", "local-mcp"],
        [{ name: "REGION", value: "eu", sensitive: false }],
      );
      const { asked, calls, move } = yield* setup({
        mcpServers: { local: { ...local, enabled: false } },
      });
      expect((yield* move("local")).connector.enabled).toBe(false);
      expect(asked[0]?.target).toEqual({
        type: "local-command",
        command: "npx",
        args: ["-y", "local-mcp"],
        environment: [{ name: "REGION", value: "eu", secret: false }],
      });
      expect(calls).toEqual(["publish false"]);
    }).pipe(Effect.provide(settings())),
  );

  const project = ProjectId.make("project-a");
  const plain = http("https://docs.example/mcp");
  const key = (value: string) =>
    http("https://docs.example/mcp", [
      { name: "Authorization", value, sensitive: true, valueRedacted: true },
    ]);
  const opencode = ProviderInstanceId.make("external");
  const agent = (driver: string) =>
    ({
      driver: ProviderDriverKind.make(driver),
      enabled: true,
      instanceId: opencode,
      displayName: "My agent",
    }) as ServerProvider;
  it.effect("restores a hand-written key even when the settings write moved it into storage", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { settingsPath } = yield* ServerConfig.ServerConfig;
      const docs = http("https://docs.example/mcp", [
        { name: "Authorization", value: "Bearer inline", sensitive: true },
      ]);
      yield* fs.writeFileString(settingsPath, JSON.stringify({ mcpServers: { docs } }));
      const { move, saved } = yield* setup(undefined, { activationFails: true });
      expect((yield* Effect.flip(move("docs"))).message).toBe("Gone.");
      expect((yield* saved).docs).toMatchObject(docs);
    }).pipe(Effect.provide(settings())),
  );
  it.effect("refuses managed settings before adding anything", () =>
    Effect.gen(function* () {
      const { move, asked } = yield* setup({});
      expect((yield* Effect.flip(move("docs"))).message).toContain("managed");
      expect(asked).toEqual([]);
    }).pipe(Effect.provide(settings(plain))),
  );
  it.effect("checks switches in active and archived threads before adding", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { move, asked } = yield* setup({ mcpServers: { docs: plain } });
      for (const on of [false, true]) {
        const payload = JSON.stringify({ toolOverrides: { mcpServers: { docs: on } } });
        yield* sql`INSERT OR REPLACE INTO orchestration_v2_projection_threads
          (thread_id, project_id, title, default_provider,runtime_mode,interaction_mode,created_at,updated_at,archived_at,payload_json)
          VALUES ('a','p','','codex','full-access','default','','',${on ? "archived" : null},${payload})`;
        expect((yield* Effect.flip(move("docs"))).message).toContain("thread");
      }
      expect(asked).toEqual([]);
    }).pipe(Effect.provide(settings())),
  );
  it.effect("refuses names in use and agents that would lose the server", () =>
    Effect.gen(function* () {
      const native = yield* setup(
        { mcpServers: { docs: plain } },
        { providers: [{ ...agent("codex"), mcpServers: [{ name: "docs", status: "connected" }] }] },
      );
      expect((yield* Effect.flip(native.move("docs"))).message).toContain("My agent");
      const external = yield* setup(
        {
          mcpServers: { docs: plain },
          providerInstances: {
            [opencode]: {
              driver: ProviderDriverKind.make("opencode"),
              enabled: true,
              config: { serverUrl: "https://external.example" },
            },
          },
        },
        { providers: [agent("opencode")] },
      );
      expect((yield* Effect.flip(external.move("docs"))).message).toContain("My agent");
      expect([...native.asked, ...external.asked]).toEqual([]);
    }).pipe(Effect.provide(settings())),
  );
  it.effect(
    "rejects a rotated key or new project switch and restores after failed activation",
    () =>
      Effect.gen(function* () {
        const before = key("Bearer first");
        const after = key("Bearer second");
        for (const patch of [
          { mcpServers: { docs: after } },
          { projectSettingsOverrides: { [project]: { mcpServers: { docs: { enabled: false } } } } },
        ]) {
          const { move, saved, calls } = yield* setup(
            { mcpServers: { docs: before } },
            {
              added: Effect.flatMap(ServerSettingsService, (service) =>
                service.updateSettings(patch),
              ),
            },
          );
          expect((yield* Effect.flip(move("docs"))).message).toContain("changed");
          expect((yield* saved).docs).toEqual(patch.mcpServers?.docs ?? before);
          expect(calls).toEqual([]);
        }
        const { move, saved } = yield* setup(
          { mcpServers: { docs: before }, projectSettingsOverrides: { [project]: null } },
          { activationFails: true },
        );
        expect((yield* Effect.flip(move("docs"))).message).toContain("Gone");
        expect((yield* saved).docs).toEqual(before);
        const changed = { ...after, enabled: false };
        const interrupted = yield* setup(
          { mcpServers: { docs: before } },
          { activationFails: true, afterSwitch: { mcpServers: { docs: changed } } },
        );
        expect((yield* Effect.flip(interrupted.move("docs"))).message).toContain("back on");
        expect((yield* interrupted.saved).docs).toEqual(changed);
      }).pipe(Effect.provide(settings())),
  );
  it.effect("keeps incompatible commands, mixed sign-in and service conflicts in settings", () =>
    Effect.gen(function* () {
      for (const docs of [
        stdio("node", ["${user_config.mode}"]),
        stdio("node", [" padded"]),
        stdio("node", [], [{ name: "NO_PROXY", value: "internal", sensitive: false }]),
        stdio("node", [], [{ name: "LOCAL_API_KEY", value: "k-1", sensitive: false }]),
        stdio("node", [], [{ name: "REGION", value: "k-1", sensitive: true }]),
        stdio("node", [], [{ name: "REGION", value: "eu ", sensitive: false }]),
        http(
          "https://a.example",
          [{ name: "Authorization", value: "Bearer test", sensitive: true }],
          { clientId: "my-client" },
        ),
        http("https://DOCS.example:443/mcp#other"),
      ]) {
        const { move, saved, asked } = yield* setup({ mcpServers: { docs, other: plain } });
        expect((yield* Effect.flip(move("docs"))).message).toBeTruthy();
        expect(asked).toEqual([]);
        expect((yield* saved).docs?.enabled).toBe(true);
      }
    }).pipe(Effect.provide(settings())),
  );
  it.effect.each<[string, ServerSettingsPatch, string]>([
    [
      "a value from the environment",
      {
        mcpServers: {
          docs: http("https://docs.example/mcp", [
            { name: "X-Key", value: "${DOCS:-a}", sensitive: false },
          ]),
        },
      },
      "environment variable",
    ],
    [
      "a project's own setting",
      {
        mcpServers: { docs: plain },
        projectSettingsOverrides: { [project]: { mcpServers: { docs: { enabled: false } } } },
      },
      "project",
    ],
    [
      "the same name turned off in the agents",
      { mcpServers: { docs: plain }, disabledAgentMcpServers: ["docs"] },
      "turned off",
    ],
    [
      "a named sign-in server",
      {
        mcpServers: {
          docs: http("https://docs.example/mcp", [], {
            clientId: "c",
            issuer: "https://login.example",
          }),
        },
      },
      "sign-in server",
    ],
  ])("leaves a server with %s working as it is", ([, patch, reason]) =>
    Effect.gen(function* () {
      const { asked, move, saved } = yield* setup(patch);
      const refused = yield* Effect.flip(move("docs"));
      expect(refused.message).toContain(reason);
      expect(asked).toEqual([]);
      expect((yield* saved).docs?.enabled).toBe(true);
    }).pipe(Effect.provide(settings())),
  );

  it.effect("changes nothing when the connector can't be added", () =>
    Effect.gen(function* () {
      const { move, saved } = yield* setup(
        { mcpServers: { docs: plain } },
        { add: Effect.fail(new ExtensionsError({ reason: "unreachable", message: "No answer." })) },
      );
      expect((yield* Effect.flip(move("docs"))).message).toBe("No answer.");
      expect((yield* saved).docs).toEqual(plain);
    }).pipe(Effect.provide(settings())),
  );

  it.effect("removes the connector again when the entry changed meanwhile, from any client", () =>
    Effect.gen(function* () {
      const elsewhere = http("https://new.example/mcp");
      const { asked, calls, move, saved, seen } = yield* setup(
        { mcpServers: { docs: plain } },
        {
          added: Effect.flatMap(ServerSettingsService, (service) =>
            service.updateSettings({ mcpServers: { docs: elsewhere } }),
          ),
        },
      );
      const opened = (yield* seen).docs!;
      expect((yield* Effect.flip(move("docs"))).message).toContain("changed in settings");
      expect(calls).toEqual([]);
      expect((yield* saved).docs).toEqual(elsewhere);
      // Opened before that change: refused before anything is added.
      yield* Effect.flip(move("docs", opened));
      expect(asked).toHaveLength(1);
    }).pipe(Effect.provide(settings())),
  );
});
