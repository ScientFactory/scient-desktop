// oxlint-disable effecttsgo/node-builtin-import -- This store owns its app-private state file.
/**
 * Preserve undecodable entries verbatim and refuse mutations when the file cannot load, rather than
 * overwriting recoverable state. Migrate format 1 to 2 atomically on load.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  ConnectorAccountLabel,
  ConnectorId,
  ConnectorServerName,
  ConnectorSource,
  ConnectorAgents,
  ConnectorStatus,
  CredentialStrategy,
  ExtensionsError,
  type ExtensionsDiagnostic,
  LocalConnectorKind,
  LocalImportSource,
} from "@t3tools/contracts/scient/extensions";
import { GrantScope, VaultSecretRef } from "@t3tools/contracts/scient/secrets";
import {
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

export const CONNECTOR_STATE_FILE = "scient-extensions.json";
/** The reader refuses a larger file, so no write may produce one. */
export const MAX_STATE_BYTES = 4 * 1024 * 1024;

export const ConnectorAuthRecord = Schema.Union([
  Schema.Struct({ type: Schema.Literal("none") }),
  Schema.Struct({
    type: Schema.Literal("oauth"),
    /** Tokens and client registrations; absent until a client or sign-in exists. */
    credentialRef: Schema.optional(VaultSecretRef),
    usesOwnClient: Schema.Boolean,
    issuer: Schema.optional(TrimmedNonEmptyString),
    scopes: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    /**
     * What a refused request said about signing in (its `WWW-Authenticate` hints), for a service
     * whose handshake asks for no sign-in. Sign-in starts from it, since the handshake can't say.
     */
    challenge: Schema.optional(
      Schema.Struct({
        resourceMetadata: Schema.optional(TrimmedNonEmptyString),
        scope: Schema.optional(TrimmedNonEmptyString),
      }),
    ),
  }),
  Schema.Struct({
    type: Schema.Literal("credential"),
    strategy: CredentialStrategy,
    headerName: Schema.optional(TrimmedNonEmptyString),
    storage: Schema.Literals(["owned", "bound"]),
    credentialRef: VaultSecretRef,
    /**
     * An owned key's row in Accounts, kept for this connector. This build uses it; an older one
     * drops the field and keeps using the typed copy, which stays until that copy is retired.
     */
    accountRef: Schema.optional(VaultSecretRef),
  }),
  /** Borrowed from Source Control on each request; nothing of it is stored here. */
  Schema.Struct({
    type: Schema.Literal("source-control"),
    host: TrimmedNonEmptyString,
    account: TrimmedNonEmptyString,
  }),
]);
export type ConnectorAuthRecord = typeof ConnectorAuthRecord.Type;

const LocalSettingValue = Schema.Union([
  Schema.String,
  Schema.Number,
  Schema.Boolean,
  Schema.Array(Schema.String),
]);

/** A local connector: a folder whose `manifest.json` Scient reads each time it starts it. */
export const LocalLaunchRecord = Schema.Struct({
  kind: LocalConnectorKind,
  directory: TrimmedNonEmptyString,
  /** Scient made the folder (an unpacked file or a generated manifest); removed with it. */
  owned: Schema.Boolean,
  /** Plain answers by `user_config` key. */
  settings: Schema.Record(Schema.String, LocalSettingValue),
  /** Keys by `user_config` key: linked Accounts API-key accounts (`account:<id>:token`). */
  keys: Schema.Record(Schema.String, VaultSecretRef),
  /** The other app's server it came from, so Add shows it as added. */
  imported: Schema.optional(
    Schema.Struct({ source: LocalImportSource, name: TrimmedNonEmptyString }),
  ),
  /** Who last changed its folder: the user, or an agent through `scient_connector_save`. */
  changedBy: Schema.optional(Schema.Literals(["you", "agent"])),
  /** The bundle this folder is the user's own copy of, by name. */
  forkedFrom: Schema.optional(TrimmedNonEmptyString),
  /** The Accounts website or university sign-in (`account:<id>`) for the manifest's site. */
  signIn: Schema.optional(TrimmedNonEmptyString),
  /** Signing in again needed the person; cleared by their next sign-in. */
  signInNeedsUser: Schema.optional(Schema.Boolean),
  startWithEveryChat: Schema.optional(Schema.Boolean),
});
export type LocalLaunchRecord = typeof LocalLaunchRecord.Type;

