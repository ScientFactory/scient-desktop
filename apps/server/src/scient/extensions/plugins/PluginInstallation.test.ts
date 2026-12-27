// oxlint-disable effecttsgo/node-builtin-import -- Tests build packages on disk and run a real MCP server.
/**
 * What an installed plugin owns, and what the person chose for it, over every way a plugin changes.
 * The plugin registry runs with the real connector runtime, on real files.
 */
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  type ConnectorId,
  type ConnectorSummary,
  ExtensionsError,
} from "@t3tools/contracts/scient/extensions";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";

import * as ServerSecretStore from "../../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../../config.ts";
import { type ProjectRow, ProjectStoreV2 } from "../../../orchestration-v2/ProjectStore.ts";
import { AccountVault, makeAccountVault } from "../../accounts/AccountVault.ts";
import { noKeychain } from "../../accounts/Accounts.testkit.ts";
import * as AccountsConnectorCredentials from "../../accounts/AccountsConnectorCredentials.ts";
import * as LocalDuplexProcess from "../../execution/LocalDuplexProcess.ts";
import * as ScientSkillPolicy from "../../skills/ScientSkillPolicy.ts";
import * as ScientSkillRegistry from "../../skills/ScientSkillRegistry.ts";
import { makeConnectorRuntime } from "../connectors/ConnectorRuntime.ts";
import { CONNECTOR_STATE_FILE } from "../connectors/ConnectorStateStore.ts";
import {
  ConnectorRuntime,
  ScientPluginRegistry,
  type ConnectorRuntimeShape,
} from "../ExtensionsServices.ts";
import { withFailingWrites } from "../FailingWrites.testkit.ts";
import * as AgentPluginRouting from "./AgentPluginRouting.ts";
import * as PluginConnectorEligibility from "./PluginConnectorEligibility.ts";
import * as PluginRegistry from "./ScientPluginRegistry.ts";

const temporaryRoots: string[] = [];
const temporaryDirectory = (prefix: string) =>
  Effect.promise(async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), prefix));
    temporaryRoots.push(root);
    return root;
  });
afterEach(async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((root) => NodeFSP.rm(root, { recursive: true, force: true, maxRetries: 3 })),
  );
});

