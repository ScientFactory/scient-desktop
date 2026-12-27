// oxlint-disable effecttsgo/node-builtin-import -- Tests build plugin bundles on disk.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ConnectorId,
  ExtensionsError,
  ScientPluginSummary,
  type ConnectorSummary,
} from "@t3tools/contracts/scient/extensions";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../../../config.ts";
import * as ScientSkillManagement from "../../skills/ScientSkillManagement.ts";
import * as ScientSkillPolicy from "../../skills/ScientSkillPolicy.ts";
import * as ScientSkillRegistry from "../../skills/ScientSkillRegistry.ts";
import {
  BUILT_IN_DOCUMENT_LAB_SKILL_RELEASES,
  BUILT_IN_SKILL_RELEASES,
} from "../../skills/BuiltInSkillReleases.ts";
import { ScientDocumentRuntimeToolkit } from "../../../mcp/toolkits/documents/tools.ts";
import { BUILT_IN_PLUGIN_PARTS, OptionalBuiltInToolkits } from "./BuiltInPluginContents.ts";
import { matchConnector } from "../ConnectorAgentControl.ts";
import { connectorServerNameBase } from "../ConnectorIdentity.ts";
import {
  ConnectorRuntime,
  ScientPluginRegistry,
  type ConnectorRuntimeShape,
} from "../ExtensionsServices.ts";
import {
  layer as eligibilityLayer,
  PluginConnectorEligibility,
  type PluginConnectorEligibilityShape,
} from "./PluginConnectorEligibility.ts";
import * as PluginRegistry from "./ScientPluginRegistry.ts";
import * as AgentPluginRouting from "./AgentPluginRouting.ts";
import { snapshotBundle } from "./BundleSnapshot.ts";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) => NodeFSP.rm(root, { recursive: true, force: true })),
  );
});

const makeTemporaryDirectory = (prefix: string) =>
  Effect.promise(async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), prefix));
    temporaryRoots.push(root);
    return root;
  });

const AGENT_PLUGINS = "https://agent-plugins.org/schemas/1.1.0";

const skillFiles = (name: string, body = "Steps.") => ({
  [`skills/${name}/SKILL.md`]: `---\nname: ${name}\ndescription: Guidance for ${name}.\n---\n\n${body}\n`,
  [`skills/${name}/references/notes.md`]: `Reference for ${name}.\n`,
});

/** An Agent Plugins package: plugin.json, one skill and its hosted MCP servers. */
const bundleFiles = (input?: {
  readonly id?: string;
  readonly version?: string;
  readonly skill?: string;
  readonly body?: string;
  readonly description?: string;
  readonly connectors?: ReadonlyArray<{ url: string; displayName: string }>;
}): Record<string, string> => {
  const id = input?.id ?? "acme.lab";
  const version = input?.version ?? "1.0.0";
  const skill = input?.skill ?? "lab-notes";
  const connectors = input?.connectors ?? [
    { url: "https://mcp.acme.example/mcp", displayName: "Acme" },
  ];
  return {
    "plugin.json": JSON.stringify({
      $schema: `${AGENT_PLUGINS}/plugin.schema.json`,
      name: id,
      displayName: "Acme Lab",
      version,
      description: input?.description ?? "Lab notebook guidance and the Acme MCP server.",
      author: { name: "Acme" },
    }),
    ...(connectors.length === 0
      ? {}
      : {
          "mcp.json": JSON.stringify({
            $schema: `${AGENT_PLUGINS}/mcp.schema.json`,
            mcpServers: Object.fromEntries(
              connectors.map((connector) => [
                connector.displayName,
                { type: "streamable-http", url: connector.url },
              ]),
            ),
          }),
        }),
    "README.md": "Acme Lab plugin.\n",
    ...skillFiles(skill, input?.body),
  };
};

/** A bundle in the earlier `scient.plugin.json` format, as installs before Agent Plugins made it. */
const legacyBundleFiles = (input?: {
  readonly connectors?: ReadonlyArray<{ url: string; displayName: string }>;
}) => {
  const id = "acme.lab";
  const version = "1.0.0";
  return {
    "scient.plugin.json": JSON.stringify({
      apiVersion: "scient.plugins/v1alpha1",
      id,
      version,
      displayName: "Acme Lab",
      description: "Lab notebook guidance and the Acme MCP server.",
      publisher: "Acme",
      contributes: {
        skills: ["skills/lab-notes"],
        connectors: input?.connectors ?? [
          { url: "https://mcp.acme.example/mcp", displayName: "Acme" },
        ],
      },
    }),
    "skills/lab-notes/SKILL.md":
      "---\nname: lab-notes\ndescription: Guidance for lab-notes.\n---\n\nSteps.\n",
    "skills/lab-notes/scient.skill.json": JSON.stringify({
      apiVersion: "scient.skills/v1alpha1",
      id: `${id}.lab-notes`,
      version,
      category: "Acme",
      categoryDescription: "Skills from the Acme plugin.",
      displayOrder: 1,
      supportedScopes: ["user"],
      defaultInvocationPolicy: "automatic",
      origin: { kind: "addon", addonId: id, addonVersion: version },
    }),
  };
};

const writeBundle = (files: Record<string, string>, order: "forward" | "reverse" = "forward") =>
  Effect.gen(function* () {
    const root = yield* makeTemporaryDirectory("scient-plugin-bundle-");
    const entries = Object.entries(files);
    yield* Effect.promise(async () => {
      for (const [relativePath, contents] of order === "forward" ? entries : entries.toReversed()) {
        const target = NodePath.join(root, relativePath);
        await NodeFSP.mkdir(NodePath.dirname(target), { recursive: true });
        await NodeFSP.writeFile(target, contents);
      }
    });
    return root;
  });

/** Each fake runtime's view of the eligibility service of the server it runs in. */
const eligibilityWiring = new WeakMap<
  ConnectorRuntimeShape,
  { current: PluginConnectorEligibilityShape | undefined }
>();

/**
 * In-memory connector store that honors the plugin-facing contract, with fault
 * injection. Like the real runtime, it refuses to enable or bring back an ineligible plugin
 * connector, and keeps one connector for each address.
 */
const makeConnectorRuntime = () => {
  const wiring: { current: PluginConnectorEligibilityShape | undefined } = { current: undefined };
  let connectors: ConnectorSummary[] = [];
  let sequence = 0;
  const addedInputs: Array<Parameters<ConnectorRuntimeShape["addFromPlugin"]>[0]> = [];
  const removedInputs: Array<Parameters<ConnectorRuntimeShape["remove"]>[0]> = [];
  const followed: Array<Parameters<ConnectorRuntimeShape["followPlugin"]>[0]> = [];
  /** What the person removed and can still bring back. */
  let undoable: ConnectorSummary[] = [];
  let hub: PubSub.PubSub<{ readonly revision: number }> | undefined;
  const changed = Effect.gen(function* () {
    hub ??= yield* PubSub.unbounded<{ readonly revision: number }>();
    return hub;
  });
  const refuseIneligible = Effect.fnUntraced(function* (connector: ConnectorSummary) {
    if (connector.source.type !== "plugin") return;
    const eligible =
      wiring.current !== undefined &&
      (yield* wiring.current.isEligible({
        connectorId: connector.connectorId,
        pluginId: connector.source.pluginId,
      }));
    if (!eligible)
      return yield* new ExtensionsError({
        reason: "unsupported",
        message: "This connector belongs to a Scient plugin that is disabled.",
      });
  });
  const faults: {
    follow?: boolean | undefined;
    update?: ((connectorId: ConnectorId) => boolean) | undefined;
    remove?: ((connectorId: ConnectorId) => boolean) | undefined;
    removeByPlugin?: boolean | undefined;
    beforeAdd?: Effect.Effect<void> | undefined;
    /** The runtime's limit on connectors; those a new one replaces or retires do not count. */
    capacity?: number | undefined;
    /** Behave like an unreadable connector store: empty inventory plus a diagnostic. */
    unreadableStore?: boolean | undefined;
  } = {};
  const rejected = (message: string) =>
    Effect.fail(new ExtensionsError({ reason: "unreachable", message }));
  const unused = Effect.die("not used by the plugin registry");
  const shape = {
    listStored: () =>
      Effect.sync(() =>
        faults.unreadableStore
          ? {
              revision: sequence,
              connectors: [],
              diagnostics: [
                {
                  code: "state-unreadable" as const,
                  message: "Connector state could not be read.",
                },
              ],
            }
          : { revision: sequence, connectors, diagnostics: [] },
      ),
    changes: Stream.unwrap(Effect.map(changed, Stream.fromPubSub)),
    addFromPlugin: (input) =>
      (faults.beforeAdd ?? Effect.void).pipe(
        Effect.andThen(
          Effect.suspend(() =>
            faults.capacity !== undefined &&
            connectors.filter(
              ({ connectorId }) =>
                !input.replacing?.has(connectorId) && !input.retiring?.has(connectorId),
            ).length >= faults.capacity
              ? Effect.fail(new ExtensionsError({ reason: "limit-reached", message: "Full." }))
              : Effect.void,
          ),
        ),
        Effect.andThen(
          Effect.suspend(() => {
            const existing = connectors.find(
              (connector) =>
                input.url !== undefined &&
                connector.url === input.url &&
                !input.replacing?.has(connector.connectorId),
            );
            if (existing?.source.type === "plugin" && existing.source.pluginId === input.pluginId)
              return Effect.succeed({ connectorId: existing.connectorId, created: false });
            if (existing !== undefined)
              return Effect.fail(
                new ExtensionsError({ reason: "invalid-input", message: "Already connected." }),
              );
            sequence += 1;
            addedInputs.push(input);
            const connectorId = ConnectorId.make(`con_plugin${String(sequence).padStart(6, "0")}`);
            // As the runtime names them: only connectors the new one replaces free their names.
            const taken = new Set(
              connectors
                .filter((connector) => !input.replacing?.has(connector.connectorId))
                .map((connector) => connector.serverName),
            );
            const base = connectorServerNameBase(input.displayName);
            let serverName = base;
            for (let suffix = 2; taken.has(serverName); suffix += 1)
              serverName = `${base}_${suffix}`;
            connectors = [
              ...connectors,
              {
                connectorId,
                serverName,
                displayName: input.displayName,
                url: input.url ?? `scient-local:${connectorId}`,
                source: { type: "plugin", pluginId: input.pluginId },
                auth: { type: "none" },
                status: "needs-auth",
                enabled: true,
                authRevision: 0,
                availability: { type: "all-projects" },
                createdAt: "2026-10-21T00:00:00.000Z",
                updatedAt: "2026-10-21T00:00:00.000Z",
              },
            ];
            return Effect.succeed({ connectorId, created: true });
          }),
        ),
      ),
    followPlugin: (input) =>
      faults.follow ? rejected("Move failed.") : Effect.sync(() => void followed.push(input)),
    removeByPlugin: (pluginId, keep) =>
      faults.removeByPlugin
        ? rejected("Removal failed.")
        : Effect.sync(() => {
            connectors = connectors.filter(
              (connector) =>
                connector.source.type !== "plugin" ||
                connector.source.pluginId !== pluginId ||
                keep?.has(connector.connectorId),
            );
          }),
    remove: (input) =>
      faults.remove?.(input.connectorId)
        ? rejected("Removal failed.")
        : Effect.sync(() => {
            removedInputs.push(input);
            if (input.removedBy !== "plugin")
              undoable.push(
                ...connectors.filter(({ connectorId }) => connectorId === input.connectorId),
              );
            connectors = connectors.filter(
              (connector) => connector.connectorId !== input.connectorId,
            );
          }),
    undo: (input) =>
      Effect.gen(function* () {
        const entry = undoable.find(({ connectorId }) => connectorId === input.connectorId);
        if (entry === undefined) return yield* rejected("Nothing to undo.");
        yield* refuseIneligible(entry);
        undoable = undoable.filter((other) => other !== entry);
        connectors = [...connectors, entry];
        yield* PubSub.publish(yield* changed, { revision: (sequence += 1) });
      }),
    update: (input) =>
      Effect.gen(function* () {
        if (faults.update?.(input.connectorId)) return yield* rejected("Update failed.");
        const record = connectors.find((connector) => connector.connectorId === input.connectorId);
        if (input.enabled === true && record !== undefined) yield* refuseIneligible(record);
        connectors = connectors.map((connector) =>
          connector.connectorId === input.connectorId && input.enabled !== undefined
            ? { ...connector, enabled: input.enabled }
            : connector,
        );
      }),
    add: () => unused,
    startSignIn: () => unused,
    completeSignIn: () => unused,
    test: () => unused,
    resolveDelivery: () => unused,
    isGranted: () => unused,
    forward: () => unused,
  } satisfies Partial<ConnectorRuntimeShape> as unknown as ConnectorRuntimeShape;
  eligibilityWiring.set(shape, wiring);
  return {
    shape,
    faults,
    connectors: () => connectors,
    addedInputs: () => addedInputs,
    removedInputs: () => removedInputs,
    /** The programs retained connectors were moved to, in order. */
    movedTo: () => followed.flatMap((input) => (input.program ? [input.program] : [])),
    /** Simulate a completed sign-in or a user toggle outside the plugin registry. */
    patch: (
      connectorId: ConnectorId,
      patch: Partial<Pick<ConnectorSummary, "status" | "enabled" | "agents" | "url">>,
    ) => {
      connectors = connectors.map((connector) =>
        connector.connectorId === connectorId ? { ...connector, ...patch } : connector,
      );
    },
  };
};

/** One server composition: config, connectors, eligibility, the live skill registry, management and plugins. */
const serverLayer = (baseDir: string, runtime: ConnectorRuntimeShape) => {
  const config = ServerConfig.layerTest(process.cwd(), baseDir).pipe(
    Layer.provide(NodeServices.layer),
  );
  const runtimeLayer = Layer.effect(
    ConnectorRuntime,
    Effect.gen(function* () {
      const eligibility = yield* PluginConnectorEligibility;
      eligibilityWiring.get(runtime)!.current = eligibility;
      return runtime;
    }),
  );
  return Layer.mergeAll(
    PluginRegistry.layer.pipe(
      Layer.provide(Layer.merge(config, runtimeLayer)),
      Layer.provideMerge(AgentPluginRouting.layer),
    ),
    ScientSkillManagement.layer,
    config,
  ).pipe(
    Layer.provide(ScientSkillPolicy.layer.pipe(Layer.provide(config))),
    Layer.provideMerge(ScientSkillRegistry.layer),
    Layer.provideMerge(eligibilityLayer),
  );
};

const isEligible = (connector: ConnectorSummary) =>
  Effect.gen(function* () {
    const eligibility = yield* PluginConnectorEligibility;
    return yield* eligibility.isEligible({
      connectorId: connector.connectorId,
      pluginId: connector.source.type === "plugin" ? connector.source.pluginId : undefined,
    });
  });

const bundlePlugin = (plugins: ReadonlyArray<ScientPluginSummary>, pluginId = "acme.lab") =>
  plugins.find((plugin) => plugin.pluginId === pluginId && plugin.origin === "bundle");

const encodePluginSummaries = Schema.encodeUnknownEffect(Schema.Array(ScientPluginSummary));

/** The list as every Extensions request sends it: one plugin that cannot be encoded fails them all. */
const sentPlugins = Effect.gen(function* () {
  const { plugins, diagnostics } = yield* (yield* ScientPluginRegistry).list();
  yield* encodePluginSummaries(plugins);
  return { plugins, diagnostics };
});

const stdioServers = (servers: Record<string, ReadonlyArray<string>>) =>
  JSON.stringify({
    $schema: `${AGENT_PLUGINS}/mcp.schema.json`,
    mcpServers: Object.fromEntries(
      Object.entries(servers).map(([name, args]) => [
        name,
        { type: "stdio", command: "node", args },
      ]),
    ),
  });