export const ConnectorRecord = Schema.Struct({
  connectorId: ConnectorId,
  serverName: ConnectorServerName,
  displayName: TrimmedNonEmptyString,
  /** An intentional extra connection to its `url` (see `ConnectorAddInput.accountLabel`). */
  accountLabel: Schema.optional(ConnectorAccountLabel),
  description: Schema.optional(TrimmedNonEmptyString),
  url: TrimmedNonEmptyString,
  source: ConnectorSource,
  /**
   * A typed (`url`) address's class when it was added (see `ConnectorAddressClass`). Absent in
   * older records: strict, except loopback syntax, which keeps its exact-origin exception.
   */
  addressClass: Schema.optional(Schema.Literals(["public", "private", "loopback"])),
  /**
   * Headers an installed plugin's package sends with every request to `url`. They are plain text
   * in that package, not a secret of the user's.
   */
  fixedHeaders: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  auth: ConnectorAuthRecord,
  /** Extra request headers. Their values are one connector-owned vault entry. */
  headers: Schema.optional(
    Schema.Struct({
      ref: VaultSecretRef,
      names: Schema.Array(Schema.Struct({ name: TrimmedNonEmptyString, secret: Schema.Boolean })),
    }),
  ),
  status: ConnectorStatus,
  /** The service was seen to speak MCP 2026-07-28 (`ConnectorModern.ts`). */
  modern: Schema.optional(Schema.Boolean),
  /** The person's choice (or an agent's, for them). Nothing Scient does on its own changes it. */
  enabled: Schema.Boolean,
  /**
   * Its plugin can't use it now: the plugin is off, or its copy can't be verified. Kept apart from
   * `enabled`, which says what the person chose. Absent in a plugin's older records, where turning
   * the plugin off cleared `enabled` as well (see `settleFromPlugin`).
   */
  suspended: Schema.optional(Schema.Boolean),
  /**
   * The address its plugin's package declares, as last followed. `url` differs while the person
   * has another path on it; it follows the package only while the two are one.
   */
  pluginUrl: Schema.optional(TrimmedNonEmptyString),
  movedFromSettings: Schema.optionalKey(Schema.Boolean),
  /** Credential or local discovery generation (see `ConnectorSummary.authRevision`); absent in older records. */
  authRevision: NonNegativeInt.pipe(Schema.withDecodingDefault(Effect.succeed(0))),
  /** Projects whose sessions receive this connector; an empty list means none. */
  availability: GrantScope,
  /** Agents whose sessions receive it; absent means every agent. */
  agents: Schema.optional(ConnectorAgents),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  lastError: Schema.optional(TrimmedNonEmptyString),
  /** Set exactly when `source.type` is `local`; `url` is then `scient-local:<connectorId>`. */
  local: Schema.optional(LocalLaunchRecord),
});
export type ConnectorRecord = typeof ConnectorRecord.Type;

/**
 * A connector the person or an agent removed, kept for Undo. Its credential stays in the vault,
 * referenced by `record`, until the window ends and the sweep deletes it.
 */
export const RemovedConnectorRecord = Schema.Struct({
  record: ConnectorRecord,
  removedAt: IsoDateTime,
  removedBy: Schema.Literals(["you", "agent"]),
  /** The window ended and its cleanup began; it can no longer be brought back. */
  cleanup: Schema.optional(Schema.Literal("pending")),
});
export type RemovedConnectorRecord = typeof RemovedConnectorRecord.Type;

/**
 * A plugin's connector while the plugin can't have it: it was removed, or has no such server now.
 * All the person chose for it stays here, with no sign-in, key or program, until the plugin's
 * layer makes it again under the same id. Clean-up only ever moves a record here.
 */
export const KeptConnectorRecord = Schema.Struct({
  record: ConnectorRecord,
  /** The person had removed it, so it does not come back on its own. */
  removedAt: Schema.optional(IsoDateTime),
});
export type KeptConnectorRecord = typeof KeptConnectorRecord.Type;

/**
 * A project's chosen connection for a service: other connections to the same address never reach
 * the project. Kept while the chosen one is off, signed out or removed, so nothing falls back.
 */
