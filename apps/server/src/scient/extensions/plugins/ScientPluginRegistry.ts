// oxlint-disable effecttsgo/node-builtin-import -- Plugin bundle storage is a Node filesystem boundary, like skill releases.
/**
 * Scient's plugin layer. Ownership is published for grant-time checks and reconciled at startup and
 * before changes, so a crash or failed write leaves no orphan authority. An installed version's
 * folder is never moved or changed: servers and hooks may run from it until Scient next starts.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  addonSkillReleaseFromFiles,
  normalizeSkillName,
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
  AgentPluginIdentity,
  AgentPluginLinkNote,
  type AgentPluginNote,
  type ExtensionComponent,
  type ExtensionsDiagnostic,
  type ScientPluginSummary,
} from "@t3tools/contracts/scient/extensions";
import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";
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
import * as ScientSkillPolicy from "../../skills/ScientSkillPolicy.ts";
import * as ScientSkillRegistry from "../../skills/ScientSkillRegistry.ts";
import {
  ConnectorRuntime,
  ScientPluginRegistry,
  type ConnectorRuntimeShape,
  type PluginOwnedConnector,
  type PluginProgram,
  type ScientPluginRegistryShape,
} from "../ExtensionsServices.ts";
import {
  AGENT_PLUGIN_MANIFEST_FILE,
  agentPluginSchemaVersion,
  expandPluginPlaceholders,
  isAgentPluginComponentPath,
  packageIdentityOf,
  pluginRelativePath,
  readAgentPluginPackage,
  type AgentPluginPackage,
  type AgentPluginServer,
} from "./AgentPluginPackage.ts";
import { AgentPluginRouting, type ActiveAgentPlugin } from "./AgentPluginRouting.ts";
import {
  builtInPluginContents,
  builtInPluginSkills,
  OptionalBuiltInToolkits,
} from "./BuiltInPluginContents.ts";
import { BUILT_IN_SCIENT_PLUGINS, isReservedScientPluginId } from "./BuiltInPlugins.ts";
import {
  AGENT_PLUGIN_BUNDLE_LIMITS,
  BundleRejected,
  compareStrings,
  isNodeError,
  snapshotBundle,
  type LeftOutLink,
  type BundleSnapshot,
} from "./BundleSnapshot.ts";
import {
  isDefaultChoice,
  isSamePackage,
  matchServers,
  OwnedConnector,
  serverKey,
  Sha256Digest,
  stdioName,
  UninstalledPlugin,
  type PackageEvidence,
} from "./PluginInstallation.ts";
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
const STAGING_PREFIX = ".staging-";
/** The longest id `ConnectorId` admits; sizes connectors not yet created. */
const LONGEST_CONNECTOR_ID = ConnectorId.make(`con_${"0".repeat(64)}`);

type ConnectorInventory = Effect.Success<ReturnType<ConnectorRuntimeShape["listStored"]>>;

const InstalledPluginRecord = Schema.Struct({
  pluginId: ScientPluginId,
  /** Absent for a package that is not versioned (Agent Plugins `version` is optional). */
  version: Schema.optional(TrimmedNonEmptyString),
  digest: Sha256Digest,
  /** An Agent Plugins package. Records without it are `scient.plugin.json` bundles. */
  format: Schema.optional(Schema.Literal("agent-plugins")),
  /** A repair must still check ownership when the installed manifest is missing. */
  identity: Schema.optional(AgentPluginIdentity),
  /**
   * Where it was installed from (`PackageEvidence.source`): the only sign that a package naming no
   * maker is the same one. Absent for one installed before this was noted.
   */
  source: Schema.optional(TrimmedNonEmptyString),
  /**
   * This installation, kept by updates and by adding the same plugin again after removal. Saved
   * skill choices name it, so another plugin of this name never has them.
   */
  owner: Schema.optional(TrimmedNonEmptyString),
  /** Skill choices that name no owner are not its own: some could not be cleared before it came. */
  disownsUnmarkedChoices: Schema.optional(Schema.Literal(true)),
  /**
   * SHA-256 of an installed package's `plugin.json`. Servers and hooks write into their own folder
   * (`__pycache__`, `.venv`), so loading checks which package it is, not every file.
   */
  manifestDigest: Schema.optional(Sha256Digest),
  /** The files of its skills, so one written beside them later is not read as part of a skill. */
  skillFiles: Schema.optional(Schema.Array(Schema.String)),
  /** Links its folder had that the installed copy, which has none, leaves out. */
  leftOutLinks: Schema.optional(Schema.Array(AgentPluginLinkNote)),
  /**
   * Lowercase names of its skills that another skill had when it brought them, and since when. Each
   * is used while no other skill has the name.
   */
  yieldedSkills: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  /**
   * Beneath `<stateDir>/scient-plugins`: `<name>@<digest12>` for Agent Plugins,
   * `<id>@<version>-<digest12>` for old bundles, then `-<8 hex>` when that folder was taken.
   * `PLUGIN_ROOT` changes with an update; `PLUGIN_DATA` does not.
   */
  directory: Schema.String.check(
    Schema.isPattern(
      /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?:@(?:[0-9A-Za-z.+-]+-)?[0-9a-f]{12}(?:-[0-9a-f]{8})?)?$/u,
    ),
  ),
  /**
   * The folder beneath `<stateDir>/scient-plugin-data` when a replacement or a leftover
   * directory means this package needs its own folder beside `<pluginId>`.
   */
  dataDirectory: Schema.optional(
    Schema.String.check(Schema.isPattern(/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?@[0-9a-f]{8}$/u)),
  ),
  displayName: TrimmedNonEmptyString,
  description: TrimmedNonEmptyString,
  publisher: TrimmedNonEmptyString,
  enabled: Schema.Boolean,
  installedAt: TrimmedNonEmptyString,
  /**
   * Connectors this installation created, one for each server; any other plugin-sourced connector
   * is an orphan. One the user removed stays listed: Undo can bring it back, and an update does
   * not add it again.
   */
  connectors: Schema.Array(OwnedConnector),
  /**
   * Servers the person had turned off, limited or removed that no longer have a connector: this
   * version lacks them, or adding theirs failed. One that is back starts as it was left.
   */
  unconnected: Schema.optional(Schema.Array(OwnedConnector)),
});
type InstalledPluginRecord = typeof InstalledPluginRecord.Type;

const PersistedPluginsState = Schema.Struct({
  formatVersion: Schema.Literal(1),
  /** Entries are decoded one by one so an unreadable entry is preserved, not dropped. */
  plugins: Schema.Array(Schema.Unknown),
  uninstalled: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  /** What removed and replaced plugins still have to give up; written with their removal. */
  retired: Schema.optionalKey(
    Schema.Struct({
      connectors: Schema.Array(ConnectorId),
      /** Beneath `stateDir`, with `/`. */
      folders: Schema.Array(Schema.String),
    }),
  ),
});
const PersistedPluginsStateJson = Schema.fromJsonString(PersistedPluginsState);
const decodePersistedPluginsState = Schema.decodeUnknownExit(PersistedPluginsStateJson);
const encodePersistedPluginsState = Schema.encodeEffect(PersistedPluginsStateJson);
const decodeInstalledPluginRecord = Schema.decodeUnknownExit(InstalledPluginRecord);
const decodeUninstalledPlugin = Schema.decodeUnknownExit(UninstalledPlugin);
const encodeInstalledPluginRecord = Schema.encodeEffect(InstalledPluginRecord);

const PUBLISHER_NOT_STATED = "Not stated";

/** An earlier build saved a blank author name as written, which no later start could read. */
const withStatedPublisher = (entry: unknown) =>
  typeof entry === "object" &&
  entry !== null &&
  "publisher" in entry &&
  typeof entry.publisher === "string" &&
  entry.publisher.trim() === ""
    ? { ...entry, publisher: PUBLISHER_NOT_STATED }
    : entry;

/** Whether a record's folders are its plugin's: a version folder and a data folder carry its id. */
const namesOwnFolders = (record: {
  readonly pluginId: string;
  readonly directory: string;
  readonly dataDirectory?: string | undefined;
}) =>
  [record.directory, record.dataDirectory ?? record.pluginId].every(
    (folder) => folder === record.pluginId || folder.startsWith(`${record.pluginId}@`),
  );

/** What shows which plugin an installed one is. Its record alone may predate how a maker is read. */
const evidenceOf = ({ record, bundle }: InstalledPlugin): PackageEvidence => ({
  identity: bundle?.agentPlugin?.identity ??
    record.identity ?? {
      name: record.pluginId,
      specVersion: "unknown",
      // An earlier bundle always states its publisher.
      ...(record.format === "agent-plugins" ? {} : { author: record.publisher }),
    },
  digest: record.digest,
  source: record.source,
});

/** What an unreadable record must still say for Scient to take its word on whose it is. */
const decodeOwnershipEvidence = Schema.decodeUnknownExit(
  Schema.Struct({
    pluginId: ScientPluginId,
    directory: Schema.String,
    dataDirectory: Schema.optional(Schema.String),
    connectors: Schema.Array(Schema.Struct({ connectorId: Schema.String })),
  }),
);

/**
 * The plugins whose unreadable records were preserved: what they own is unknown, so it is left
 * alone. `undefined` when a record does not show whose it is, and then nothing's owner is known.
 * A damaged id would protect the wrong plugin and give up the record's own, so the id must be a
 * plugin's, the record's folders must carry it, and the connectors it lists must be that plugin's.
 */
