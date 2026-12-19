// oxlint-disable effecttsgo/node-builtin-import -- Plugin bundle storage is a Node filesystem boundary, like skill releases.
/**
 * Scient's plugin layer: Agent Plugins packages (and earlier `scient.plugin.json` bundles) as
 * add-on skills and connectors. Scient runs no package content itself. Ownership is published for
 * grant-time checks and reconciled at startup and before changes, so a crash or failed write
 * cannot leave orphan authority; disabled or unverified ownership revokes delivery on its own.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  addonSkillReleaseFromFiles,
  isStrictSemver,
  loadEmbeddedSkillRelease,
  skillOriginKey,
  skillReleaseKey,
  SKILL_DOCUMENT_FILE,
  type SkillRelease,
} from "@scientfactory/scient-skills";
import {
  ConnectorId,
  ExtensionsError,
  ScientPluginId,
  TrimmedNonEmptyString,
  type ExtensionComponent,
  type ExtensionsDiagnostic,
  type ScientPluginSummary,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../../config.ts";
import * as ScientSkillRegistry from "../../skills/ScientSkillRegistry.ts";
import {
  ConnectorRuntime,
  ScientPluginRegistry,
  type ConnectorRuntimeShape,
  type PluginProgram,
  type ScientPluginRegistryShape,
} from "../ExtensionsServices.ts";
import {
  AGENT_PLUGIN_MANIFEST_FILE,
  agentPluginSchemaVersion,
  expandPluginPlaceholders,
  pluginRelativePath,
  readAgentPluginPackage,
  type AgentPluginPackage,
  type AgentPluginServer,
} from "./AgentPluginPackage.ts";
import { AgentPluginRouting, type ActiveAgentPlugin } from "./AgentPluginRouting.ts";
import { BUILT_IN_SCIENT_PLUGINS, isReservedScientPluginId } from "./BuiltInPlugins.ts";
import {
  AGENT_PLUGIN_BUNDLE_LIMITS,
  BundleRejected,
  compareStrings,
  isNodeError,
  snapshotBundle,
  type BundleLimits,
  type BundleSnapshot,
} from "./BundleSnapshot.ts";
import { PluginConnectorEligibility } from "./PluginConnectorEligibility.ts";
import { parseScientPluginManifest, SCIENT_PLUGIN_MANIFEST_FILE } from "./ScientPluginManifest.ts";

const isBundleRejected = Schema.is(BundleRejected);
const isExtensionsError = Schema.is(ExtensionsError);

export const SCIENT_PLUGINS_STATE_FILE = "scient-plugins.json";
export const SCIENT_PLUGINS_DIRECTORY = "scient-plugins";
/** Each Agent Plugins package's `PLUGIN_DATA`, kept across updates and removed with it. */
export const SCIENT_PLUGIN_DATA_DIRECTORY = "scient-plugin-data";
/** One budget for writing and reading `scient-plugins.json`. */
export const MAX_STATE_BYTES = 1024 * 1024;
const MAX_INSTALLED_PLUGINS = 100;
/** The longest id `ConnectorId` admits; sizes connectors not yet created. */
const LONGEST_CONNECTOR_ID = ConnectorId.make(`con_${"0".repeat(64)}`);

const Sha256Digest = Schema.String.check(Schema.isPattern(/^sha256:[0-9a-f]{64}$/u));

const OwnedConnector = Schema.Struct({
  connectorId: ConnectorId,
  /**
   * What it was made from: a hosted server's declared URL, or `stdio:<name>:<sha256>` of a
   * package's stdio server definition.
   */
  url: TrimmedNonEmptyString,
});
type OwnedConnector = typeof OwnedConnector.Type;
type ConnectorInventory = Effect.Success<ReturnType<ConnectorRuntimeShape["listStored"]>>;

const InstalledPluginRecord = Schema.Struct({
  pluginId: ScientPluginId,
  /** Absent for a package that is not versioned (Agent Plugins `version` is optional). */
  version: Schema.optional(TrimmedNonEmptyString),
  digest: Sha256Digest,
  /** An Agent Plugins package. Records without it are `scient.plugin.json` bundles. */
  format: Schema.optional(Schema.Literal("agent-plugins")),
  /**
   * Beneath `<stateDir>/scient-plugins`: the package name for Agent Plugins (a stable folder, so
   * `PLUGIN_ROOT` keeps its path across updates), `<id>@<version>-<digest12>` for old bundles.
   */
  directory: Schema.String.check(
    Schema.isPattern(/^(?:[a-z0-9.-]+@[0-9A-Za-z.+-]+-[0-9a-f]{12}|[a-z0-9]+(?:[.-][a-z0-9]+)*)$/u),
  ),
  displayName: TrimmedNonEmptyString,
  description: TrimmedNonEmptyString,
  publisher: TrimmedNonEmptyString,
  enabled: Schema.Boolean,
  installedAt: TrimmedNonEmptyString,
  /** Connectors this plugin created; any other plugin-sourced connector is an orphan. */
  connectors: Schema.Array(OwnedConnector),
});
type InstalledPluginRecord = typeof InstalledPluginRecord.Type;

const PersistedPluginsState = Schema.Struct({
  formatVersion: Schema.Literal(1),
  /** Entries are decoded one by one so an unreadable entry is preserved, not dropped. */
  plugins: Schema.Array(Schema.Unknown),
});
const PersistedPluginsStateJson = Schema.fromJsonString(PersistedPluginsState);
const decodePersistedPluginsState = Schema.decodeUnknownExit(PersistedPluginsStateJson);
const encodePersistedPluginsState = Schema.encodeEffect(PersistedPluginsStateJson);
const decodeInstalledPluginRecord = Schema.decodeUnknownExit(InstalledPluginRecord);

/** A server the plugin's layer makes into a connector, keyed for retention across updates. */
interface PluginServerEntry {
  readonly key: string;
  readonly displayName: string;
  readonly description: string | undefined;
  /** Shown on the plugin's page: the host, or the program. */
  readonly detail: string;
  readonly url?: string;
  readonly program?: PluginProgram;
}