export const ConnectorProjectChoice = Schema.Struct({
  projectId: ProjectId,
  connectorId: ConnectorId,
  /** Also cover new paths after a move, even after the removed connector expires. */
  url: TrimmedNonEmptyString,
  movedTo: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
});
export type ConnectorProjectChoice = typeof ConnectorProjectChoice.Type;

const STATE_FORMAT_VERSION = 2;
/** Agents chosen per connector; older builds that would deliver to every agent refuse the file. */
const AGENTS_FORMAT_VERSION = 3;
/** Account labels or project choices; older builds that would deliver every account refuse it. */
const ACCOUNTS_FORMAT_VERSION = 4;
/** Extra request headers; older builds that would drop them, and their stored values, refuse it. */
const HEADERS_FORMAT_VERSION = 5;

const PersistedFile = Schema.Struct({
  formatVersion: Schema.Literals([
    STATE_FORMAT_VERSION,
    AGENTS_FORMAT_VERSION,
    ACCOUNTS_FORMAT_VERSION,
    HEADERS_FORMAT_VERSION,
  ]),
  connectors: Schema.Array(Schema.Unknown),
  /** The user removed GitHub, so Source Control's account is not connected again on its own. */
  githubFromSourceControlDeclined: Schema.optionalKey(Schema.Boolean),
  /** Older builds ignore it, so the removed connectors' credentials stay until this build sweeps. */
  removed: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  /** Read strictly: a choice that can't be read could let a project reach the wrong account. */
  projectChoices: Schema.optionalKey(Schema.Array(ConnectorProjectChoice)),
  kept: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  credentialsToDelete: Schema.optionalKey(Schema.Array(VaultSecretRef)),
});
/** Format 1: `projectPolicy` on each connector plus per-project selection records. */
const PersistedFileV1 = Schema.Struct({
  formatVersion: Schema.Literal(1),
  connectors: Schema.Array(Schema.Unknown),
  projectSelections: Schema.Array(Schema.Unknown),
});
type PersistedFileV1 = typeof PersistedFileV1.Type;
const LegacySelection = Schema.Struct({
  connectorId: Schema.String,
  projectId: ProjectId,
  enabled: Schema.Boolean,
});
const decodeFile = Schema.decodeUnknownExit(
  Schema.fromJsonString(Schema.Union([PersistedFile, PersistedFileV1])),
);
const decodeRecord = Schema.decodeUnknownExit(ConnectorRecord);
const decodeRemoved = Schema.decodeUnknownExit(RemovedConnectorRecord);
const encodeRemoved = Schema.encodeSync(RemovedConnectorRecord);
const decodeKept = Schema.decodeUnknownExit(KeptConnectorRecord);
const encodeKept = Schema.encodeSync(KeptConnectorRecord);
const decodeLegacySelection = Schema.decodeUnknownExit(LegacySelection);
const encodeRecord = Schema.encodeSync(ConnectorRecord);

/**
 * Format 1 → 2. `all-projects` stays all projects; `selected-projects` becomes
 * the projects whose selection was enabled (deduplicated, in file order). The
 * selection records are dropped. An entry with an unknown policy is kept
 * verbatim and stays unreadable.
 */
const migrateV1Connectors = (file: PersistedFileV1): ReadonlyArray<unknown> => {
  const selected = new Map<string, ProjectId[]>();
  for (const entry of file.projectSelections) {
    const selection = decodeLegacySelection(entry);
    if (Exit.isFailure(selection) || !selection.value.enabled) continue;
    const { connectorId, projectId } = selection.value;
    const projectIds = selected.get(connectorId) ?? [];
    if (!projectIds.includes(projectId)) projectIds.push(projectId);
    selected.set(connectorId, projectIds);
  }
  return file.connectors.map((entry) => {
    if (typeof entry !== "object" || entry === null || !("projectPolicy" in entry)) return entry;
    const connectorId = "connectorId" in entry ? String(entry.connectorId) : "";
    const availability: GrantScope | undefined =
      entry.projectPolicy === "all-projects"
        ? { type: "all-projects" }
        : entry.projectPolicy === "selected-projects"
          ? { type: "projects", projectIds: selected.get(connectorId) ?? [] }
          : undefined;
    if (availability === undefined) return entry;
    return {
      ...Object.fromEntries(Object.entries(entry).filter(([key]) => key !== "projectPolicy")),
      availability,
    };
  });
};