const stateDirectory = Effect.gen(function* () {
  return (yield* ServerConfig.ServerConfig).stateDir;
});

/** An Agent Plugins package's folder: its name and the first 12 digest digits. */
const versionFolder = (plugin: ScientPluginSummary) =>
  `${plugin.pluginId}@${plugin.digest!.slice("sha256:".length, "sha256:".length + 12)}`;

const exists = (path: string) =>
  Effect.promise(() =>
    NodeFSP.stat(path).then(
      () => true,
      () => false,
    ),
  );

/** Makes the plugin state file impossible to replace, on every platform, while `use` runs. */
const withUnwritableState = <A, E, R>(stateDir: string, use: Effect.Effect<A, E, R>) => {
  const path = NodePath.join(stateDir, PluginRegistry.SCIENT_PLUGINS_STATE_FILE);
  return Effect.acquireUseRelease(
    Effect.promise(async () => {
      await NodeFSP.rename(path, `${path}.aside`);
      await NodeFSP.mkdir(NodePath.join(path, "in-the-way"), { recursive: true });
    }),
    () => use,
    () =>
      Effect.promise(async () => {
        await NodeFSP.rm(path, { recursive: true, force: true });
        await NodeFSP.rename(`${path}.aside`, path);
      }),
  );
};

/** Deleting `folder` fails while `use` runs, as on Windows with a file in it open. */
const withUndeletable = <A, E, R>(folder: string, use: Effect.Effect<A, E, R>) => {
  const { rm } = NodeFS.promises;
  const patch = (next: typeof rm) =>
    Effect.sync(() => {
      NodeFS.promises.rm = next;
      NodeModule.syncBuiltinESMExports();
    });
  return Effect.acquireUseRelease(
    patch((path, options) =>
      path === folder
        ? Promise.reject(Object.assign(new Error("busy"), { code: "EBUSY" }))
        : rm(path, options),
    ),
    () => use,
    () => patch(rm),
  );
};