/** What a stored or offered plugin contributes, whichever format it came in. */
interface LoadedBundle {
  readonly format: "scient" | "agent-plugins";
  readonly pluginId: string;
  readonly version: string | undefined;
  readonly displayName: string;
  readonly description: string;
  readonly publisher: string;
  readonly digest: string;
  /** The add-on version its skills' origin names. */
  readonly skillAddonVersion: string;
  readonly releases: ReadonlyArray<SkillRelease>;
  readonly servers: ReadonlyArray<PluginServerEntry>;
  readonly agentPlugin?: {
    readonly specVersion: string;
    readonly hasSkills: boolean;
    readonly hasServers: boolean;
    readonly hookEvents: ReadonlyArray<string>;
    readonly notes: ReadonlyArray<string>;
  };
}

interface InstalledPlugin {
  readonly record: InstalledPluginRecord;
  /** Absent when the installed copy is missing, changed, or no longer valid. */
  readonly bundle: LoadedBundle | undefined;
  readonly problem: string | undefined;
}

interface RegistryState {
  readonly plugins: ReadonlyArray<InstalledPlugin>;
  /** Unreadable persisted entries, written back verbatim. */
  readonly preserved: ReadonlyArray<unknown>;
  /** The state file itself is unreadable: it is never overwritten and changes are refused. */
  readonly unreadable: boolean;
  readonly skillRejections: ReadonlyArray<ExtensionsDiagnostic>;
  /** Connector or storage cleanup that the latest reconciliation could not finish. */
  readonly cleanupProblems: ReadonlyArray<ExtensionsDiagnostic>;
}

const invalidInput = (message: string) => new ExtensionsError({ reason: "invalid-input", message });

/** Read-only and cancellable: interruption aborts the scan before any side effect. */
const snapshot = (root: string, limits?: BundleLimits) =>
  Effect.tryPromise({
    try: (signal) => snapshotBundle(root, { signal, ...(limits === undefined ? {} : { limits }) }),
    catch: (cause) =>
      isBundleRejected(cause)
        ? invalidInput(cause.message)
        : new ExtensionsError({
            reason: "invalid-input",
            message: "The plugin bundle could not be read.",
          }),
  });

/**
 * A `scient.plugin.json` bundle: validate the manifest and load every contributed skill from the
 * in-memory snapshot. Only installed copies are still read this way.
 */
const loadLegacyBundle = Effect.fn("ScientPluginRegistry.loadLegacyBundle")(function* (
  bundle: BundleSnapshot,
) {
  const manifestFile = bundle.files.find(
    (file) => file.relativePath === SCIENT_PLUGIN_MANIFEST_FILE,
  );
  if (manifestFile === undefined) {
    return yield* invalidInput(`The bundle has no ${SCIENT_PLUGIN_MANIFEST_FILE}.`);
  }
  const manifest = yield* parseScientPluginManifest(manifestFile.bytes);
  const origin = skillOriginKey({
    kind: "addon",
    addonId: manifest.id,
    addonVersion: manifest.version,
  });
  const releases: SkillRelease[] = [];
  for (const directory of manifest.contributes.skills ?? []) {
    const prefix = `${directory}/`;
    const skillFiles = Object.fromEntries(
      bundle.files
        .filter((file) => file.relativePath.startsWith(prefix))
        .map((file) => [file.relativePath.slice(prefix.length), file.bytes] as const),
    );
    if (skillFiles[SKILL_DOCUMENT_FILE] === undefined) {
      return yield* invalidInput(`Contributed skill '${directory}' has no ${SKILL_DOCUMENT_FILE}.`);
    }
    const release = yield* Effect.try({
      try: () => loadEmbeddedSkillRelease(NodePath.posix.basename(directory), skillFiles),
      catch: (cause) =>
        invalidInput(
          `Contributed skill '${directory}' is invalid: ${
            cause instanceof Error ? cause.message : "validation failed"
          }`,
        ),
    });
    if (release.origin !== origin) {
      return yield* invalidInput(
        `Contributed skill '${directory}' must declare origin {"kind":"addon","addonId":"${manifest.id}","addonVersion":"${manifest.version}"} in scient.skill.json.`,
      );
    }
    const clash = releases.find(
      (other) => other.id === release.id || other.name.toLowerCase() === release.name.toLowerCase(),
    );
    if (clash !== undefined) {
      return yield* invalidInput(
        `Contributed skills '${clash.name}' and '${release.name}' share an id or name.`,
      );
    }
    releases.push(release);
  }
  return {
    format: "scient",
    pluginId: manifest.id,
    version: manifest.version,
    displayName: manifest.displayName,
    description: manifest.description,
    publisher: manifest.publisher,
    digest: bundle.digest,
    skillAddonVersion: manifest.version,
    releases,
    servers: (manifest.contributes.connectors ?? []).map((definition) => ({
      key: normalizedUrl(definition.url),
      displayName: definition.displayName,
      description: definition.description,
      detail: new URL(definition.url).host,
      url: definition.url,
    })),
  } satisfies LoadedBundle;
});

const normalizedUrl = (url: string): string => (URL.canParse(url) ? new URL(url).href : url);

const stdioKey = (server: Extract<AgentPluginServer, { type: "stdio" }>) =>
  `stdio:${server.name}:${NodeCrypto.createHash("sha256")
    .update(
      JSON.stringify([server.command, server.args, Object.entries(server.env).sort(), server.cwd]),
    )
    .digest("hex")}`;

/** A package path (`./…`) on this computer, beneath the installed copy. */
const underRoot = (root: string, relative: string) =>
  NodePath.join(root, ...relative.split("/").filter((segment) => segment !== ""));

/** A stdio server as Scient runs it: package paths absolute, placeholders expanded once. */
export const pluginProgram = (
  server: Extract<AgentPluginServer, { type: "stdio" }>,
  paths: { readonly root: string; readonly data: string },
): PluginProgram => {
  const expand = (value: string) => expandPluginPlaceholders(value, paths);
  const relativeCommand = server.command.startsWith("./")
    ? pluginRelativePath(server.command)
    : undefined;
  const relativeCwd = server.cwd?.startsWith("./") ? pluginRelativePath(server.cwd) : undefined;
  return {
    command:
      relativeCommand === undefined ? server.command : underRoot(paths.root, relativeCommand),
    args: server.args.map(expand),
    env: {
      ...Object.fromEntries(
        Object.entries(server.env).map(([name, value]) => [name, expand(value)]),
      ),
      PLUGIN_ROOT: paths.root,
      PLUGIN_DATA: paths.data,
    },
    cwd:
      server.cwd === undefined
        ? paths.root
        : relativeCwd !== undefined
          ? underRoot(paths.root, relativeCwd)
          : NodePath.normalize(expand(server.cwd)),
  };
};