export interface ConnectorStateData {
  readonly connectors: ReadonlyArray<ConnectorRecord>;
  /** Until the user adds GitHub again, Source Control's account is never connected on its own. */
  readonly githubFromSourceControlDeclined: boolean;
  /** Removed connectors within their Undo window; a transform that omits it keeps the current list. */
  readonly removed?: ReadonlyArray<RemovedConnectorRecord>;
  /** Projects' chosen connections; a transform that omits it keeps the current list. */
  readonly projectChoices?: ReadonlyArray<ConnectorProjectChoice>;
  /** Of an id that is also live or removed, only that is saved. Omitted keeps the current list. */
  readonly kept?: ReadonlyArray<KeptConnectorRecord>;
  /**
   * Vault entries no record uses any more. Listed in the write that drops them, so one that can't
   * be deleted then is deleted later. Omitted keeps the current list.
   */
  readonly credentialsToDelete?: ReadonlyArray<VaultSecretRef>;
}

export interface ConnectorStateSnapshot extends ConnectorStateData {
  readonly diagnostics: ReadonlyArray<ExtensionsDiagnostic>;
  /** False when the file could not be loaded; it is then never written. */
  readonly writable: boolean;
}

interface LoadedState extends ConnectorStateSnapshot {
  readonly removed: ReadonlyArray<RemovedConnectorRecord>;
  readonly projectChoices: ReadonlyArray<ConnectorProjectChoice>;
  readonly kept: ReadonlyArray<KeptConnectorRecord>;
  readonly unreadableKept: ReadonlyArray<unknown>;
  readonly credentialsToDelete: ReadonlyArray<VaultSecretRef>;
  readonly unreadableConnectors: ReadonlyArray<unknown>;
  /** Removed entries this build cannot read, kept verbatim. */
  readonly unreadableRemoved: ReadonlyArray<unknown>;
  /** Loaded from an older format; saved in the current one right after loading. */
  readonly migrated: boolean;
}

export interface ConnectorStateStore {
  readonly read: Effect.Effect<ConnectorStateSnapshot>;
  /**
   * Serialized read-modify-write. The transform returns its result and the next
   * data; the data is persisted before the in-memory state changes. Returning
   * the given data unchanged (the same object) saves nothing.
   */
  readonly update: <A, E>(
    transform: (current: ConnectorStateData) => Effect.Effect<readonly [A, ConnectorStateData], E>,
    move?: {
      readonly connectorId: ConnectorId;
      readonly turnOff: Effect.Effect<void, ExtensionsError>;
    },
  ) => Effect.Effect<A, E | ExtensionsError>;
}

const isNodeError = (error: unknown, code: string): error is NodeJS.ErrnoException =>
  error instanceof Error && "code" in error && error.code === code;

const unloadable = (message: string): LoadedState => ({
  connectors: [],
  githubFromSourceControlDeclined: false,
  removed: [],
  projectChoices: [],
  kept: [],
  unreadableKept: [],
  credentialsToDelete: [],
  unreadableConnectors: [],
  unreadableRemoved: [],
  migrated: false,
  diagnostics: [{ code: "state-unreadable", message }],
  writable: false,
});