const withUnreadableRecord = (stateDir: string) =>
  Effect.promise(async () => {
    await NodeFSP.mkdir(stateDir, { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(stateDir, PluginRegistry.SCIENT_PLUGINS_STATE_FILE),
      JSON.stringify({ formatVersion: 1, plugins: [{ pluginId: "future.plugin" }] }),
    );
  });

const installedDirectories = (stateDir: string) =>
  Effect.promise(() =>
    NodeFSP.readdir(NodePath.join(stateDir, PluginRegistry.SCIENT_PLUGINS_DIRECTORY)).catch(
      () => [] as string[],
    ),
  );

const expectRejected = <A, R>(effect: Effect.Effect<A, ExtensionsError, R>) =>
  Effect.flip(effect).pipe(
    Effect.tap((error) => Effect.sync(() => expect(error).toBeInstanceOf(ExtensionsError))),
  );

describe("Scient plugin registry", () => {
  it.effect("lists built-ins as read-only descriptions", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        const { plugins, diagnostics } = yield* registry.list();
        expect(diagnostics).toEqual([]);
        // Which built-ins ship is product data; the guarantee is that every one is read-only.
        expect(plugins.map((plugin) => plugin.pluginId)).toContain("scient.sources");
        expect(plugins.every((plugin) => plugin.origin === "built-in")).toBe(true);
        expect(plugins.every((plugin) => !plugin.canSetEnabled && !plugin.canRemove)).toBe(true);
        expect(
          (yield* expectRejected(registry.remove({ pluginId: "scient.sources" }))).reason,
        ).toBe("invalid-input");
        for (const { pluginId } of plugins) {
          const contents = yield* registry.contents!(pluginId);
          // Its page lists tools one by one, and every skill named for it exists.
          expect(contents.tools!.length, pluginId).toBeGreaterThan(0);
          const ids = BUILT_IN_PLUGIN_PARTS[pluginId]!.skills;
          const known = new Set(
            [...BUILT_IN_SKILL_RELEASES, ...BUILT_IN_DOCUMENT_LAB_SKILL_RELEASES].map(
              (release) => release.id,
            ),
          );
          expect(ids.filter((id) => !known.has(id))).toEqual([]);
          for (const skill of contents.skills)
            expect((yield* registry.skillDocument!(pluginId, skill.id)).instructions).toContain(
              "\n",
            );
        }
        expect((yield* registry.contents!("scient.overleaf")).skills.map((s) => s.name)).toEqual([
          "overleaf-sync",
        ]);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect("lists a document tool only where its runtime is set up", () =>
    Effect.gen(function* () {
      const documents = Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        return (yield* registry.contents!("scient.documents")).tools!.map((tool) => tool.name);
      });
      const names = (layer: Layer.Layer<never>) =>
        Effect.gen(function* () {
          const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
          return yield* documents.pipe(
            Effect.provide(
              serverLayer(baseDir, makeConnectorRuntime().shape).pipe(Layer.provide(layer)),
            ),
          );
        });
      expect(yield* names(Layer.empty)).not.toContain("scient_document_runtime");
      expect(
        yield* names(
          Layer.succeed(
            OptionalBuiltInToolkits,
            Effect.succeed({ "scient.documents": [ScientDocumentRuntimeToolkit] }),
          ),
        ),
      ).toContain("scient_document_runtime");
    }),
  );

  it.effect(
    "installs a package as a verified snapshot in a version folder with a deterministic digest",
    () =>
      Effect.gen(function* () {
        const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
        const runtime = makeConnectorRuntime();
        const forward = yield* writeBundle(bundleFiles(), "forward");
        const reverse = yield* writeBundle(bundleFiles(), "reverse");
        yield* Effect.promise(() => NodeFSP.writeFile(NodePath.join(reverse, ".DS_Store"), "x"));
        yield* Effect.gen(function* () {
          const registry = yield* ScientPluginRegistry;
          const stateDir = yield* stateDirectory;
          yield* registry.install({ path: forward });
          const first = bundlePlugin((yield* registry.list()).plugins)!;
          expect(first).toMatchObject({
            version: "1.0.0",
            origin: "bundle",
            enabled: true,
            canSetEnabled: true,
            canRemove: true,
            connectorIds: [runtime.connectors()[0]!.connectorId],
          });
          expect(first.digest).toMatch(/^sha256:[0-9a-f]{64}$/u);
          expect(first.components).toEqual([
            { type: "skill", name: "lab-notes", detail: "Guidance for lab-notes." },
            { type: "connector", name: "Acme", detail: "mcp.acme.example" },
          ]);
          // One folder per version: a running program never has its folder replaced.
          const directory = versionFolder(first);
          expect(yield* installedDirectories(stateDir)).toEqual([directory]);
          const copied = yield* Effect.promise(() =>
            NodeFSP.readFile(
              NodePath.join(stateDir, "scient-plugins", directory, "skills/lab-notes/SKILL.md"),
              "utf8",
            ),
          );
          expect(copied).toContain("name: lab-notes");

          // Same bytes written in another order (plus ignored Finder metadata) give the same digest.
          yield* registry.install({ path: reverse });
          const second = bundlePlugin((yield* registry.list()).plugins)!;
          expect(second.digest).toBe(first.digest);
          expect(yield* installedDirectories(stateDir)).toEqual([directory]);
          // An unchanged connector keeps its identity (and sign-in) across reinstall.
          expect(second.connectorIds).toEqual(first.connectorIds);
          expect(runtime.connectors()).toHaveLength(1);
          expect(runtime.connectors()[0]?.status).toBe("needs-auth");

          const persisted = JSON.parse(
            yield* Effect.promise(() =>
              NodeFSP.readFile(
                NodePath.join(stateDir, PluginRegistry.SCIENT_PLUGINS_STATE_FILE),
                "utf8",
              ),
            ),
          );
          expect(persisted).toMatchObject({
            formatVersion: 1,
            plugins: [{ pluginId: "acme.lab", digest: first.digest, directory, enabled: true }],
          });
        }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      }),
  );

  it.effect("starts from the committed version after a crash at either side of an update", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const source = yield* writeBundle(bundleFiles());
      const next = yield* writeBundle(bundleFiles({ version: "2.0.0" }));
      const { stateDir, first } = yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        yield* registry.install({ path: source });
        return {
          stateDir: yield* stateDirectory,
          first: bundlePlugin((yield* registry.list()).plugins)!,
        };
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      const storage = NodePath.join(stateDir, "scient-plugins");
      const statePath = NodePath.join(stateDir, PluginRegistry.SCIENT_PLUGINS_STATE_FILE);
      const committed = yield* Effect.promise(() => NodeFSP.readFile(statePath, "utf8"));
      const digest = (yield* Effect.promise(() => snapshotBundle(next))).digest;
      const second = `acme.lab@${digest.slice(7, 19)}`;

      // Before the state write: the new copy is there, the record still names the old one.
      yield* Effect.promise(() =>
        NodeFSP.cp(next, NodePath.join(storage, second), { recursive: true }),
      );
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        expect(bundlePlugin((yield* registry.list()).plugins)?.version).toBe("1.0.0");
        expect(yield* isEligible(runtime.connectors()[0]!)).toBe(true);
        expect(yield* installedDirectories(stateDir)).toEqual([versionFolder(first)]);
        yield* registry.install({ path: next });
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));

      // After it: both copies are there and the record names the new one.
      expect(yield* installedDirectories(stateDir)).toEqual([versionFolder(first), second].sort());
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        expect((yield* registry.list()).diagnostics).toEqual([]);
        expect(bundlePlugin((yield* registry.list()).plugins)?.version).toBe("2.0.0");
        expect(yield* isEligible(runtime.connectors()[0]!)).toBe(true);
        expect(yield* installedDirectories(stateDir)).toEqual([second]);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      expect(committed).toContain(versionFolder(first));
    }),
  );

  it.effect("keeps the old signed-in connector when the replacement state cannot commit", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const source = yield* writeBundle(bundleFiles());
      const next = yield* writeBundle(bundleFiles({ version: "2.0.0", connectors: [] }));
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        const stateDir = yield* stateDirectory;
        yield* registry.install({ path: source });
        const id = runtime.connectors()[0]!.connectorId;
        runtime.patch(id, { status: "connected" });
        const before = yield* installedDirectories(stateDir);
        yield* withUnwritableState(stateDir, expectRejected(registry.install({ path: next })));
        expect(yield* installedDirectories(stateDir)).toEqual(before);
        expect(runtime.connectors()).toMatchObject([
          { connectorId: id, status: "connected", enabled: true },
        ]);
        expect(yield* isEligible(runtime.connectors()[0]!)).toBe(true);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect("reinstalls a launcher repaired only by chmod", () =>
    Effect.gen(function* () {
      // Windows has no execute bit to repair.
      if (NodePath.sep === "\\") return;
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const source = yield* writeBundle({ ...bundleFiles(), start: "#!/bin/sh" });
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        yield* registry.install({ path: source });
        yield* Effect.promise(() => NodeFSP.chmod(NodePath.join(source, "start"), 0o700));
        yield* registry.install({ path: source });
        // The first copy may be running, so the repaired one is a folder beside it.
        const stateDir = yield* stateDirectory;
        const modes = yield* Effect.forEach(yield* installedDirectories(stateDir), (directory) =>
          Effect.promise(() =>
            NodeFSP.stat(NodePath.join(stateDir, "scient-plugins", directory, "start")),
          ).pipe(Effect.map((stat) => stat.mode & 0o100)),
        );
        expect(modes).toEqual([0, 0o100]);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect("lets the legacy owner update while another package waits for its skill name", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const source = yield* writeBundle(legacyBundleFiles());
      const waiting = yield* writeBundle(bundleFiles({ id: "a.waiting", connectors: [] }));
      const next = yield* writeBundle(legacyBundleFiles({ connectors: [] }));
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        for (const path of [source, waiting, next]) yield* registry.install({ path });
        const { plugins } = yield* registry.list();
        expect(bundlePlugin(plugins, "a.waiting")?.agentPlugin?.notes).toMatchObject([
          { kind: "skill-name-taken", skill: "lab-notes", holder: "plugin" },
        ]);
        yield* registry.remove({ pluginId: "acme.lab" });
        expect((yield* expectRejected(registry.install({ path: next }))).message).toContain(
          "conflicts",
        );
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect("preserves skill priority when an earlier package needs repair", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const first = yield* writeBundle(bundleFiles({ id: "z.first", connectors: [] }));
      const second = yield* writeBundle(bundleFiles({ id: "a.second", connectors: [] }));
      yield* Effect.gen(function* () {
        yield* (yield* ScientPluginRegistry).install({ path: first });
        const stateDir = yield* stateDirectory;
        const [directory] = yield* installedDirectories(stateDir);
        yield* Effect.promise(() =>
          NodeFSP.unlink(NodePath.join(stateDir, "scient-plugins", directory!, "plugin.json")),
        );
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        yield* registry.install({ path: second });
        yield* registry.install({ path: first });
        const { plugins } = yield* registry.list();
        expect(bundlePlugin(plugins, "z.first")?.agentPlugin?.notes).toEqual([]);
        expect(bundlePlugin(plugins, "a.second")?.agentPlugin?.notes).toMatchObject([
          { kind: "skill-name-taken", skill: "lab-notes", holder: "plugin" },
        ]);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect("installs and updates a scient.plugin.json bundle without converting skills", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const source = yield* writeBundle(legacyBundleFiles());
      const next = yield* writeBundle(legacyBundleFiles({ connectors: [] }));
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        yield* registry.install({ path: source });
        expect(runtime.connectors()).toHaveLength(1);
        yield* registry.install({ path: next });
        expect(runtime.connectors()).toEqual([]);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        expect(bundlePlugin((yield* registry.list()).plugins)).toMatchObject({
          version: "1.0.0",
          enabled: true,
        });
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect(
    "puts a changed package in a new version folder and removes the old one at the next start",
    () =>
      Effect.gen(function* () {
        const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
        const runtime = makeConnectorRuntime();
        const source = yield* writeBundle(bundleFiles());
        const { stateDir, after, id } = yield* Effect.gen(function* () {
          const registry = yield* ScientPluginRegistry;
          const stateDir = yield* stateDirectory;
          yield* registry.install({ path: source });
          const before = bundlePlugin((yield* registry.list()).plugins)!;
          const id = runtime.connectors()[0]!.connectorId;
          runtime.patch(id, { enabled: false });
          yield* Effect.promise(() =>
            NodeFSP.appendFile(NodePath.join(source, "skills/lab-notes/references/notes.md"), "!"),
          );
          yield* registry.install({ path: source });
          const after = bundlePlugin((yield* registry.list()).plugins)!;
          expect(after.digest).not.toBe(before.digest);
          // A server or a session's hooks may still run from the previous version until Scient
          // restarts, so its folder stays, also through later changes.
          yield* registry.install({ path: source });
          expect(yield* installedDirectories(stateDir)).toEqual(
            [versionFolder(before), versionFolder(after)].sort(),
          );
          // The user turned the connector off; an update does not turn it on.
          expect(runtime.connectors()).toMatchObject([{ connectorId: id, enabled: false }]);
          return { stateDir, after, id };
        }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
        yield* Effect.gen(function* () {
          yield* ScientPluginRegistry;
          expect(yield* installedDirectories(stateDir)).toEqual([versionFolder(after)]);
          expect(runtime.connectors()).toMatchObject([{ connectorId: id, enabled: false }]);
        }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      }),
  );

  it.effect("keeps a package its own programs wrote into verified across restarts", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const source = yield* writeBundle(bundleFiles());
      const { root, stateDir } = yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        const stateDir = yield* stateDirectory;
        yield* registry.install({ path: source });
        runtime.patch(runtime.connectors()[0]!.connectorId, { status: "connected" });
        const plugin = bundlePlugin((yield* registry.list()).plugins)!;
        return { root: NodePath.join(stateDir, "scient-plugins", versionFolder(plugin)), stateDir };
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      // A Python server, its hooks and its skill's scripts run inside their own folder.
      yield* Effect.promise(async () => {
        for (const [path, contents] of Object.entries({
          "__pycache__/server.cpython-312.pyc": "x",
          ".venv/lib/site.py": "x",
          "uv.lock": "version = 1\n",
          "skills/lab-notes/__pycache__/tool.cpython-312.pyc": "x",
        })) {
          await NodeFSP.mkdir(NodePath.dirname(NodePath.join(root, path)), { recursive: true });
          await NodeFSP.writeFile(NodePath.join(root, path), contents);
        }
      });

      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        const { plugins, diagnostics } = yield* registry.list();
        expect(diagnostics).toEqual([]);
        expect(bundlePlugin(plugins)?.components.map((component) => component.name)).toEqual([
          "lab-notes",
          "Acme",
        ]);
        expect(runtime.connectors()).toMatchObject([{ status: "connected", enabled: true }]);
        // Reinstalling the same package reuses the folder its programs run from.
        yield* registry.install({ path: source });
        expect(yield* installedDirectories(stateDir)).toEqual([NodePath.basename(root)]);
        expect(yield* exists(NodePath.join(root, "uv.lock"))).toBe(true);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect("refuses to replace a plugin by another one that only shares its name", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const files = (repository: string) => ({
        ...bundleFiles(),
        "plugin.json": JSON.stringify({
          ...JSON.parse(bundleFiles()["plugin.json"]!),
          repository,
        }),
      });
      const source = yield* writeBundle(files("https://code.example/acme/lab"));
      const other = yield* writeBundle(files("https://code.example/someone/lab"));
      const legacy = yield* writeBundle(legacyBundleFiles());
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        yield* registry.install({ path: source });
        const before = bundlePlugin((yield* registry.list()).plugins)!;
        expect((yield* expectRejected(registry.install({ path: other }))).message).toContain(
          "different plugin named 'acme.lab'",
        );
        expect((yield* expectRejected(registry.install({ path: legacy }))).reason).toBe(
          "invalid-input",
        );
        expect(bundlePlugin((yield* registry.list()).plugins)).toEqual(before);
        const stateDir = yield* stateDirectory;
        const [directory] = yield* installedDirectories(stateDir);
        yield* Effect.promise(() =>
          NodeFSP.unlink(NodePath.join(stateDir, "scient-plugins", directory!, "plugin.json")),
        );
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        // A broken copy must retain its identity, and the original package can repair it.
        expect((yield* expectRejected(registry.install({ path: other }))).reason).toBe(
          "invalid-input",
        );
        yield* registry.install({ path: source });
        expect(bundlePlugin((yield* registry.list()).plugins)?.components.length).toBeGreaterThan(
          0,
        );
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect("rejects a stale replacement if either package changed during confirmation", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const source = yield* writeBundle(bundleFiles());
      const update = yield* writeBundle(bundleFiles({ version: "2.0.0" }));
      const offered = (author: string) =>
        writeBundle({
          ...bundleFiles(),
          "plugin.json": JSON.stringify({
            ...JSON.parse(bundleFiles()["plugin.json"]!),
            author: { name: author },
          }),
        });
      const other = yield* offered("Other");
      const changed = yield* offered("Changed");
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        yield* registry.install({ path: source });
        const refusal = yield* expectRejected(registry.install({ path: other }));
        expect(refusal.sameNamePlugin).toBeDefined();
        const replace = refusal.sameNamePlugin!.revision;
        const before = yield* registry.list();
        const connectors = runtime.connectors();
        const stale = (path: string) =>
          expectRejected(registry.install({ path, replace })).pipe(
            Effect.tap((error) => Effect.sync(() => expect(error.message).toContain("changed"))),
          );
        yield* stale(changed);
        expect(yield* registry.list()).toEqual(before);
        yield* registry.install({ path: update });
        const updated = yield* registry.list();
        yield* stale(other);
        expect(yield* registry.list()).toEqual(updated);
        expect(runtime.connectors()).toEqual(connectors);
        yield* registry.remove({ pluginId: "acme.lab" });
        yield* stale(other);
        expect(bundlePlugin((yield* registry.list()).plugins)).toBeUndefined();
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect("replaces another plugin of the same name on request, passing on nothing of it", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const source = yield* writeBundle(bundleFiles());
      const other = yield* writeBundle({
        ...bundleFiles(),
        "plugin.json": JSON.stringify({
          ...JSON.parse(bundleFiles()["plugin.json"]!),
          displayName: "Other Lab",
          author: { name: "Someone else" },
        }),
      });
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        const stateDir = yield* stateDirectory;
        yield* registry.install({ path: source });
        yield* registry.setEnabled({ pluginId: "acme.lab", enabled: false });
        const [old] = runtime.connectors();
        const before = bundlePlugin((yield* registry.list()).plugins)!;
        const dataRoot = NodePath.join(stateDir, "scient-plugin-data");
        const savedFiles = Effect.promise(async () =>
          (await NodeFSP.readdir(dataRoot, { recursive: true })).filter((name) =>
            name.endsWith("notes"),
          ),
        );
        yield* Effect.promise(() =>
          NodeFSP.writeFile(NodePath.join(dataRoot, "acme.lab", "notes"), "old"),
        );
        const refusal = yield* expectRejected(registry.install({ path: other }));
        expect(refusal).toMatchObject({
          reason: "invalid-input",
          sameNamePlugin: { pluginId: "acme.lab", displayName: "Acme Lab" },
        });

        const replace = refusal.sameNamePlugin!.revision;
        // A replacement that cannot be saved leaves the old one as it was.
        yield* withUnwritableState(
          stateDir,
          expectRejected(registry.install({ path: other, replace })),
        );
        expect(bundlePlugin((yield* registry.list()).plugins)).toEqual(before);
        expect(runtime.connectors()).toEqual([old]);
        expect(yield* savedFiles).toHaveLength(1);

        yield* registry.install({ path: other, replace });
        expect(bundlePlugin((yield* registry.list()).plugins)).toMatchObject({
          displayName: "Other Lab",
          enabled: true,
        });
        expect(runtime.connectors()).toHaveLength(1);
        expect(runtime.connectors()[0]?.connectorId).not.toBe(old?.connectorId);
        expect(yield* savedFiles).toEqual([]);
        const [data] = yield* Effect.promise(() => NodeFSP.readdir(dataRoot));
        yield* Effect.promise(() =>
          NodeFSP.writeFile(NodePath.join(dataRoot, data!, "notes"), "new"),
        );
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      // Its own data outlives a restart and an update.
      yield* Effect.gen(function* () {
        yield* (yield* ScientPluginRegistry).install({ path: other });
        const [plugin] = yield* (yield* AgentPluginRouting.AgentPluginRouting).active;
        expect(
          yield* Effect.promise(() =>
            NodeFSP.readFile(NodePath.join(plugin!.data, "notes"), "utf8"),
          ),
        ).toBe("new");
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect("withholds an installed copy that is another package after restart", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const source = yield* writeBundle(bundleFiles());
      const installedManifest = yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        const stateDir = yield* stateDirectory;
        yield* registry.install({ path: source });
        const [directory] = yield* installedDirectories(stateDir);
        return NodePath.join(stateDir, "scient-plugins", directory!, "plugin.json");
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));

      yield* Effect.promise(() =>
        NodeFSP.writeFile(
          installedManifest,
          bundleFiles({ description: "Something else." })["plugin.json"]!,
        ),
      );

      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        const { plugins, diagnostics } = yield* registry.list();
        expect(bundlePlugin(plugins)?.components).toEqual([]);
        expect(diagnostics).toEqual([
          expect.objectContaining({ code: "plugin-invalid", subject: "acme.lab" }),
        ]);
        expect(diagnostics[0]?.message).toContain("changed after installation");
        const management = yield* ScientSkillManagement.ScientSkillManagement;
        const skills = (yield* management.list()).skills;
        expect(skills.some((skill) => skill.origin.startsWith("addon:"))).toBe(false);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect("copies links that stay inside a package and leaves out the rest with a note", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const outside = yield* makeTemporaryDirectory("scient-plugin-outside-");
      // Junctions, which Windows makes without a privilege; elsewhere they are symbolic links.
      const link = (target: string, path: string) =>
        Effect.promise(() => NodeFSP.symlink(target, path, "junction"));
      const source = yield* writeBundle({ ...bundleFiles(), ".venv/lib/site.py": "inside" });
      yield* Effect.promise(() => NodeFSP.writeFile(NodePath.join(outside, "secret.txt"), "no"));
      yield* link(NodePath.join(source, ".venv", "lib"), NodePath.join(source, ".venv", "lib64"));
      yield* link(outside, NodePath.join(source, ".venv", "python"));
      yield* link(outside, NodePath.join(source, "skills", "lab-notes", "shared"));
      const unreadable = yield* writeBundle(bundleFiles());
      yield* Effect.promise(() => NodeFSP.rm(NodePath.join(unreadable, "plugin.json")));
      yield* link(outside, NodePath.join(unreadable, "plugin.json"));
      const linkedRoot = NodePath.join(outside, "bundle");
      yield* link(source, linkedRoot);

      const notes = [{ kind: "link-left-out", reason: "outside", path: ".venv/python", more: 1 }];
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        for (const [path, message] of [
          [unreadable, "plugin.json is a link"],
          [linkedRoot, "real directory"],
          ["relative/bundle", "absolute"],
        ] as const)
          expect((yield* expectRejected(registry.install({ path }))).message).toContain(message);
        expect(runtime.connectors()).toEqual([]);

        yield* registry.install({ path: source });
        const plugin = bundlePlugin((yield* registry.list()).plugins)!;
        expect(plugin.components.map((component) => component.name)).toEqual(["lab-notes", "Acme"]);
        expect(plugin.agentPlugin?.notes).toEqual(notes);
        const root = NodePath.join(yield* stateDirectory, "scient-plugins", versionFolder(plugin));
        expect(yield* exists(NodePath.join(root, ".venv/lib64/site.py"))).toBe(true);
        expect(yield* exists(NodePath.join(root, ".venv/python"))).toBe(false);
        expect(yield* exists(NodePath.join(root, "skills/lab-notes/shared"))).toBe(false);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        const { plugins, diagnostics } = yield* registry.list();
        expect(diagnostics).toEqual([]);
        expect(bundlePlugin(plugins)?.agentPlugin?.notes).toEqual(notes);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect(
    "installs a package whose skill name is taken, and uses the skill once it is free",
    () =>
      Effect.gen(function* () {
        const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
        const runtime = makeConnectorRuntime();
        const shadow = yield* writeBundle(bundleFiles({ skill: "pdf-authoring" }));
        const reserved = yield* writeBundle(bundleFiles({ id: "scient.sources" }));
        const plain = (id: string) => writeBundle(bundleFiles({ id, connectors: [] }));
        const [first, second, third] = [
          yield* plain("a.first"),
          yield* plain("z.second"),
          yield* plain("b.third"),
        ];
        const skillsAndNotes = (pluginId: string) =>
          Effect.gen(function* () {
            const { plugins, diagnostics } = yield* (yield* ScientPluginRegistry).list();
            expect(diagnostics).toEqual([]);
            const plugin = bundlePlugin(plugins, pluginId)!;
            return [
              plugin.components.flatMap((part) => (part.type === "skill" ? [part.name] : [])),
              plugin.agentPlugin!.notes,
            ];
          });
        const waitsFor = (holder: Record<string, string>) => [
          [],
          [{ kind: "skill-name-taken", skill: "lab-notes", ...holder }],
        ];
        const waits = waitsFor({ holder: "plugin", plugin: "Acme Lab" });
        const used = [["lab-notes"], []];
        yield* Effect.gen(function* () {
          const registry = yield* ScientPluginRegistry;
          expect((yield* expectRejected(registry.install({ path: reserved }))).message).toContain(
            "reserved",
          );
          yield* registry.install({ path: shadow });
          expect(runtime.connectors()).toHaveLength(1);
          expect(yield* skillsAndNotes("acme.lab")).toEqual([
            [],
            [{ kind: "skill-name-taken", skill: "pdf-authoring", holder: "scient" }],
          ]);
          // The order of installation decides, not the order of names, also after an update.
          for (const path of [first, second, third, first, third]) {
            yield* registry.install({ path });
            yield* TestClock.adjust("1 second");
          }
          expect(yield* skillsAndNotes("a.first")).toEqual(used);
          expect(yield* skillsAndNotes("z.second")).toEqual(waits);
          expect(yield* skillsAndNotes("b.third")).toEqual(waits);
        }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
        yield* Effect.gen(function* () {
          const registry = yield* ScientPluginRegistry;
          const skills = yield* ScientSkillRegistry.ScientSkillRegistry;
          expect(yield* skillsAndNotes("z.second")).toEqual(waits);
          yield* registry.setEnabled({ pluginId: "a.first", enabled: false });
          expect(yield* skillsAndNotes("z.second")).toEqual(used);
          yield* registry.setEnabled({ pluginId: "a.first", enabled: true });
          expect(yield* skillsAndNotes("z.second")).toEqual(waits);
          yield* registry.remove({ pluginId: "a.first" });
          expect(yield* skillsAndNotes("z.second")).toEqual(used);
          expect(yield* skillsAndNotes("b.third")).toEqual(waits);
          // A skill the person added keeps its name too, until they remove it.
          const { catalog } = yield* skills.current;
          const mine = catalog.releases.find((release) => release.name === "lab-notes")!;
          yield* skills.replacePersonalReleases([{ ...mine, id: "mine", origin: "personal" }]);
          expect(yield* skillsAndNotes("z.second")).toEqual(waitsFor({ holder: "personal" }));
          yield* skills.replacePersonalReleases([]);
          expect(yield* skillsAndNotes("z.second")).toEqual(used);
        }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      }),
  );

  it.effect("leaves out an invalid skill with a note and installs the rest", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const files = {
        ...bundleFiles(),
        // A Scient release manifest is reserved; a portable skill cannot carry one.
        "skills/broken/SKILL.md": "---\nname: broken\ndescription: Broken.\n---\n\nSteps.\n",
        "skills/broken/scient.skill.json": "{}",
      };
      const source = yield* writeBundle(files);
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        yield* registry.install({ path: source });
        const plugin = bundlePlugin((yield* registry.list()).plugins)!;
        expect(plugin.components.map((component) => component.name)).toEqual(["lab-notes", "Acme"]);
        expect(plugin.agentPlugin?.notes).toEqual([
          { kind: "skill-left-out", skill: "broken", reason: "invalid" },
        ]);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect("offers package skills on by default, and only while the plugin is enabled", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const source = yield* writeBundle(bundleFiles());
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        const management = yield* ScientSkillManagement.ScientSkillManagement;
        yield* registry.install({ path: source });

        const addon = (yield* management.list()).skills.find((skill) => skill.name === "lab-notes");
        // The person added the plugin on purpose, so its skills start on like a personal skill.
        expect(addon).toMatchObject({
          id: "plugin.acme.lab.lab-notes",
          origin: "addon:acme.lab@1.0.0",
          scope: "user",
          defaultActive: true,
          active: true,
        });
        const activated = yield* management.setUserActivation({
          releaseKey: addon!.releaseKey,
          active: true,
          invocationPolicy: "explicit",
        });
        expect(activated.skills.find((skill) => skill.name === "lab-notes")?.active).toBe(true);

        yield* registry.setEnabled({ pluginId: "acme.lab", enabled: false });
        expect((yield* management.list()).skills.some((skill) => skill.name === "lab-notes")).toBe(
          false,
        );
        expect(runtime.connectors().map((connector) => connector.enabled)).toEqual([false]);
        expect(bundlePlugin((yield* registry.list()).plugins)?.enabled).toBe(false);

        // Re-enabling restores the user's own choice rather than a plugin default.
        yield* registry.setEnabled({ pluginId: "acme.lab", enabled: true });
        expect(
          (yield* management.list()).skills.find((skill) => skill.name === "lab-notes"),
        ).toMatchObject({ active: true, invocationPolicy: "explicit" });
        expect(runtime.connectors().map((connector) => connector.enabled)).toEqual([true]);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect("removal deletes connectors and skills at once and the files at the next start", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const source = yield* writeBundle(
        bundleFiles({
          connectors: [
            { url: "https://mcp.acme.example/mcp", displayName: "Acme" },
            { url: "https://tools.acme.example/mcp", displayName: "Acme tools" },
          ],
        }),
      );
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        const management = yield* ScientSkillManagement.ScientSkillManagement;
        const stateDir = yield* stateDirectory;
        const changes = yield* registry.changes.pipe(
          Stream.take(2),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* Effect.yieldNow;
        yield* registry.install({ path: source });
        expect(runtime.connectors()).toHaveLength(2);
        yield* registry.remove({ pluginId: "acme.lab" });

        expect(runtime.connectors()).toEqual([]);
        // An open session may still run its hooks.
        expect(yield* installedDirectories(stateDir)).toHaveLength(1);
        expect(bundlePlugin((yield* registry.list()).plugins)).toBeUndefined();
        expect((yield* management.list()).skills.some((skill) => skill.name === "lab-notes")).toBe(
          false,
        );
        const persisted = JSON.parse(
          yield* Effect.promise(() =>
            NodeFSP.readFile(
              NodePath.join(stateDir, PluginRegistry.SCIENT_PLUGINS_STATE_FILE),
              "utf8",
            ),
          ),
        );
        expect(persisted.plugins).toEqual([]);
        expect((yield* expectRejected(registry.remove({ pluginId: "acme.lab" }))).reason).toBe(
          "not-found",
        );
        expect(yield* Fiber.join(changes)).toHaveLength(2);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      yield* Effect.gen(function* () {
        yield* ScientPluginRegistry;
        expect(yield* installedDirectories(yield* stateDirectory)).toEqual([]);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect.each([
    { change: "Remove", unreadable: false },
    { change: "Remove", unreadable: true },
    { change: "Replace", unreadable: false },
    { change: "Replace", unreadable: true },
  ])(
    "$change succeeds when old data and connectors cannot go yet, and retries (unreadable record: $unreadable)",
    ({ change, unreadable }) =>
      Effect.gen(function* () {
        const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
        const runtime = makeConnectorRuntime();
        const source = yield* writeBundle(bundleFiles());
        const other = yield* writeBundle({
          ...bundleFiles(),
          "plugin.json": JSON.stringify({
            ...JSON.parse(bundleFiles()["plugin.json"]!),
            author: { name: "Someone else" },
          }),
        });
        if (unreadable) {
          yield* Effect.flatMap(stateDirectory, withUnreadableRecord).pipe(
            Effect.provide(
              ServerConfig.layerTest(process.cwd(), baseDir).pipe(
                Layer.provide(NodeServices.layer),
              ),
            ),
          );
        }
        yield* Effect.gen(function* () {
          const registry = yield* ScientPluginRegistry;
          yield* registry.install({ path: source });
          const [old] = runtime.connectors();
          const oldData = NodePath.join(yield* stateDirectory, "scient-plugin-data", "acme.lab");
          yield* Effect.promise(() => NodeFSP.writeFile(NodePath.join(oldData, "notes"), "old"));
          const problems = Effect.map(registry.list(), ({ diagnostics }) =>
            diagnostics.map(({ message }) => message).filter((text) => /could not/u.test(text)),
          );
          const before = yield* problems;
          const act =
            change === "Remove"
              ? registry.remove({ pluginId: "acme.lab" })
              : Effect.flatMap(expectRejected(registry.install({ path: other })), (refusal) =>
                  registry.install({ path: other, replace: refusal.sameNamePlugin!.revision }),
                );
          runtime.faults.removeByPlugin = true;
          runtime.faults.remove = (connectorId) => connectorId === old!.connectorId;
          yield* withUndeletable(oldData, act);

          expect(bundlePlugin((yield* registry.list()).plugins)?.publisher).toBe(
            change === "Remove" ? undefined : "Someone else",
          );
          expect(yield* isEligible(old!)).toBe(false);
          expect((yield* problems).filter((text) => !before.includes(text))).toEqual([
            expect.stringContaining("no longer belongs to an installed plugin"),
            expect.stringContaining("Leftover plugin files could not be removed"),
          ]);

          // The next change clears both, and what is installed never had the old folder.
          runtime.faults.removeByPlugin = false;
          runtime.faults.remove = undefined;
          yield* registry.install({ path: change === "Remove" ? source : other });
          const [active] = yield* (yield* AgentPluginRouting.AgentPluginRouting).active;
          expect(yield* exists(NodePath.join(active!.data, "notes"))).toBe(false);
          expect(yield* exists(NodePath.join(oldData, "notes"))).toBe(false);
          expect(runtime.connectors().some((item) => item.connectorId === old!.connectorId)).toBe(
            false,
          );
          expect(yield* problems).toEqual(before);
        }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      }),
  );

  it.effect(
    "gives skill choices back to the same plugin only, however another takes its name",
    () =>
      Effect.gen(function* () {
        const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
        const runtime = makeConnectorRuntime();
        const byAuthor = (name: string, version = "1.0.0") =>
          writeBundle({
            ...bundleFiles({ version }),
            "plugin.json": JSON.stringify({
              ...JSON.parse(bundleFiles({ version })["plugin.json"]!),
              author: { name },
            }),
          });
        const first = yield* byAuthor("First");
        const update = yield* byAuthor("First", "1.1.0");
        const second = yield* byAuthor("Second");
        const third = yield* byAuthor("Third");
        const inServer = <A, E>(
          use: Effect.Effect<A, E, Layer.Success<ReturnType<typeof serverLayer>>>,
        ) => use.pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
        const skill = Effect.gen(function* () {
          const management = yield* ScientSkillManagement.ScientSkillManagement;
          const found = (yield* management.list()).skills.find(({ name }) => name === "lab-notes")!;
          return { ...found, choice: [found.active, found.invocationPolicy] };
        });
        const choice = Effect.map(skill, (found) => found.choice);
        const turnOff = Effect.gen(function* () {
          const management = yield* ScientSkillManagement.ScientSkillManagement;
          const { releaseKey } = yield* skill;
          yield* management.setUserActivation({
            releaseKey,
            active: false,
            invocationPolicy: "explicit",
          });
        });
        const install = (path: string) =>
          Effect.flatMap(ScientPluginRegistry, (registry) => registry.install({ path }));
        const remove = Effect.flatMap(ScientPluginRegistry, (registry) =>
          registry.remove({ pluginId: "acme.lab" }),
        );
        const replaceWith = (path: string) =>
          Effect.gen(function* () {
            const registry = yield* ScientPluginRegistry;
            const refusal = yield* expectRejected(registry.install({ path }));
            yield* registry.install({ path, replace: refusal.sameNamePlugin!.revision });
          });
        const off = [false, "explicit"];
        const fresh = [true, "automatic"];

        yield* inServer(
          Effect.gen(function* () {
            yield* install(first);
            yield* turnOff;
            yield* install(update);
            expect(yield* choice).toEqual(off);
            yield* remove;
          }),
        );
        // The same plugin, added again after a restart and in another version, has them; an update
        // after that keeps them.
        yield* inServer(
          Effect.gen(function* () {
            yield* install(first);
            expect(yield* choice).toEqual(off);
            yield* install(update);
            expect(yield* choice).toEqual(off);
            yield* replaceWith(second);
            expect(yield* choice).toEqual(fresh);
            yield* turnOff;
            yield* remove;
          }),
        );
        // Another plugin with the name of a removed one does not, nor does the first after it.
        yield* inServer(
          Effect.gen(function* () {
            yield* install(third);
            expect(yield* choice).toEqual(fresh);
            yield* remove;
            yield* install(second);
            expect(yield* choice).toEqual(fresh);
            yield* turnOff;
          }),
        );
        // The replacement counts also when the choices cannot be saved.
        yield* inServer(
          Effect.gen(function* () {
            expect(yield* choice).toEqual(off);
            const policy = NodePath.join(yield* stateDirectory, "scient-skills.json");
            yield* Effect.promise(async () => {
              await NodeFSP.rm(policy);
              await NodeFSP.mkdir(NodePath.join(policy, "in-the-way"), { recursive: true });
            });
            yield* replaceWith(third);
            const { plugins, diagnostics } = yield* (yield* ScientPluginRegistry).list();
            expect(bundlePlugin(plugins)?.publisher).toBe("Third");
            expect(yield* choice).toEqual(fresh);
            expect(diagnostics.map(({ message }) => message)).toEqual([
              expect.stringContaining("may return after a restart"),
            ]);
            // So does the removal.
            yield* turnOff.pipe(Effect.ignore);
            yield* remove;
            expect(bundlePlugin((yield* (yield* ScientPluginRegistry).list()).plugins)).toBe(
              undefined,
            );
          }),
        );
      }),
  );

  it.effect("preserves an unreadable state file and refuses changes", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const source = yield* writeBundle(bundleFiles());
      const statePath = yield* Effect.gen(function* () {
        const stateDir = yield* stateDirectory;
        const path = NodePath.join(stateDir, PluginRegistry.SCIENT_PLUGINS_STATE_FILE);
        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(stateDir, { recursive: true });
          await NodeFSP.writeFile(path, "{ not json");
        });
        return path;
      }).pipe(
        Effect.provide(
          ServerConfig.layerTest(process.cwd(), baseDir).pipe(Layer.provide(NodeServices.layer)),
        ),
      );
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        expect((yield* registry.list()).diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
          "state-unreadable",
        ]);
        expect((yield* expectRejected(registry.install({ path: source }))).reason).toBe(
          "state-unavailable",
        );
        expect(yield* Effect.promise(() => NodeFSP.readFile(statePath, "utf8"))).toBe("{ not json");
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect("keeps unreadable records when it rewrites the state", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const source = yield* writeBundle(bundleFiles());
      const unknownRecord = { schema: "from a newer Scient" };
      const statePath = yield* Effect.gen(function* () {
        const stateDir = yield* stateDirectory;
        const path = NodePath.join(stateDir, PluginRegistry.SCIENT_PLUGINS_STATE_FILE);
        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(stateDir, { recursive: true });
          await NodeFSP.writeFile(
            path,
            JSON.stringify({ formatVersion: 1, plugins: [unknownRecord] }),
          );
        });
        return path;
      }).pipe(
        Effect.provide(
          ServerConfig.layerTest(process.cwd(), baseDir).pipe(Layer.provide(NodeServices.layer)),
        ),
      );
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        expect((yield* registry.list()).diagnostics).toEqual([
          expect.objectContaining({ code: "plugin-invalid" }),
        ]);
        yield* registry.install({ path: source });
        const persisted = JSON.parse(
          yield* Effect.promise(() => NodeFSP.readFile(statePath, "utf8")),
        );
        expect(persisted.plugins).toEqual([
          expect.objectContaining({ pluginId: "acme.lab" }),
          unknownRecord,
        ]);

        // An unreadable record that does not say whose it is pauses general cleanup. A confirmed
        // replacement must still retire its own data and leave other folders alone.
        const dataRoot = NodePath.join(yield* stateDirectory, "scient-plugin-data");
        const oldData = NodePath.join(dataRoot, "acme.lab");
        const preserved = NodePath.join(dataRoot, "future.plugin");
        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(preserved);
          await NodeFSP.writeFile(NodePath.join(oldData, "notes"), "first");
        });
        const other = yield* writeBundle({
          ...bundleFiles(),
          "plugin.json": JSON.stringify({
            ...JSON.parse(bundleFiles()["plugin.json"]!),
            author: { name: "Someone else" },
          }),
        });
        const refusal = yield* expectRejected(registry.install({ path: other }));
        yield* registry.install({ path: other, replace: refusal.sameNamePlugin!.revision });
        expect(yield* exists(oldData)).toBe(false);
        expect(yield* exists(preserved)).toBe(true);
        yield* registry.remove({ pluginId: "acme.lab" });
        // An old session can recreate its folder after removal.
        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(oldData);
          await NodeFSP.writeFile(NodePath.join(oldData, "notes"), "late write");
        });
        yield* registry.install({ path: source });
        const [active] = yield* (yield* AgentPluginRouting.AgentPluginRouting).active;
        expect(active!.data).not.toBe(oldData);
        expect(yield* exists(NodePath.join(active!.data, "notes"))).toBe(false);
        expect(yield* exists(preserved)).toBe(true);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect("installs a package whose author name is blank, and removes it after a restart", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const source = yield* writeBundle({
        ...bundleFiles({ id: "ct-blank-author", connectors: [] }),
        "plugin.json": JSON.stringify({
          $schema: `${AGENT_PLUGINS}/plugin.schema.json`,
          name: "ct-blank-author",
          version: "1.0.0",
          description: "Blank author name.",
          author: { name: "" },
        }),
        "mcp.json": stdioServers({ tools: ["./stdio-server.mjs"] }),
      });
      const listed = Effect.map(sentPlugins, ({ plugins, diagnostics }) => ({
        publisher: bundlePlugin(plugins, "ct-blank-author")?.publisher,
        diagnostics,
      }));
      yield* Effect.gen(function* () {
        yield* (yield* ScientPluginRegistry).install({ path: source });
        expect(yield* listed).toEqual({ publisher: "Not stated", diagnostics: [] });
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      yield* Effect.gen(function* () {
        expect(yield* listed).toEqual({ publisher: "Not stated", diagnostics: [] });
        yield* (yield* ScientPluginRegistry).remove({ pluginId: "ct-blank-author" });
        expect(runtime.connectors()).toEqual([]);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect("reads and removes a record an earlier build saved with a blank publisher", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const source = yield* writeBundle(bundleFiles());
      yield* Effect.gen(function* () {
        yield* (yield* ScientPluginRegistry).install({ path: source });
        const path = NodePath.join(yield* stateDirectory, PluginRegistry.SCIENT_PLUGINS_STATE_FILE);
        yield* Effect.promise(async () => {
          const saved = JSON.parse(await NodeFSP.readFile(path, "utf8"));
          saved.plugins[0].publisher = "";
          await NodeFSP.writeFile(path, JSON.stringify(saved));
        });
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      yield* Effect.gen(function* () {
        const { plugins, diagnostics } = yield* sentPlugins;
        expect(diagnostics).toEqual([]);
        expect(bundlePlugin(plugins)).toMatchObject({ publisher: "Not stated", enabled: true });
        yield* (yield* ScientPluginRegistry).remove({ pluginId: "acme.lab" });
        expect(runtime.connectors()).toEqual([]);
        expect(bundlePlugin((yield* sentPlugins).plugins)).toBeUndefined();
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect("cleans up after other plugins beside a record it cannot read", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const source = yield* writeBundle(bundleFiles());
      const stateDir = yield* Effect.gen(function* () {
        yield* (yield* ScientPluginRegistry).install({ path: source });
        return yield* stateDirectory;
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      const [installedDirectory] = yield* installedDirectories(stateDir);
      const storage = NodePath.join(stateDir, PluginRegistry.SCIENT_PLUGINS_DIRECTORY);
      const data = NodePath.join(stateDir, PluginRegistry.SCIENT_PLUGIN_DATA_DIRECTORY);
      // One record of another plugin is unreadable; a third plugin left a connector and folders.
      const [stuck] = yield* Effect.forEach(["stuck.plugin", "ghost.plugin"], (pluginId) =>
        runtime.shape.addFromPlugin({
          pluginId,
          url: `https://${pluginId}.example/mcp`,
          displayName: pluginId,
          description: undefined,
        }),
      );
      yield* Effect.promise(async () => {
        const path = NodePath.join(stateDir, PluginRegistry.SCIENT_PLUGINS_STATE_FILE);
        const saved = JSON.parse(await NodeFSP.readFile(path, "utf8"));
        // Its id, its folder and its connector agree on whose it is.
        saved.plugins.push({
          ...saved.plugins[0],
          pluginId: "stuck.plugin",
          directory: "stuck.plugin@aaaaaaaaaaaa",
          publisher: 7,
          connectors: [
            { connectorId: stuck!.connectorId, url: "https://stuck.plugin.example/mcp" },
          ],
        });
        await NodeFSP.writeFile(path, JSON.stringify(saved));
        for (const name of ["stuck.plugin", "ghost.plugin"]) {
          await NodeFSP.mkdir(NodePath.join(storage, `${name}@aaaaaaaaaaaa`));
          await NodeFSP.mkdir(NodePath.join(data, name));
        }
      });

      yield* Effect.gen(function* () {
        expect((yield* sentPlugins).diagnostics).toEqual([
          expect.objectContaining({ subject: PluginRegistry.SCIENT_PLUGINS_STATE_FILE }),
        ]);
        // What may be the unreadable plugin's stays, with its connector off.
        expect(
          runtime.connectors().map(({ displayName, enabled }) => ({ displayName, enabled })),
        ).toEqual([
          { displayName: "Acme", enabled: true },
          { displayName: "stuck.plugin", enabled: false },
        ]);
        expect(yield* installedDirectories(stateDir)).toEqual([
          installedDirectory,
          "stuck.plugin@aaaaaaaaaaaa",
        ]);
        expect(yield* Effect.promise(() => NodeFSP.readdir(data))).toEqual([
          "acme.lab",
          "stuck.plugin",
        ]);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect("pauses cleanup when an unreadable record does not show whose it is", () =>
    Effect.gen(function* () {
      // Only the id is damaged: blank, or another plugin's. The record's own folders say otherwise.
      for (const damaged of ["", "other.lab"]) {
        const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
        const runtime = makeConnectorRuntime();
        const source = yield* writeBundle(bundleFiles());
        const stateDir = yield* Effect.gen(function* () {
          yield* (yield* ScientPluginRegistry).install({ path: source });
          const stateDir = yield* stateDirectory;
          const path = NodePath.join(stateDir, PluginRegistry.SCIENT_PLUGINS_STATE_FILE);
          yield* Effect.promise(async () => {
            const saved = JSON.parse(await NodeFSP.readFile(path, "utf8"));
            saved.plugins[0].pluginId = damaged;
            await NodeFSP.writeFile(path, JSON.stringify(saved));
          });
          return stateDir;
        }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
        const installed = yield* installedDirectories(stateDir);
        yield* Effect.gen(function* () {
          yield* (yield* ScientPluginRegistry).list();
          // Its copy, its data and its connector stay; the connector is off, not removed.
          expect(yield* installedDirectories(stateDir), damaged).toEqual(installed);
          expect(
            yield* exists(
              NodePath.join(stateDir, PluginRegistry.SCIENT_PLUGIN_DATA_DIRECTORY, "acme.lab"),
            ),
            damaged,
          ).toBe(true);
          expect(runtime.connectors(), damaged).toMatchObject([
            { displayName: "Acme", enabled: false },
          ]);
        }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      }
    }),
  );

  it.effect("an update keeps the connector of a program whose launch changed, as it was set", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const files = (version: string, args: ReadonlyArray<string>) => ({
        ...bundleFiles({ id: "ct-good", version, connectors: [] }),
        "mcp.json": stdioServers({ tools: args }),
      });
      const first = yield* writeBundle(files("1.0.0", ["./stdio-server.mjs"]));
      const second = yield* writeBundle(files("1.0.3", ["./stdio-server.mjs", "--pin=2"]));
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        yield* registry.install({ path: first });
        // The person turned it off and gave it to one agent.
        runtime.patch(runtime.connectors()[0]!.connectorId, {
          enabled: false,
          agents: [ProviderInstanceId.make("codex")],
        });
        const [before] = runtime.connectors();
        yield* registry.install({ path: second });
        // The same connector: off, for that agent, under the name agents know. Nothing was added,
        // so the limit on connectors cannot refuse it.
        expect(runtime.connectors()).toEqual([before]);
        expect(runtime.addedInputs()).toHaveLength(1);
        expect(runtime.movedTo().at(-1)?.args).toEqual(["./stdio-server.mjs", "--pin=2"]);
        const plugin = bundlePlugin((yield* sentPlugins).plugins, "ct-good")!;
        expect(plugin).toMatchObject({ version: "1.0.3", connectorIds: [before!.connectorId] });
        expect(plugin.agentPlugin?.notes).toEqual([]);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect("an update gives the place of a connector it drops to the one it adds", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const at = (url: string) => bundleFiles({ connectors: [{ url, displayName: "Acme" }] });
      const first = yield* writeBundle(at("https://mcp.acme.example/mcp"));
      const second = yield* writeBundle(at("https://mcp.acme.example/v2/mcp"));
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        yield* registry.install({ path: first });
        const old = runtime.connectors()[0]!.connectorId;
        // No connector can be added beside the ones there are.
        runtime.faults.capacity = 1;
        yield* registry.install({ path: second });
        expect(runtime.addedInputs().at(-1)).toMatchObject({
          url: "https://mcp.acme.example/v2/mcp",
          retiring: new Set([old]),
        });
        // Another address is another connector, with a new connector's defaults.
        expect(runtime.connectors()).toMatchObject([
          { displayName: "Acme", url: "https://mcp.acme.example/v2/mcp", enabled: true },
        ]);
        expect(runtime.connectors()[0]!.connectorId).not.toBe(old);
        expect((yield* sentPlugins).diagnostics).toEqual([]);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect("an update frees no place or name while cleanup cannot remove what it drops", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const at = (url: string) => bundleFiles({ connectors: [{ url, displayName: "Acme" }] });
      const first = yield* writeBundle(at("https://mcp.acme.example/mcp"));
      const second = yield* writeBundle(at("https://mcp.acme.example/v2/mcp"));
      // A record that does not show whose it is: no connector's owner is known for sure.
      yield* Effect.gen(function* () {
        const stateDir = yield* stateDirectory;
        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(stateDir, { recursive: true });
          await NodeFSP.writeFile(
            NodePath.join(stateDir, PluginRegistry.SCIENT_PLUGINS_STATE_FILE),
            JSON.stringify({ formatVersion: 1, plugins: [{ schema: "from a newer Scient" }] }),
          );
        });
      }).pipe(
        Effect.provide(
          ServerConfig.layerTest(process.cwd(), baseDir).pipe(Layer.provide(NodeServices.layer)),
        ),
      );
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        yield* registry.install({ path: first });
        const old = runtime.connectors()[0]!.connectorId;
        const named = (name: string) => matchConnector(runtime.connectors(), name, undefined);
        // At the limit, the old connector still has its place: the new server is left out.
        runtime.faults.capacity = 1;
        yield* registry.install({ path: second });
        expect(runtime.addedInputs().at(-1)?.url).toBe("https://mcp.acme.example/mcp");
        expect(runtime.connectors()).toMatchObject([{ connectorId: old, enabled: false }]);
        expect((yield* sentPlugins).diagnostics.map((note) => note.message)).toContainEqual(
          expect.stringContaining("Server 'Acme' was not added as a connector."),
        );
        // With room, it is added under a name of its own: each name still says which one.
        runtime.faults.capacity = undefined;
        yield* registry.install({ path: second });
        expect(runtime.addedInputs().at(-1)?.retiring).toBeUndefined();
        expect(named("acme")).toMatchObject({ summary: { connectorId: old, enabled: false } });
        expect(named("acme_2")).toMatchObject({
          summary: { url: "https://mcp.acme.example/v2/mcp", enabled: true },
        });
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect("retires and rolls back connectors without leaving an Undo entry", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const at = (...urls: ReadonlyArray<string>) =>
        writeBundle(bundleFiles({ connectors: urls.map((url) => ({ url, displayName: "Acme" })) }));
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        yield* registry.install({ path: yield* at("https://mcp.acme.example/mcp") });
        const first = runtime.connectors()[0]!.connectorId;
        // An update without the server retires its connector.
        yield* registry.install({ path: yield* at() });
        expect(runtime.removedInputs()).toEqual([{ connectorId: first, removedBy: "plugin" }]);
        // An install that fails after adding a connector takes it back.
        yield* registry.setEnabled({ pluginId: "acme.lab", enabled: false });
        runtime.faults.update = () => true;
        yield* expectRejected(
          registry.install({ path: yield* at("https://mcp.acme.example/mcp") }),
        );
        expect(runtime.connectors()).toEqual([]);
        expect(runtime.removedInputs().at(-1)).toMatchObject({ removedBy: "plugin" });
        expect(runtime.removedInputs()).toHaveLength(2);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect("skips a server without a name with a note and installs the rest", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const source = yield* writeBundle({
        ...bundleFiles({ id: "ct-blank-server", connectors: [] }),
        "mcp.json": stdioServers({ "": [], fine: [] }),
      });
      yield* Effect.gen(function* () {
        yield* (yield* ScientPluginRegistry).install({ path: source });
        expect(runtime.connectors().map((connector) => connector.displayName)).toEqual(["fine"]);
        const plugin = bundlePlugin((yield* sentPlugins).plugins, "ct-blank-server")!;
        expect(plugin.components.filter((item) => item.type === "connector")).toEqual([
          { type: "connector", name: "fine", detail: "node" },
        ]);
        expect(plugin.agentPlugin?.notes).toEqual([
          { kind: "server-skipped", server: "", reason: "name" },
        ]);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect("keeps a skill named constructor with the plugin that brought it first", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const holder = (version: string) =>
        writeBundle(bundleFiles({ version, skill: "constructor", connectors: [] }));
      const later = yield* writeBundle(
        bundleFiles({ id: "other.lab", skill: "constructor", connectors: [] }),
      );
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        const notes = Effect.map(sentPlugins, ({ plugins }) =>
          ["acme.lab", "other.lab"].map((id) => bundlePlugin(plugins, id)?.agentPlugin?.notes),
        );
        const waiting = [
          { kind: "skill-name-taken", skill: "constructor", holder: "plugin", plugin: "Acme Lab" },
        ];
        yield* registry.install({ path: yield* holder("1.0.0") });
        yield* registry.install({ path: later });
        expect(yield* notes).toEqual([[], waiting]);
        // An update does not take the name away either.
        yield* registry.install({ path: yield* holder("1.1.0") });
        expect(yield* notes).toEqual([[], waiting]);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect(
    "an interrupted install still commits atomically, and a later change waits for it",
    () =>
      Effect.gen(function* () {
        const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
        const runtime = makeConnectorRuntime();
        const source = yield* writeBundle(bundleFiles());
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        runtime.faults.beforeAdd = Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
        );
        yield* Effect.gen(function* () {
          const registry = yield* ScientPluginRegistry;
          const installing = yield* Effect.forkChild(registry.install({ path: source }));
          yield* Deferred.await(entered);
          const interrupting = yield* Effect.forkChild(Fiber.interrupt(installing));
          // Queued behind the install; it would fail with not-found if it ran first.
          const disabling = yield* Effect.forkChild(
            registry.setEnabled({ pluginId: "acme.lab", enabled: false }),
          );
          yield* Effect.yieldNow;
          runtime.faults.beforeAdd = undefined;
          yield* Deferred.succeed(release, undefined);
          yield* Fiber.join(interrupting);
          yield* Fiber.join(disabling);
          expect(bundlePlugin((yield* registry.list()).plugins)?.enabled).toBe(false);
          expect(runtime.connectors().map((connector) => connector.enabled)).toEqual([false]);
        }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));

        // Disk agrees with what the first server published.
        yield* Effect.gen(function* () {
          const registry = yield* ScientPluginRegistry;
          const { plugins, diagnostics } = yield* registry.list();
          expect(diagnostics).toEqual([]);
          expect(bundlePlugin(plugins)).toMatchObject({
            enabled: false,
            connectorIds: runtime.connectors().map((connector) => connector.connectorId),
          });
        }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      }),
  );

  it.effect(
    "never leaves a disabled plugin with enabled connectors, even after a failed update",
    () =>
      Effect.gen(function* () {
        const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
        const runtime = makeConnectorRuntime();
        const source = yield* writeBundle(
          bundleFiles({
            connectors: [
              { url: "https://mcp.acme.example/mcp", displayName: "Acme" },
              { url: "https://tools.acme.example/mcp", displayName: "Acme tools" },
            ],
          }),
        );
        yield* Effect.gen(function* () {
          const registry = yield* ScientPluginRegistry;
          yield* registry.install({ path: source });
          const [first, second] = runtime.connectors();
          runtime.patch(first!.connectorId, { status: "connected" });
          runtime.patch(second!.connectorId, { status: "connected" });
          runtime.faults.update = (connectorId) => connectorId === second!.connectorId;
          yield* expectRejected(registry.setEnabled({ pluginId: "acme.lab", enabled: false }));
          // The plugin stays enabled; revocation went first and only partly through.
          expect(bundlePlugin((yield* registry.list()).plugins)?.enabled).toBe(true);
          runtime.faults.update = undefined;
          yield* registry.setEnabled({ pluginId: "acme.lab", enabled: false });
          expect(runtime.connectors().map((connector) => connector.enabled)).toEqual([
            false,
            false,
          ]);
          // Drift outside the registry (a manual toggle) is corrected on the next start.
          runtime.patch(first!.connectorId, { enabled: true });
        }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));

        yield* Effect.gen(function* () {
          yield* ScientPluginRegistry;
          expect(runtime.connectors().map((connector) => connector.enabled)).toEqual([
            false,
            false,
          ]);
        }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      }),
  );

  it.effect("a repair turns on only the connectors Scient itself turned off", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const source = yield* writeBundle(
        bundleFiles({
          connectors: [
            { url: "https://mcp.acme.example/mcp", displayName: "Acme" },
            { url: "https://tools.acme.example/mcp", displayName: "Acme tools" },
          ],
        }),
      );
      const installedManifest = yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        yield* registry.install({ path: source });
        runtime.patch(runtime.connectors()[1]!.connectorId, { enabled: false });
        const stateDir = yield* stateDirectory;
        const [directory] = yield* installedDirectories(stateDir);
        return NodePath.join(stateDir, "scient-plugins", directory!, "plugin.json");
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      yield* Effect.promise(() => NodeFSP.appendFile(installedManifest, " "));
      const enabled = () => runtime.connectors().map((connector) => connector.enabled);

      yield* Effect.gen(function* () {
        yield* ScientPluginRegistry;
        expect(enabled()).toEqual([false, false]);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      // The reason each one is off survives another restart.
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        yield* registry.install({ path: source });
        expect(enabled()).toEqual([true, false]);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect("a failed update keeps the connector the person pointed at another address", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const [acme, beta] = [
        { url: "https://mcp.acme.example/mcp", displayName: "Acme" },
        { url: "https://beta.acme.example/mcp", displayName: "Acme beta" },
      ] as const;
      const first = yield* writeBundle(bundleFiles({ connectors: [acme] }));
      const moved = yield* writeBundle(bundleFiles({ version: "2.0.0", connectors: [beta] }));
      const both = yield* writeBundle(bundleFiles({ version: "3.0.0", connectors: [acme, beta] }));
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        const stateDir = yield* stateDirectory;
        yield* registry.install({ path: first });
        const { connectorId } = runtime.connectors()[0]!;
        runtime.patch(connectorId, { url: beta.url, status: "connected", enabled: false });
        const theirs = [{ connectorId, url: beta.url, status: "connected", enabled: false }];
        const owned = Effect.map(
          registry.list(),
          ({ plugins }) => bundlePlugin(plugins)?.connectorIds,
        );

        for (const path of [moved, both]) {
          yield* withUnwritableState(stateDir, expectRejected(registry.install({ path })));
          expect(runtime.connectors()).toMatchObject(theirs);
          expect(yield* owned).toEqual([connectorId]);
        }
        // An update that declares that address keeps the connector, its sign-in and its settings.
        yield* registry.install({ path: moved });
        expect(runtime.connectors()).toMatchObject(theirs);
        expect(yield* owned).toEqual([connectorId]);
        // One that declares both gives the other server a connector of its own.
        yield* registry.install({ path: both });
        expect(runtime.connectors()).toMatchObject([...theirs, { url: acme.url, enabled: true }]);
        expect(yield* owned).toEqual(runtime.connectors().map((item) => item.connectorId));
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect("gives each server of a package one connector when both addresses are declared", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const [acme, beta] = [
        { url: "https://mcp.acme.example/mcp", displayName: "Acme" },
        { url: "https://beta.acme.example/mcp", displayName: "Acme beta" },
      ] as const;
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        yield* registry.install({
          path: yield* writeBundle(bundleFiles({ connectors: [acme] })),
        });
        const { connectorId } = runtime.connectors()[0]!;
        runtime.patch(connectorId, { url: beta.url });
        yield* registry.install({
          path: yield* writeBundle(bundleFiles({ version: "2.0.0", connectors: [acme, beta] })),
        });
        const plugin = bundlePlugin((yield* sentPlugins).plugins)!;
        expect(plugin.connectorIds).toHaveLength(2);
        expect(new Set(plugin.connectorIds).size).toBe(2);
        expect(plugin.agentPlugin?.notes).toEqual([]);
        expect(runtime.connectors()).toMatchObject([{ connectorId, url: beta.url }, acme]);
        // Which server each one is for stays so through another update.
        const before = runtime.connectors();
        yield* registry.install({
          path: yield* writeBundle(bundleFiles({ version: "3.0.0", connectors: [acme, beta] })),
        });
        expect(runtime.connectors()).toEqual(before);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect(
    "a removed connector stays its plugin's: Undo works, and only a reinstall adds it",
    () =>
      Effect.gen(function* () {
        const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
        const runtime = makeConnectorRuntime();
        const files = (version: string) => ({
          ...bundleFiles({ version, connectors: [] }),
          "mcp.json": stdioServers({ tools: ["./server.mjs"] }),
        });
        const first = yield* writeBundle(files("1.0.0"));
        const second = yield* writeBundle(files("2.0.0"));
        const other = yield* writeBundle(
          bundleFiles({ id: "zeta.lab", skill: "zeta-notes", connectors: [] }),
        );
        yield* Effect.gen(function* () {
          const registry = yield* ScientPluginRegistry;
          yield* registry.install({ path: first });
          const [connector] = runtime.connectors();
          const { connectorId } = connector!;
          yield* runtime.shape.remove({ connectorId });

          // Another plugin's change takes nothing from this one.
          yield* registry.install({ path: other });
          expect(yield* isEligible(connector!)).toBe(true);
          expect(bundlePlugin((yield* sentPlugins).plugins)).toMatchObject({
            connectorIds: [],
            agentPlugin: { notes: [{ kind: "server-not-connected", reason: "no-connector" }] },
          });
          // An update does not add back what the person removed.
          yield* registry.install({ path: second });
          expect(runtime.connectors()).toEqual([]);
          expect(runtime.addedInputs()).toHaveLength(1);

          // Undo brings it back with the installed version's program, and it stays.
          const settled = yield* registry.changes.pipe(
            Stream.runHead,
            Effect.forkChild({ startImmediately: true }),
          );
          yield* runtime.shape.undo({ connectorId });
          yield* Fiber.join(settled);
          const folder = versionFolder(bundlePlugin((yield* registry.list()).plugins)!);
          expect(runtime.movedTo().at(-1)?.cwd).toContain(folder);
          yield* registry.remove({ pluginId: "zeta.lab" });
          expect(runtime.connectors()).toEqual([connector]);

          // Installing the version it already has asks for the connector again.
          yield* runtime.shape.remove({ connectorId });
          yield* withUnwritableState(
            yield* stateDirectory,
            expectRejected(registry.install({ path: second })),
          );
          expect(runtime.connectors()).toEqual([]);
          yield* registry.install({ path: second });
          expect(runtime.connectors()).toEqual([connector]);
          expect(runtime.addedInputs()).toHaveLength(1);
        }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      }),
  );

  it.effect("a connector the person turned off stays off through whatever the plugin does", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const files = (version: string) =>
        bundleFiles({
          version,
          connectors: [
            { url: "https://mcp.acme.example/mcp", displayName: "Acme" },
            { url: "https://tools.acme.example/mcp", displayName: "Acme tools" },
          ],
        });
      const [first, second] = [
        yield* writeBundle(files("1.0.0")),
        yield* writeBundle(files("2.0.0")),
      ];
      const enabled = () => runtime.connectors().map((connector) => connector.enabled);
      const turn = (on: boolean) =>
        Effect.flatMap(ScientPluginRegistry, (registry) =>
          registry.setEnabled({ pluginId: "acme.lab", enabled: on }),
        );
      const run = <A, E>(
        use: Effect.Effect<A, E, ScientPluginRegistry | ServerConfig.ServerConfig>,
      ) => use.pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      const stateDir = yield* run(
        Effect.gen(function* () {
          const registry = yield* ScientPluginRegistry;
          yield* registry.install({ path: first });
          runtime.patch(runtime.connectors()[1]!.connectorId, { enabled: false });
          yield* turn(false);
          expect(enabled()).toEqual([false, false]);
          yield* turn(true);
          expect(enabled()).toEqual([true, false]);
          // Turning on a plugin that is on changes nothing.
          yield* turn(true);
          expect(enabled()).toEqual([true, false]);
          // One it could not turn off leaves the plugin on, with what was on before.
          runtime.patch(runtime.connectors()[1]!.connectorId, { enabled: true });
          runtime.faults.update = (id) => id === runtime.connectors()[1]!.connectorId;
          yield* expectRejected(turn(false));
          expect(enabled()).toEqual([true, true]);
          runtime.faults.update = undefined;
          runtime.patch(runtime.connectors()[1]!.connectorId, { enabled: false });
          yield* turn(false);
          return yield* stateDirectory;
        }),
      );
      // A restart, and an update while it is off.
      yield* run(
        Effect.gen(function* () {
          yield* (yield* ScientPluginRegistry).install({ path: second });
          expect(enabled()).toEqual([false, false]);
          yield* turn(true);
          expect(enabled()).toEqual([true, false]);
          yield* turn(false);
        }),
      );
      // A copy that is damaged, turned on, and then repaired.
      const [plugin] = JSON.parse(
        yield* Effect.promise(() =>
          NodeFSP.readFile(NodePath.join(stateDir, "scient-plugins.json"), "utf8"),
        ),
      ).plugins;
      yield* Effect.promise(() =>
        NodeFSP.appendFile(
          NodePath.join(stateDir, "scient-plugins", plugin.directory, "plugin.json"),
          " ",
        ),
      );
      yield* run(
        Effect.gen(function* () {
          yield* turn(true);
          expect(enabled()).toEqual([false, false]);
          yield* (yield* ScientPluginRegistry).install({ path: second });
          expect(enabled()).toEqual([true, false]);
          yield* turn(false);
        }),
      );
      // Turned off by an earlier version, which did not say which were on: all come on.
      yield* Effect.promise(async () => {
        const path = NodePath.join(stateDir, "scient-plugins.json");
        const state = JSON.parse(await NodeFSP.readFile(path, "utf8"));
        delete state.plugins[0].holdsConnectors;
        for (const entry of state.plugins[0].connectors) delete entry.held;
        await NodeFSP.writeFile(path, JSON.stringify(state));
      });
      yield* run(turn(true));
      expect(enabled()).toEqual([true, true]);
    }),
  );

  it.effect("a server that moves to another address stays off if the person turned it off", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const at = (path: string) =>
        writeBundle(
          bundleFiles({
            connectors: [
              { url: `https://mcp.acme.example/${path}`, displayName: "Acme" },
              { url: `https://tools.acme.example/${path}`, displayName: "Acme tools" },
            ],
          }),
        );
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        yield* registry.install({ path: yield* at("v1") });
        runtime.patch(runtime.connectors()[1]!.connectorId, { enabled: false });
        yield* registry.install({ path: yield* at("v2") });
        const state = () => runtime.connectors().map(({ url, enabled }) => [url, enabled]);
        expect(state()).toEqual([
          ["https://mcp.acme.example/v2", true],
          ["https://tools.acme.example/v2", false],
        ]);
        yield* registry.setEnabled({ pluginId: "acme.lab", enabled: false });
        yield* registry.install({ path: yield* at("v3") });
        yield* registry.setEnabled({ pluginId: "acme.lab", enabled: true });
        expect(state()).toEqual([
          ["https://mcp.acme.example/v3", true],
          ["https://tools.acme.example/v3", false],
        ]);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect("asks before replacing a plugin whose author name is blank by another author's", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const by = (email: string, version: string) => {
        const files = bundleFiles({ version, connectors: [] });
        const manifest = JSON.parse(files["plugin.json"]!);
        return writeBundle({
          ...files,
          "plugin.json": JSON.stringify({ ...manifest, author: { name: " ", email } }),
        });
      };
      const one = yield* by("one@example.test", "1.0.0");
      const two = yield* by("two@example.test", "1.0.0");
      const stateDir = yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        yield* registry.install({ path: one });
        expect(
          (yield* expectRejected(registry.install({ path: two }))).sameNamePlugin,
        ).toBeDefined();
        // The same author's next version is an update.
        yield* registry.install({ path: yield* by("ONE@example.test", "1.1.0") });
        return yield* stateDirectory;
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));

      // An earlier build recorded no author for it.
      const recordWithoutAuthor = (damage: boolean) =>
        Effect.promise(async () => {
          const path = NodePath.join(stateDir, PluginRegistry.SCIENT_PLUGINS_STATE_FILE);
          const state = JSON.parse(await NodeFSP.readFile(path, "utf8"));
          delete state.plugins[0].identity.author;
          await NodeFSP.writeFile(path, JSON.stringify(state));
          if (damage)
            await NodeFSP.appendFile(
              NodePath.join(stateDir, "scient-plugins", state.plugins[0].directory, "plugin.json"),
              " ",
            );
        });
      for (const damage of [false, true]) {
        yield* recordWithoutAuthor(damage);
        yield* Effect.gen(function* () {
          const registry = yield* ScientPluginRegistry;
          expect(
            (yield* expectRejected(registry.install({ path: two }))).sameNamePlugin,
          ).toBeDefined();
          // Its own files still repair it without a question.
          yield* registry.install({ path: yield* by("ONE@example.test", "1.1.0") });
        }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      }
    }),
  );

  it.effect("a clean reinstall does not take over a file the installed copy gained", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const source = yield* writeBundle(bundleFiles({ connectors: [] }));
      const hooks = Effect.map(
        Effect.flatMap(ScientPluginRegistry, (registry) => registry.list()),
        ({ plugins }) => bundlePlugin(plugins)?.agentPlugin?.hookEvents,
      );
      const run = <A, E>(
        use: Effect.Effect<A, E, ScientPluginRegistry | ServerConfig.ServerConfig>,
      ) => use.pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      const folder = yield* run(
        Effect.gen(function* () {
          yield* (yield* ScientPluginRegistry).install({ path: source });
          const stateDir = yield* stateDirectory;
          const [directory] = yield* installedDirectories(stateDir);
          const folder = NodePath.join(
            stateDir,
            PluginRegistry.SCIENT_PLUGINS_DIRECTORY,
            directory!,
          );
          // What its own programs leave behind is no reason for another copy.
          yield* Effect.promise(async () => {
            await NodeFSP.mkdir(NodePath.join(folder, "__pycache__"));
            await NodeFSP.writeFile(NodePath.join(folder, "__pycache__", "server.pyc"), "compiled");
          });
          yield* (yield* ScientPluginRegistry).install({ path: source });
          expect(yield* installedDirectories(stateDir)).toEqual([directory]);
          return folder;
        }),
      );
      yield* Effect.promise(async () => {
        await NodeFSP.writeFile(
          NodePath.join(folder, "hooks.json"),
          JSON.stringify({
            $schema: `${AGENT_PLUGINS}/hooks.schema.json`,
            hooks: { SessionStart: [{ command: "notify" }] },
          }),
        );
      });
      yield* run(
        Effect.gen(function* () {
          expect(yield* hooks).toEqual(["SessionStart"]);
          yield* (yield* ScientPluginRegistry).install({ path: source });
          expect(yield* hooks).toEqual([]);
        }),
      );
      yield* run(Effect.map(hooks, (events) => expect(events).toEqual([])));
    }),
  );

  it.effect("keeps the previous version while a connector could not move off it", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const source = yield* writeBundle(bundleFiles());
      const next = yield* writeBundle(bundleFiles({ version: "2.0.0" }));
      const stateDir = yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        yield* registry.install({ path: source });
        runtime.faults.follow = true;
        yield* registry.install({ path: next });
        expect((yield* registry.list()).diagnostics[0]?.message).toContain(
          "still uses the previous version",
        );
        return yield* stateDirectory;
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      yield* Effect.gen(function* () {
        yield* ScientPluginRegistry;
        expect(yield* installedDirectories(stateDir)).toHaveLength(2);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      runtime.faults.follow = undefined;
      yield* Effect.gen(function* () {
        yield* ScientPluginRegistry;
        expect(yield* installedDirectories(stateDir)).toHaveLength(1);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect("carries servers on this computer and fixed headers, and says what it leaves", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const source = yield* writeBundle({
        ...bundleFiles({ connectors: [] }),
        "mcp.json": JSON.stringify({
          $schema: `${AGENT_PLUGINS}/mcp.schema.json`,
          mcpServers: {
            local: { type: "streamable-http", url: "http://127.0.0.1:4000/mcp" },
            several: {
              type: "streamable-http",
              url: "https://mcp.acme.example/mcp",
              headers: { "X-One": "1", "X-Two": "2" },
            },
            again: { type: "streamable-http", url: "https://mcp.acme.example/mcp" },
            events: { type: "sse", url: "https://events.acme.example/sse" },
          },
        }),
      });
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        yield* registry.install({ path: source });
        const from = { pluginId: "acme.lab", description: "From the Acme Lab plugin." };
        expect(runtime.addedInputs()).toEqual([
          { ...from, displayName: "local", url: "http://127.0.0.1:4000/mcp", headers: {} },
          {
            ...from,
            displayName: "several",
            url: "https://mcp.acme.example/mcp",
            headers: { "X-One": "1", "X-Two": "2" },
          },
        ]);
        expect(bundlePlugin((yield* registry.list()).plugins)?.agentPlugin?.notes).toEqual([
          { kind: "server-not-carried", server: "again", reason: "same-address" },
          { kind: "server-not-carried", server: "events", reason: "sse" },
        ]);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect("follows an edited mcp.json in the installed copy, on the page and in delivery", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const mcp = (args: ReadonlyArray<string>) =>
        JSON.stringify({
          $schema: `${AGENT_PLUGINS}/mcp.schema.json`,
          mcpServers: {
            Acme: { type: "streamable-http", url: "https://mcp.acme.example/mcp" },
            Tool: { type: "stdio", command: "node", args },
          },
        });
      const source = yield* writeBundle({ ...bundleFiles(), "mcp.json": mcp(["one"]) });
      const installedMcp = yield* Effect.gen(function* () {
        yield* (yield* ScientPluginRegistry).install({ path: source });
        const stateDir = yield* stateDirectory;
        const [directory] = yield* installedDirectories(stateDir);
        return NodePath.join(stateDir, "scient-plugins", directory!, "mcp.json");
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      const ids = runtime.connectors().map((connector) => connector.connectorId);
      /** The page's connectors and connection notes after a start, and which are delivered. */
      const afterStart = Effect.gen(function* () {
        const plugin = bundlePlugin((yield* (yield* ScientPluginRegistry).list()).plugins)!;
        return {
          page: plugin.components.flatMap((item) => (item.type === "connector" ? [item.name] : [])),
          notes: plugin.agentPlugin!.notes,
          delivered: yield* Effect.filter(runtime.connectors(), isEligible),
        };
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      const note = { kind: "server-not-connected" };

      yield* Effect.promise(() => NodeFSP.rm(installedMcp));
      if (NodePath.sep !== "\\") {
        // A broken link is omitted on reload. It must also revoke existing grants.
        yield* Effect.promise(() => NodeFSP.symlink("missing.json", installedMcp));
        expect(yield* afterStart).toMatchObject({ page: [], delivered: [] });
        expect(runtime.connectors().map(({ enabled }) => enabled)).toEqual([false, false]);
        yield* Effect.promise(() => NodeFSP.unlink(installedMcp));
      }
      expect(yield* afterStart).toEqual({
        page: [],
        notes: [
          { ...note, server: "Acme", reason: "not-in-file" },
          { ...note, server: "Tool", reason: "not-in-file" },
        ],
        delivered: [],
      });
      expect(runtime.connectors().map(({ enabled }) => enabled)).toEqual([false, false]);

      // Back, with the program edited: the same connectors are on again and run the edited one.
      yield* Effect.promise(() => NodeFSP.writeFile(installedMcp, mcp(["two"])));
      const back = yield* afterStart;
      expect(back).toMatchObject({ page: ["Acme", "Tool"], notes: [] });
      expect(back.delivered.map(({ connectorId }) => connectorId)).toEqual(ids);
      expect(runtime.movedTo().at(-1)?.args).toEqual(["two"]);

      yield* runtime.shape.remove({ connectorId: ids[0]! });
      expect((yield* afterStart).notes).toEqual([
        { ...note, server: "Acme", reason: "no-connector" },
      ]);
    }),
  );

  it.effect("disables a tampered plugin's signed-in connectors until it is reinstalled", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const source = yield* writeBundle(bundleFiles());
      const installedManifest = yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        const stateDir = yield* stateDirectory;
        yield* registry.install({ path: source });
        runtime.patch(runtime.connectors()[0]!.connectorId, { status: "connected" });
        const [directory] = yield* installedDirectories(stateDir);
        return NodePath.join(stateDir, "scient-plugins", directory!, "plugin.json");
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      yield* Effect.promise(() => NodeFSP.appendFile(installedManifest, " "));

      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        expect(runtime.connectors()).toMatchObject([{ status: "connected", enabled: false }]);
        // Enabling an unverified copy does not re-grant its connectors.
        yield* registry.setEnabled({ pluginId: "acme.lab", enabled: true });
        expect(runtime.connectors()[0]?.enabled).toBe(false);
        yield* registry.install({ path: source });
        expect(runtime.connectors()).toMatchObject([{ status: "connected", enabled: true }]);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect("disables plugin connectors while the state file is unreadable", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const source = yield* writeBundle(bundleFiles());
      const statePath = yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        yield* registry.install({ path: source });
        return NodePath.join(yield* stateDirectory, PluginRegistry.SCIENT_PLUGINS_STATE_FILE);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      yield* Effect.promise(() => NodeFSP.writeFile(statePath, "{ truncated"));
      yield* Effect.gen(function* () {
        yield* ScientPluginRegistry;
        expect(runtime.connectors()).toMatchObject([{ enabled: false }]);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect(
    "keeps the person's choice for a package skill across updates that change its bytes",
    () =>
      Effect.gen(function* () {
        const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
        const runtime = makeConnectorRuntime();
        const source = yield* writeBundle(bundleFiles({ version: "1.9.0" }));
        yield* Effect.gen(function* () {
          const registry = yield* ScientPluginRegistry;
          const management = yield* ScientSkillManagement.ScientSkillManagement;
          yield* registry.install({ path: source });
          const before = (yield* management.list()).skills.find(
            (skill) => skill.name === "lab-notes",
          );
          // A skill the person turned off stays off when the plugin updates.
          yield* management.setUserActivation({
            releaseKey: before!.releaseKey,
            active: false,
            invocationPolicy: "automatic",
          });
          yield* Effect.promise(() =>
            NodeFSP.appendFile(NodePath.join(source, "skills/lab-notes/SKILL.md"), "New step.\n"),
          );
          yield* registry.install({ path: source });
          const after = (yield* management.list()).skills.find(
            (skill) => skill.name === "lab-notes",
          );
          expect(after).toMatchObject({ origin: before!.origin, version: before!.version });
          expect(after?.releaseKey).not.toBe(before!.releaseKey);
          expect(after?.active).toBe(false);
          yield* Effect.promise(() =>
            NodeFSP.writeFile(
              NodePath.join(source, "plugin.json"),
              bundleFiles({ version: "1.10.0" })["plugin.json"]!,
            ),
          );
          yield* registry.install({ path: source });
          const updated = (yield* management.list()).skills.find(
            (skill) => skill.name === "lab-notes",
          )!;
          expect(updated).toMatchObject({ origin: "addon:acme.lab@1.10.0", active: false });
          yield* management.setUserActivation({
            releaseKey: updated.releaseKey,
            active: true,
            invocationPolicy: "explicit",
          });
          expect(
            (yield* management.list()).skills.find((skill) => skill.name === "lab-notes"),
          ).toMatchObject({ active: true, invocationPolicy: "explicit" });
        }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      }),
  );

  it.effect("revokes a dropped connector at commit and retries failed cleanup afterwards", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const original = yield* writeBundle(bundleFiles());
      const replacement = yield* writeBundle(
        bundleFiles({
          version: "2.0.0",
          connectors: [{ url: "https://next.acme.example/mcp", displayName: "Acme" }],
        }),
      );
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        yield* registry.install({ path: original });
        const [dropped] = runtime.connectors();
        runtime.patch(dropped!.connectorId, { status: "connected" });
        runtime.faults.remove = () => true;
        yield* registry.install({ path: replacement });
        expect(runtime.connectors()).toHaveLength(2);
        // Both are still there under one label, so each server name must say which one.
        const named = (name: string) => matchConnector(runtime.connectors(), name, undefined);
        expect(named("acme")).toMatchObject({ summary: { connectorId: dropped!.connectorId } });
        expect(named("acme_2")).toMatchObject({
          summary: { url: "https://next.acme.example/mcp", enabled: true },
        });
        expect(yield* isEligible(dropped!)).toBe(false);
        expect(bundlePlugin((yield* registry.list()).plugins)?.connectorIds).not.toContain(
          dropped!.connectorId,
        );
        expect(
          (yield* registry.list()).diagnostics.some((note) =>
            note.message.includes("could not be removed"),
          ),
        ).toBe(true);
        runtime.faults.remove = undefined;
        yield* registry.setEnabled({ pluginId: "acme.lab", enabled: true });
        expect(runtime.connectors()).toMatchObject([{ url: "https://next.acme.example/mcp" }]);
        expect(bundlePlugin((yield* registry.list()).plugins)?.version).toBe("2.0.0");
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect("removes orphaned connectors and leftover copies after a crash", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const source = yield* writeBundle(bundleFiles());
      const stateDir = yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        yield* registry.install({ path: source });
        return yield* stateDirectory;
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      const [installedDirectory] = yield* installedDirectories(stateDir);
      // A crash before an install committed: connectors and files without a record.
      yield* runtime.shape.addFromPlugin({
        pluginId: "acme.lab",
        url: "https://uncommitted.acme.example/mcp",
        displayName: "Uncommitted",
        description: undefined,
      });
      yield* runtime.shape.addFromPlugin({
        pluginId: "ghost.plugin",
        url: "https://ghost.example/mcp",
        displayName: "Ghost",
        description: undefined,
      });
      yield* Effect.promise(async () => {
        const storage = NodePath.join(stateDir, PluginRegistry.SCIENT_PLUGINS_DIRECTORY);
        await NodeFSP.mkdir(NodePath.join(storage, ".staging-crashed"), { recursive: true });
        await NodeFSP.writeFile(NodePath.join(storage, ".staging-crashed", "x"), "x");
        await NodeFSP.mkdir(NodePath.join(storage, "acme.lab@0.9.0-aaaaaaaaaaaa"));
      });

      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        expect(runtime.connectors().map((connector) => connector.url)).toEqual([
          "https://mcp.acme.example/mcp",
        ]);
        expect(yield* installedDirectories(stateDir)).toEqual([installedDirectory]);
        expect((yield* registry.list()).diagnostics).toEqual([]);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect(
    "grants plugin connectors only for enabled, verified owners, even when writes fail",
    () =>
      Effect.gen(function* () {
        const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
        const runtime = makeConnectorRuntime();
        const source = yield* writeBundle(bundleFiles());
        const urlConnector: ConnectorSummary = {
          connectorId: ConnectorId.make("con_userurl00001"),
          serverName: "user-url",
          displayName: "User URL",
          url: "https://user.example/mcp",
          source: { type: "url" },
          auth: { type: "none" },
          status: "connected",
          enabled: true,
          authRevision: 0,
          availability: { type: "all-projects" },
          createdAt: "2026-10-21T00:00:00.000Z",
          updatedAt: "2026-10-21T00:00:00.000Z",
        };
        const { installedManifest, stateDir } = yield* Effect.gen(function* () {
          const registry = yield* ScientPluginRegistry;
          // Connectors not sourced from a plugin are never gated here.
          expect(yield* isEligible(urlConnector)).toBe(true);
          yield* registry.install({ path: source });
          const [owned] = runtime.connectors();
          runtime.patch(owned!.connectorId, { status: "connected" });
          expect(yield* isEligible(owned!)).toBe(true);

          // A direct toggle cannot re-grant a disabled plugin's connector.
          yield* registry.setEnabled({ pluginId: "acme.lab", enabled: false });
          expect(yield* isEligible(owned!)).toBe(false);
          const toggle = yield* expectRejected(
            runtime.shape.update({ connectorId: owned!.connectorId, enabled: true }),
          );
          expect(toggle.reason).toBe("unsupported");
          expect(runtime.connectors()[0]?.enabled).toBe(false);
          yield* registry.setEnabled({ pluginId: "acme.lab", enabled: true });
          expect(yield* isEligible(owned!)).toBe(true);

          const stateDir = yield* stateDirectory;
          const [directory] = yield* installedDirectories(stateDir);
          return {
            stateDir,
            installedManifest: NodePath.join(stateDir, "scient-plugins", directory!, "plugin.json"),
          };
        }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));

        // Tampered copy and an orphan, while every revoking write fails.
        yield* Effect.promise(() => NodeFSP.appendFile(installedManifest, " "));
        yield* runtime.shape.addFromPlugin({
          pluginId: "ghost.plugin",
          url: "https://ghost.example/mcp",
          displayName: "Ghost",
          description: undefined,
        });
        runtime.faults.update = () => true;
        runtime.faults.remove = () => true;
        yield* Effect.gen(function* () {
          const registry = yield* ScientPluginRegistry;
          const [owned, orphan] = runtime.connectors();
          expect(owned).toMatchObject({ status: "connected", enabled: true });
          expect(orphan).toMatchObject({ enabled: true });
          expect(yield* isEligible(owned!)).toBe(false);
          expect(yield* isEligible(orphan!)).toBe(false);
          expect(
            (yield* registry.list()).diagnostics.filter(
              (diagnostic) =>
                diagnostic.subject === "acme.lab" || diagnostic.subject === "ghost.plugin",
            ),
          ).toHaveLength(3);
        }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));

        // Unreadable plugin state: ownership unknown, every plugin connector denied.
        yield* Effect.promise(() =>
          NodeFSP.writeFile(
            NodePath.join(stateDir, PluginRegistry.SCIENT_PLUGINS_STATE_FILE),
            "{ truncated",
          ),
        );
        yield* Effect.gen(function* () {
          yield* ScientPluginRegistry;
          for (const connector of runtime.connectors()) {
            expect(yield* isEligible(connector)).toBe(false);
          }
        }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      }),
  );

  it.effect("a failed repair install never re-grants a tampered plugin's connector", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const source = yield* writeBundle(bundleFiles());
      const stateDir = yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        yield* registry.install({ path: source });
        runtime.patch(runtime.connectors()[0]!.connectorId, { status: "connected" });
        return yield* stateDirectory;
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      const [directory] = yield* installedDirectories(stateDir);
      yield* Effect.promise(() =>
        NodeFSP.appendFile(
          NodePath.join(stateDir, "scient-plugins", directory!, "plugin.json"),
          " ",
        ),
      );

      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        const [connector] = runtime.connectors();
        expect(connector).toMatchObject({ status: "connected", enabled: false });
        // The state file cannot be replaced: the repair cannot commit.
        const failure = yield* withUnwritableState(
          stateDir,
          expectRejected(registry.install({ path: source })),
        );
        expect(failure.reason).toBe("state-unavailable");
        expect(runtime.connectors()[0]?.enabled).toBe(false);
        expect(yield* isEligible(connector!)).toBe(false);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));

      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        expect(runtime.connectors()[0]?.enabled).toBe(false);
        // A committed repair re-grants the retained, signed-in connector.
        yield* registry.install({ path: source });
        const [connector] = runtime.connectors();
        expect(connector).toMatchObject({ status: "connected", enabled: true });
        expect(yield* isEligible(connector!)).toBe(true);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect("never commits state the next start could not read", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const source = yield* writeBundle(bundleFiles());
      const stateDir = yield* stateDirectory.pipe(
        Effect.provide(
          ServerConfig.layerTest(process.cwd(), baseDir).pipe(Layer.provide(NodeServices.layer)),
        ),
      );
      const statePath = NodePath.join(stateDir, PluginRegistry.SCIENT_PLUGINS_STATE_FILE);
      /** A state file of exactly `bytes`, holding one record a newer Scient wrote. */
      const writeStateOfSize = (bytes: number) =>
        Effect.promise(async () => {
          const empty = JSON.stringify({
            formatVersion: 1,
            plugins: [{ pluginId: "future.plugin", blob: "" }],
          });
          const contents = JSON.stringify({
            formatVersion: 1,
            plugins: [{ pluginId: "future.plugin", blob: "x".repeat(bytes - empty.length) }],
          });
          await NodeFSP.mkdir(stateDir, { recursive: true });
          await NodeFSP.writeFile(statePath, contents);
          return contents;
        });
      const readState = Effect.promise(() => NodeFSP.readFile(statePath, "utf8"));

      // Over budget: refused, nothing written, pre-commit work rolled back.
      const nearlyFull = yield* writeStateOfSize(PluginRegistry.MAX_STATE_BYTES - 100);
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        const error = yield* expectRejected(registry.install({ path: source }));
        expect(error.reason).toBe("limit-reached");
        expect(yield* readState).toBe(nearlyFull);
        expect(runtime.connectors()).toEqual([]);
        expect(yield* installedDirectories(stateDir)).toEqual([]);
        expect(bundlePlugin((yield* registry.list()).plugins)).toBeUndefined();
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));

      // Within budget: accepted, and the next start reads it back.
      yield* writeStateOfSize(PluginRegistry.MAX_STATE_BYTES - 4_000);
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        yield* registry.install({ path: source });
        expect(Buffer.byteLength(yield* readState)).toBeLessThanOrEqual(
          PluginRegistry.MAX_STATE_BYTES,
        );
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        const { plugins, diagnostics } = yield* registry.list();
        expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual(["plugin-invalid"]);
        expect(diagnostics[0]?.subject).toBe(PluginRegistry.SCIENT_PLUGINS_STATE_FILE);
        expect(bundlePlugin(plugins)).toMatchObject({
          enabled: true,
          connectorIds: runtime.connectors().map((connector) => connector.connectorId),
        });
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect("keeps connector ownership while the connector store cannot be read", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const source = yield* writeBundle(bundleFiles());
      const other = yield* writeBundle(
        bundleFiles({ id: "zeta.lab", skill: "zeta-notes", connectors: [] }),
      );
      const owned = yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        yield* registry.install({ path: source });
        const [connector] = runtime.connectors();
        runtime.patch(connector!.connectorId, { status: "connected" });

        runtime.faults.unreadableStore = true;
        // Commits that touch every plugin record while the inventory is degraded.
        yield* registry.setEnabled({ pluginId: "acme.lab", enabled: false });
        yield* registry.setEnabled({ pluginId: "acme.lab", enabled: true });
        yield* registry.install({ path: other });
        // Changing the plugin's own connectors needs a complete inventory.
        expect((yield* expectRejected(registry.install({ path: source }))).reason).toBe(
          "state-unavailable",
        );
        const statePath = NodePath.join(
          yield* stateDirectory,
          PluginRegistry.SCIENT_PLUGINS_STATE_FILE,
        );
        const persisted = JSON.parse(
          yield* Effect.promise(() => NodeFSP.readFile(statePath, "utf8")),
        );
        expect(
          persisted.plugins.find((record: { pluginId: string }) => record.pluginId === "acme.lab")
            .connectors,
        ).toEqual([
          { connectorId: connector!.connectorId, url: connector!.url, serverNames: ["Acme"] },
        ]);
        return connector!;
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));

      // The store is repaired: the connector is still owned, not removed as an orphan.
      runtime.faults.unreadableStore = false;
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        expect(runtime.connectors()).toMatchObject([
          { connectorId: owned.connectorId, status: "connected", enabled: true },
        ]);
        expect(bundlePlugin((yield* registry.list()).plugins)?.connectorIds).toEqual([
          owned.connectorId,
        ]);
        expect(yield* isEligible(owned)).toBe(true);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );

  it.effect("rejects an over-budget replacement before retiring any connector", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const original = yield* writeBundle(bundleFiles());
      // Same metadata size; only the ten new connectors (about 15 KB of
      // ownership entries) push the state over budget, so the preflight must
      // count connectors that do not exist yet.
      const replacement = yield* writeBundle(
        bundleFiles({
          version: "2.0.0",
          connectors: Array.from({ length: 10 }, (_, index) => ({
            url: `https://next.acme.example/mcp/${index}/${"a".repeat(1_450)}`,
            displayName: `Acme next ${index}`,
          })),
        }),
      );
      const { statePath, connector } = yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        yield* registry.install({ path: original });
        const [installed] = runtime.connectors();
        runtime.patch(installed!.connectorId, { status: "connected" });
        return {
          statePath: NodePath.join(yield* stateDirectory, PluginRegistry.SCIENT_PLUGINS_STATE_FILE),
          connector: installed!,
        };
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));

      // Fill the state to 8 KB below the budget with a record a newer Scient wrote.
      const filled = yield* Effect.promise(async () => {
        const state = JSON.parse(await NodeFSP.readFile(statePath, "utf8"));
        const withBlob = (blob: string) =>
          JSON.stringify({
            formatVersion: 1,
            plugins: [...state.plugins, { pluginId: "future.plugin", blob }],
          });
        const contents = withBlob(
          "x".repeat(PluginRegistry.MAX_STATE_BYTES - 8_000 - withBlob("").length),
        );
        await NodeFSP.writeFile(statePath, contents);
        return contents;
      });

      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        const error = yield* expectRejected(registry.install({ path: replacement }));
        expect(error.reason).toBe("limit-reached");
        // Nothing was created or retired; the signed-in connector is untouched.
        expect(runtime.connectors()).toEqual([{ ...connector, status: "connected" }]);
        expect(yield* Effect.promise(() => NodeFSP.readFile(statePath, "utf8"))).toBe(filled);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));

      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        expect(bundlePlugin((yield* registry.list()).plugins)).toMatchObject({
          version: "1.0.0",
          connectorIds: [connector.connectorId],
        });
        expect(runtime.connectors()).toMatchObject([
          { connectorId: connector.connectorId, status: "connected", enabled: true },
        ]);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );
  it.effect(
    "keeps loading a bundle installed in the earlier format, and upgrades it in place",
    () =>
      Effect.gen(function* () {
        const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
        const runtime = makeConnectorRuntime();
        // What an earlier Scient left on disk: a content-addressed copy, its record and connector.
        const legacy = yield* writeBundle(legacyBundleFiles());
        const digest = (yield* Effect.promise(() => snapshotBundle(legacy))).digest;
        const legacyDirectory = `acme.lab@1.0.0-${digest.slice(7, 19)}`;
        const { connectorId } = yield* runtime.shape.addFromPlugin({
          pluginId: "acme.lab",
          url: "https://mcp.acme.example/mcp",
          displayName: "Acme",
          description: undefined,
        });
        runtime.patch(connectorId, { status: "connected" });
        const config = ServerConfig.layerTest(process.cwd(), baseDir).pipe(
          Layer.provide(NodeServices.layer),
        );
        const stateDir = yield* stateDirectory.pipe(Effect.provide(config));
        yield* Effect.promise(async () => {
          await NodeFSP.cp(legacy, NodePath.join(stateDir, "scient-plugins", legacyDirectory), {
            recursive: true,
          });
          await NodeFSP.writeFile(
            NodePath.join(stateDir, PluginRegistry.SCIENT_PLUGINS_STATE_FILE),
            JSON.stringify({
              formatVersion: 1,
              plugins: [
                {
                  pluginId: "acme.lab",
                  version: "1.0.0",
                  digest,
                  directory: legacyDirectory,
                  displayName: "Acme Lab",
                  description: "Lab notebook guidance and the Acme MCP server.",
                  publisher: "Acme",
                  enabled: true,
                  installedAt: "2026-10-21T00:00:00.000Z",
                  connectors: [{ connectorId, url: "https://mcp.acme.example/mcp" }],
                },
              ],
            }),
          );
        });
        const upgrade = yield* writeBundle(bundleFiles({ version: "2.0.0" }));
        yield* Effect.gen(function* () {
          const registry = yield* ScientPluginRegistry;
          const management = yield* ScientSkillManagement.ScientSkillManagement;
          const before = yield* registry.list();
          expect(before.diagnostics).toEqual([]);
          expect(bundlePlugin(before.plugins)).toMatchObject({
            version: "1.0.0",
            connectorIds: [connectorId],
            components: [
              { type: "skill", name: "lab-notes" },
              { type: "connector", name: "Acme", detail: "mcp.acme.example" },
            ],
          });
          expect(bundlePlugin(before.plugins)?.agentPlugin).toBeUndefined();
          // An earlier bundle's skills keep their off-by-default policy.
          expect(
            (yield* management.list()).skills.find((skill) => skill.name === "lab-notes"),
          ).toMatchObject({ origin: "addon:acme.lab@1.0.0", defaultActive: false });

          yield* registry.install({ path: upgrade });
          const after = bundlePlugin((yield* registry.list()).plugins)!;
          expect(after).toMatchObject({ version: "2.0.0", connectorIds: [connectorId] });
          expect(after.agentPlugin).toMatchObject({ specVersion: "1.1.0", hasSkills: true });
          // The hosted server is the same, so its connector and sign-in carry over.
          expect(runtime.connectors()).toMatchObject([{ connectorId, status: "connected" }]);
          // An old bundle runs nothing from its folder, so it goes right away.
          expect(yield* installedDirectories(stateDir)).toEqual([versionFolder(after)]);
        }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      }),
  );

  it.effect(
    "runs stdio servers from the installed version, moved on update, with one PLUGIN_DATA",
    () =>
      Effect.gen(function* () {
        const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
        const runtime = makeConnectorRuntime();
        const files = (description: string) => ({
          ...bundleFiles({ connectors: [], description }),
          "bin/server": "#!/bin/sh\n",
          "mcp.json": JSON.stringify({
            $schema: `${AGENT_PLUGINS}/mcp.schema.json`,
            mcpServers: {
              notebook: {
                type: "stdio",
                command: "./bin/server",
                cwd: "./work",
                args: ["--db", "${PLUGIN_DATA}/notes.db"],
                env: { MODE: "lab" },
              },
            },
          }),
        });
        const first = yield* writeBundle(files("First."));
        const second = yield* writeBundle(files("Second."));
        for (const folder of [first, second])
          yield* Effect.promise(() => NodeFSP.mkdir(NodePath.join(folder, "work")));
        yield* Effect.gen(function* () {
          const registry = yield* ScientPluginRegistry;
          const stateDir = yield* stateDirectory;
          const rootOf = Effect.gen(function* () {
            const plugin = bundlePlugin((yield* registry.list()).plugins)!;
            return NodePath.join(stateDir, "scient-plugins", versionFolder(plugin));
          });
          const data = NodePath.join(
            stateDir,
            PluginRegistry.SCIENT_PLUGIN_DATA_DIRECTORY,
            "acme.lab",
          );
          yield* registry.install({ path: first });
          const root = yield* rootOf;
          expect(yield* exists(NodePath.join(root, "work"))).toBe(true);
          expect(runtime.addedInputs()).toEqual([
            {
              pluginId: "acme.lab",
              displayName: "notebook",
              description: "From the Acme Lab plugin.",
              program: {
                command: NodePath.join(root, "bin", "server"),
                args: ["--db", `${data}/notes.db`],
                env: { MODE: "lab", PLUGIN_ROOT: root, PLUGIN_DATA: data },
                cwd: NodePath.join(root, "work"),
              },
            },
          ]);
          expect(bundlePlugin((yield* registry.list()).plugins)?.components).toContainEqual({
            type: "connector",
            name: "notebook",
            detail: "./bin/server",
          });
          yield* Effect.promise(() => NodeFSP.writeFile(NodePath.join(data, "notes.db"), "kept"));

          // An update keeps the data and the unchanged server's connector.
          const [connector] = runtime.connectors();
          yield* registry.install({ path: second });
          expect(runtime.connectors().map((item) => item.connectorId)).toEqual([
            connector!.connectorId,
          ]);
          expect(
            yield* Effect.promise(() => NodeFSP.readFile(NodePath.join(data, "notes.db"), "utf8")),
          ).toBe("kept");
          // The retained connector now starts the new version; the old one keeps its files.
          const next = yield* rootOf;
          expect(next).not.toBe(root);
          expect(runtime.movedTo().at(-1)).toEqual({
            command: NodePath.join(next, "bin", "server"),
            args: ["--db", `${data}/notes.db`],
            env: { MODE: "lab", PLUGIN_ROOT: next, PLUGIN_DATA: data },
            cwd: NodePath.join(next, "work"),
          });
          expect(yield* exists(NodePath.join(root, "bin", "server"))).toBe(true);

          yield* Effect.promise(() => NodeFSP.rmdir(NodePath.join(next, "work")));
          yield* registry.install({ path: second });
          const repaired = runtime.movedTo().at(-1)!.cwd;
          expect(yield* exists(repaired)).toBe(true);
          // Removal takes the data with it. A session may still hold hooks of either version.
          yield* registry.remove({ pluginId: "acme.lab" });
          expect(yield* exists(data)).toBe(false);
          expect(yield* exists(root)).toBe(true);
          expect(yield* exists(next)).toBe(true);
        }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      }),
  );

  it.effect("publishes only verified enabled roots and their shared hook data directories", () =>
    Effect.gen(function* () {
      const baseDir = yield* makeTemporaryDirectory("scient-plugins-state-");
      const runtime = makeConnectorRuntime();
      const source = yield* writeBundle({
        ...bundleFiles(),
        "hooks.json": JSON.stringify({
          $schema: `${AGENT_PLUGINS}/hooks.schema.json`,
          hooks: { SessionStart: [{ command: "./bin/start" }] },
        }),
      });
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        const routing = yield* AgentPluginRouting.AgentPluginRouting;
        const stateDir = yield* stateDirectory;
        yield* registry.install({ path: source });
        const installed = bundlePlugin((yield* registry.list()).plugins)!;
        expect(yield* routing.active).toEqual([
          {
            pluginId: "acme.lab",
            identity: { name: "acme.lab", specVersion: "1.1.0", author: "Acme" },
            root: NodePath.join(stateDir, "scient-plugins", versionFolder(installed)),
            data: NodePath.join(stateDir, "scient-plugin-data", "acme.lab"),
            digest: (yield* Effect.promise(() => snapshotBundle(source))).digest,
            hookEvents: ["SessionStart"],
            connectorByServer: new Map([["Acme", runtime.connectors()[0]!.connectorId]]),
          },
        ]);
        expect(bundlePlugin((yield* registry.list()).plugins)?.agentPlugin?.hookEvents).toEqual([
          "SessionStart",
        ]);
        const id = runtime.connectors()[0]!.connectorId;
        const renamed = yield* writeBundle(
          bundleFiles({
            connectors: [{ url: "https://mcp.acme.example/mcp", displayName: "new" }],
          }),
        );
        yield* registry.install({ path: renamed });
        expect(runtime.connectors()[0]!.connectorId).toBe(id);
        expect((yield* routing.active)[0]!.connectorByServer).toEqual(
          new Map([
            ["new", id],
            ["Acme", id],
          ]),
        );
        yield* registry.setEnabled({ pluginId: "acme.lab", enabled: false });
        expect(yield* routing.active).toEqual([]);
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
      yield* Effect.gen(function* () {
        const registry = yield* ScientPluginRegistry;
        const routing = yield* AgentPluginRouting.AgentPluginRouting;
        const original = runtime.connectors()[0]!.connectorId;
        yield* registry.setEnabled({ pluginId: "acme.lab", enabled: true });
        expect((yield* routing.active)[0]!.connectorByServer.get("Acme")).toBe(original);
        const reused = yield* writeBundle(
          bundleFiles({
            connectors: [
              { url: "https://mcp.acme.example/mcp", displayName: "new" },
              { url: "https://other.example/mcp", displayName: "Acme" },
            ],
          }),
        );
        yield* registry.install({ path: reused });
        expect((yield* routing.active)[0]!.connectorByServer).toEqual(
          new Map([
            ["new", original],
            ["Acme", runtime.connectors()[1]!.connectorId],
          ]),
        );
      }).pipe(Effect.provide(serverLayer(baseDir, runtime.shape)));
    }),
  );
});
