// oxlint-disable effecttsgo/node-builtin-import -- Tests build packages on disk and run a real MCP server.
/** The plugin registry with the real connector runtime, skill policy and vault, on real files. */
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ConnectorId } from "@t3tools/contracts/scient/extensions";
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
import { withFileCalls } from "../FailingWrites.testkit.ts";
import * as AgentPluginRouting from "./AgentPluginRouting.ts";
import * as PluginConnectorEligibility from "./PluginConnectorEligibility.ts";
import * as PluginRegistry from "./ScientPluginRegistry.ts";

const temporaryRoots: string[] = [];
export const temporaryDirectory = (prefix: string) =>
  Effect.promise(async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), prefix));
    temporaryRoots.push(root);
    return root;
  });
export const deleteTemporaryFolders = async () => {
  await Promise.all(
    temporaryRoots
      .splice(0)
      .map((root) => NodeFSP.rm(root, { recursive: true, force: true, maxRetries: 3 })),
  );
};

/** A service that answers at every path without a sign-in. */
export let base = "";
/** The value of every `X-Key` a request had, with the path it went to. */
export const keysSeen: Array<{ readonly path: string; readonly key: string }> = [];
const service = NodeHttp.createServer((request, response) => {
  let body = "";
  const key = request.headers["x-key"];
  if (typeof key === "string") keysSeen.push({ path: request.url ?? "", key });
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
export const startService = async () => {
  await new Promise<void>((resolve) => service.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(service.address() as { port: number }).port}`;
};
export const stopService = async () => {
  service.closeAllConnections();
  await new Promise<void>((resolve) => service.close(() => resolve()));
};

export const PLUGINS_FILE = "scient-plugins.json";
export const SKILLS_FILE = "scient-skills.json";
export const PROJECT = ProjectId.make("project-a");
export const OTHER_PROJECT = ProjectId.make("project-b");
export const CODEX = ProviderInstanceId.make("codex");
const project = (projectId: ProjectId): ProjectRow => ({
  projectId,
  title: projectId,
  hasCustomTitle: false,
  workspaceRoot: `/work/${projectId}`,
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
});

const writeJson = (path: string, value: unknown) => NodeFSP.writeFile(path, JSON.stringify(value));

/** A server's path at the service, or its arguments when Scient runs it. */
export type Servers = Readonly<Record<string, string | ReadonlyArray<string>>>;

export const writePackage = (input: {
  readonly servers?: Servers;
  readonly id?: string;
  readonly version?: string;
  readonly author?: string | object | undefined;
  readonly repository?: string | undefined;
  readonly into?: string;
  readonly headers?: Readonly<Record<string, string>>;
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
              ? {
                  type: "streamable-http",
                  url: at.startsWith("/") ? `${base}${at}` : at,
                  ...(input.headers === undefined ? {} : { headers: input.headers }),
                }
              : { type: "stdio", command: "node", args: at },
          ]),
        ),
      },
    };
    yield* Effect.promise(async () => {
      for (const [name, value] of Object.entries(files))
        await writeJson(NodePath.join(root, name), value);
    });
    return root;
  });

export const lab = (version: string, servers: Servers) =>
  writePackage({ version, servers, author: "Lab" });

interface Faults {
  /** Fails a write or deletion of a connector's key in the vault. */
  secrets?: ((call: "write" | "delete") => boolean) | undefined;
  /** Runs before a connector is added or moved for a plugin. */
  beforeChange?: Effect.Effect<void>;
}

/** Runs `use` in one start of a server that keeps its state in `baseDir`. */
export const makeServer = Effect.map(temporaryDirectory("scient-plugins-state-"), (baseDir) => {
  const faults: Faults = {};
  const gated = (shape: ConnectorRuntimeShape): ConnectorRuntimeShape => {
    const first = Effect.suspend(() => faults.beforeChange ?? Effect.void);
    return {
      ...shape,
      addFromPlugin: (input) => Effect.andThen(first, shape.addFromPlugin(input)),
      followPlugin: (input) => Effect.andThen(first, shape.followPlugin(input)),
    };
  };
  const secretStore = Layer.effect(
    ServerSecretStore.ServerSecretStore,
    Effect.gen(function* () {
      const store = yield* ServerSecretStore.ServerSecretStore;
      const guarded = <A, E>(call: "write" | "delete", name: string, step: Effect.Effect<A, E>) =>
        Effect.suspend((): Effect.Effect<A, E | ServerSecretStore.SecretStoreError> =>
          name.startsWith("connector-") && faults.secrets?.(call) === true
            ? Effect.fail(new ServerSecretStore.SecretStoreNameError({ resource: "a key" }))
            : step,
        );
      return {
        ...store,
        set: (name, value) => guarded("write", name, store.set(name, value)),
        create: (name, value) => guarded("write", name, store.create(name, value)),
        remove: (name) => guarded("delete", name, store.remove(name)),
      } satisfies ServerSecretStore.ServerSecretStore["Service"];
    }),
  ).pipe(Layer.provide(ServerSecretStore.layer));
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
          return gated(yield* makeConnectorRuntime({ stateDir }));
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
        list: () => Effect.succeed([PROJECT, OTHER_PROJECT].map(project)),
      } as unknown as ProjectStoreV2["Service"]),
    ),
    Layer.provideMerge(secretStore),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), baseDir)),
    Layer.provideMerge(LocalDuplexProcess.layer),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer)),
    Layer.orDie,
  );
  return {
    faults,
    baseDir,
    run: <A, E>(use: Effect.Effect<A, E, Layer.Success<typeof layer>>) =>
      use.pipe(Effect.provide(layer), Effect.scoped),
  };
});

export const registry = <A, E, R>(
  use: (service: ScientPluginRegistry["Service"]) => Effect.Effect<A, E, R>,
) => Effect.flatMap(ScientPluginRegistry, use);
export const runtime = <A, E, R>(use: (service: ConnectorRuntimeShape) => Effect.Effect<A, E, R>) =>
  Effect.flatMap(ConnectorRuntime, use);

export const install = (path: string) => registry((service) => service.install({ path }));
/** The name of every key in the vault that is a connector's. */
export const storedKeys = Effect.gen(function* () {
  const { secretsDir } = yield* ServerConfig.ServerConfig;
  const names = yield* Effect.promise(() => NodeFSP.readdir(secretsDir));
  return names.filter((name) => name.startsWith("connector-"));
});
/** What a chat of this agent in this project gets, by the names people see. */
export const delivered = (providerInstanceId = CODEX, projectId = PROJECT) =>
  Effect.gen(function* () {
    const { eligible } = yield* runtime((service) =>
      service.resolveDelivery({ projectId, providerInstanceId }),
    );
    const connectors = yield* live;
    return eligible
      .flatMap(({ connectorId }) =>
        connectors.flatMap((item) => (item.connectorId === connectorId ? [item.displayName] : [])),
      )
      .toSorted();
  });
export const uninstall = registry((service) => service.remove({ pluginId: "lab" }));
export const turn = (enabled: boolean) =>
  registry((service) => service.setEnabled({ pluginId: "lab", enabled }));
/** Installs over another plugin of the name, as the person confirms it. */
export const replaceWith = (path: string) =>
  Effect.gen(function* () {
    const refusal = yield* Effect.flip(install(path));
    yield* registry((service) =>
      service.install({ path, replace: refusal.sameNamePlugin!.revision }),
    );
  });

export const live = Effect.map(
  runtime((service) => service.listStored()),
  ({ connectors }) => connectors.filter(({ source }) => source.type === "plugin"),
);
export const named = (name: string) =>
  Effect.map(live, (connectors) => connectors.find(({ displayName }) => displayName === name));
export const update = (input: Parameters<ConnectorRuntimeShape["update"]>[0]) =>
  runtime((service) => service.update(input));
export const removeByHand = (connectorId: ConnectorId) =>
  runtime((service) => service.remove({ connectorId }));
export const diagnostics = Effect.map(
  registry((service) => service.list()),
  (listed) => listed.diagnostics.map(({ message }) => message),
);

export const readState = (file: string) =>
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig.ServerConfig;
    return yield* Effect.promise(() =>
      NodeFSP.readFile(NodePath.join(stateDir, file), "utf8").then(JSON.parse),
    );
  });
export const editState = (file: string, edit: (state: any) => void) =>
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const state = yield* readState(file);
    edit(state);
    yield* Effect.promise(() => writeJson(NodePath.join(stateDir, file), state));
  });

/**
 * Rewrites what is saved here as the release before this format saves it: no installation, maker
 * or place of a plugin, one switch for the person and the plugin, and skill choices of nobody.
 */
export const asEarlierReleaseSavedIt = Effect.gen(function* () {
  yield* editState(PLUGINS_FILE, (state) => {
    delete state.uninstalled;
    delete state.retired;
    for (const plugin of state.plugins) {
      for (const field of ["owner", "maker", "source", "unconnected"]) delete plugin[field];
      plugin.connectors = plugin.connectors.map(({ connectorId, url, serverNames }: any) => ({
        connectorId,
        url,
        serverNames,
      }));
    }
  });
  // Neither of these is there before something was saved in it.
  const ifSaved = Effect.catchDefect(() => Effect.void);
  yield* editState(CONNECTOR_STATE_FILE, (state) => {
    for (const record of state.connectors) {
      if (record.suspended) record.enabled = false;
      delete record.suspended;
      delete record.pluginUrl;
    }
  }).pipe(ifSaved);
  yield* editState(SKILLS_FILE, (state) => {
    delete state.pluginOwners;
  }).pipe(ifSaved);
});

/** A skill of the `lab` plugin, as the policy knows it. */
const notes = {
  id: "plugin.lab.notes",
  version: "1.0.0",
  digest: `sha256:${"a".repeat(64)}`,
  origin: "addon:lab@1.0.0",
};
export const skillChoices = Effect.map(
  Effect.flatMap(ScientSkillPolicy.ScientSkillPolicy, (policy) => policy.snapshot),
  ({ userSkills }) => userSkills,
);
export const setSkill = (active: boolean) =>
  Effect.flatMap(ScientSkillPolicy.ScientSkillPolicy, (policy) =>
    policy.setUserSkillActivation(notes, active, active ? "automatic" : "explicit"),
  );

/**
 * Runs `meanwhile` when `change` is about to replace the plugin state file, or after it if it
 * never does (`paused` says which).
 */
export const whileSaving = <A, E, R, B, E2, R2>(
  change: Effect.Effect<A, E, R>,
  meanwhile: Effect.Effect<B, E2, R2>,
) =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const { promise: released, resolve: release } = Promise.withResolvers<void>();
    let paused = false;
    return yield* withFileCalls(
      "rename",
      (path) => {
        if (paused || NodePath.basename(path) !== PLUGINS_FILE) return undefined;
        paused = true;
        Deferred.doneUnsafe(entered, Effect.void);
        return released;
      },
      Effect.gen(function* () {
        const changing = yield* Effect.forkChild(Effect.exit(change));
        yield* Effect.raceFirst(Deferred.await(entered), Fiber.await(changing));
        const second = yield* meanwhile.pipe(Effect.exit, Effect.ensuring(Effect.sync(release)));
        const first = yield* Fiber.join(changing);
        return { paused, first, second };
      }),
    );
  });