const pluginsOfPreserved = (
  preserved: ReadonlyArray<unknown>,
  connectors: ConnectorInventory["connectors"],
) => {
  const ids = new Set<string>();
  for (const entry of preserved) {
    const evidence = decodeOwnershipEvidence(entry);
    if (Exit.isFailure(evidence)) return undefined;
    const { pluginId, connectors: listed } = evidence.value;
    const ofAnother = connectors.some(
      ({ connectorId, source }) =>
        listed.some((item) => item.connectorId === connectorId) &&
        !(source.type === "plugin" && source.pluginId === pluginId),
    );
    if (!namesOwnFolders(evidence.value) || ofAnother) return undefined;
    ids.add(pluginId);
  }
  return ids;
};

/**
 * Whether cleanup removes a connector of `pluginId` that no record owns. Not while an unreadable
 * record may be its owner (`unknown` is `pluginsOfPreserved`): then it is turned off and stays.
 */
const retiresConnectorsOf = (unknown: ReadonlySet<string> | undefined, pluginId: string) =>
  unknown?.has(pluginId) === false;

/** A server the plugin's layer makes into a connector, keyed for retention across updates. */
interface PluginServerEntry {
  readonly key: string;
  readonly displayName: string;
  readonly description: string | undefined;
  /** Shown on the plugin's page: the host, or the program. */
  readonly detail: string;
  readonly url?: string;
  /** Sent with every request to `url`. */
  readonly headers?: Readonly<Record<string, string>>;
  readonly program?: (where: PluginPlace) => PluginProgram;
}

interface PluginPlace {
  readonly root: string;
  readonly data: string;
  readonly platform: NodeJS.Platform;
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
  /** The package files `releases` were read from. */
  readonly skillFiles?: ReadonlyArray<string>;
  readonly leftOutLinks?: ReadonlyArray<AgentPluginLinkNote>;
  readonly agentPlugin?: {
    readonly identity: AgentPluginIdentity;
    readonly hasSkills: boolean;
    readonly hasServers: boolean;
    readonly hookEvents: ReadonlyArray<string>;
    readonly notes: ReadonlyArray<AgentPluginNote>;
  };
}

interface InstalledPlugin {
  readonly record: InstalledPluginRecord;
  /** Absent when the installed copy is missing, changed, or no longer valid. */
  readonly bundle: LoadedBundle | undefined;
  readonly problem: string | undefined;
}

interface RetiredParts {
  readonly connectors: ReadonlySet<ConnectorId>;
  /** Beneath `stateDir`, with `/`. */
  readonly folders: ReadonlySet<string>;
}

interface RegistryState {
  readonly plugins: ReadonlyArray<InstalledPlugin>;
  /** Unreadable persisted entries, written back verbatim. */
  readonly preserved: ReadonlyArray<unknown>;
  readonly uninstalled: ReadonlyArray<UninstalledPlugin>;
  readonly retired: RetiredParts;
  /** The state file itself is unreadable: it is never overwritten and changes are refused. */
  readonly unreadable: boolean;
  /** Connector or storage cleanup that the latest reconciliation could not finish. */
  readonly cleanupProblems: ReadonlyArray<ExtensionsDiagnostic>;
}

const invalidInput = (message: string) => new ExtensionsError({ reason: "invalid-input", message });

const PACKAGE_SNAPSHOT = { limits: AGENT_PLUGIN_BUNDLE_LIMITS, links: "inside" } as const;

/** Read-only and cancellable: interruption aborts the scan before any side effect. */
const snapshot = (
  root: string,
  /** An Agent Plugins package: its limits, and links that stay inside it. */
  isPackage: boolean,
  include?: (relativePath: string) => boolean,
) =>
  Effect.tryPromise({
    try: (signal) =>
      snapshotBundle(root, {
        signal,
        ...(isPackage ? PACKAGE_SNAPSHOT : {}),
        ...(include === undefined ? {} : { include }),
      }),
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
 * in-memory snapshot.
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
      key: serverKey(definition.url),
      displayName: definition.displayName,
      description: definition.description,
      detail: new URL(definition.url).host,
      url: definition.url,
    })),
  } satisfies LoadedBundle;
});

const sha256Hex = (value: string | Uint8Array) =>
  NodeCrypto.createHash("sha256").update(value).digest("hex");

const stdioKey = (server: Extract<AgentPluginServer, { type: "stdio" }>) =>
  `stdio:${server.name}:${sha256Hex(
    JSON.stringify([server.command, server.args, Object.entries(server.env).sort(), server.cwd]),
  )}`;

/**
 * Whether the installed copy still has the server a connector was made from. Editing the copy's
 * `mcp.json` can take it out, and then the connector is not delivered either.
 */
const serves = (plugin: Pick<InstalledPlugin, "bundle">, entry: OwnedConnector) =>
  plugin.bundle?.servers.some((server) => server.key === serverKey(entry.url)) === true;

/** A stdio server edited in the installed copy keeps its connector, which then runs the new one. */
const withEditedPrograms = (plugin: InstalledPlugin): InstalledPlugin => {
  const { record, bundle } = plugin;
  if (bundle === undefined) return plugin;
  const owned = new Set(record.connectors.map((entry) => entry.url));
  const connectors = record.connectors.map((entry) => {
    const name = stdioName(entry.url);
    if (name === undefined || serves(plugin, entry)) return entry;
    const edited = bundle.servers.find(
      (server) => stdioName(server.key) === name && !owned.has(server.key),
    );
    return edited === undefined ? entry : { ...entry, url: edited.key };
  });
  return { ...plugin, record: { ...record, connectors } };
};

/** A package path (`./…`) on this computer, beneath the installed copy. */
const underRoot = (root: string, relative: string) =>
  NodePath.join(root, ...relative.split("/").filter((segment) => segment !== ""));