const loadState = async (statePath: string): Promise<LoadedState> => {
  let stat;
  try {
    stat = await NodeFSP.lstat(statePath);
  } catch (error) {
    if (isNodeError(error, "ENOENT")) {
      return {
        connectors: [],
        githubFromSourceControlDeclined: false,
        removed: [],
        projectChoices: [],
        kept: [],
        unreadableKept: [],
        credentialsToDelete: [],
        unreadableConnectors: [],
        unreadableRemoved: [],
        migrated: false,
        diagnostics: [],
        writable: true,
      };
    }
    return unloadable("Connected services could not be read. The file was left unchanged.");
  }
  if (!stat.isFile() || stat.size > MAX_STATE_BYTES) {
    return unloadable(
      `${CONNECTOR_STATE_FILE} is not a regular file of at most 4 MiB. It was left unchanged.`,
    );
  }
  let text: string;
  try {
    text = await NodeFSP.readFile(statePath, "utf8");
  } catch {
    return unloadable("Connected services could not be read. The file was left unchanged.");
  }
  const decoded = decodeFile(text);
  if (Exit.isFailure(decoded)) {
    return unloadable(
      `${CONNECTOR_STATE_FILE} is unreadable or was written by a newer Scient. It was left unchanged; connected services cannot be changed until it is repaired.`,
    );
  }
  const migrated = decoded.value.formatVersion === 1;
  const entries =
    decoded.value.formatVersion === 1
      ? migrateV1Connectors(decoded.value)
      : decoded.value.connectors;
  const connectors: ConnectorRecord[] = [];
  const unreadableConnectors: unknown[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const record = decodeRecord(entry);
    if (Exit.isSuccess(record) && !seen.has(record.value.connectorId)) {
      seen.add(record.value.connectorId);
      connectors.push(record.value);
      continue;
    }
    // Undecodable entries and duplicates of a live id are kept verbatim but
    // never become live; removing that id purges them too (see `update`).
    unreadableConnectors.push(entry);
  }
  const removed: RemovedConnectorRecord[] = [];
  const unreadableRemoved: unknown[] = [];
  for (const entry of decoded.value.formatVersion === 1 ? [] : (decoded.value.removed ?? [])) {
    const tombstone = decodeRemoved(entry);
    if (Exit.isSuccess(tombstone)) removed.push(tombstone.value);
    else unreadableRemoved.push(entry);
  }
  const kept: KeptConnectorRecord[] = [];
  const unreadableKept: unknown[] = [];
  for (const entry of decoded.value.formatVersion === 1 ? [] : (decoded.value.kept ?? [])) {
    const record = decodeKept(entry);
    if (Exit.isFailure(record)) unreadableKept.push(entry);
    // A live or removed one of the same id is the newer.
    else if (
      ![...connectors, ...removed.map((other) => other.record)].some(
        ({ connectorId }) => connectorId === record.value.record.connectorId,
      )
    )
      kept.push(record.value);
  }
  return withDiagnostics({
    connectors,
    githubFromSourceControlDeclined:
      decoded.value.formatVersion !== 1 && decoded.value.githubFromSourceControlDeclined === true,
    removed,
    projectChoices: decoded.value.formatVersion === 1 ? [] : (decoded.value.projectChoices ?? []),
    kept,
    unreadableKept,
    credentialsToDelete:
      decoded.value.formatVersion === 1 ? [] : (decoded.value.credentialsToDelete ?? []),
    unreadableConnectors,
    unreadableRemoved,
    migrated,
    diagnostics: [],
    writable: true,
  });
};

const withDiagnostics = (state: LoadedState): LoadedState => ({
  ...state,
  diagnostics: [...state.unreadableConnectors, ...state.unreadableKept].map(
    (): ExtensionsDiagnostic => ({
      code: "connector-record-unreadable",
      message: "A connected service entry could not be read. It is kept unchanged in the file.",
    }),
  ),
});

/** The `connectorId` a preserved entry claims, if it names one. */
const preservedConnectorId = (entry: unknown): unknown =>
  typeof entry === "object" && entry !== null && "connectorId" in entry
    ? entry.connectorId
    : undefined;

const hasField = (record: unknown, field: string) =>
  typeof record === "object" && record !== null && Reflect.get(record, field) !== undefined;

/** The oldest format that keeps what `state` holds; older builds refuse anything newer. */
const formatVersionOf = (state: LoadedState) => {
  const records = [
    ...state.connectors,
    ...state.unreadableConnectors,
    ...state.removed.map((entry) => entry.record),
    ...state.unreadableRemoved,
    ...state.kept.map((entry) => entry.record),
    ...state.unreadableKept,
  ];
  if (records.some((record) => hasField(record, "headers"))) return HEADERS_FORMAT_VERSION;
  if (state.projectChoices.length > 0 || records.some((record) => hasField(record, "accountLabel")))
    return ACCOUNTS_FORMAT_VERSION;
  return [...state.connectors, ...state.unreadableConnectors].some((record) =>
    hasField(record, "agents"),
  )
    ? AGENTS_FORMAT_VERSION
    : STATE_FORMAT_VERSION;
};