/**
 * Which of a package's servers Scient's layer carries, and why it leaves out the rest. Agents
 * that load the package themselves still run every server.
 */
const pluginServerEntries = (
  pkg: AgentPluginPackage,
  paths: { readonly root: string; readonly data: string },
) => {
  const entries: PluginServerEntry[] = [];
  const notes: string[] = [];
  const description = `From the ${pkg.manifest.displayName ?? pkg.manifest.name} plugin.`;
  for (const server of pkg.servers) {
    if (server.type === "stdio") {
      const program = pluginProgram(server, paths);
      entries.push({
        key: stdioKey(server),
        displayName: server.name,
        description,
        detail: server.command,
        program,
      });
      continue;
    }
    const url = new URL(server.url);
    if (server.type === "sse" || url.protocol !== "https:" || Object.keys(server.headers).length) {
      notes.push(
        `${server.name}: ${
          server.type === "sse"
            ? "an SSE server"
            : url.protocol !== "https:"
              ? "a server on this computer"
              : "a server that needs fixed headers"
        }, which Scient's connectors do not carry. Agents that load the plugin themselves run it.`,
      );
      continue;
    }
    entries.push({
      key: normalizedUrl(server.url),
      displayName: server.name,
      description,
      detail: url.host,
      url: server.url,
    });
  }
  return { entries, notes };
};

/**
 * An Agent Plugins package at its installed paths. Skills that are not valid Agent Skills are left
 * out with a note rather than refusing the whole package, as the specification asks.
 */
export const loadAgentPluginBundle = (
  bundle: BundleSnapshot,
  paths: { readonly root: string; readonly data: string },
): Effect.Effect<LoadedBundle, ExtensionsError> => {
  const pkg = readAgentPluginPackage(bundle.files);
  if (isExtensionsError(pkg)) return Effect.fail(pkg);
  const { manifest } = pkg;
  const skillAddonVersion =
    manifest.version !== undefined && isStrictSemver(manifest.version) ? manifest.version : "0.0.0";
  const displayName = manifest.displayName ?? manifest.name;
  const notes = [...pkg.problems];
  const releases: SkillRelease[] = [];
  for (const directory of pkg.skillDirectories) {
    const prefix = `${directory}/`;
    const name = NodePath.posix.basename(directory);
    try {
      const release = addonSkillReleaseFromFiles(
        name,
        Object.fromEntries(
          bundle.files
            .filter((file) => file.relativePath.startsWith(prefix))
            .map((file) => [file.relativePath.slice(prefix.length), file.bytes] as const),
        ),
        { addonId: manifest.name, addonVersion: skillAddonVersion, category: displayName },
      );
      if (releases.some((other) => other.name.toLowerCase() === release.name.toLowerCase())) {
        notes.push(`Skill '${name}' repeats another skill's name; it is left out.`);
        continue;
      }
      releases.push(release);
    } catch (cause) {
      notes.push(
        `Skill '${name}' is left out: ${cause instanceof Error ? cause.message : "it is not a valid skill"}`,
      );
    }
  }
  const servers = pluginServerEntries(pkg, paths);
  return Effect.succeed({
    format: "agent-plugins",
    pluginId: manifest.name,
    version: manifest.version,
    displayName,
    description: manifest.description ?? "A plugin you added.",
    publisher: manifest.author?.name ?? "Not stated",
    digest: bundle.digest,
    skillAddonVersion,
    releases,
    servers: servers.entries,
    agentPlugin: {
      specVersion: manifest.specVersion,
      hasSkills: pkg.skillDirectories.length > 0,
      hasServers: pkg.servers.length > 0,
      hookEvents: pkg.hookEvents,
      notes: [...notes, ...servers.notes],
    },
  });
};

/** Why a folder is not an installable plugin, when it is something Scient recognizes. */
const notAnAgentPlugin = (bundle: BundleSnapshot) => {
  const manifest = bundle.files.find((file) => file.relativePath === AGENT_PLUGIN_MANIFEST_FILE);
  if (manifest !== undefined && agentPluginSchemaVersion(manifest.bytes) !== undefined)
    return undefined;
  if (bundle.files.some((file) => file.relativePath === SCIENT_PLUGIN_MANIFEST_FILE))
    return invalidInput(
      `Scient now adds plugins in the Agent Plugins format (agent-plugins.org). Add a plugin.json with "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json" and a name, and move skills into skills/<name>/SKILL.md. Plugins added earlier keep working.`,
    );
  return undefined;
};

const cleanupProblem = (subject: string, message: string, error: ExtensionsError) =>
  ({
    code: "plugin-invalid",
    subject,
    message: `${message} ${error.message}`,
  }) satisfies ExtensionsDiagnostic;

