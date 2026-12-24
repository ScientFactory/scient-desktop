import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  type ConnectorAddInput,
  ConnectorId,
  ExtensionsError,
  type McpServerConfig,
  ProjectId,
  type ServerSettingsError,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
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

const settings = () =>
  settingsLayer.pipe(
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(ManagedPolicy.layerTest()),
    Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
    Layer.provideMerge(
      Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "scient-settings-move-" })),
    ),
  );

const http = (
  url: string,
  headers: ReadonlyArray<{ name: string; value: string; sensitive: boolean }> = [],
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
  patch: ServerSettingsPatch,
  options: {
    readonly add?: Effect.Effect<never, ExtensionsError>;
    /** Runs once the connector is added, before the entry is turned off. */
    readonly added?: Effect.Effect<unknown, ServerSettingsError, ServerSettingsService>;
  } = {},
) {
  const service = yield* ServerSettingsService;
  yield* service.updateSettings(patch);
  const asked: Array<ConnectorAddInput & { readonly serverName?: string }> = [];
  const calls: string[] = [];
  const connectors = {
    add: (input) =>
      Effect.gen(function* () {
        if (options.add) return yield* options.add;
        asked.push(input);
        if (options.added)
          yield* options.added.pipe(
            Effect.provideService(ServerSettingsService, service),
            Effect.orDie,
          );
        return { connector: { connectorId } as never, nextStep: "ready" as const };
      }),
    remove: () => Effect.sync(() => void calls.push("remove")),
    update: (input) => Effect.sync(() => void calls.push(`enabled ${input.enabled}`)),
  } satisfies Pick<ConnectorRuntimeShape, "add" | "remove" | "update">;
  const seen = Effect.map(service.getSettings, (all) => redactMcpServerSecrets(all).mcpServers);
  const move = (name: string, server?: McpServerConfig) =>
    Effect.flatMap(seen, (servers) =>
      moveSettingsServer(
        { name, server: server ?? servers[name]! },
        { settings: service, connectors },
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
      expect(calls).toEqual([]);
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
        [
          // Written as plain text, but named like a key.
          { name: "LOCAL_API_KEY", value: "k-1", sensitive: false },
          { name: "REGION", value: "eu", sensitive: false },
        ],
      );
      const { asked, calls, move } = yield* setup({
        mcpServers: { local: { ...local, enabled: false } },
      });
      yield* move("local");
      expect(asked[0]?.target).toEqual({
        type: "local-command",
        command: "npx",
        args: ["-y", "local-mcp"],
        environment: [
          { name: "LOCAL_API_KEY", value: "k-1", secret: true },
          { name: "REGION", value: "eu", secret: false },
        ],
      });
      expect(calls).toEqual(["enabled false"]);
    }).pipe(Effect.provide(settings())),
  );

  const project = ProjectId.make("project-a");
  const plain = http("https://docs.example/mcp");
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
      expect(calls).toEqual(["remove"]);
      expect((yield* saved).docs).toEqual(elsewhere);
      // Opened before that change: refused before anything is added.
      yield* Effect.flip(move("docs", opened));
      expect(asked).toHaveLength(1);
    }).pipe(Effect.provide(settings())),
  );
});