/** The complete file text for `state`, preserved entries included. */
const encodeState = (state: LoadedState): string =>
  `${JSON.stringify(
    {
      formatVersion: formatVersionOf(state),
      connectors: [
        ...state.connectors.map((record) => encodeRecord(record)),
        ...state.unreadableConnectors,
      ],
      ...(state.githubFromSourceControlDeclined ? { githubFromSourceControlDeclined: true } : {}),
      ...(state.projectChoices.length === 0 ? {} : { projectChoices: state.projectChoices }),
      ...(state.removed.length + state.unreadableRemoved.length === 0
        ? {}
        : {
            removed: [
              ...state.removed.map((entry) => encodeRemoved(entry)),
              ...state.unreadableRemoved,
            ],
          }),
      ...(state.kept.length + state.unreadableKept.length === 0
        ? {}
        : { kept: [...state.kept.map((entry) => encodeKept(entry)), ...state.unreadableKept] }),
      ...(state.credentialsToDelete.length === 0
        ? {}
        : { credentialsToDelete: state.credentialsToDelete }),
    },
    null,
    2,
  )}\n`;

const fitsStateLimit = (text: string) => Buffer.byteLength(text, "utf8") <= MAX_STATE_BYTES;

export const writeExtensionState = async (
  statePath: string,
  text: string,
  platform: NodeJS.Platform,
) => {
  await NodeFSP.mkdir(NodePath.dirname(statePath), { recursive: true });
  const temporaryPath = `${statePath}.${NodeCrypto.randomUUID()}.tmp`;
  try {
    const file = await NodeFSP.open(temporaryPath, "wx", 0o600);
    try {
      await file.writeFile(text, "utf8");
      await file.sync();
    } finally {
      await file.close();
    }
    await NodeFSP.rename(temporaryPath, statePath);
  } finally {
    await NodeFSP.rm(temporaryPath, { force: true });
  }
  await syncDirectory(NodePath.dirname(statePath), platform);
};

/** Only a platform that cannot open or sync a directory (Windows) skips the sync. */
const directorySyncUnsupported = (error: unknown, platform: NodeJS.Platform) =>
  isNodeError(error, "EINVAL") ||
  isNodeError(error, "ENOTSUP") ||
  isNodeError(error, "EISDIR") ||
  (platform === "win32" && isNodeError(error, "EPERM"));

/** Persists the rename itself; real sync failures fail the commit. */
const syncDirectory = async (directory: string, platform: NodeJS.Platform) => {
  let handle: NodeFSP.FileHandle;
  try {
    handle = await NodeFSP.open(directory, "r");
  } catch (error) {
    if (directorySyncUnsupported(error, platform)) return;
    throw error;
  }
  try {
    await handle.sync();
  } catch (error) {
    if (!directorySyncUnsupported(error, platform)) throw error;
  } finally {
    await handle.close();
  }
};