const make = Effect.fn("ScientPluginRegistry.make")(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const skillRegistry = yield* ScientSkillRegistry.ScientSkillRegistry;
  const connectors = yield* ConnectorRuntime;
  const eligibility = yield* PluginConnectorEligibility;
  const statePath = NodePath.join(config.stateDir, SCIENT_PLUGINS_STATE_FILE);
  const bundlesRoot = NodePath.join(config.stateDir, SCIENT_PLUGINS_DIRECTORY);
  const dataRoot = NodePath.join(config.stateDir, SCIENT_PLUGIN_DATA_DIRECTORY);
  const routing = yield* Effect.serviceOption(AgentPluginRouting);
  const pathsOf = (pluginId: string, directory: string) => ({
    root: NodePath.join(bundlesRoot, directory),
    data: NodePath.join(dataRoot, pluginId),
  });
  const writePermit = yield* Semaphore.make(1);
  const changes = yield* PubSub.unbounded<void>();

  const readPersisted = Effect.tryPromise({
    try: async (): Promise<
      | { readonly status: "absent" }
      | { readonly status: "unreadable" }
      | { readonly status: "read"; readonly entries: ReadonlyArray<unknown> }
    > => {
      let stat;
      try {
        stat = await NodeFSP.lstat(statePath);
      } catch (error) {
        if (isNodeError(error, "ENOENT")) return { status: "absent" };
        throw error;
      }
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_STATE_BYTES) {
        return { status: "unreadable" };
      }
      const decoded = decodePersistedPluginsState(await NodeFSP.readFile(statePath, "utf8"));
      return Exit.isSuccess(decoded)
        ? { status: "read", entries: decoded.value.plugins }
        : { status: "unreadable" };
    },
    catch: () => undefined,
  }).pipe(Effect.orElseSucceed(() => ({ status: "unreadable" as const })));

  /** Re-snapshot an installed copy and require the digest recorded at install time. */
  const verifyInstalled = (record: InstalledPluginRecord) =>
    snapshot(
      NodePath.join(bundlesRoot, record.directory),
      record.format === "agent-plugins" ? AGENT_PLUGIN_BUNDLE_LIMITS : undefined,
    ).pipe(
      Effect.flatMap((bundle) =>
        bundle.digest !== record.digest
          ? Effect.fail(
              invalidInput(
                "The installed plugin files changed after installation. Reinstall or remove it.",
              ),
            )
          : record.format === "agent-plugins"
            ? loadAgentPluginBundle(bundle, pathsOf(record.pluginId, record.directory))
            : loadLegacyBundle(bundle),
      ),
      Effect.filterOrFail(
        (bundle) => bundle.pluginId === record.pluginId && bundle.version === record.version,
        () => invalidInput("The installed plugin does not match its record."),
      ),
      Effect.match({
        onSuccess: (bundle): InstalledPlugin => ({ record, bundle, problem: undefined }),
        onFailure: (error): InstalledPlugin => ({
          record,
          bundle: undefined,
          problem: error.message,
        }),
      }),
    );

  const persisted = yield* readPersisted;
  const initialPlugins: InstalledPlugin[] = [];
  const preserved: unknown[] = [];
  if (persisted.status === "read") {
    for (const entry of persisted.entries) {
      const decoded = decodeInstalledPluginRecord(entry);
      if (Exit.isFailure(decoded)) {
        preserved.push(entry);
        continue;
      }
      if (initialPlugins.some((plugin) => plugin.record.pluginId === decoded.value.pluginId)) {
        preserved.push(entry);
        continue;
      }
      initialPlugins.push(yield* verifyInstalled(decoded.value));
    }
  }
  if (persisted.status === "unreadable") {
    yield* Effect.logWarning("Scient plugin state is unreadable; it is preserved unchanged.");
  }
  const state = yield* Ref.make<RegistryState>({
    plugins: initialPlugins.sort((left, right) =>
      compareStrings(left.record.pluginId, right.record.pluginId),
    ),
    preserved,
    unreadable: persisted.status === "unreadable",
    skillRejections: [],
    cleanupProblems: [],
  });

  /**
   * Publish committed state: skills of enabled, verified bundles (disabled ones
   * stay installed but withheld) and the connectors they may grant. Grants are
   * gated on this, so revocation does not depend on a connector write.
   */
  const publishState = Effect.gen(function* () {
    const current = yield* Ref.get(state);
    const active = current.plugins.flatMap((plugin) =>
      plugin.record.enabled && plugin.bundle !== undefined
        ? [{ record: plugin.record, bundle: plugin.bundle }]
        : [],
    );
    yield* eligibility.publish(
      current.unreadable
        ? undefined
        : new Set(
            active.flatMap((plugin) => plugin.record.connectors.map((entry) => entry.connectorId)),
          ),
    );
    const rejections = yield* skillRegistry.replaceAddonReleases(
      active.map((plugin) => ({
        addonId: plugin.record.pluginId,
        addonVersion: plugin.bundle.skillAddonVersion,
        releases: plugin.bundle.releases,
        activeByDefault: plugin.bundle.format === "agent-plugins",
      })),
    );
    if (routing._tag === "Some") {
      yield* routing.value.publish(
        active.flatMap(({ record, bundle }): ReadonlyArray<ActiveAgentPlugin> => {
          const agentPlugin = bundle.agentPlugin;
          if (agentPlugin === undefined) return [];
          return [
            {
              pluginId: record.pluginId,
              specVersion: agentPlugin.specVersion,
              root: pathsOf(record.pluginId, record.directory).root,
              hasSkills: agentPlugin.hasSkills,
              hasServers: agentPlugin.hasServers,
              hookEvents: agentPlugin.hookEvents,
              connectorIds: record.connectors.map((entry) => entry.connectorId),
              skillNames: bundle.releases.map((release) => release.name),
            },
          ];
        }),
      );
    }
    yield* Ref.update(state, (previous) => ({
      ...previous,
      skillRejections: rejections.map((rejection): ExtensionsDiagnostic => ({
        code: "plugin-invalid",
        subject: rejection.addonId,
        message: rejection.message,
      })),
    }));
  });

  /**
   * Converge connectors and storage on the committed plugin records. Fails
   * closed: when ownership cannot be established (unreadable state or
   * unreadable records), plugin connectors are disabled rather than removed.
   */
  const reconcile = Effect.gen(function* () {
    const current = yield* Ref.get(state);
    const problems: ExtensionsDiagnostic[] = [];
    const inventory = yield* connectors.listStored();
    const ownershipKnown = !current.unreadable && current.preserved.length === 0;
    for (const connector of inventory.connectors) {
      if (connector.source.type !== "plugin") continue;
      const pluginId = connector.source.pluginId;
      const plugin = current.plugins.find((entry) => entry.record.pluginId === pluginId);
      const owned =
        plugin?.record.connectors.some((entry) => entry.connectorId === connector.connectorId) ??
        false;
      if (!owned && ownershipKnown) {
        yield* connectors
          .remove({ connectorId: connector.connectorId })
          .pipe(
            Effect.catch((error) =>
              Effect.sync(() =>
                problems.push(
                  cleanupProblem(
                    pluginId,
                    `Connector '${connector.displayName}' no longer belongs to an installed plugin and could not be removed.`,
                    error,
                  ),
                ),
              ),
            ),
          );
        continue;
      }
      const eligible =
        owned && plugin !== undefined && plugin.record.enabled && plugin.bundle !== undefined;
      if (!eligible && connector.enabled) {
        yield* connectors
          .update({ connectorId: connector.connectorId, enabled: false })
          .pipe(
            Effect.catch((error) =>
              Effect.sync(() =>
                problems.push(
                  cleanupProblem(
                    pluginId,
                    `Connector '${connector.displayName}' of a disabled or unverified plugin could not be disabled.`,
                    error,
                  ),
                ),
              ),
            ),
          );
      }
    }
    if (ownershipKnown) {
      const referenced = new Set(current.plugins.map((plugin) => plugin.record.directory));
      yield* Effect.tryPromise({
        try: async () => {
          const names = await NodeFSP.readdir(bundlesRoot).catch((error: unknown) => {
            if (isNodeError(error, "ENOENT")) return [] as string[];
            throw error;
          });
          for (const name of names) {
            if (!referenced.has(name)) {
              await NodeFSP.rm(NodePath.join(bundlesRoot, name), { recursive: true, force: true });
            }
          }
          // A package's data outlives updates, not removal.
          const packages = new Set(
            current.plugins
              .filter((plugin) => plugin.record.format === "agent-plugins")
              .map((plugin) => plugin.record.pluginId),
          );
          const dataNames = await NodeFSP.readdir(dataRoot).catch((error: unknown) => {
            if (isNodeError(error, "ENOENT")) return [] as string[];
            throw error;
          });
          for (const name of dataNames) {
            if (!packages.has(name)) {
              await NodeFSP.rm(NodePath.join(dataRoot, name), { recursive: true, force: true });
            }
          }
        },
        catch: () =>
          new ExtensionsError({
            reason: "state-unavailable",
            message: "Leftover plugin files could not be removed.",
          }),
      }).pipe(
        Effect.catch(() =>
          Effect.sync(() =>
            problems.push({
              code: "plugin-invalid",
              subject: SCIENT_PLUGINS_DIRECTORY,
              message:
                "Leftover plugin files could not be removed; Scient retries on the next change.",
            }),
          ),
        ),
      );
    }
    yield* Ref.update(state, (previous) => ({ ...previous, cleanupProblems: problems }));
  });

  yield* Effect.uninterruptible(publishState.pipe(Effect.andThen(reconcile)));

  const writeState = (contents: string) =>
    Effect.tryPromise({
      try: async () => {
        await NodeFSP.mkdir(config.stateDir, { recursive: true });
        const temporaryPath = `${statePath}.${NodeCrypto.randomUUID()}.tmp`;
        try {
          await NodeFSP.writeFile(temporaryPath, contents, {
            encoding: "utf8",
            flag: "wx",
            mode: 0o600,
          });
          await NodeFSP.rename(temporaryPath, statePath);
        } finally {
          await NodeFSP.rm(temporaryPath, { force: true });
        }
      },
      catch: () =>
        new ExtensionsError({
          reason: "state-unavailable",
          message: "Scient plugin state could not be saved.",
        }),
    });

  /**
   * Ids of every connector the runtime holds, or `undefined` when its
   * inventory is incomplete (unreadable store or records): absence from such an
   * inventory proves nothing, so nothing may be pruned or treated as gone.
   */
  const authoritativeIds = (inventory: ConnectorInventory) =>
    inventory.diagnostics.some(
      (diagnostic) =>
        diagnostic.code === "state-unreadable" || diagnostic.code === "connector-record-unreadable",
    )
      ? undefined
      : new Set(inventory.connectors.map((connector) => connector.connectorId));
  const authoritativeConnectorIds = connectors.listStored().pipe(Effect.map(authoritativeIds));

  /** Drop ownership of connectors confirmed gone (their ids are never reused). */
  const pruneOwnership = (
    candidate: ReadonlyArray<InstalledPlugin>,
    liveIds: ReadonlySet<ConnectorId> | undefined,
  ): ReadonlyArray<InstalledPlugin> =>
    liveIds === undefined
      ? candidate
      : candidate.map((plugin) =>
          plugin.record.connectors.every((entry) => liveIds.has(entry.connectorId))
            ? plugin
            : {
                ...plugin,
                record: {
                  ...plugin.record,
                  connectors: plugin.record.connectors.filter((entry) =>
                    liveIds.has(entry.connectorId),
                  ),
                },
              },
        );

  /**
   * Encode the full state, preserved entries included. It must fit the startup
   * reader's budget, otherwise the next start could not read it.
   */
  const encodeWithinBudget = Effect.fn("ScientPluginRegistry.encodeWithinBudget")(function* (
    plugins: ReadonlyArray<InstalledPlugin>,
  ) {
    const current = yield* Ref.get(state);
    const contents = yield* encodePersistedPluginsState({
      formatVersion: 1,
      plugins: [...plugins.map((plugin) => plugin.record), ...current.preserved],
    }).pipe(
      Effect.mapError(
        () =>
          new ExtensionsError({
            reason: "state-unavailable",
            message: "Scient plugin state could not be encoded.",
          }),
      ),
    );
    if (Buffer.byteLength(contents, "utf8") > MAX_STATE_BYTES) {
      return yield* new ExtensionsError({
        reason: "limit-reached",
        message: `Scient plugin state would exceed ${MAX_STATE_BYTES / 1024} KiB. Remove a plugin and try again.`,
      });
    }
    return contents;
  });

  /**
   * Persist, then publish in memory. Callers run it inside an uninterruptible
   * section. A commit that would exceed the state budget fails with
   * `limit-reached` and writes nothing.
   */
  const commit = Effect.fn("ScientPluginRegistry.commit")(function* (
    candidate: ReadonlyArray<InstalledPlugin>,
  ) {
    const plugins = pruneOwnership(candidate, yield* authoritativeConnectorIds);
    const contents = yield* encodeWithinBudget(plugins);
    yield* writeState(contents);
    yield* Ref.update(state, (previous) => ({ ...previous, plugins }));
    yield* publishState;
  });

  const removeDirectory = (directory: string) =>
    Effect.tryPromise({
      try: () =>
        NodeFSP.rm(NodePath.join(bundlesRoot, directory), { recursive: true, force: true }),
      catch: () =>
        new ExtensionsError({
          reason: "state-unavailable",
          message: "A plugin directory could not be removed.",
        }),
    }).pipe(Effect.ignore);

  /**
   * Copy the snapshot into its directory; reuse an intact existing copy. A copy it replaces is
   * moved aside, so `restore` can put it back if the install does not commit.
   */
  const writeInstalledCopy = (
    directory: string,
    bundle: BundleSnapshot,
    limits: BundleLimits | undefined,
  ) =>
    Effect.tryPromise({
      try: async (): Promise<{
        readonly created: boolean;
        readonly restore: Effect.Effect<void>;
        readonly discardBackup: Effect.Effect<void>;
      }> => {
        const target = NodePath.join(bundlesRoot, directory);
        const existing = await snapshotBundle(target, limits === undefined ? {} : { limits }).catch(
          () => undefined,
        );
        if (existing?.digest === bundle.digest)
          return { created: false, restore: Effect.void, discardBackup: Effect.void };
        await NodeFSP.mkdir(bundlesRoot, { recursive: true, mode: 0o700 });
        const staging = NodePath.join(bundlesRoot, `.staging-${NodeCrypto.randomUUID()}`);
        const backup = NodePath.join(bundlesRoot, `.previous-${NodeCrypto.randomUUID()}`);
        let movedAside = false;
        try {
          for (const file of bundle.files) {
            const destination = NodePath.join(staging, ...file.relativePath.split("/"));
            await NodeFSP.mkdir(NodePath.dirname(destination), { recursive: true, mode: 0o700 });
            // A package's servers and hooks are programs: they keep their execute bit.
            await NodeFSP.writeFile(destination, file.bytes, {
              flag: "wx",
              mode: file.executable === true ? 0o700 : 0o600,
            });
          }
          try {
            await NodeFSP.rename(target, backup);
            movedAside = true;
          } catch (error) {
            if (!isNodeError(error, "ENOENT")) throw error;
          }
          try {
            await NodeFSP.rename(staging, target);
          } catch (error) {
            if (movedAside) await NodeFSP.rename(backup, target);
            throw error;
          }
        } finally {
          await NodeFSP.rm(staging, { recursive: true, force: true });
        }
        const removeBackup = Effect.tryPromise({
          try: () => NodeFSP.rm(backup, { recursive: true, force: true }),
          catch: () => undefined,
        }).pipe(Effect.ignore);
        return {
          created: true,
          restore: Effect.tryPromise({
            try: async () => {
              await NodeFSP.rm(target, { recursive: true, force: true });
              if (movedAside) await NodeFSP.rename(backup, target);
            },
            catch: () => undefined,
          }).pipe(Effect.ignore),
          discardBackup: removeBackup,
        };
      },
      catch: () =>
        new ExtensionsError({
          reason: "state-unavailable",
          message: "The plugin could not be copied into Scient's plugin storage.",
        }),
    });

  /** `PLUGIN_DATA` exists before any of the package's servers can start. */
  const ensureDataDirectory = (pluginId: string) =>
    Effect.tryPromise({
      try: () => NodeFSP.mkdir(NodePath.join(dataRoot, pluginId), { recursive: true, mode: 0o700 }),
      catch: () =>
        new ExtensionsError({
          reason: "state-unavailable",
          message: "Scient could not create the plugin's data folder.",
        }),
    });

  const requireWritable = Effect.gen(function* () {
    const current = yield* Ref.get(state);
    if (current.unreadable) {
      return yield* new ExtensionsError({
        reason: "state-unavailable",
        message: `${SCIENT_PLUGINS_STATE_FILE} is unreadable, so plugin changes are paused to preserve it.`,
      });
    }
    return current;
  });

  const findPlugin = Effect.fn("ScientPluginRegistry.findPlugin")(function* (
    current: RegistryState,
    pluginId: string,
  ) {
    if (isReservedScientPluginId(pluginId)) {
      return yield* invalidInput("Built-in plugins are controlled by their own settings.");
    }
    const plugin = current.plugins.find((entry) => entry.record.pluginId === pluginId);
    if (plugin === undefined) {
      return yield* new ExtensionsError({
        reason: "not-found",
        message: `No Scient plugin '${pluginId}' is installed.`,
      });
    }
    return plugin;
  });

  const ownedIn = (inventory: ConnectorInventory, owned: ReadonlyArray<OwnedConnector>) =>
    inventory.connectors.filter((connector) =>
      owned.some((entry) => entry.connectorId === connector.connectorId),
    );
  const liveOwned = (owned: ReadonlyArray<OwnedConnector>) =>
    connectors.listStored().pipe(Effect.map((inventory) => ownedIn(inventory, owned)));

  /**
   * One serialized, uninterruptible change. Once started, every filesystem and
   * connector step runs to completion and the permit is held until it has, so
   * an interrupted caller cannot let a later change commit underneath it.
   */
  const mutate = <A>(change: Effect.Effect<A, ExtensionsError>) =>
    writePermit.withPermits(1)(
      Effect.uninterruptible(
        reconcile.pipe(
          Effect.andThen(change),
          Effect.tap(() => PubSub.publish(changes, undefined)),
        ),
      ),
    );

  const install: ScientPluginRegistryShape["install"] = Effect.fn("ScientPluginRegistry.install")(
    function* (input) {
      if (!NodePath.isAbsolute(input.path)) {
        return yield* invalidInput("The plugin path must be an absolute path on the server host.");
      }
      yield* requireWritable;
      // Reading and validating are side-effect free and stay interruptible.
      const bundle = yield* snapshot(input.path, AGENT_PLUGIN_BUNDLE_LIMITS);
      const refusal = notAnAgentPlugin(bundle);
      if (refusal !== undefined) return yield* refusal;
      // The name decides the stable folder; read once to learn it, then at its installed paths.
      const named = readAgentPluginPackage(bundle.files);
      if (isExtensionsError(named)) return yield* named;
      const pluginId = named.manifest.name;
      if (isReservedScientPluginId(pluginId)) {
        return yield* invalidInput(`Plugin name '${pluginId}' is reserved for Scient.`);
      }
      const directory = pluginId;
      const loaded = yield* loadAgentPluginBundle(bundle, pathsOf(pluginId, directory));
      yield* mutate(
        Effect.gen(function* () {
          const current = yield* requireWritable;
          const previous = current.plugins.find((plugin) => plugin.record.pluginId === pluginId);
          if (previous === undefined && current.plugins.length >= MAX_INSTALLED_PLUGINS) {
            return yield* new ExtensionsError({
              reason: "limit-reached",
              message: `At most ${MAX_INSTALLED_PLUGINS} Scient plugins can be installed.`,
            });
          }
          // A package cannot shadow a Scient skill or another plugin's skill,
          // whether that plugin is currently enabled or not.
          const registered = [
            ...(yield* skillRegistry.current).catalog.releases.filter(
              (release) => !release.origin.startsWith("addon:"),
            ),
            ...current.plugins
              .filter((plugin) => plugin.record.pluginId !== pluginId)
              .flatMap((plugin) => plugin.bundle?.releases ?? []),
          ];
          for (const release of loaded.releases) {
            const clash = registered.find(
              (other) =>
                other.id === release.id || other.name.toLowerCase() === release.name.toLowerCase(),
            );
            if (clash !== undefined) {
              return yield* invalidInput(
                `Skill '${release.name}' conflicts with the already registered skill '${clash.name}' (${clash.origin}).`,
              );
            }
          }

          const enabled = previous?.record.enabled ?? true;
          const installedAt = DateTime.formatIso(yield* DateTime.now);
          const others = current.plugins.filter((plugin) => plugin.record.pluginId !== pluginId);
          const candidateState = (
            otherPlugins: ReadonlyArray<InstalledPlugin>,
            pluginConnectors: ReadonlyArray<OwnedConnector>,
          ) =>
            [
              ...otherPlugins,
              {
                record: {
                  pluginId,
                  ...(loaded.version === undefined ? {} : { version: loaded.version }),
                  digest: loaded.digest,
                  format: "agent-plugins",
                  directory,
                  displayName: loaded.displayName,
                  description: loaded.description,
                  publisher: loaded.publisher,
                  enabled,
                  installedAt,
                  connectors: pluginConnectors,
                },
                bundle: loaded,
                problem: undefined,
              } satisfies InstalledPlugin,
            ].sort((left, right) => compareStrings(left.record.pluginId, right.record.pluginId));

          // Reconcile against a complete connector inventory before committing removals. A degraded
          // listing can make a retained connector appear dropped and erase its ownership/sign-in.
          const owned = previous?.record.connectors ?? [];
          const wanted = loaded.servers;
          // One listing answers both: is it complete, and which owned connectors are live.
          const inventory = yield* connectors.listStored();
          const liveIds = authoritativeIds(inventory);
          if (liveIds === undefined && (owned.length > 0 || wanted.length > 0)) {
            return yield* new ExtensionsError({
              reason: "state-unavailable",
              message:
                "Connector storage could not be read completely, so this plugin's connectors cannot be changed now.",
            });
          }
          const live = ownedIn(inventory, owned);
          // An update keeps a connector whose server is unchanged, and with it any sign-in. A
          // hosted server keeps its connector across the move from `scient.plugin.json`.
          const wantedKeys = new Set(wanted.map((server) => server.key));
          const retained = owned.filter(
            (entry) =>
              wantedKeys.has(normalizedUrl(entry.url)) &&
              live.some((connector) => connector.connectorId === entry.connectorId),
          );
          const retainedKeys = new Set(retained.map((entry) => normalizedUrl(entry.url)));
          const dropped = live.filter(
            (connector) => !retained.some((entry) => entry.connectorId === connector.connectorId),
          );
          const toAdd = wanted.filter((server) => !retainedKeys.has(server.key));

          // Size the full candidate before creating/retiring anything. Count longest-ID
          // placeholders because they are not live yet; prune only other plugins as the eventual
          // commit will.
          yield* encodeWithinBudget(
            candidateState(pruneOwnership(others, liveIds), [
              ...retained,
              ...toAdd.map((server) => ({ connectorId: LONGEST_CONNECTOR_ID, url: server.key })),
            ]),
          );

          yield* ensureDataDirectory(pluginId);
          const copy = yield* writeInstalledCopy(directory, bundle, AGENT_PLUGIN_BUNDLE_LIMITS);
          const added: OwnedConnector[] = [];
          // Anything left behind by a failed rollback is an orphan, which the
          // next reconciliation removes.
          const rollback = Effect.suspend(() =>
            Effect.forEach(
              added,
              (entry) => connectors.remove({ connectorId: entry.connectorId }).pipe(Effect.ignore),
              { discard: true },
            ),
          ).pipe(Effect.andThen(copy.restore));

          const notes: ExtensionsDiagnostic[] = [];
          yield* Effect.gen(function* () {
            for (const server of toAdd) {
              const connectorId = yield* connectors
                .addFromPlugin(
                  server.program === undefined
                    ? {
                        pluginId,
                        url: server.url ?? server.key,
                        displayName: server.displayName,
                        description: server.description,
                      }
                    : {
                        pluginId,
                        program: server.program,
                        displayName: server.displayName,
                        description: server.description,
                      },
                )
                .pipe(
                  // One server Scient cannot carry leaves the rest of the plugin working.
                  Effect.catch((error) =>
                    Effect.sync(() => {
                      notes.push(
                        cleanupProblem(
                          pluginId,
                          `Server '${server.displayName}' was not added as a connector.`,
                          error,
                        ),
                      );
                      return undefined;
                    }),
                  ),
                );
              if (connectorId === undefined) continue;
              added.push({ connectorId, url: server.key });
              if (!enabled) yield* connectors.update({ connectorId, enabled: false });
            }
            // Revoking retained connectors is safe before the commit; granting
            // waits until the verified replacement is durably committed.
            if (!enabled) {
              for (const connector of live) {
                if (
                  connector.enabled &&
                  retained.some((entry) => entry.connectorId === connector.connectorId)
                ) {
                  yield* connectors.update({ connectorId: connector.connectorId, enabled: false });
                }
              }
            }
            for (const connector of dropped) {
              yield* connectors.remove({ connectorId: connector.connectorId });
            }
            yield* commit(candidateState(others, [...retained, ...added]));
          }).pipe(Effect.onError(() => rollback));
          yield* copy.discardBackup;

          // Committed and published: retained connectors of an enabled plugin
          // (for example after repairing a tampered copy) may be granted again.
          // A failure leaves them disabled and is reported, not rolled back.
          if (enabled) {
            for (const connector of live) {
              if (
                connector.enabled ||
                !retained.some((entry) => entry.connectorId === connector.connectorId)
              ) {
                continue;
              }
              yield* connectors
                .update({ connectorId: connector.connectorId, enabled: true })
                .pipe(
                  Effect.catch((error) =>
                    Effect.sync(() =>
                      notes.push(
                        cleanupProblem(
                          pluginId,
                          `Connector '${connector.displayName}' could not be re-enabled; enable it in Settings.`,
                          error,
                        ),
                      ),
                    ),
                  ),
                );
            }
          }
          yield* Ref.update(state, (previous) => ({
            ...previous,
            cleanupProblems: [...previous.cleanupProblems, ...notes],
          }));
          if (previous !== undefined && previous.record.directory !== directory) {
            yield* removeDirectory(previous.record.directory);
          }
        }),
      );
    },
  );

  const remove: ScientPluginRegistryShape["remove"] = (input) =>
    mutate(
      Effect.gen(function* () {
        const current = yield* requireWritable;
        const plugin = yield* findPlugin(current, input.pluginId);
        // Connectors go first: a failure leaves the plugin installed, so a
        // retry converges instead of orphaning its connectors.
        yield* connectors.removeByPlugin(input.pluginId);
        yield* commit(current.plugins.filter((entry) => entry !== plugin));
        yield* removeDirectory(plugin.record.directory);
        if (plugin.record.format === "agent-plugins") {
          yield* Effect.tryPromise({
            try: () =>
              NodeFSP.rm(NodePath.join(dataRoot, plugin.record.pluginId), {
                recursive: true,
                force: true,
              }),
            catch: () => undefined,
          }).pipe(Effect.ignore);
        }
      }),
    ).pipe(Effect.withSpan("ScientPluginRegistry.remove"));

  const setEnabled: ScientPluginRegistryShape["setEnabled"] = (input) =>
    mutate(
      Effect.gen(function* () {
        const current = yield* requireWritable;
        const plugin = yield* findPlugin(current, input.pluginId);
        const updated = current.plugins.map((entry) =>
          entry === plugin
            ? { ...entry, record: { ...entry.record, enabled: input.enabled } }
            : entry,
        );
        const setConnectors = (enabled: boolean) =>
          liveOwned(plugin.record.connectors).pipe(
            Effect.flatMap((live) =>
              Effect.forEach(
                live.filter((connector) => connector.enabled !== enabled),
                (connector) => connectors.update({ connectorId: connector.connectorId, enabled }),
                { discard: true },
              ),
            ),
          );
        if (!input.enabled) {
          // Revoke first: a failure leaves the plugin enabled with fewer
          // enabled connectors, never disabled with granted ones.
          yield* setConnectors(false);
          yield* commit(updated);
          return;
        }
        yield* commit(updated);
        // An unverified copy keeps its connectors disabled until reinstalled.
        if (plugin.bundle !== undefined) yield* setConnectors(true);
      }),
    ).pipe(Effect.withSpan("ScientPluginRegistry.setEnabled"));

  const list: ScientPluginRegistryShape["list"] = Effect.fn("ScientPluginRegistry.list")(
    function* () {
      const current = yield* Ref.get(state);
      const inventory = yield* connectors.listStored();
      const diagnostics: ExtensionsDiagnostic[] = [];
      if (current.unreadable) {
        diagnostics.push({
          code: "state-unreadable",
          subject: SCIENT_PLUGINS_STATE_FILE,
          message: `${SCIENT_PLUGINS_STATE_FILE} could not be read. It is preserved unchanged, plugin changes are paused and plugin connectors are disabled.`,
        });
      }
      if (current.preserved.length > 0) {
        diagnostics.push({
          code: "plugin-invalid",
          subject: SCIENT_PLUGINS_STATE_FILE,
          message: `${current.preserved.length} installed plugin record(s) could not be read and were preserved.`,
        });
      }
      for (const plugin of current.plugins) {
        if (plugin.problem !== undefined) {
          diagnostics.push({
            code: "plugin-invalid",
            subject: plugin.record.pluginId,
            message: plugin.problem,
          });
        }
      }
      diagnostics.push(...current.skillRejections, ...current.cleanupProblems);
      const bundles = current.plugins.map((plugin): ScientPluginSummary => {
        const components: ExtensionComponent[] = [
          ...(plugin.bundle?.releases ?? []).map((release): ExtensionComponent => ({
            type: "skill",
            name: release.name,
            detail: release.description,
          })),
          ...(plugin.bundle?.servers ?? []).map((server): ExtensionComponent => ({
            type: "connector",
            name: server.displayName,
            detail: server.detail,
          })),
        ];
        const agentPlugin = plugin.bundle?.agentPlugin;
        return {
          pluginId: plugin.record.pluginId,
          version: plugin.record.version ?? "unversioned",
          displayName: plugin.record.displayName,
          description: plugin.record.description,
          publisher: plugin.record.publisher,
          origin: "bundle",
          digest: plugin.record.digest,
          components,
          enabled: plugin.record.enabled,
          canSetEnabled: true,
          canRemove: true,
          installedAt: plugin.record.installedAt,
          connectorIds: plugin.record.connectors
            .filter((entry) =>
              inventory.connectors.some((connector) => connector.connectorId === entry.connectorId),
            )
            .map((entry) => entry.connectorId),
          ...(agentPlugin === undefined
            ? {}
            : {
                agentPlugin: {
                  specVersion: agentPlugin.specVersion,
                  hasSkills: agentPlugin.hasSkills,
                  hasServers: agentPlugin.hasServers,
                  hookEvents: [...agentPlugin.hookEvents],
                  notes: [...agentPlugin.notes],
                },
              }),
        };
      });
      return { plugins: [...BUILT_IN_SCIENT_PLUGINS, ...bundles], diagnostics };
    },
  );

  return ScientPluginRegistry.of({
    contents: Effect.fn("ScientPluginRegistry.contents")((pluginId: string) =>
      Ref.get(state).pipe(
        Effect.map((current) => {
          const plugin = current.plugins.find((item) => item.record.pluginId === pluginId);
          return {
            apps: [],
            mcpServers: [],
            skills: (plugin?.bundle?.releases ?? []).slice(0, 200).map((release) => ({
              id: skillReleaseKey(release),
              releaseKey: skillReleaseKey(release),
              name: release.name,
              description: release.description,
              documentAvailable: true,
              enabled: plugin?.record.enabled === true,
            })),
            ...(plugin?.bundle?.agentPlugin?.hookEvents.length
              ? { hooks: [...plugin.bundle.agentPlugin.hookEvents] }
              : {}),
            commands: [],
            agents: [],
          };
        }),
      ),
    ),
    skillDocument: Effect.fn("ScientPluginRegistry.skillDocument")(
      (pluginId: string, skillId: string) =>
        Ref.get(state).pipe(
          Effect.flatMap((current) => {
            const release = current.plugins
              .find((item) => item.record.pluginId === pluginId)
              ?.bundle?.releases.find((item) => skillReleaseKey(item) === skillId);
            return release
              ? Effect.succeed({ instructions: release.instructions })
              : Effect.fail(
                  new ExtensionsError({
                    reason: "not-found",
                    message: "This skill is no longer in the plugin.",
                  }),
                );
          }),
        ),
    ),
    list,
    install,
    remove,
    setEnabled,
    changes: Stream.fromPubSub(changes),
  });
});

/**
 * Requires the live `ScientSkillRegistry` (from the Scient skills layer) and
 * the same `PluginConnectorEligibility` instance the connector runtime reads.
 * `ScientSkillRegistry` is a Reference with a dormant default, so composing
 * this layer without it would publish add-on skills into an unused registry.
 */
export const layer = Layer.effect(ScientPluginRegistry, make());