/** A service that answers at every path without a sign-in. */
let base = "";
const service = NodeHttp.createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => (body += chunk));
  request.on("end", () => {
    const { id } = JSON.parse(body || "{}") as { id?: number };
    response.writeHead(id === undefined ? 202 : 200, { "content-type": "application/json" });
    response.end(
      id === undefined
        ? undefined
        : JSON.stringify({
            jsonrpc: "2.0",
            id,
            result: {
              protocolVersion: "2025-11-25",
              capabilities: { tools: {} },
              serverInfo: { name: "lab", version: "1" },
              tools: [],
            },
          }),
    );
  });
});
beforeAll(async () => {
  await new Promise<void>((resolve) => service.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(service.address() as { port: number }).port}`;
});
afterAll(async () => {
  service.closeAllConnections();
  await new Promise<void>((resolve) => service.close(() => resolve()));
});

const PROJECT = ProjectId.make("project-a");
const CODEX = ProviderInstanceId.make("codex");
const project: ProjectRow = {
  projectId: PROJECT,
  title: PROJECT,
  hasCustomTitle: false,
  workspaceRoot: "/work/project-a",
  defaultModelSelection: null,
  defaultThreadEnvMode: null,
  pinnedAt: null,
  archivedAt: null,
  autoPull: false,
  faviconPath: null,
  projectIcon: null,
  scripts: [],
  trackedFolders: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  deletedAt: null,
};

/** A server's path at the service, or its arguments when Scient runs it. */
type Servers = Readonly<Record<string, string | ReadonlyArray<string>>>;

const writePackage = (input: {
  readonly servers?: Servers;
  readonly id?: string;
  readonly version?: string;
  readonly author?: string | object | undefined;
  readonly repository?: string | undefined;
  readonly into?: string;
}) =>
  Effect.gen(function* () {
    const root = input.into ?? (yield* temporaryDirectory("scient-package-"));
    const schemas = "https://agent-plugins.org/schemas/1.1.0";
    const files = {
      "plugin.json": {
        $schema: `${schemas}/plugin.schema.json`,
        name: input.id ?? "lab",
        ...(input.version === undefined ? {} : { version: input.version }),
        ...(input.author === undefined
          ? {}
          : { author: typeof input.author === "string" ? { name: input.author } : input.author }),
        ...(input.repository === undefined ? {} : { repository: input.repository }),
      },
      "mcp.json": {
        $schema: `${schemas}/mcp.schema.json`,
        mcpServers: Object.fromEntries(
          Object.entries(input.servers ?? {}).map(([name, at]) => [
            name,
            typeof at === "string"
              ? { type: "streamable-http", url: `${base}${at}` }
              : { type: "stdio", command: "node", args: at },
          ]),
        ),
      },
    };
    yield* Effect.promise(async () => {
      for (const [name, value] of Object.entries(files))
        await NodeFSP.writeFile(NodePath.join(root, name), JSON.stringify(value));
    });
    return root;
  });

const lab = (version: string, servers: Servers) =>
  writePackage({ version, servers, author: "Lab" });

interface Faults {
  /** Connector clean-up fails. */
  cleanup?: boolean;
  /** Runs before a connector is added or moved for a plugin. */
  beforeChange?: Effect.Effect<void>;
}

/** Runs `use` in one start of a server that keeps its state in `baseDir`. */
const makeServer = Effect.map(temporaryDirectory("scient-plugins-state-"), (baseDir) => {
  const faults: Faults = {};
  const failing = (shape: ConnectorRuntimeShape): ConnectorRuntimeShape => {
    const cleanup =
      <Args extends ReadonlyArray<unknown>, A>(
        run: (...args: Args) => Effect.Effect<A, ExtensionsError>,
      ) =>
      (...args: Args) =>
        faults.cleanup === true
          ? Effect.fail(new ExtensionsError({ reason: "state-unavailable", message: "Busy." }))
          : run(...args);
    const gated =
      <Args extends ReadonlyArray<unknown>, A>(
        run: (...args: Args) => Effect.Effect<A, ExtensionsError>,
      ) =>
      (...args: Args) =>
        Effect.andThen(
          Effect.suspend(() => faults.beforeChange ?? Effect.void),
          Effect.suspend(() => run(...args)),
        );
    return {
      ...shape,
      ...Object.fromEntries(
        Object.entries({
          remove: (input: Parameters<ConnectorRuntimeShape["remove"]>[0]) =>
            input.removedBy === "plugin" ? cleanup(shape.remove)(input) : shape.remove(input),
          forgetRemoved: cleanup(shape.forgetRemoved),
          // How a plugin's connectors went before.
          removeByPlugin: cleanup(
            (shape as unknown as { removeByPlugin: ConnectorRuntimeShape["forgetRemoved"] })
              .removeByPlugin,
          ),
          addFromPlugin: gated(shape.addFromPlugin),
          followPlugin: gated(shape.followPlugin),
        }).filter(([name]) => name in shape),
      ),
    };
  };
  const vault = Layer.effect(
    AccountVault,
    Effect.gen(function* () {
      return yield* makeAccountVault(
        yield* ServerSecretStore.ServerSecretStore,
        (yield* ServerConfig.ServerConfig).stateDir,
        noKeychain,
      );
    }),
  );
  const layer = PluginRegistry.layer.pipe(
    Layer.provideMerge(AgentPluginRouting.layer),
    Layer.provideMerge(
      Layer.effect(
        ConnectorRuntime,
        Effect.gen(function* () {
          const { stateDir } = yield* ServerConfig.ServerConfig;
          return failing(yield* makeConnectorRuntime({ stateDir }));
        }),
      ),
    ),
    Layer.provideMerge(ScientSkillRegistry.layer),
    Layer.provideMerge(ScientSkillPolicy.layer),
    Layer.provideMerge(PluginConnectorEligibility.layer),
    Layer.provideMerge(AccountsConnectorCredentials.layer),
    Layer.provideMerge(vault),
    Layer.provideMerge(
      Layer.succeed(ProjectStoreV2, {
        get: () => Effect.succeedNone,
        list: () => Effect.succeed([project]),
      } as unknown as ProjectStoreV2["Service"]),
    ),
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), baseDir)),
    Layer.provideMerge(LocalDuplexProcess.layer),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer)),
    Layer.orDie,
  );
  return {
    faults,
    run: <A, E>(use: Effect.Effect<A, E, Layer.Success<typeof layer>>) =>
      use.pipe(Effect.provide(layer), Effect.scoped),
  };
});

const registry = <A, E, R>(
  use: (service: ScientPluginRegistry["Service"]) => Effect.Effect<A, E, R>,
) => Effect.flatMap(ScientPluginRegistry, use);
const runtime = <A, E, R>(use: (service: ConnectorRuntimeShape) => Effect.Effect<A, E, R>) =>
  Effect.flatMap(ConnectorRuntime, use);

const install = (path: string) => registry((service) => service.install({ path }));
const uninstall = registry((service) => service.remove({ pluginId: "lab" }));
const turn = (enabled: boolean) =>
  registry((service) => service.setEnabled({ pluginId: "lab", enabled }));
/** Installs over another plugin of the name, as the person confirms it. */
const replaceWith = (path: string) =>
  Effect.gen(function* () {
    const refusal = yield* Effect.flip(install(path));
    yield* registry((service) =>
      service.install({ path, replace: refusal.sameNamePlugin!.revision }),
    );
  });

const live = Effect.map(
  runtime((service) => service.listStored()),
  ({ connectors }) => connectors.filter(({ source }) => source.type === "plugin"),
);
const named = (name: string) =>
  Effect.map(live, (connectors) => connectors.find(({ displayName }) => displayName === name));
const update = (input: Parameters<ConnectorRuntimeShape["update"]>[0]) =>
  runtime((service) => service.update(input));
const removeByHand = (connectorId: ConnectorId) =>
  runtime((service) => service.remove({ connectorId }));
const diagnostics = Effect.map(
  registry((service) => service.list()),
  (listed) => listed.diagnostics.map(({ message }) => message),
);

const readState = (file: string) =>
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig.ServerConfig;
    return yield* Effect.promise(() =>
      NodeFSP.readFile(NodePath.join(stateDir, file), "utf8").then(JSON.parse),
    );
  });
const editState = (file: string, edit: (state: any) => void) =>
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const state = yield* readState(file);
    edit(state);
    yield* Effect.promise(() =>
      NodeFSP.writeFile(NodePath.join(stateDir, file), JSON.stringify(state)),
    );
  });

/** Every connector of a plugin is noted by exactly one installed plugin, once. */
const expectOneOwnerEach = Effect.gen(function* () {
  const { plugins } = yield* readState("scient-plugins.json");
  const owned = plugins.flatMap((plugin: any) =>
    plugin.connectors.map((entry: any) => entry.connectorId),
  );
  expect(new Set(owned).size).toBe(owned.length);
  for (const { connectorId } of yield* live) expect(owned).toContain(connectorId);
});

describe("an installed plugin's connectors", () => {
  it.live("belong to their own installation, whatever clean-up could not remove", () =>
    Effect.gen(function* () {
      const { faults, run } = yield* makeServer;
      const first = yield* writePackage({ author: "One", version: "1.0.0", servers: { a: "/a" } });
      const second = yield* writePackage({ author: "Two", version: "1.0.0" });
      const later = yield* writePackage({ author: "Two", version: "2.0.0", servers: { a: "/a" } });
      faults.cleanup = true;
      const old = yield* run(
        Effect.gen(function* () {
          yield* install(first);
          const { connectorId } = (yield* named("a"))!;
          yield* update({
            connectorId,
            headers: [{ name: "X-Key", value: "synthetic-key-of-one", secret: true }],
          });
          yield* replaceWith(second);
          return connectorId;
        }),
      );
      yield* run(
        Effect.gen(function* () {
          yield* install(later);
          const own = (yield* live).filter(({ enabled }) => enabled);
          expect(own).toMatchObject([{ displayName: "a", url: `${base}/a` }]);
          expect(own[0]!.connectorId).not.toBe(old);
          expect(own[0]!.headers).toBeUndefined();
        }),
      );
      // What was left goes once it can.
      faults.cleanup = false;
      yield* run(
        Effect.gen(function* () {
          expect((yield* live).map(({ connectorId }) => connectorId)).not.toContain(old);
          expect(yield* diagnostics).toEqual([]);
          yield* expectOneOwnerEach;
        }),
      );
    }),
  );

  it.live("are matched one to one, live ones first, when addresses were exchanged", () =>
    Effect.gen(function* () {
      const { run } = yield* makeServer;
      const both = yield* lab("1.0.0", { a: "/a", b: "/b" });
      const onlyB = yield* lab("2.0.0", { b: "/b" });
      const again = yield* lab("3.0.0", { a: "/a", b: "/b" });
      yield* run(
        Effect.gen(function* () {
          yield* install(both);
          const [a, b] = [(yield* named("a"))!, (yield* named("b"))!];
          yield* removeByHand(b.connectorId);
          yield* update({ connectorId: a.connectorId, url: `${base}/b` });
          // One that could not be saved leaves it all as it was.
          const before = yield* live;
          for (const path of [both, onlyB])
            yield* Effect.flip(withFailingWrites("scient-plugins.json", install(path)));
          expect(yield* live).toEqual(before);
          yield* install(both);
          yield* expectOneOwnerEach;
          yield* install(onlyB);
          yield* expectOneOwnerEach;
          expect(yield* live).toMatchObject([{ url: `${base}/b`, enabled: true }]);
          yield* install(again);
          yield* expectOneOwnerEach;
          expect((yield* live).map(({ url }) => url).toSorted()).toEqual([
            `${base}/a`,
            `${base}/b`,
          ]);
          const { plugins } = yield* registry((service) => service.list());
          expect(plugins.find(({ pluginId }) => pluginId === "lab")?.agentPlugin?.notes).toEqual(
            [],
          );
        }),
      );
      // A record that an earlier version left with one connector for two servers.
      yield* run(
        editState("scient-plugins.json", ({ plugins: [plugin] }) => {
          plugin.connectors[1].connectorId = plugin.connectors[0].connectorId;
        }),
      );
      yield* run(
        Effect.gen(function* () {
          yield* turn(false);
          yield* turn(true);
          yield* install(again);
          yield* expectOneOwnerEach;
          expect(yield* live).toHaveLength(2);
        }),
      );
    }),
  );

  it.live("leave nothing behind after an uninstall, those the person removed included", () =>
    Effect.gen(function* () {
      const { faults, run } = yield* makeServer;
      const kept = Effect.map(readState(CONNECTOR_STATE_FILE), (state) => state.removed ?? []);
      yield* run(
        Effect.gen(function* () {
          yield* install(yield* lab("1.0.0", { a: "/a", tools: ["./server.mjs"] }));
          for (const { connectorId } of yield* live) yield* removeByHand(connectorId);
          faults.cleanup = true;
          yield* uninstall;
          expect(yield* diagnostics).toHaveLength(2);
        }),
      );
      yield* run(Effect.map(kept, (removed) => expect(removed).toHaveLength(2)));
      faults.cleanup = false;
      yield* run(
        Effect.gen(function* () {
          expect(yield* kept).toEqual([]);
          expect(yield* diagnostics).toEqual([]);
        }),
      );
    }),
  );
});

describe("what the person chose for a plugin's connectors", () => {
  const availability = { type: "projects", projectIds: [PROJECT] } as const;
  const limited = { availability, agents: [CODEX] };
  const at = (part: string): Servers => ({
    plain: `/${part}/plain`,
    off: `/${part}/off`,
    limited: `/${part}/limited`,
    removed: `/${part}/removed`,
  });
  const choose = Effect.gen(function* () {
    const id = (name: string) => Effect.map(named(name), (found) => found!.connectorId);
    yield* update({ connectorId: yield* id("off"), enabled: false });
    yield* update({ connectorId: yield* id("limited"), ...limited });
    yield* update({ connectorId: yield* id("removed"), enabled: false });
    yield* removeByHand(yield* id("removed"));
  });
  const settings = Effect.map(live, (connectors) =>
    Object.fromEntries(
      connectors.map(({ displayName, enabled, availability, agents }: ConnectorSummary) => [
        displayName,
        { enabled, availability, agents },
      ]),
    ),
  );
  const everywhere = { availability: { type: "all-projects" }, agents: undefined };
  const chosen = {
    plain: { enabled: true, ...everywhere },
    off: { enabled: false, ...everywhere },
    limited: { enabled: true, ...limited },
  };
  type Server = Effect.Success<typeof makeServer>;

  it.live("is the same after every way the plugin changes", () =>
    Effect.gen(function* () {
      const v1 = yield* lab("1.0.0", at("one"));
      const moved = yield* lab("2.0.0", at("two"));
      const later = yield* lab("2.1.0", at("two"));
      const without = yield* lab("3.0.0", { plain: "/one/plain" });
      const programs = yield* lab("4.0.0", {
        plain: ["plain.mjs"],
        off: ["off.mjs"],
        limited: ["limited.mjs"],
        removed: ["removed.mjs"],
      });
      const failing = (path: string) =>
        withFailingWrites("scient-plugins.json", Effect.exit(install(path)));
      const damage = Effect.gen(function* () {
        const { stateDir } = yield* ServerConfig.ServerConfig;
        const { plugins } = yield* readState("scient-plugins.json");
        yield* Effect.promise(() =>
          NodeFSP.appendFile(
            NodePath.join(stateDir, "scient-plugins", plugins[0].directory, "plugin.json"),
            " ",
          ),
        );
      });
      const routes: Record<string, (server: Server) => Effect.Effect<unknown, ExtensionsError>> = {
        "off and on": ({ run }) => run(Effect.andThen(turn(false), turn(true))),
        "off, a restart, on": ({ run }) => Effect.andThen(run(turn(false)), run(turn(true))),
        "another address": ({ run }) => run(install(moved)),
        "another address while off": ({ run }) =>
          run(turn(false).pipe(Effect.andThen(install(moved)), Effect.andThen(turn(true)))),
        "another address, after it could not be saved": ({ run }) =>
          run(Effect.andThen(failing(moved), install(moved))),
        "another address the connectors could not follow at first": ({ run }) =>
          Effect.andThen(
            run(withFailingWrites(CONNECTOR_STATE_FILE, install(moved))),
            run(Effect.andThen(turn(false), turn(true))),
          ),
        "programs instead of addresses, and back": ({ run }) =>
          run(Effect.andThen(install(programs), install(moved))),
        "a version without them, then one with them": ({ run }) =>
          Effect.andThen(run(install(without)), run(install(moved))),
        "a version whose connectors could not be added, then again": ({ run }) =>
          run(
            install(without).pipe(
              Effect.andThen(withFailingWrites(CONNECTOR_STATE_FILE, install(moved))),
              Effect.andThen(install(later)),
            ),
          ),
        "a damaged copy, turned off and on, then repaired": ({ run }) =>
          Effect.gen(function* () {
            yield* run(damage);
            yield* run(Effect.andThen(turn(false), turn(true)));
            yield* run(install(v1));
          }),
        "removed and added again": ({ run }) => Effect.andThen(run(uninstall), run(install(moved))),
      };
      for (const [route, change] of Object.entries(routes)) {
        const server = yield* makeServer;
        yield* server.run(Effect.andThen(install(v1), choose));
        yield* change(server);
        yield* server.run(
          Effect.gen(function* () {
            const now = yield* settings;
            // Adding the plugin anew asks for all its servers again; nothing else does.
            const expected =
              route === "removed and added again"
                ? { ...chosen, removed: { enabled: false, ...everywhere } }
                : chosen;
            expect({ route, ...now }).toEqual({ route, ...expected });
            yield* expectOneOwnerEach;
          }),
        );
      }
    }),
  );

  it.live("comes back with the connector they removed, or with a new one once Undo is over", () =>
    Effect.gen(function* () {
      const path = yield* lab("1.0.0", { a: "/a" });
      const remove = Effect.gen(function* () {
        yield* install(path);
        const { connectorId } = (yield* named("a"))!;
        yield* update({ connectorId, enabled: false, ...limited });
        yield* removeByHand(connectorId);
        yield* turn(false);
        return connectorId;
      });
      for (const expired of [false, true]) {
        const { run } = yield* makeServer;
        const old = yield* run(remove);
        if (expired)
          yield* run(
            editState(CONNECTOR_STATE_FILE, ({ removed }) => {
              removed[0].removedAt = "2026-01-01T00:00:00.000Z";
            }),
          );
        yield* run(
          Effect.gen(function* () {
            yield* install(path);
            yield* turn(true);
            expect(yield* live).toMatchObject([{ enabled: false, ...limited }]);
            expect((yield* named("a"))!.connectorId === old).toBe(!expired);
            yield* expectOneOwnerEach;
          }),
        );
      }
    }),
  );

  it.live("is never changed by a write that failed on the way", () =>
    Effect.gen(function* () {
      const v1 = yield* lab("1.0.0", at("one"));
      const moved = yield* lab("2.0.0", at("two"));
      const unrelated = yield* writePackage({ id: "other", author: "Lab", version: "1.0.0" });
      const steps = {
        off: { before: Effect.void, change: turn(false) },
        on: { before: turn(false), change: turn(true) },
        update: { before: Effect.void, change: install(moved) },
      };
      for (const [step, { before, change }] of Object.entries(steps))
        for (const file of ["scient-plugins.json", CONNECTOR_STATE_FILE])
          for (const failed of [1, 2]) {
            const { run } = yield* makeServer;
            yield* run(
              Effect.gen(function* () {
                yield* install(v1);
                yield* choose;
                yield* before;
                yield* Effect.exit(withFailingWrites(file, change, (nth) => nth === failed));
                // Turned off after the failure, and then any other change.
                const plain = (yield* named("plain"))!;
                yield* update({ connectorId: plain.connectorId, enabled: false });
                yield* install(unrelated);
              }),
            );
            yield* run(
              Effect.gen(function* () {
                yield* turn(true);
                expect({ step, file, failed, ...(yield* settings) }).toEqual({
                  step,
                  file,
                  failed,
                  ...chosen,
                  plain: { enabled: false, ...everywhere },
                });
                yield* expectOneOwnerEach;
              }),
            );
          }
    }),
  );

  it.live("counts when it is made while its server moves, and a key stays behind", () =>
    Effect.gen(function* () {
      const { faults, run } = yield* makeServer;
      const moved = yield* lab("2.0.0", { a: "/two" });
      yield* run(
        Effect.gen(function* () {
          yield* install(yield* lab("1.0.0", { a: "/one" }));
          const { connectorId } = (yield* named("a"))!;
          const secrets = Effect.gen(function* () {
            const { secretsDir } = yield* ServerConfig.ServerConfig;
            const names = yield* Effect.promise(() => NodeFSP.readdir(secretsDir));
            return names.filter((name) => name.startsWith("connector-"));
          });
          yield* update({
            connectorId,
            headers: [{ name: "X-Key", value: "synthetic-key", secret: true }],
          });
          expect(yield* secrets).toHaveLength(1);
          const entered = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          faults.beforeChange = Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
          );
          const updating = yield* Effect.forkChild(install(moved));
          yield* Deferred.await(entered);
          yield* update({ connectorId, enabled: false, ...limited });
          yield* Deferred.succeed(release, undefined);
          yield* Fiber.join(updating);
          expect(yield* live).toMatchObject([{ url: `${base}/two`, enabled: false, ...limited }]);
          expect((yield* live)[0]!.headers).toBeUndefined();
          expect(yield* secrets).toEqual([]);
        }),
      );
    }),
  );
});

describe("another package of an installed plugin's name", () => {
  it.live("is an update only when something shows it, and else takes over no choice", () =>
    Effect.gen(function* () {
      const long = (end: string) => `${"x".repeat(400)}${end}`;
      const anonymous = {};
      // The name is blank, so the address says who it is.
      const byEmail = (email: string) => ({ author: { name: " ", email } });
      const one = { author: "One" };
      const cases: ReadonlyArray<{
        readonly was: { readonly author?: string | object; readonly repository?: string };
        readonly is: { readonly author?: string | object; readonly repository?: string };
        /** Read again from the folder it was installed from. */
        readonly sameFolder?: boolean;
        readonly updates: boolean;
      }> = [
        { was: one, is: one, updates: true },
        { was: one, is: anonymous, updates: false },
        { was: anonymous, is: one, updates: false },
        { was: anonymous, is: anonymous, updates: false },
        { was: anonymous, is: anonymous, sameFolder: true, updates: true },
        { was: one, is: anonymous, sameFolder: true, updates: true },
        { was: one, is: { author: "Two" }, sameFolder: true, updates: false },
        { was: { author: "Acme.git" }, is: { author: "Acme" }, updates: false },
        { was: byEmail("one@example.test"), is: byEmail("two@example.test"), updates: false },
        { was: byEmail("one@example.test"), is: byEmail("ONE@example.test"), updates: true },
        { was: byEmail(" "), is: byEmail(" "), updates: false },
        { was: { author: long("1") }, is: { author: long("2") }, updates: false },
        { was: { author: long("1") }, is: { author: long("1") }, updates: true },
        {
          was: { repository: `https://git.example/${long("1")}` },
          is: { repository: `https://git.example/${long("2")}` },
          updates: false,
        },
        {
          was: { repository: "https://git.example/lab/kit" },
          is: { repository: "https://git.example/lab/kit.git" },
          updates: true,
        },
      ];
      for (const { was, is, sameFolder, updates } of cases) {
        const { run } = yield* makeServer;
        const first = yield* writePackage({ ...was, version: "1.0.0" });
        yield* run(install(first));
        const second = yield* writePackage({
          ...is,
          version: "2.0.0",
          ...(sameFolder ? { into: first } : {}),
        });
        const asked = yield* run(
          install(second).pipe(
            Effect.as(false),
            Effect.catch((error) => Effect.succeed(error.sameNamePlugin !== undefined)),
          ),
        );
        expect({ was, is, sameFolder, updates: !asked }).toEqual({ was, is, sameFolder, updates });
      }

      // Another plugin's skill choices are not its own, even if they could not be cleared.
      const { run } = yield* makeServer;
      const release = {
        id: "plugin.lab.notes",
        version: "1.0.0",
        digest: `sha256:${"a".repeat(64)}`,
        origin: "addon:lab@1.0.0",
      };
      const choices = Effect.map(
        Effect.flatMap(ScientSkillPolicy.ScientSkillPolicy, (policy) => policy.snapshot),
        ({ userSkills }) => userSkills,
      );
      const other = yield* writePackage({ author: "Two", version: "1.0.0" });
      yield* run(
        Effect.gen(function* () {
          yield* install(yield* writePackage({ author: "One", version: "1.0.0" }));
          const policy = yield* ScientSkillPolicy.ScientSkillPolicy;
          yield* policy.setUserSkillActivation(release, false, "explicit");
          expect(yield* choices).toHaveLength(1);
          yield* withFailingWrites("scient-skills.json", replaceWith(other));
          expect(yield* choices).toEqual([]);
        }),
      );
      yield* run(Effect.map(choices, (left) => expect(left).toEqual([])));
    }),
  );
});