/** A stdio server as Scient runs it: package paths absolute, placeholders expanded once. */
const pluginProgram = (
  server: Extract<AgentPluginServer, { type: "stdio" }>,
  paths: PluginPlace,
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
        Object.entries(server.env)
          // Windows ignores case in names, so there these are the ones Scient sets.
          .filter(([name]) => paths.platform !== "win32" || !/^PLUGIN_(?:ROOT|DATA)$/iu.test(name))
          .map(([name, value]) => [name, expand(value)]),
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
 * Which of a package's servers Scient's layer carries, and why it leaves out the rest.
 */
const pluginServerEntries = (pkg: AgentPluginPackage) => {
  const entries: PluginServerEntry[] = [];
  const notes: AgentPluginNote[] = [];
  const description = `From the ${pkg.manifest.displayName ?? pkg.manifest.name} plugin.`;
  for (const server of pkg.servers) {
    if (server.type === "stdio") {
      entries.push({
        key: stdioKey(server),
        displayName: server.name,
        description,
        detail: server.command,
        program: (where) => pluginProgram(server, where),
      });
      continue;
    }
    const key = serverKey(server.url);
    // Connectors speak Streamable HTTP, and Scient keeps one connector per address.
    const reason =
      server.type === "sse"
        ? "sse"
        : entries.some((entry) => entry.key === key)
          ? "same-address"
          : undefined;
    if (reason !== undefined) {
      notes.push({ kind: "server-not-carried", server: server.name.slice(0, 200), reason });
      continue;
    }
    entries.push({
      key,
      displayName: server.name,
      description,
      detail: new URL(server.url).host,
      url: server.url,
      headers: server.headers,
    });
  }
  return { entries, notes };
};

const linkNotes = (links: ReadonlyArray<LeftOutLink>): ReadonlyArray<AgentPluginLinkNote> =>
  (["outside", "broken", "loop"] as const).flatMap((reason) => {
    const [first, ...more] = links.filter((link) => link.reason === reason);
    return first === undefined
      ? []
      : [{ kind: "link-left-out", reason, path: first.path.slice(0, 200), more: more.length }];
  });

/**
 * What an Agent Plugins package contributes. Skills that are not valid Agent Skills are left
 * out with a note rather than refusing the whole package, as the specification asks.
 */
const loadAgentPluginBundle = (
  bundle: BundleSnapshot,
  /** For an installed copy: the links left out when it was made. */
  recordedLinks: ReadonlyArray<AgentPluginLinkNote> = [],
): Effect.Effect<LoadedBundle, ExtensionsError> => {
  if (bundle.leftOutLinks.some((link) => link.path === AGENT_PLUGIN_MANIFEST_FILE))
    return Effect.fail(
      invalidInput("plugin.json is a link that does not lead to a file inside the plugin."),
    );
  const pkg = readAgentPluginPackage(bundle.files);
  if (isExtensionsError(pkg)) return Effect.fail(pkg);
  const { manifest } = pkg;
  const skillAddonVersion =
    manifest.version !== undefined && isStrictSemver(manifest.version) ? manifest.version : "0.0.0";
  const displayName = manifest.displayName ?? manifest.name;
  const leftOutLinks = [...recordedLinks, ...linkNotes(bundle.leftOutLinks)];
  const notes: AgentPluginNote[] = [...leftOutLinks, ...pkg.problems];
  const releases: SkillRelease[] = [];
  const skillFiles: string[] = [];
  for (const directory of pkg.skillDirectories) {
    const prefix = `${directory}/`;
    const name = NodePath.posix.basename(directory);
    const files = bundle.files.filter((file) => file.relativePath.startsWith(prefix));
    const leftOut = (reason: Extract<AgentPluginNote, { kind: "skill-left-out" }>["reason"]) =>
      notes.push({ kind: "skill-left-out", skill: name.slice(0, 200), reason });
    try {
      const release = addonSkillReleaseFromFiles(
        name,
        Object.fromEntries(
          files.map((file) => [file.relativePath.slice(prefix.length), file.bytes] as const),
        ),
        { addonId: manifest.name, addonVersion: skillAddonVersion, category: displayName },
      );
      if (releases.some((other) => other.name.toLowerCase() === release.name.toLowerCase())) {
        leftOut("duplicate");
        continue;
      }
      releases.push(release);
      skillFiles.push(...files.map((file) => file.relativePath));
    } catch {
      leftOut("invalid");
    }
  }
  const servers = pluginServerEntries(pkg);
  return Effect.succeed({
    format: "agent-plugins",
    pluginId: manifest.name,
    version: manifest.version,
    displayName,
    description: manifest.description ?? "A plugin you added.",
    publisher: manifest.author?.name?.trim() || PUBLISHER_NOT_STATED,
    digest: bundle.digest,
    skillAddonVersion,
    releases,
    servers: servers.entries,
    skillFiles,
    leftOutLinks,
    agentPlugin: {
      identity: packageIdentityOf(manifest),
      hasSkills: pkg.skillDirectories.length > 0,
      hasServers: pkg.servers.length > 0,
      hookEvents: pkg.hookEvents,
      notes: [...notes, ...servers.notes],
    },
  });
};

const isLegacyBundle = (bundle: BundleSnapshot) => {
  const manifest = bundle.files.find((file) => file.relativePath === AGENT_PLUGIN_MANIFEST_FILE);
  return (
    (manifest === undefined || agentPluginSchemaVersion(manifest.bytes) === undefined) &&
    bundle.files.some((file) => file.relativePath === SCIENT_PLUGIN_MANIFEST_FILE)
  );
};

const manifestDigestOf = (bundle: BundleSnapshot) => {
  const manifest = bundle.files.find((file) => file.relativePath === AGENT_PLUGIN_MANIFEST_FILE);
  return manifest === undefined ? undefined : `sha256:${sha256Hex(manifest.bytes)}`;
};

/** A relative path and every folder above it. */
const withParents = (relativePath: string) =>
  relativePath.split("/").map((_, index, segments) => segments.slice(0, index + 1).join("/"));

/** What an installed package is loaded from: its components, without files its skills gained. */
const installedComponents = (skillFiles: ReadonlyArray<string>) => {
  const admitted = new Set(skillFiles.flatMap(withParents));
  return (relativePath: string) => {
    if (!isAgentPluginComponentPath(relativePath)) return false;
    const [top, skill] = relativePath.split("/", 2);
    // A skill left out at install has no listed files; it is read again to say why.
    return (
      top !== "skills" ||
      skill === undefined ||
      !admitted.has(`skills/${skill}`) ||
      admitted.has(relativePath)
    );
  };
};

/** Since when a skill has waited for its name. `constructor` is a name like any other. */
const yieldedSince = (record: Pick<InstalledPluginRecord, "yieldedSkills">, name: string) =>
  record.yieldedSkills !== undefined && Object.hasOwn(record.yieldedSkills, name)
    ? record.yieldedSkills[name]
    : undefined;

const digest12 = (digest: string) => digest.slice("sha256:".length, "sha256:".length + 12);
/** An old bundle's folder: it holds data only, so nothing can be running from it. */
const isLegacyDirectory = (name: string) => /@.+-[0-9a-f]{12}(?:-[0-9a-f]{8})?$/u.test(name);

const cleanupProblem = (subject: string, message: string, error: ExtensionsError) =>
  ({
    code: "plugin-invalid",
    subject,
    message: `${message} ${error.message}`,
  }) satisfies ExtensionsDiagnostic;

const make = Effect.fn("ScientPluginRegistry.make")(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const skillRegistry = yield* ScientSkillRegistry.ScientSkillRegistry;
  const skillPolicy = yield* ScientSkillPolicy.ScientSkillPolicy;
  const optionalToolkits = yield* OptionalBuiltInToolkits;
  const connectors = yield* ConnectorRuntime;
  const eligibility = yield* PluginConnectorEligibility;
  const statePath = NodePath.join(config.stateDir, SCIENT_PLUGINS_STATE_FILE);
  const bundlesRoot = NodePath.join(config.stateDir, SCIENT_PLUGINS_DIRECTORY);
  const dataRoot = NodePath.join(config.stateDir, SCIENT_PLUGIN_DATA_DIRECTORY);
  const routing = yield* Effect.serviceOption(AgentPluginRouting);
  const platform = yield* HostProcess.Platform;
  const dataDirectoryOf = (record: Pick<InstalledPluginRecord, "pluginId" | "dataDirectory">) =>
    record.dataDirectory ?? record.pluginId;
  const pathsOf = (
    record: Pick<InstalledPluginRecord, "pluginId" | "directory" | "dataDirectory">,
  ) => ({
    root: NodePath.join(bundlesRoot, record.directory),
    data: NodePath.join(dataRoot, dataDirectoryOf(record)),
  });
  const writePermit = yield* Semaphore.make(1);
  const changes = yield* PubSub.unbounded<void>();
  /** Plugin connectors the last reconciliation saw. One that Undo brought back since is missing. */
  let settled: ReadonlySet<ConnectorId> = new Set();

  const readPersisted = Effect.tryPromise({
    try: async (): Promise<
      | { readonly status: "absent" }
      | { readonly status: "unreadable" }
      | { readonly status: "read"; readonly file: typeof PersistedPluginsState.Type }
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
        ? { status: "read", file: decoded.value }
        : { status: "unreadable" };
    },
    catch: () => undefined,
  }).pipe(Effect.orElseSucceed(() => ({ status: "unreadable" as const })));

  /**
   * Load an installed copy. A package must still be the one installed (its `plugin.json`), and only
   * the files Scient reads are read. An old bundle, which holds data only, must match in full; so
   * must a package recorded without a `manifestDigest`.
   */
  const verifyInstalled = (record: InstalledPluginRecord) =>
    snapshot(
      NodePath.join(bundlesRoot, record.directory),
      record.format === "agent-plugins",
      record.manifestDigest === undefined
        ? undefined
        : installedComponents(record.skillFiles ?? []),
    ).pipe(
      Effect.flatMap((bundle) =>
        (
          record.manifestDigest === undefined
            ? bundle.digest !== record.digest
            : manifestDigestOf(bundle) !== record.manifestDigest
        )
          ? Effect.fail(
              invalidInput(
                "The installed plugin files changed after installation. Reinstall or remove it.",
              ),
            )
          : record.format === "agent-plugins"
            ? loadAgentPluginBundle({ ...bundle, digest: record.digest }, record.leftOutLinks)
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
  /** Installations noted for skill choices before the plugin's own record had one. */
  const noted = yield* skillPolicy.pluginOwners;
  const newOwner = Effect.sync(() => NodeCrypto.randomUUID());
  const initialPlugins: InstalledPlugin[] = [];
  const preserved: unknown[] = [];
  if (persisted.status === "read") {
    const stored = yield* connectors.listStored();
    const claimed = new Set<ConnectorId>();
    /** An earlier version could note one connector for two servers. It is the one's it is at. */
    const ownConnectors = ({ pluginId, connectors: noted }: InstalledPluginRecord) =>
      noted.filter((entry) => {
        const { connectorId } = entry;
        const twins = noted.filter((other) => other.connectorId === connectorId);
        const url = stored.connectors.find((item) => item.connectorId === connectorId)?.url;
        const own =
          url === undefined
            ? undefined
            : twins.find((item) => serverKey(item.url) === serverKey(url));
        const maker = stored.fromPlugins?.find((item) => item.connectorId === connectorId);
        if (
          entry !== (own ?? twins[0]) ||
          claimed.has(connectorId) ||
          (maker !== undefined && maker.pluginId !== pluginId)
        )
          return false;
        claimed.add(connectorId);
        return true;
      });
    for (const entry of persisted.file.plugins) {
      const decoded = decodeInstalledPluginRecord(withStatedPublisher(entry));
      // A record that names another plugin's folders has a damaged id: it is read as neither's.
      if (Exit.isFailure(decoded) || !namesOwnFolders(decoded.value)) {
        preserved.push(entry);
        continue;
      }
      if (initialPlugins.some((plugin) => plugin.record.pluginId === decoded.value.pluginId)) {
        preserved.push(entry);
        continue;
      }
      const record = {
        ...decoded.value,
        owner: decoded.value.owner ?? noted[decoded.value.pluginId] ?? (yield* newOwner),
        connectors: ownConnectors(decoded.value),
      };
      initialPlugins.push(withEditedPrograms(yield* verifyInstalled(record)));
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
    uninstalled:
      persisted.status === "read"
        ? (persisted.file.uninstalled ?? []).flatMap((entry) => {
            const decoded = decodeUninstalledPlugin(entry);
            return Exit.isSuccess(decoded) ? [decoded.value] : [];
          })
        : [],
    retired: {
      connectors: new Set(persisted.status === "read" ? persisted.file.retired?.connectors : []),
      folders: new Set(persisted.status === "read" ? persisted.file.retired?.folders : []),
    },
    unreadable: persisted.status === "unreadable",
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
            active.flatMap((plugin) =>
              plugin.record.connectors
                .filter((entry) => serves(plugin, entry))
                .map((entry) => entry.connectorId),
            ),
          ),
    );
    yield* skillRegistry.replaceAddonReleases(
      active.map((plugin) => ({
        addonId: plugin.record.pluginId,
        addonVersion: plugin.bundle.skillAddonVersion,
        releases: plugin.bundle.releases,
        activeByDefault: plugin.bundle.format === "agent-plugins",
        ...(plugin.record.yieldedSkills === undefined
          ? {}
          : { yields: plugin.record.yieldedSkills }),
      })),
    );
    if (routing._tag === "Some") {
      yield* routing.value.publish(
        active.flatMap(({ record, bundle }): ReadonlyArray<ActiveAgentPlugin> => {
          const agentPlugin = bundle.agentPlugin;
          if (agentPlugin === undefined) return [];
          const byKey = new Map(
            record.connectors.map((entry) => [serverKey(entry.url), entry.connectorId]),
          );
          const connectorByServer = new Map<string, ConnectorId>();
          for (const entry of record.connectors) {
            if (!serves({ bundle }, entry)) continue;
            for (const name of entry.serverNames ?? [])
              connectorByServer.set(name, entry.connectorId);
          }
          // A reused name belongs to the current server, even if it has no connector.
          for (const server of bundle.servers) {
            const id = byKey.get(server.key);
            if (id === undefined) connectorByServer.delete(server.displayName);
            else connectorByServer.set(server.displayName, id);
          }
          return [
            {
              pluginId: record.pluginId,
              identity: agentPlugin.identity,
              connectorByServer,
              ...pathsOf(record),
              digest: record.digest,
              hookEvents: agentPlugin.hookEvents,
            },
          ];
        }),
      );
    }
  });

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
   * Encode the full state, preserved entries included. Every record must be one the next start
   * can read, and the whole must fit the startup reader's budget.
   */
  const encodeWithinBudget = Effect.fn("ScientPluginRegistry.encodeWithinBudget")(function* ({
    plugins,
    uninstalled,
    retired,
  }: Pick<RegistryState, "plugins" | "uninstalled" | "retired">) {
    const current = yield* Ref.get(state);
    const records = yield* Effect.forEach(plugins, ({ record }) =>
      encodeInstalledPluginRecord(record).pipe(
        Effect.tapError((issue) =>
          Effect.logWarning("A Scient plugin record does not match its schema.", {
            pluginId: record.pluginId,
            issue: issue.message,
          }),
        ),
        Effect.mapError(() =>
          invalidInput(
            `Scient cannot save the details of plugin '${record.pluginId}', so nothing was changed.`,
          ),
        ),
      ),
    );
    // The oldest removed plugins' choices give way first: they must never keep one installed.
    for (let kept = uninstalled; ; kept = kept.slice(1)) {
      const contents = yield* encodePersistedPluginsState({
        formatVersion: 1,
        plugins: [...records, ...current.preserved],
        ...(kept.length === 0 ? {} : { uninstalled: kept }),
        ...(retired.connectors.size + retired.folders.size === 0
          ? {}
          : { retired: { connectors: [...retired.connectors], folders: [...retired.folders] } }),
      }).pipe(
        Effect.mapError(
          () =>
            new ExtensionsError({
              reason: "state-unavailable",
              message: "Scient plugin state could not be encoded.",
            }),
        ),
      );
      if (Buffer.byteLength(contents, "utf8") <= MAX_STATE_BYTES) return contents;
      if (kept.length > 0) continue;
      return yield* new ExtensionsError({
        reason: "limit-reached",
        message: `Scient's list of installed plugins is full (${MAX_STATE_BYTES / 1024} KiB), so nothing was changed. Remove a plugin and try again.`,
      });
    }
  });

  /** The file has the skill choices memory has, so none of a stranger's waits there. */
  let choicesSaved = false;
  /** Whose the saved skill choices are, after this state: every way in and out of it goes here. */
  const settleSkillChoices = Effect.gen(function* () {
    const { plugins, preserved, uninstalled, unreadable } = yield* Ref.get(state);
    yield* skillPolicy
      .settlePluginChoices({
        owners: new Map([
          ...uninstalled.map(({ pluginId, owner }) => [pluginId, { owner, adopts: true }] as const),
          ...plugins.map(
            ({ record }) =>
              [
                record.pluginId,
                { owner: record.owner!, adopts: record.disownsUnmarkedChoices !== true },
              ] as const,
          ),
        ]),
        complete: !unreadable && preserved.length === 0,
      })
      .pipe(
        Effect.onExit((exit) =>
          Effect.map(skillPolicy.snapshotIsComplete, (complete) => {
            // A file that could not be read may hold anyone's.
            choicesSaved = complete && Exit.isSuccess(exit);
          }),
        ),
        Effect.mapError(
          ({ message }) => new ExtensionsError({ reason: "state-unavailable", message }),
        ),
      );
  });

  /**
   * Remove folders no record names, and data of removed packages. Only `startup` removes a
   * package's version folder: until then a server or a session's hooks may still run from it.
   * Answers how many are left.
   */
  const removeLeftovers = async (
    plugins: ReadonlyArray<InstalledPlugin>,
    startup: boolean,
    /** Plugins with a connector that still starts from an earlier version's folder. */
    behind: ReadonlySet<string>,
    /**
     * Plugins with an unreadable record, whose folders and data may still be theirs. `undefined`
     * when any plugin may be one: then only what `retired` names goes.
     */
    unknown: ReadonlySet<string> | undefined,
    retired: Set<string>,
  ): Promise<number> => {
    let left = 0;
    const listed = (root: string) =>
      NodeFSP.readdir(root).catch((error: unknown): string[] => {
        if (!isNodeError(error, "ENOENT")) left += 1;
        return [];
      });
    const discard = (path: string) =>
      NodeFSP.rm(path, { recursive: true, force: true }).then(
        () => true,
        () => {
          left += 1;
          return false;
        },
      );
    const inUse = new Set(plugins.flatMap(({ record }) => Object.values(pathsOf(record))));
    for (const folder of retired) {
      const path = NodePath.join(config.stateDir, ...folder.split("/"));
      if (inUse.has(path) || (await discard(path))) retired.delete(folder);
    }
    if (unknown === undefined) return left;
    const kept = new Set([...behind, ...unknown]);
    const referenced = new Set(plugins.map((plugin) => plugin.record.directory));
    for (const name of await listed(bundlesRoot)) {
      if (referenced.has(name) || kept.has(name.split("@", 1)[0]!)) continue;
      if (startup || name.startsWith(STAGING_PREFIX) || isLegacyDirectory(name))
        await discard(NodePath.join(bundlesRoot, name));
    }
    // A package's data outlives updates, not removal.
    const packages = new Set(
      plugins
        .filter((plugin) => plugin.record.format === "agent-plugins")
        .map((plugin) => dataDirectoryOf(plugin.record)),
    );
    for (const name of await listed(dataRoot)) {
      if (!packages.has(name) && !unknown.has(name.split("@", 1)[0]!))
        await discard(NodePath.join(dataRoot, name));
    }
    return left;
  };

  /**
   * Ids of every connector the runtime holds, or `undefined` when its
   * inventory is incomplete (unreadable store or records): absence from such an
   * inventory proves nothing, so nothing may be treated as gone.
   */
  const authoritativeIds = (inventory: ConnectorInventory) =>
    inventory.diagnostics.some(
      (diagnostic) =>
        diagnostic.code === "state-unreadable" || diagnostic.code === "connector-record-unreadable",
    )
      ? undefined
      : new Set(inventory.connectors.map((connector) => connector.connectorId));

  /**
   * Keep what the person chose for a removed connector: its own record goes when Undo's time is
   * up, or with a server the package dropped.
   */
  const noteChoices = Effect.fn("ScientPluginRegistry.noteChoices")(function* (
    made: ReadonlyArray<PluginOwnedConnector>,
  ) {
    const current = yield* Ref.get(state);
    let changed = false;
    const noted =
      (onlyRemoved: boolean) =>
      (entry: OwnedConnector): OwnedConnector => {
        const found = made.find((item) => item.connectorId === entry.connectorId);
        if (
          found === undefined ||
          (onlyRemoved && !found.removed) ||
          JSON.stringify(found.choice) === JSON.stringify(entry.choice)
        )
          return entry;
        changed = true;
        return { ...entry, choice: found.choice };
      };
    const next = {
      ...current,
      plugins: current.plugins.map((plugin) => ({
        ...plugin,
        record: {
          ...plugin.record,
          connectors: plugin.record.connectors.map(noted(true)),
          ...(plugin.record.unconnected === undefined
            ? {}
            : { unconnected: plugin.record.unconnected.map(noted(false)) }),
        },
      })),
      uninstalled: current.uninstalled.map((plugin) => ({
        ...plugin,
        servers: plugin.servers.map(noted(false)),
      })),
    };
    if (!changed) return;
    yield* writeState(yield* encodeWithinBudget(next));
    yield* Ref.set(state, next);
  });

  /**
   * Converge connectors and storage on the committed plugin records. Fails
   * closed: when ownership cannot be established (unreadable state, or an
   * unreadable record of that plugin), plugin connectors are disabled rather than removed.
   */
  const reconcileWith = Effect.fn("ScientPluginRegistry.reconcile")(function* (startup: boolean) {
    const current = yield* Ref.get(state);
    const problems: ExtensionsDiagnostic[] = [];
    /** Runs a step; a failure is reported and answers false. */
    const attempt = <A>(
      step: Effect.Effect<A, ExtensionsError>,
      subject: string,
      message: string,
    ): Effect.Effect<boolean> =>
      step.pipe(
        Effect.as(true),
        Effect.catch((error) =>
          Effect.sync(() => {
            problems.push(cleanupProblem(subject, message, error));
            return false;
          }),
        ),
      );
    yield* attempt(
      settleSkillChoices,
      SCIENT_PLUGINS_STATE_FILE,
      "Skill choices of a plugin that was removed or replaced are still in Scient's file. They are not used, and Scient retries.",
    );
    const inventory = yield* connectors.listStored();
    // One unreadable record leaves the other plugins' leftovers known for what they are.
    const unknown = current.unreadable
      ? undefined
      : pluginsOfPreserved(current.preserved, inventory.connectors);
    const made = inventory.fromPlugins ?? [];
    yield* attempt(
      noteChoices(made),
      SCIENT_PLUGINS_STATE_FILE,
      "What you chose for a removed connector could not be saved.",
    );
    const retired = {
      connectors: new Set(current.retired.connectors),
      folders: new Set(current.retired.folders),
    };
    settled = new Set(made.flatMap((item) => (item.removed ? [] : [item.connectorId])));
    /** Connectors whose own record now says what `held` did. */
    const told = new Set<ConnectorId>();
    const behind = new Set<string>();
    for (const { connectorId, pluginId, displayName, removed } of made) {
      const plugin = current.plugins.find((item) => item.record.pluginId === pluginId);
      const entry = plugin?.record.connectors.find((item) => item.connectorId === connectorId);
      if (
        entry === undefined &&
        (retired.connectors.has(connectorId) || retiresConnectorsOf(unknown, pluginId))
      ) {
        // Not the person's removal: nothing is kept for an Undo the plugin could not honour.
        const gone = yield* attempt(
          removed
            ? connectors.forgetRemoved(connectorId)
            : connectors.remove({ connectorId, removedBy: "plugin" }),
          pluginId,
          `Connector '${displayName}' no longer belongs to an installed plugin and could not be removed.`,
        );
        if (gone) retired.connectors.delete(connectorId);
        // Nobody is granted it, and until it is gone it does not look as if they were.
        else if (!removed)
          yield* connectors
            .settleFromPlugin({ connectorId, suspended: true, offWithPlugin: false })
            .pipe(Effect.ignore);
        continue;
      }
      const eligible =
        entry !== undefined && plugin?.record.enabled === true && serves(plugin, entry);
      const settledNow = yield* attempt(
        connectors.settleFromPlugin({
          connectorId,
          suspended: !eligible,
          offWithPlugin: entry?.held === true || (!removed && plugin?.record.enabled === false),
          ...(entry === undefined || stdioName(entry.url) !== undefined ? {} : { url: entry.url }),
        }),
        pluginId,
        eligible
          ? `Connector '${displayName}' could not be re-enabled; enable it in Settings.`
          : `Connector '${displayName}' of a disabled or unverified plugin could not be disabled.`,
      );
      if (settledNow) told.add(connectorId);
      if (removed || entry === undefined || plugin?.bundle === undefined) continue;
      // An update keeps a connector whose server it still has; it moves to the installed version.
      const server = plugin.bundle.servers.find((item) => item.key === serverKey(entry.url));
      if (server === undefined) continue;
      const moved = yield* attempt(
        connectors.followPlugin({
          connectorId,
          ...(server.program === undefined
            ? { headers: server.headers ?? {}, url: server.url ?? server.key }
            : { program: server.program({ ...pathsOf(plugin.record), platform }) }),
        }),
        pluginId,
        `Connector '${displayName}' still uses the previous version.`,
      );
      if (!moved) behind.add(pluginId);
    }
    if (current.plugins.some(({ record }) => record.connectors.some((item) => item.held)))
      yield* Ref.update(state, (previous) => ({
        ...previous,
        plugins: previous.plugins.map((plugin) => ({
          ...plugin,
          record: {
            ...plugin.record,
            connectors: plugin.record.connectors.map(({ held, ...entry }) =>
              held === undefined || told.has(entry.connectorId) ? entry : { ...entry, held },
            ),
          },
        })),
      }));
    const left = yield* Effect.promise(() =>
      removeLeftovers(current.plugins, startup, behind, unknown, retired.folders),
    );
    if (left > 0) {
      problems.push({
        code: "plugin-invalid",
        subject: SCIENT_PLUGINS_DIRECTORY,
        message: "Leftover plugin files could not be removed; Scient retries on the next change.",
      });
    }
    if (authoritativeIds(inventory) !== undefined)
      for (const connectorId of retired.connectors)
        if (!made.some((item) => item.connectorId === connectorId))
          retired.connectors.delete(connectorId);
    // What is done leaves the file with the next change: doing it again would do nothing.
    yield* Ref.update(state, (previous) => ({ ...previous, retired, cleanupProblems: problems }));
  });
  const reconcile = reconcileWith(false);

  // Choices are settled before any skill is offered. A failed write is reported and retried below.
  yield* Effect.uninterruptible(
    settleSkillChoices.pipe(
      Effect.ignore,
      Effect.andThen(publishState),
      Effect.andThen(reconcileWith(true)),
    ),
  );

  /**
   * Persist, then publish in memory; run uninterruptibly. It writes nothing if the state would
   * exceed its budget, or if a connector is not one installation's alone, which had it before or
   * `created` it in this change.
   */
  const commit = Effect.fn("ScientPluginRegistry.commit")(function* (
    change: Pick<RegistryState, "plugins"> &
      Partial<Pick<RegistryState, "uninstalled" | "retired">>,
    created: ReadonlySet<ConnectorId> = new Set(),
  ) {
    const current = yield* Ref.get(state);
    const seen = new Set<ConnectorId>();
    for (const { record } of change.plugins) {
      const before = current.plugins.find(
        (plugin) =>
          plugin.record.pluginId === record.pluginId && plugin.record.owner === record.owner,
      );
      for (const { connectorId } of record.connectors) {
        const own =
          created.has(connectorId) ||
          [...(before?.record.connectors ?? []), ...(before?.record.unconnected ?? [])].some(
            (entry) => entry.connectorId === connectorId,
          );
        if (!own || seen.has(connectorId))
          return yield* new ExtensionsError({
            reason: "state-unavailable",
            message: `A connector of plugin '${record.pluginId}' already belongs elsewhere, so nothing was changed.`,
          });
        seen.add(connectorId);
      }
    }
    const next = { ...current, ...change };
    const contents = yield* encodeWithinBudget(next);
    yield* writeState(contents);
    yield* Ref.update(state, (previous) => ({ ...previous, ...change }));
    yield* settleSkillChoices.pipe(Effect.ignore);
    yield* publishState;
  });

  const removeDirectory = (path: string) =>
    Effect.tryPromise({
      try: () => NodeFSP.rm(path, { recursive: true, force: true }),
      catch: () =>
        new ExtensionsError({
          reason: "state-unavailable",
          message: "A plugin directory could not be removed.",
        }),
    }).pipe(Effect.ignore);

  /**
   * What a removed or replaced plugin gives up, committed with its removal. It is known to be
   * its own, so `reconcile` cleans it up even while an unreadable record pauses the rest, reports
   * what is left and tries again, also after a restart. That never fails the change itself.
   */
  const retiredWith = (current: RegistryState, { record }: InstalledPlugin): RetiredParts => {
    const { root, data } = pathsOf(record);
    const folder = (path: string) =>
      NodePath.relative(config.stateDir, path).split(NodePath.sep).join("/");
    return {
      connectors: new Set([
        ...current.retired.connectors,
        ...record.connectors.map(({ connectorId }) => connectorId),
      ]),
      folders: new Set([
        ...current.retired.folders,
        ...(isLegacyDirectory(record.directory) ? [folder(root)] : []),
        ...(record.format === "agent-plugins" ? [folder(data)] : []),
      ]),
    };
  };

  /** Copy the snapshot into its version's folder. `restore` removes what this wrote. */
  const writeInstalledCopy = (
    base: string,
    bundle: BundleSnapshot,
    legacy: boolean,
    skillFiles: ReadonlyArray<string>,
  ) =>
    Effect.tryPromise({
      try: async (): Promise<{
        readonly directory: string;
        readonly restore: Effect.Effect<void>;
      }> => {
        const packaged = new Set([
          ...bundle.directories,
          ...bundle.files.map((file) => file.relativePath),
        ]);
        const loads = installedComponents(skillFiles);
        // A package may have written files of its own there; an old bundle never does. One Scient
        // would load, such as a `hooks.json` this version does not have, makes it another package.
        const existing = await snapshotBundle(
          NodePath.join(bundlesRoot, base),
          legacy
            ? {}
            : {
                limits: AGENT_PLUGIN_BUNDLE_LIMITS,
                include: (path) => packaged.has(path) || loads(path),
              },
        ).catch(() => undefined);
        if (
          existing?.digest === bundle.digest &&
          (legacy ||
            (bundle.directories.length === existing.directories.length &&
              bundle.directories.every((path, index) => path === existing.directories[index]))) &&
          existing.files.every((file, index) => file.executable === bundle.files[index]?.executable)
        )
          return { directory: base, restore: Effect.void };
        const taken = await NodeFSP.lstat(NodePath.join(bundlesRoot, base)).then(
          () => true,
          (error: unknown) => {
            if (isNodeError(error, "ENOENT")) return false;
            throw error;
          },
        );
        const directory = taken ? `${base}-${NodeCrypto.randomBytes(4).toString("hex")}` : base;
        const target = NodePath.join(bundlesRoot, directory);
        await NodeFSP.mkdir(bundlesRoot, { recursive: true, mode: 0o700 });
        const staging = NodePath.join(bundlesRoot, `${STAGING_PREFIX}${NodeCrypto.randomUUID()}`);
        try {
          if (!legacy) {
            for (const folder of bundle.directories) {
              await NodeFSP.mkdir(underRoot(staging, folder), { recursive: true, mode: 0o700 });
            }
          }
          for (const file of bundle.files) {
            const destination = NodePath.join(staging, ...file.relativePath.split("/"));
            await NodeFSP.mkdir(NodePath.dirname(destination), { recursive: true, mode: 0o700 });
            // A package's servers and hooks are programs: they keep their execute bit.
            await NodeFSP.writeFile(destination, file.bytes, {
              flag: "wx",
              mode: file.executable === true ? 0o700 : 0o600,
            });
          }
          await NodeFSP.rename(staging, target);
        } finally {
          await NodeFSP.rm(staging, { recursive: true, force: true });
        }
        return {
          directory,
          restore: Effect.tryPromise({
            try: () => NodeFSP.rm(target, { recursive: true, force: true }),
            catch: () => undefined,
          }).pipe(Effect.ignore),
        };
      },
      catch: () =>
        new ExtensionsError({
          reason: "state-unavailable",
          message: "The plugin could not be copied into Scient's plugin storage.",
        }),
    });

  /** An unknown record can pause general cleanup. A new install never takes over a leftover. */
  const dataFolderTaken = (pluginId: string) =>
    Effect.promise(() =>
      NodeFSP.lstat(NodePath.join(dataRoot, pluginId)).then(
        () => true,
        (error: unknown) => !isNodeError(error, "ENOENT"),
      ),
    );

  /** Only an update may reopen an existing folder, even if one appeared since the check. */
  const ensureDataDirectory = (directory: string, updating: boolean) =>
    Effect.tryPromise({
      try: async () => {
        await NodeFSP.mkdir(dataRoot, { recursive: true, mode: 0o700 });
        await NodeFSP.mkdir(NodePath.join(dataRoot, directory), {
          recursive: updating,
          mode: 0o700,
        });
      },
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

  // Undo brings a connector back as it was, with the folder, headers and address of the version it
  // was removed from. A removal is noted, with what the person had chosen.
  const settleChanged = writePermit.withPermits(1)(
    Effect.uninterruptible(
      Effect.gen(function* () {
        const entries = new Map(
          (yield* Ref.get(state)).plugins.flatMap(({ record }) =>
            record.connectors.map((entry) => [entry.connectorId, entry] as const),
          ),
        );
        const { fromPlugins = [] } = yield* connectors.listStored();
        const unsettled = fromPlugins.some(({ connectorId, removed, choice }) => {
          const entry = entries.get(connectorId);
          if (entry === undefined) return false;
          return removed
            ? JSON.stringify(entry.choice) !== JSON.stringify(choice)
            : !settled.has(connectorId);
        });
        if (!unsettled) return;
        yield* reconcile;
        yield* PubSub.publish(changes, undefined);
      }),
    ),
  );
  yield* connectors.changes.pipe(
    Stream.runForEach(() => settleChanged),
    Effect.forkScoped,
  );

  const install: ScientPluginRegistryShape["install"] = Effect.fn("ScientPluginRegistry.install")(
    function* (input) {
      if (!NodePath.isAbsolute(input.path)) {
        return yield* invalidInput("The plugin path must be an absolute path on the server host.");
      }
      yield* requireWritable;
      // Reading and validating are side-effect free and stay interruptible.
      const asPackage = yield* snapshot(input.path, true);
      const legacy = isLegacyBundle(asPackage);
      const bundle = legacy ? yield* snapshot(input.path, false) : asPackage;
      const read = Effect.gen(function* () {
        if (legacy) return yield* loadLegacyBundle(bundle);
        return yield* loadAgentPluginBundle(bundle);
      });
      const loaded: LoadedBundle = yield* read;
      const source =
        input.source ??
        (yield* Effect.promise(() =>
          NodeFSP.realpath(input.path).then(
            (path) => `folder:${path}`,
            () => undefined,
          ),
        ));
      const { pluginId } = loaded;
      if (isReservedScientPluginId(pluginId)) {
        return yield* invalidInput(`Plugin name '${pluginId}' is reserved for Scient.`);
      }
      const version = legacy ? `${loaded.version}-` : "";
      const baseDirectory = `${pluginId}@${version}${digest12(loaded.digest)}`;
      const manifestDigest = legacy ? undefined : manifestDigestOf(bundle);
      yield* mutate(
        Effect.gen(function* () {
          const current = yield* requireWritable;
          const installed = current.plugins.find((plugin) => plugin.record.pluginId === pluginId);
          // Names are not unique: an update may not replace, or take over the data and sign-ins of,
          // another plugin that happens to share the name.
          const offered: PackageEvidence = {
            identity: loaded.agentPlugin?.identity ?? {
              name: pluginId,
              specVersion: "unknown",
              author: loaded.publisher,
            },
            digest: loaded.digest,
            source,
          };
          // An earlier-format bundle never updates a package: that format only leads out of itself.
          const different =
            installed !== undefined &&
            ((legacy && installed.record.format === "agent-plugins") ||
              !isSamePackage(evidenceOf(installed), offered));
          // A folder can change while the dialog is open. Another client can also update or
          // remove the installed copy. Check the pair under the write permit before any writes.
          const sameNamePlugin = different
            ? {
                pluginId: installed.record.pluginId,
                displayName: installed.record.displayName,
                revision: sha256Hex(
                  [
                    pluginId,
                    installed.record.installedAt,
                    installed.record.digest,
                    dataDirectoryOf(installed.record),
                    loaded.digest,
                  ].join("\n"),
                ),
              }
            : undefined;
          if (input.replace !== undefined && input.replace !== sameNamePlugin?.revision) {
            return yield* invalidInput(
              "The installed plugin or the package changed. Nothing was replaced. Try again.",
            );
          }
          if (sameNamePlugin && input.replace === undefined) {
            return yield* new ExtensionsError({
              reason: "invalid-input",
              message: `Scient already has a different plugin named '${pluginId}'.`,
              sameNamePlugin,
            });
          }
          // One it replaces passes on nothing: not its data, sign-ins, settings or skill names.
          const previous = different ? undefined : installed;
          // The same plugin, added again after it was removed, has the choices made for it.
          const former =
            installed === undefined
              ? current.uninstalled.find(
                  (plugin) =>
                    plugin.pluginId === pluginId &&
                    isSamePackage(
                      {
                        ...plugin,
                        identity: plugin.identity ?? { name: pluginId, specVersion: "unknown" },
                      },
                      offered,
                    ),
                )
              : undefined;
          const owner = previous?.record.owner ?? former?.owner ?? (yield* newOwner);
          const disownsUnmarkedChoices =
            previous === undefined
              ? former === undefined && !choicesSaved
              : previous.record.disownsUnmarkedChoices === true;
          const updating = previous?.record.format === "agent-plugins";
          const dataDirectory =
            !legacy && !updating && (different || (yield* dataFolderTaken(pluginId)))
              ? `${pluginId}@${NodeCrypto.randomBytes(4).toString("hex")}`
              : previous?.record.dataDirectory;
          const installedAt = DateTime.formatIso(yield* DateTime.now);
          // A plugin cannot shadow a Scient skill, one the person added, or another plugin's skill,
          // whether that plugin is currently enabled or not. A package's skill waits for the name.
          const others = current.plugins.filter((plugin) => plugin.record.pluginId !== pluginId);
          const registered = [
            ...(yield* skillRegistry.current).catalog.releases.filter(
              (release) => !release.origin.startsWith("addon:"),
            ),
            ...others.flatMap(({ record, bundle }) => {
              // Only admitted skills had their files recorded. A repair must reclaim their
              // priority even when the manifest could not be loaded at startup.
              const claims =
                bundle?.releases ??
                (record.skillFiles ?? []).flatMap((path) => {
                  const [directory, name, file, ...rest] = path.split("/");
                  return directory === "skills" &&
                    name &&
                    file === SKILL_DOCUMENT_FILE &&
                    rest.length === 0
                    ? [
                        {
                          id: undefined,
                          name: normalizeSkillName(name),
                          origin: `addon:${record.pluginId}`,
                        },
                      ]
                    : [];
                });
              return claims.map(({ id, name, origin }) => ({
                id,
                name,
                origin,
                waiting: yieldedSince(record, name.toLowerCase()) !== undefined,
              }));
            }),
          ];
          const yieldedSkills: Record<string, string> = {};
          for (const release of loaded.releases) {
            const name = release.name.toLowerCase();
            const since = previous && yieldedSince(previous.record, name);
            // An update does not take away a name this plugin already had.
            const had =
              previous?.record.skillFiles?.some(
                (path) =>
                  normalizeSkillName(path) === `skills/${release.name}/${SKILL_DOCUMENT_FILE}`,
              ) === true ||
              previous?.bundle?.releases.some((other) => other.name.toLowerCase() === name) ===
                true;
            const clash = registered.find(
              (other) =>
                other.id === release.id ||
                (other.name.toLowerCase() === name &&
                  !(legacy && had && "waiting" in other && other.waiting)),
            );
            if (clash === undefined) continue;
            if (legacy)
              return yield* invalidInput(
                `Skill '${release.name}' conflicts with the already registered skill '${clash.name}' (${clash.origin}).`,
              );
            if (since !== undefined || !had) yieldedSkills[name] = since ?? installedAt;
          }

          const enabled = previous?.record.enabled ?? true;
          const candidateState = (
            directory: string,
            otherPlugins: ReadonlyArray<InstalledPlugin>,
            pluginConnectors: ReadonlyArray<OwnedConnector>,
            unconnected: ReadonlyArray<OwnedConnector>,
          ) =>
            [
              ...otherPlugins,
              {
                record: {
                  pluginId,
                  ...(loaded.version === undefined ? {} : { version: loaded.version }),
                  digest: loaded.digest,
                  ...(source === undefined ? {} : { source }),
                  owner,
                  ...(disownsUnmarkedChoices ? { disownsUnmarkedChoices: true as const } : {}),
                  ...(manifestDigest === undefined
                    ? {}
                    : {
                        format: "agent-plugins" as const,
                        identity: loaded.agentPlugin?.identity,
                        manifestDigest,
                        skillFiles: loaded.skillFiles ?? [],
                        leftOutLinks: loaded.leftOutLinks ?? [],
                        yieldedSkills,
                      }),
                  directory,
                  ...(dataDirectory === undefined ? {} : { dataDirectory }),
                  displayName: loaded.displayName,
                  description: loaded.description,
                  publisher: loaded.publisher,
                  enabled,
                  installedAt,
                  connectors: pluginConnectors,
                  ...(unconnected.length === 0 ? {} : { unconnected }),
                },
                bundle: loaded,
                problem: undefined,
              } satisfies InstalledPlugin,
            ].sort((left, right) => compareStrings(left.record.pluginId, right.record.pluginId));

          const listed = previous?.record.connectors ?? [];
          const wanted = loaded.servers;
          // Reconcile against a complete connector inventory before committing removals. A degraded
          // listing can make a retained connector appear dropped and erase its ownership/sign-in.
          // One listing answers both: is it complete, and which owned connectors are live.
          const inventory = yield* connectors.listStored();
          if (
            authoritativeIds(inventory) === undefined &&
            (listed.length > 0 || wanted.length > 0)
          ) {
            return yield* new ExtensionsError({
              reason: "state-unavailable",
              message:
                "Connector storage could not be read completely, so this plugin's connectors cannot be changed now.",
            });
          }
          const live = new Map(
            ownedIn(inventory, listed).map(({ connectorId, url }) => [connectorId, url] as const),
          );
          const { matched, left, unconnected } = matchServers({
            servers: wanted,
            owned: listed,
            unconnected: previous?.record.unconnected ?? former?.servers ?? [],
            live,
            namesOf: (entry) => {
              const name =
                stdioName(entry.url) ??
                previous?.bundle?.servers.find(({ key }) => key === serverKey(entry.url))
                  ?.displayName;
              return [...(name === undefined ? [] : [name]), ...(entry.serverNames ?? [])];
            },
          });
          const names = new Set(wanted.map((server) => server.displayName));
          /** The entry of the connector that now serves `server`. */
          const serving = (entry: OwnedConnector, server: PluginServerEntry): OwnedConnector => {
            const { serverNames, ...rest } = entry;
            if (legacy || server.url === undefined) return { ...rest, url: server.key };
            // Older records have no name history. Recover the previous manifest name while
            // replacing it, never guessing from the user's label or a generated connector slug.
            const old = previous?.bundle?.servers.find(({ key }) => key === serverKey(entry.url));
            const history = new Set(serverNames);
            if (old && previous?.bundle?.agentPlugin) history.add(old.displayName);
            return {
              ...rest,
              url: server.key,
              serverNames: [server.displayName, ...[...history].filter((name) => !names.has(name))],
            };
          };
          // The user removed these. An update or a repair leaves it so; installing the version
          // they already have asks for them again.
          const askedAgain =
            previous?.bundle !== undefined && previous.record.digest === loaded.digest;
          // Connectors no installation has after this change give up their names at once: a replaced
          // plugin's, and one whose removal failed. Those an update drops keep theirs until cleanup
          // removes them, so that a name never says two connectors.
          const known = pluginsOfPreserved(current.preserved, inventory.connectors);
          const superseded = new Set(
            (inventory.fromPlugins ?? []).flatMap(({ connectorId, pluginId: of }) => {
              const holder = current.plugins.find(({ record }) =>
                record.connectors.some((entry) => entry.connectorId === connectorId),
              );
              return holder === undefined
                ? current.retired.connectors.has(connectorId) || retiresConnectorsOf(known, of)
                  ? [connectorId]
                  : []
                : different && holder === installed
                  ? [connectorId]
                  : [];
            }),
          );
          /** What the person chose for a connector that goes, as it is at this moment. */
          const leaving = Effect.map(connectors.listStored(), ({ fromPlugins = [] }) =>
            left.flatMap((entry): ReadonlyArray<OwnedConnector> => {
              const choice =
                fromPlugins.find((item) => item.connectorId === entry.connectorId)?.choice ??
                entry.choice;
              if (!live.has(entry.connectorId))
                return [{ ...entry, ...(choice && { choice }), removed: true }];
              return choice === undefined || isDefaultChoice(choice) ? [] : [{ ...entry, choice }];
            }),
          );

          // Size the full candidate before creating/retiring anything. Count longest-ID
          // placeholders because they are not live yet.
          const candidate = (
            directory: string,
            entries: ReadonlyArray<OwnedConnector>,
            without: ReadonlyArray<OwnedConnector>,
          ) => ({
            plugins: candidateState(directory, others, entries, without),
            uninstalled: current.uninstalled.filter((plugin) => plugin.pluginId !== pluginId),
            retired: different ? retiredWith(current, installed) : current.retired,
          });
          yield* encodeWithinBudget(
            candidate(
              `${baseDirectory}-00000000`,
              wanted.map((server) => {
                const entry = matched.get(server);
                return serving(
                  entry && listed.includes(entry)
                    ? entry
                    : { ...entry, connectorId: LONGEST_CONNECTOR_ID, url: server.key },
                  server,
                );
              }),
              [...unconnected, ...(yield* leaving)],
            ),
          );

          const data = dataDirectoryOf({ pluginId, dataDirectory });
          if (!legacy) yield* ensureDataDirectory(data, updating);
          const discardNewData =
            legacy || updating ? Effect.void : removeDirectory(NodePath.join(dataRoot, data));
          const copy = yield* writeInstalledCopy(
            baseDirectory,
            bundle,
            legacy,
            loaded.skillFiles ?? [],
          ).pipe(Effect.onError(() => discardNewData));
          const place = {
            ...pathsOf({ pluginId, directory: copy.directory, dataDirectory }),
            platform,
          };
          const entries: OwnedConnector[] = [];
          const without = [...unconnected];
          /** What this install changed among connectors, to undo if it does not commit. */
          const created: ConnectorId[] = [];
          const broughtBack: ConnectorId[] = [];
          // Anything left behind by a failed rollback is an orphan, which the
          // next reconciliation removes.
          const rollback = Effect.suspend(() =>
            Effect.forEach(
              [
                ...created.map((connectorId) => ({ connectorId, removedBy: "plugin" as const })),
                ...broughtBack.map((connectorId) => ({ connectorId })),
              ],
              (input) => connectors.remove(input).pipe(Effect.ignore),
              { discard: true },
            ),
          ).pipe(Effect.andThen(copy.restore), Effect.andThen(discardNewData));

          const notes: ExtensionsDiagnostic[] = [];
          const note = (message: string) => (error: ExtensionsError) =>
            Effect.sync(() => {
              notes.push(cleanupProblem(pluginId, message, error));
              return undefined;
            });
          yield* Effect.gen(function* () {
            for (const server of wanted) {
              const entry = matched.get(server);
              const owned = entry !== undefined && listed.includes(entry);
              if (owned && live.has(entry.connectorId)) {
                entries.push(serving(entry, server));
                continue;
              }
              if (entry !== undefined && (owned || entry.removed === true)) {
                const { removed: _removed, ...kept } = entry;
                // With its sign-in and settings, while it still can be. A refusal is for now, so
                // it stays the removed connector it is; only one that is gone is made anew.
                const back = !askedAgain
                  ? undefined
                  : yield* connectors
                      .restoreFromPlugin(entry.connectorId)
                      .pipe(
                        Effect.catch(
                          note(`Server '${server.displayName}' could not be connected again.`),
                        ),
                      );
                if (back === "restored") broughtBack.push(entry.connectorId);
                if (back !== "gone") {
                  entries.push(serving(kept, server));
                  continue;
                }
              }
              const common = {
                pluginId,
                displayName: server.displayName,
                description: server.description,
                ...(superseded.size === 0 ? {} : { replacing: superseded }),
                ...(entry?.choice === undefined
                  ? {}
                  : { choice: { ...entry.choice, from: entry.connectorId } }),
                ...(enabled ? {} : { suspended: true }),
              };
              const connected = yield* connectors
                .addFromPlugin(
                  server.program === undefined
                    ? { ...common, url: server.url ?? server.key, headers: server.headers ?? {} }
                    : { ...common, program: server.program(place) },
                )
                .pipe(
                  // One server Scient cannot carry leaves the rest of the plugin working.
                  Effect.catch(
                    note(`Server '${server.displayName}' was not added as a connector.`),
                  ),
                );
              if (connected !== undefined) {
                created.push(connected.connectorId);
                entries.push(
                  serving(
                    {
                      connectorId: connected.connectorId,
                      url: server.key,
                      ...(entry?.serverNames === undefined
                        ? {}
                        : { serverNames: entry.serverNames }),
                    },
                    server,
                  ),
                );
              } else if (owned) entries.push(serving(entry, server));
              else if (entry !== undefined) without.push(entry);
            }
            yield* commit(
              candidate(copy.directory, entries, [...without, ...(yield* leaving)]),
              new Set(created),
            );
          }).pipe(Effect.onError(() => rollback));
          // Only now are dropped connectors retired, retained ones moved to this version, and ones
          // suspended for an unverified copy used again. A failed state write changes none.
          yield* reconcile;
          yield* Ref.update(state, (previous) => ({
            ...previous,
            cleanupProblems: [...previous.cleanupProblems, ...notes],
          }));
        }),
      );
    },
  );

  const remove: ScientPluginRegistryShape["remove"] = (input) =>
    mutate(
      Effect.gen(function* () {
        const current = yield* requireWritable;
        const plugin = yield* findPlugin(current, input.pluginId);
        const { record } = plugin;
        const { fromPlugins = [] } = yield* connectors.listStored();
        // Its connectors and sign-ins go; what the person chose for them waits for the same plugin.
        const servers = [...record.connectors, ...(record.unconnected ?? [])].flatMap(
          ({ removed: _removed, held: _held, ...entry }): ReadonlyArray<OwnedConnector> => {
            const choice =
              fromPlugins.find((item) => item.connectorId === entry.connectorId)?.choice ??
              entry.choice;
            return choice === undefined || isDefaultChoice(choice) ? [] : [{ ...entry, choice }];
          },
        );
        const { identity } = evidenceOf(plugin);
        yield* commit({
          plugins: current.plugins.filter((entry) => entry !== plugin),
          uninstalled: [
            ...current.uninstalled,
            {
              pluginId: record.pluginId,
              owner: record.owner!,
              digest: record.digest,
              identity,
              ...(record.source === undefined ? {} : { source: record.source }),
              servers,
            },
          ],
          retired: retiredWith(current, plugin),
        });
        yield* reconcile;
      }),
    ).pipe(Effect.withSpan("ScientPluginRegistry.remove"));

  const setEnabled: ScientPluginRegistryShape["setEnabled"] = (input) =>
    mutate(
      Effect.gen(function* () {
        const current = yield* requireWritable;
        const plugin = yield* findPlugin(current, input.pluginId);
        if (plugin.record.enabled === input.enabled) return;
        const committed = Effect.flatMap(Ref.get(state), ({ plugins }) =>
          commit({
            plugins: plugins.map((entry) =>
              entry.record.pluginId === input.pluginId
                ? { ...entry, record: { ...entry.record, enabled: input.enabled } }
                : entry,
            ),
          }),
        );
        // Suspend first: a failure leaves the plugin enabled, never disabled with granted
        // connectors, and `reconcile` resumes them. What the person chose for each is untouched.
        if (!input.enabled)
          yield* Effect.forEach(
            ((yield* connectors.listStored()).fromPlugins ?? []).filter(
              (item) =>
                !item.removed &&
                plugin.record.connectors.some((entry) => entry.connectorId === item.connectorId),
            ),
            ({ connectorId }) =>
              connectors.settleFromPlugin({ connectorId, suspended: true, offWithPlugin: false }),
            { discard: true },
          ).pipe(Effect.onError(() => reconcile));
        yield* committed.pipe(Effect.onError(() => reconcile));
        // Resumes them if it is on now; an unverified copy's, once it is reinstalled.
        yield* reconcile;
      }),
    ).pipe(Effect.withSpan("ScientPluginRegistry.setEnabled"));

  /** A plugin's skills in use, and those waiting for a name another skill has. */
  const skillsOf = Effect.fn("ScientPluginRegistry.skillsOf")(function* (
    plugin: InstalledPlugin,
    plugins: ReadonlyArray<InstalledPlugin>,
  ) {
    const waiting = (yield* skillRegistry.addonRejections).filter(
      (rejection) => rejection.addonId === plugin.record.pluginId && rejection.nameTaken,
    );
    return {
      releases: (plugin.bundle?.releases ?? []).filter(
        (release) => !waiting.some((rejection) => rejection.skillId === release.id),
      ),
      notes: waiting.map(({ nameTaken }): AgentPluginNote => {
        const { name, origin } = nameTaken!;
        const holder = plugins.find((other) =>
          origin.startsWith(`addon:${other.record.pluginId}@`),
        );
        return {
          kind: "skill-name-taken",
          skill: name.slice(0, 200),
          ...(holder === undefined
            ? { holder: origin === "personal" ? "personal" : "scient" }
            : { holder: "plugin", plugin: holder.record.displayName.slice(0, 200) }),
        };
      }),
    };
  });

  /** Where a package's servers and its connectors disagree; nothing while the store is unreadable. */
  const connectorNotes = (
    plugin: InstalledPlugin,
    inventory: ConnectorInventory,
  ): ReadonlyArray<AgentPluginNote> => {
    const liveIds = authoritativeIds(inventory);
    if (liveIds === undefined) return [];
    const owned = plugin.record.connectors.filter((entry) => liveIds.has(entry.connectorId));
    const note = { kind: "server-not-connected" } as const;
    return [
      ...ownedIn(
        inventory,
        owned.filter((entry) => !serves(plugin, entry)),
      ).map(({ displayName }) => ({
        ...note,
        server: displayName.slice(0, 200),
        reason: "not-in-file" as const,
      })),
      ...(plugin.bundle?.servers ?? [])
        .filter((server) => !owned.some((entry) => serverKey(entry.url) === server.key))
        .map((server) => {
          const other = inventory.connectors.find(
            (connector) => server.url !== undefined && serverKey(connector.url) === server.key,
          );
          return {
            ...note,
            server: server.displayName.slice(0, 200),
            ...(other === undefined
              ? { reason: "no-connector" as const }
              : {
                  reason: "already-connected" as const,
                  connector: other.displayName.slice(0, 200),
                }),
          };
        }),
    ];
  };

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
      for (const rejection of yield* skillRegistry.addonRejections) {
        const plugin = current.plugins.find((item) => item.record.pluginId === rejection.addonId);
        // A package's page says it in a note.
        if (rejection.nameTaken !== undefined && plugin?.record.format === "agent-plugins")
          continue;
        diagnostics.push({
          code: "plugin-invalid",
          subject: rejection.addonId,
          message: rejection.message,
        });
      }
      diagnostics.push(...current.cleanupProblems);
      const bundles: ScientPluginSummary[] = [];
      for (const plugin of current.plugins) {
        const skills = yield* skillsOf(plugin, current.plugins);
        const components: ExtensionComponent[] = [
          ...skills.releases.map((release): ExtensionComponent => ({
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
        bundles.push({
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
                  ...agentPlugin.identity,
                  hasSkills: agentPlugin.hasSkills,
                  hasServers: agentPlugin.hasServers,
                  hookEvents: [...agentPlugin.hookEvents],
                  notes: [
                    ...agentPlugin.notes,
                    ...skills.notes,
                    ...connectorNotes(plugin, inventory),
                  ],
                },
              }),
        });
      }
      return { plugins: [...BUILT_IN_SCIENT_PLUGINS, ...bundles], diagnostics };
    },
  );

  return ScientPluginRegistry.of({
    contents: Effect.fn("ScientPluginRegistry.contents")(function* (pluginId: string) {
      if (isReservedScientPluginId(pluginId))
        return builtInPluginContents(
          pluginId,
          (yield* skillRegistry.current).catalog,
          (yield* optionalToolkits)[pluginId],
        );
      const current = yield* Ref.get(state);
      const plugin = current.plugins.find((item) => item.record.pluginId === pluginId);
      const releases = plugin ? (yield* skillsOf(plugin, current.plugins)).releases : [];
      return {
        apps: [],
        mcpServers: [],
        skills: releases.slice(0, 200).map((release) => ({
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
    skillDocument: Effect.fn("ScientPluginRegistry.skillDocument")(function* (
      pluginId: string,
      skillId: string,
    ) {
      const releases = isReservedScientPluginId(pluginId)
        ? builtInPluginSkills(pluginId, (yield* skillRegistry.current).catalog)
        : ((yield* Ref.get(state)).plugins.find((item) => item.record.pluginId === pluginId)?.bundle
            ?.releases ?? []);
      const release = releases.find((item) => skillReleaseKey(item) === skillId);
      if (!release)
        return yield* new ExtensionsError({
          reason: "not-found",
          message: "This skill is no longer in the plugin.",
        });
      return { instructions: release.instructions };
    }),
    list,
    install,
    remove,
    setEnabled,
    changes: Stream.fromPubSub(changes),
  });
});

/**
 * Requires the live `ScientSkillRegistry` and `ScientSkillPolicy` (from the Scient skills layer)
 * and the same `PluginConnectorEligibility` instance the connector runtime reads. Both skill
 * services are References with a dormant default, so composing this layer without them would
 * publish add-on skills into an unused registry and pass one plugin's skill choices to another.
 */
export const layer = Layer.effect(ScientPluginRegistry, make());