export const makeConnectorStateStore = Effect.fn("ConnectorStateStore.make")(function* (
  stateDir: string,
  onCommit?: (state: ConnectorStateData) => void,
) {
  const statePath = NodePath.join(stateDir, CONNECTOR_STATE_FILE);
  const platform = yield* HostProcess.Platform;
  const loaded = yield* Effect.promise(() => loadState(statePath));
  if (!loaded.writable) {
    yield* Effect.logWarning("connected services state could not be loaded", {
      path: statePath,
    });
  }
  // A migrated file is saved in the current format at once, so the old
  // selection records are gone. If that fails, or the rewrite would exceed
  // the size limit, the old file stays and the next change saves it.
  const migratedText = loaded.migrated ? encodeState(loaded) : undefined;
  const initial =
    migratedText === undefined
      ? loaded
      : !fitsStateLimit(migratedText)
        ? yield* Effect.logWarning(
            "migrated connected services exceed the state size limit; the file was left unchanged",
            { path: statePath },
          ).pipe(Effect.as(loaded))
        : yield* Effect.tryPromise({
            try: () => writeExtensionState(statePath, migratedText, platform),
            catch: () =>
              new ExtensionsError({
                reason: "state-unavailable",
                message: "Connected services could not be saved.",
              }),
          }).pipe(
            Effect.as({ ...loaded, migrated: false }),
            Effect.catch(() =>
              Effect.logWarning("migrated connected services could not be saved yet", {
                path: statePath,
              }).pipe(Effect.as(loaded)),
            ),
          );
  const state = yield* Ref.make(initial);
  const writePermit = yield* Semaphore.make(1);

  const store: ConnectorStateStore = {
    read: Ref.get(state),
    update: (transform, move) =>
      writePermit.withPermits(1)(
        Effect.gen(function* () {
          const current = yield* Ref.get(state);
          if (!current.writable) {
            return yield* new ExtensionsError({
              reason: "state-unavailable",
              message: `${CONNECTOR_STATE_FILE} could not be loaded, so connected services cannot be changed. Repair or move the file and restart Scient.`,
            });
          }
          const [result, next] = yield* transform(current);
          // The transform handed back the current state: nothing to save.
          if (next === current) return result;
          // A removed id takes its preserved duplicates with it, so none of
          // them can become live after a restart.
          const remaining = new Set(next.connectors.map((record) => record.connectorId));
          const removed = new Set<string>(
            current.connectors
              .map((record) => record.connectorId)
              .filter((connectorId) => !remaining.has(connectorId)),
          );
          const nextRemoved = next.removed ?? current.removed;
          const nextState = withDiagnostics({
            ...current,
            connectors: next.connectors,
            githubFromSourceControlDeclined: next.githubFromSourceControlDeclined,
            removed: nextRemoved,
            projectChoices: next.projectChoices ?? current.projectChoices,
            kept: (next.kept ?? current.kept).filter(
              ({ record: { connectorId } }) =>
                !remaining.has(connectorId) &&
                !nextRemoved.some((entry) => entry.record.connectorId === connectorId),
            ),
            credentialsToDelete: next.credentialsToDelete ?? current.credentialsToDelete,
            unreadableConnectors: current.unreadableConnectors.filter(
              (entry) => !removed.has(String(preservedConnectorId(entry))),
            ),
            migrated: false,
          });
          // Checked before anything changes, so the previous state survives.
          const text = encodeState(nextState);
          if (!fitsStateLimit(text)) {
            return yield* new ExtensionsError({
              reason: "limit-reached",
              message: `Connected services would exceed ${MAX_STATE_BYTES / (1024 * 1024)} MiB of saved state. Shorten names or descriptions, or remove a service.`,
            });
          }
          const save = (text: string) =>
            Effect.tryPromise({
              try: () => writeExtensionState(statePath, text, platform),
              catch: () =>
                new ExtensionsError({
                  reason: "state-unavailable",
                  message: "Connected services could not be saved.",
                }),
            });
          if (move === undefined) yield* save(text);
          else {
            // Persist the off copy without publishing it. No reader can use it or request a
            // change to it, and no other writer can interleave a removal or project choice.
            const added = nextState.connectors.find((row) => row.connectorId === move.connectorId);
            if (!added)
              return yield* new ExtensionsError({
                reason: "not-found",
                message: "The new connector is missing.",
              });
            const staged = encodeState({
              ...nextState,
              connectors: nextState.connectors.map((row) =>
                row === added ? { ...row, enabled: false } : row,
              ),
            });
            if (!fitsStateLimit(staged))
              return yield* new ExtensionsError({
                reason: "limit-reached",
                message: "There is no room to save this connector.",
              });
            const existed = yield* Effect.tryPromise({
              try: () =>
                NodeFSP.lstat(statePath).then(
                  () => true,
                  (cause: unknown) => {
                    if (isNodeError(cause, "ENOENT")) return false;
                    throw cause;
                  },
                ),
              catch: () =>
                new ExtensionsError({
                  reason: "state-unavailable",
                  message: "Scient couldn't check the saved connectors.",
                }),
            });
            const rollback = Effect.tryPromise({
              try: () =>
                existed
                  ? writeExtensionState(statePath, encodeState(current), platform)
                  : NodeFSP.rm(statePath, { force: true }),
              catch: () =>
                new ExtensionsError({
                  reason: "state-unavailable",
                  message:
                    "Scient couldn't remove the unfinished connector. Check your connectors before trying again.",
                }),
            });
            yield* save(staged).pipe(
              Effect.andThen(move.turnOff),
              Effect.andThen(added.enabled ? save(text) : Effect.void),
              Effect.tapError(() => rollback),
            );
          }
          yield* Ref.set(state, nextState);
          // Recheck active grants in commit order, before another write can restore access.
          onCommit?.(nextState);
          return result;
        }),
      ),
  };
  return store;
});
