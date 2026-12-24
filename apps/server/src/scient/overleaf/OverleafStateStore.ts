// oxlint-disable effecttsgo/node-builtin-import -- Durable replacement needs file and directory fsync.
/**
 * Mutations require a lifetime exclusive SQLite process lease; refuse competing servers rather than
 * wait/steal. Acquire lazily so overlap during old-server exit does not permanently disable writes.
 * Reads need no lease; preserve unreadable state as quarantine evidence.
 */
import { windowsNativeFile, windowsPrivateDirectory } from "../workspace/WindowsNativeFile.ts";
import { platformFileIdentity } from "../workspace/PlatformFileIdentity.ts";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";

import * as ServerConfig from "../../config.ts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import {
  directoryIdentity,
  replaceByRename,
  syncDirectory,
} from "../workspace/RetainedFileMutation.ts";
import {
  locateOverleafRetention,
  type OverleafVolumeFileIdentity,
  type OverleafVolumeIdentityResolver,
} from "./OverleafRetentionVault.ts";
import {
  decodeOverleafConnectionDocument,
  OverleafConnectionDocument,
  OverleafOperationReceipt,
  OverleafServerId,
  OverleafTransitionViolation,
  overleafTransitionViolation,
  OVERLEAF_CONNECTION_SCHEMA_VERSION,
} from "./OverleafConnectionState.ts";

import { overleafCloudRoot } from "./overleafCloudRoots.ts";
import { manuscriptPathProblem } from "./manuscriptPaths.ts";
import {
  ensureNativePrivateRetentionDirectory,
  nativeFilePublicationHelper,
} from "../workspace/NativeFilePublication.ts";

export class OverleafStateLockedError extends Schema.TaggedError<OverleafStateLockedError>()(
  "OverleafStateLockedError",
  {},
) {
  override get message(): string {
    return "Another Scient server is using this Overleaf state.";
  }
}

export class OverleafStateIoError extends Schema.TaggedError<OverleafStateIoError>()(
  "OverleafStateIoError",
  {
    operation: Schema.Literals([
      "acquire-lease",
      "prepare-directory",
      "read",
      "list",
      "write",
      "quarantine",
      "prepare-retention",
    ]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Overleaf state ${this.operation} failed.`;
  }
}

export class OverleafConnectionExistsError extends Schema.TaggedError<OverleafConnectionExistsError>()(
  "OverleafConnectionExistsError",
  { connectionId: Schema.String },
) {
  override get message(): string {
    return "The Overleaf connection already exists.";
  }
}

export class OverleafConnectionStaleError extends Schema.TaggedError<OverleafConnectionStaleError>()(
  "OverleafConnectionStaleError",
  {
    connectionId: Schema.String,
    expectedRevision: Schema.Number,
    actualRevision: Schema.Number,
  },
) {
  override get message(): string {
    return "The Overleaf connection changed since it was read.";
  }
}

export class OverleafConnectionUnavailableError extends Schema.TaggedError<OverleafConnectionUnavailableError>()(
  "OverleafConnectionUnavailableError",
  {
    connectionId: Schema.String,
    condition: Schema.Literals(["missing", "corrupt", "unsupported", "valid", "unfinished"]),
  },
) {
  override get message(): string {
    return this.condition === "valid"
      ? "A readable Overleaf connection is never quarantined."
      : this.condition === "unfinished"
        ? "The Overleaf connection records an unfinished sync, so it stays where it is."
        : `The Overleaf connection is ${this.condition}.`;
  }
}

export class OverleafTransitionRejectedError extends Schema.TaggedError<OverleafTransitionRejectedError>()(
  "OverleafTransitionRejectedError",
  { connectionId: Schema.String, violation: OverleafTransitionViolation },
) {
  override get message(): string {
    return `Refused an Overleaf state change that would lose evidence (${this.violation}).`;
  }
}

export class OverleafRequestReusedError extends Schema.TaggedError<OverleafRequestReusedError>()(
  "OverleafRequestReusedError",
  { connectionId: Schema.String, requestId: Schema.String },
) {
  override get message(): string {
    return "This request ID was already used for a different request.";
  }
}

export class OverleafRecordInvalidError extends Schema.TaggedError<OverleafRecordInvalidError>()(
  "OverleafRecordInvalidError",
  { record: Schema.Literals(["connection", "receipt"]) },
) {
  override get message(): string {
    return `Refused to write an invalid Overleaf ${this.record} record.`;
  }
}

/** The disks retention accepts on this host. */
const supportedFilesystems = () => {
  const platform = HostProcess.Platform.defaultValue();
  return platform === "win32" ? "NTFS" : platform === "linux" ? "ext4, XFS or Btrfs" : "APFS";
};

export class OverleafRetentionUnavailableError extends Schema.TaggedError<OverleafRetentionUnavailableError>()(
  "OverleafRetentionUnavailableError",
  {
    reason: Schema.Literals([
      "volume-unavailable",
      "no-volume-identity",
      "unsupported-filesystem",
      "network-filesystem",
      "volatile-filesystem",
      "sync-managed-folder",
      "read-only-parent",
      "shared-parent",
      "disk-root-checkout",
      "unsafe-directory",
      "vault-missing",
      "vault-replaced",
    ]),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "volume-unavailable":
        return "The disk holding this project is not connected.";
      case "no-volume-identity":
        return "This disk does not report a stable identity, so Scient cannot keep replaced files safely on it.";
      case "network-filesystem":
        return "Scient cannot keep recovery files on this network filesystem.";
      case "volatile-filesystem":
        return "Scient cannot keep recovery files on temporary memory storage.";
      case "sync-managed-folder":
        return "Scient can't keep copies of replaced files in a folder a cloud service syncs. Move the project out of the cloud folder, then link it again.";
      case "unsupported-filesystem":
        return `This disk cannot replace files safely (for example exFAT or FAT). Use a disk formatted as ${supportedFilesystems()}.`;
      case "read-only-parent":
        return "Scient cannot create its folder for kept files beside this project, because that location is read-only.";
      case "shared-parent":
        return "The folder containing this project belongs to another user, so Scient will not keep files there.";
      case "disk-root-checkout":
        return "This project is the top folder of its disk, so there is no place beside it on the same disk for kept files.";
      case "unsafe-directory":
        return "The folder for kept files is not a private directory owned by Scient.";
      case "vault-missing":
        return "The folder holding this connection's kept files is missing. Reconnect the disk it was on.";
      case "vault-replaced":
        return "The folder for kept files is not the one this connection recorded.";
    }
  }
}

/** What an unreadable document still shows, read as this release's field names. */
export interface OverleafUnreadableShows {
  /** The linked folder, when the document names its checkout and folder. */
  readonly folder: string | null;
  /** A sync stopped part-way: an apply in progress or staged source copies. Null when it doesn't say. */
  readonly unfinished: boolean | null;
}

/** What is on disk for one connection. Unreadable documents are reported, never reset. */
export type OverleafConnectionRead =
  | { readonly _tag: "missing" }
  | { readonly _tag: "ready"; readonly document: OverleafConnectionDocument }
  | { readonly _tag: "corrupt"; readonly shows: OverleafUnreadableShows }
  | { readonly _tag: "unsupported"; readonly shows: OverleafUnreadableShows };

export type OverleafUnreadableRead = Extract<
  OverleafConnectionRead,
  { readonly _tag: "corrupt" | "unsupported" }
>;

const objectField = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;

const unreadableShows = (value: unknown): OverleafUnreadableShows => {
  const root = objectField(objectField(value, "checkout"), "canonicalRoot");
  const relative = objectField(objectField(value, "folder"), "relativePath");
  // Held to the rules a readable document's paths meet, so the folder stays inside its checkout.
  const folder =
    typeof root === "string" &&
    NodePath.isAbsolute(root) &&
    NodePath.resolve(root) === root &&
    typeof relative === "string" &&
    (relative === "" || manuscriptPathProblem(relative) === null)
      ? relative === ""
        ? root
        : NodePath.join(root, ...relative.split("/"))
      : null;
  const apply = objectField(value, "activeApply");
  const staging = objectField(value, "stagingPaths");
  const applying = apply === undefined ? null : apply !== null;
  const staged = Array.isArray(staging) ? staging.length > 0 : null;
  // Without a version number the record may be any release's, which may keep pending work
  // in fields this release has never seen. A newer number still holds its checkout back.
  const version = objectField(value, "schemaVersion");
  const versioned = Number.isInteger(version) && (version as number) >= 1;
  const unfinished =
    applying === true || staged === true
      ? true
      : versioned && applying === false && staged === false
        ? false
        : null;
  return { folder, unfinished };
};

/**
 * What an unreadable document holds back besides linking. It might record an unfinished
 * sync, so bulk changes wait at its checkout, or at every checkout when it names none. A
 * newer release's fields can't prove it settled, but a damaged one that shows no unfinished
 * sync holds nothing back.
 */
export const unreadableHolds = (
  read: OverleafUnreadableRead,
): "linking" | "checkout" | "every-checkout" =>
  read._tag === "corrupt" && read.shows.unfinished === false
    ? "linking"
    : read.shows.folder === null
      ? "every-checkout"
      : "checkout";

/**
 * Whether an unreadable document may be moved aside. A newer release's document stays
 * unless it plainly records no unfinished sync: that release can still settle it. A
 * damaged one that shows unfinished work goes only once the user accepts that its staged
 * files lose their protection, since no release can settle it.
 */
export const unreadableSetAside = (read: OverleafUnreadableRead): "allowed" | "confirm" | "held" =>
  read._tag === "unsupported"
    ? read.shows.unfinished === false
      ? "allowed"
      : "held"
    : read.shows.unfinished === true
      ? "confirm"
      : "allowed";

type WriteError =
  | OverleafStateLockedError
  | OverleafStateIoError
  | OverleafRetentionUnavailableError;

/** @public Context tag; the coordinator (contract step 2+) consumes it. */
export class OverleafStateStore extends Context.Service<
  OverleafStateStore,
  {
    readonly readConnection: (
      connectionId: string,
    ) => Effect.Effect<OverleafConnectionRead, OverleafStateIoError>;
    readonly listConnections: Effect.Effect<ReadonlyArray<string>, OverleafStateIoError>;
    /**
     * Writable admission (contract section 3): acquires this process's lease on the
     * state folder, or confirms it is still held. Work that changes the private
     * repository or the folder starts with it, even before any document write.
     */
    readonly admitWritable: Effect.Effect<void, WriteError>;
    readonly createConnection: (
      document: OverleafConnectionDocument,
    ) => Effect.Effect<
      void,
      WriteError | OverleafRecordInvalidError | OverleafConnectionExistsError
    >;
    /** Compare-and-set on `expectedRevision`; the next document must keep all evidence. */
    readonly replaceConnection: (input: {
      readonly expectedRevision: number;
      readonly next: OverleafConnectionDocument;
    }) => Effect.Effect<
      void,
      | WriteError
      | OverleafConnectionStaleError
      | OverleafConnectionUnavailableError
      | OverleafTransitionRejectedError
      | OverleafRecordInvalidError
    >;
    /**
     * Moves an unreadable document aside, bytes intact; returns its quarantine name. Once
     * aside, it no longer holds bulk checkout changes back from a sync's staged files, so
     * `unreadableSetAside` decides, and `acceptUnfinished` admits a damaged unfinished one.
     */
    readonly quarantineConnection: (
      connectionId: string,
      options?: { readonly acceptUnfinished?: boolean },
    ) => Effect.Effect<string, WriteError | OverleafConnectionUnavailableError>;
    /**
     * Records a request before its operation runs. A repeated request with the
     * same payload returns the existing receipt instead of running again.
     */
    readonly beginReceipt: (
      receipt: OverleafOperationReceipt,
    ) => Effect.Effect<
      | { readonly _tag: "created" }
      | { readonly _tag: "existing"; readonly receipt: OverleafOperationReceipt },
      WriteError | OverleafRecordInvalidError | OverleafRequestReusedError
    >;
    readonly finishReceipt: (input: {
      readonly connectionId: string;
      readonly requestId: string;
      readonly status: "completed" | "failed" | "unknown";
      readonly resultCategory: string;
    }) => Effect.Effect<void, WriteError | OverleafRecordInvalidError | OverleafRequestReusedError>;
    /**
     * Creates (first connect) or re-verifies (recorded identity) the private
     * folder the applier keeps displaced copies in: the state directory when it
     * shares the checkout's volume, otherwise `.scient-overleaf` beside the
     * checkout. See `OverleafRetentionVault.ts`.
     */
    readonly prepareRetention: (input: {
      readonly environmentId: string;
      readonly connectionId: string;
      readonly checkoutRoot: string;
      /** The host's publication helper; null only for the declared development fallback (D8). */
      readonly publicationHelper: string | null;
      /** The connection's recorded location, or null when connecting for the first time. */
      readonly expected: OverleafVolumeFileIdentity | null;
    }) => Effect.Effect<
      { readonly directory: string; readonly identity: OverleafVolumeFileIdentity },
      WriteError | OverleafRetentionUnavailableError
    >;
    /**
     * Finds a recorded retention folder for reading, as `prepareRetention` does, without
     * the write lease: it never creates one and writes nothing the lease protects.
     */
    readonly findRetention: (input: {
      readonly environmentId: string;
      readonly connectionId: string;
      readonly checkoutRoot: string;
      readonly publicationHelper: string | null;
      readonly expected: OverleafVolumeFileIdentity;
    }) => Effect.Effect<
      { readonly directory: string; readonly identity: OverleafVolumeFileIdentity },
      OverleafStateIoError | OverleafRetentionUnavailableError
    >;
  }
>()("t3/scient/overleaf/OverleafStateStore") {}

/** Fault points for tests; a hook that throws stops the write there, as a crash would. */
export interface OverleafStateStoreHooks {
  readonly at?: (
    point: "temporary-written" | "temporary-synced" | "before-publish" | "published",
    file: string,
  ) => Promise<void>;
}

const decodeReceipt = Schema.decodeUnknownExit(Schema.fromJsonString(OverleafOperationReceipt));
/** Documents are validated before they are written, not only when read back. */
const validateConnection = Schema.decodeUnknownExit(OverleafConnectionDocument);
const validateReceipt = Schema.decodeUnknownExit(OverleafOperationReceipt);
const encodeConnection = Schema.encodeSync(Schema.fromJsonString(OverleafConnectionDocument));
const encodeReceipt = Schema.encodeSync(Schema.fromJsonString(OverleafOperationReceipt));
const isServerId = Schema.is(OverleafServerId);

const errorCode = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code;

/** Owner-only, non-symlink directory created by this process's user. */
async function privateDirectory(
  directory: string,
  userId: number | undefined,
  publicationHelper: () => Promise<string | undefined>,
): Promise<boolean> {
  if (await overleafCloudRoot(directory))
    throw new OverleafRetentionUnavailableError({ reason: "sync-managed-folder" });
  const platform = HostProcess.Platform.defaultValue();
  if (platform === "linux" || platform === "win32") {
    const helper = await publicationHelper();
    if (!helper) return false;
    if (platform === "win32") await windowsPrivateDirectory(directory, true, helper);
    else await ensureNativePrivateRetentionDirectory(helper, directory);
    return true;
  }
  // mkdir returns the first directory it created; sync each new entry's parent
  // so a durable record inside it cannot vanish with its directory after a crash.
  const created = await NodeFSP.mkdir(directory, { recursive: true, mode: 0o700 });
  if (created !== undefined)
    for (
      let parent = NodePath.dirname(directory), child = directory;
      child !== created && child !== parent;
      child = parent, parent = NodePath.dirname(parent)
    )
      await syncDirectory(parent);
  if (created !== undefined) await syncDirectory(NodePath.dirname(created));
  const stat = await NodeFSP.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
  if (userId !== undefined && stat.uid !== userId) return false;
  if ((stat.mode & 0o077) !== 0) return false;
  return true;
}

export const make = Effect.fn("OverleafStateStore.make")(function* (options: {
  readonly root: string;
  readonly publicationHelper?: string | undefined;
  /** Without `publicationHelper`: the host's configured helper, looked for when first needed. */
  readonly filePublicationHelperPath?: string | undefined;
  readonly hooks?: OverleafStateStoreHooks;
  /** Test seam for macOS volume discovery; Linux uses the held native object. */
  readonly volumeUuid?: OverleafVolumeIdentityResolver;
}) {
  const userId = yield* HostProcess.UserId;
  const root = options.root;
  const connections = NodePath.join(root, "connections");
  const receipts = NodePath.join(root, "receipts");
  const quarantine = NodePath.join(root, "quarantine");
  const retained = NodePath.join(root, "retained");
  const publicationHelper = async () =>
    options.publicationHelper ??
    (await nativeFilePublicationHelper(options.filePublicationHelperPath));
  const hook = (point: Parameters<NonNullable<OverleafStateStoreHooks["at"]>>[0], file: string) =>
    options.hooks?.at?.(point, file) ?? Promise.resolve();
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
  const volumeUuid: OverleafVolumeIdentityResolver =
    options.volumeUuid ??
    (async (path) => {
      const read = await platformFileIdentity.readVolume(path);
      if (read.volume === null)
        await runPromise(
          Effect.logWarning("Could not read the identity of an Overleaf checkout's disk", {
            reason: read.reason,
          }),
        );
      return read.volume;
    });

  const io = <A>(operation: OverleafStateIoError["operation"], run: () => Promise<A>) =>
    Effect.tryPromise({
      try: run,
      catch: (cause) => new OverleafStateIoError({ operation, cause }),
    });

  // One writer at a time inside this process; the lease excludes other processes.
  // Every mutation runs uninterruptibly while holding this permit, so an
  // interrupted caller cannot leave a filesystem write running after another
  // writer has started, and shutdown cannot release the lease mid-write.
  const writes = yield* Semaphore.make(1);
  const leasePath = NodePath.join(root, "lease.sqlite");
  let lease: {
    readonly scope: Scope.Closeable;
    readonly root: { dev: string; ino: string };
    readonly file: { dev: string; ino: string };
  } | null = null;
  const releaseLease = Effect.suspend(() => {
    const held = lease;
    lease = null;
    return held === null ? Effect.void : Scope.close(held.scope, Exit.void);
  });
  yield* Effect.addFinalizer(() => writes.withPermits(1)(releaseLease));

  const acquireLease = Effect.gen(function* () {
    yield* io("prepare-directory", async () => {
      for (const directory of [root, connections, receipts, quarantine])
        if (!(await privateDirectory(directory, userId, publicationHelper)))
          throw new Error("Overleaf state directory is not private.");
    });
    // Record which file SQLite is about to open. Create it first (never
    // following a link) so there is an identity to record.
    const before = yield* io("acquire-lease", async () => {
      const handle = await NodeFSP.open(
        leasePath,
        NodeFS.constants.O_CREAT | NodeFS.constants.O_WRONLY | NodeFS.constants.O_NOFOLLOW,
        0o600,
      );
      await handle.close();
      return { root: await directoryIdentity(root), file: await leaseFileIdentity() };
    });
    const scope = yield* Scope.make();
    yield* Effect.gen(function* () {
      const context = yield* Layer.buildWithScope(
        NodeSqliteClient.layer({ filename: leasePath }),
        scope,
      );
      const sql = Context.get(context, SqlClient.SqlClient);
      yield* sql`PRAGMA busy_timeout = 0`;
      // The first write takes an exclusive lock that this connection keeps
      // until it closes. The kernel releases it if the process dies.
      yield* sql`PRAGMA locking_mode = EXCLUSIVE`;
      yield* sql`CREATE TABLE IF NOT EXISTS overleaf_lease (id INTEGER PRIMARY KEY CHECK (id = 1), acquired_at INTEGER NOT NULL)`;
      const now = yield* Clock.currentTimeMillis;
      yield* sql`INSERT OR REPLACE INTO overleaf_lease (id, acquired_at) VALUES (1, ${now})`;
    }).pipe(
      Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
      Effect.mapError((error) =>
        SqlError.isSqlError(error) && error.reason._tag === "LockTimeoutError"
          ? new OverleafStateLockedError()
          : new OverleafStateIoError({ operation: "acquire-lease", cause: error }),
      ),
    );
    // If the file was replaced while SQLite opened and locked it, the lock may
    // be on a file nobody else will check; give it up rather than trust it.
    const identities = yield* io("acquire-lease", async () => {
      await NodeFSP.chmod(leasePath, 0o600);
      const after = { root: await directoryIdentity(root), file: await leaseFileIdentity() };
      if (
        after.root.dev !== before.root.dev ||
        after.root.ino !== before.root.ino ||
        after.file.dev !== before.file.dev ||
        after.file.ino !== before.file.ino
      )
        throw new Error("Overleaf lease file was replaced during acquisition.");
      return after;
    }).pipe(Effect.onError(() => Scope.close(scope, Exit.void)));
    lease = { scope, ...identities };
    // Only this process writes here now: temporaries from a dead writer are orphans.
    yield* io("prepare-directory", async () => {
      for (const directory of [connections, receipts]) {
        const entries = await NodeFSP.readdir(directory, { recursive: true });
        for (const entry of entries)
          if (NodePath.basename(entry).endsWith(".tmp"))
            await NodeFSP.rm(NodePath.join(directory, entry), { force: true });
      }
    });
  });
  const leaseFileIdentity = async () => {
    const stat = await NodeFSP.lstat(leasePath, { bigint: true });
    if (!stat.isFile()) throw new Error("Overleaf lease is not a regular file.");
    return { dev: String(stat.dev), ino: String(stat.ino) };
  };
  /**
   * Reacquire when the locked file/state root is replaced or another process could lock its
   * successor. A swap between this check and the write remains outside this protection.
   */
  const ensureLease = Effect.gen(function* () {
    const held = lease;
    if (held !== null) {
      const current = yield* Effect.promise(async () => {
        try {
          return { root: await directoryIdentity(root), file: await leaseFileIdentity() };
        } catch {
          return null;
        }
      });
      if (
        current !== null &&
        current.root.dev === held.root.dev &&
        current.root.ino === held.root.ino &&
        current.file.dev === held.file.dev &&
        current.file.ino === held.file.ino
      )
        return;
      yield* releaseLease;
    }
    yield* acquireLease;
  });
  /**
   * Re-check on every write: a folder can become sync-managed after the lease
   * was taken. Windows registrations are not in config files, so the helper
   * answers for the state root; an absent root is checked when it is created.
   */
  const cloudGuard = Effect.tryPromise({
    try: async () => {
      if (await overleafCloudRoot(root)) return true;
      if (HostProcess.Platform.defaultValue() !== "win32") return false;
      const helper = await publicationHelper();
      if (!helper) return false;
      return (await windowsNativeFile(root, "private", helper)).syncManaged === true;
    },
    catch: (cause) => new OverleafStateIoError({ operation: "prepare-directory", cause }),
  }).pipe(
    Effect.flatMap((managed) =>
      managed
        ? Effect.fail(new OverleafRetentionUnavailableError({ reason: "sync-managed-folder" }))
        : Effect.void,
    ),
  );
  const withLease = <A, E>(effect: Effect.Effect<A, E>) =>
    writes.withPermits(1)(
      Effect.uninterruptible(cloudGuard.pipe(Effect.andThen(ensureLease), Effect.andThen(effect))),
    );
  const admitWritable: OverleafStateStore["Service"]["admitWritable"] = withLease(Effect.void);

  /** Writes a complete, synced temporary next to `file`. */
  const writeTemporary = async (file: string, contents: string) => {
    const temporary = NodePath.join(
      NodePath.dirname(file),
      `.${NodePath.basename(file)}.${NodeCrypto.randomUUID()}.tmp`,
    );
    const handle = await NodeFSP.open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(contents);
      await hook("temporary-written", file);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await hook("temporary-synced", file);
    return temporary;
  };
  /** Replaces `file` atomically, then makes the rename durable. */
  const replaceDurably = async (file: string, contents: string) => {
    const temporary = await writeTemporary(file, contents);
    try {
      await hook("before-publish", file);
      await replaceByRename(temporary, file);
    } catch (error) {
      // A temporary left by a crash is removed at the next lease acquisition.
      await NodeFSP.rm(temporary, { force: true });
      throw error;
    }
    await hook("published", file);
    await syncDirectory(NodePath.dirname(file));
  };
  /** Publishes `file` only if nothing exists there yet. */
  const createDurably = async (file: string, contents: string): Promise<boolean> => {
    const temporary = await writeTemporary(file, contents);
    try {
      await hook("before-publish", file);
      await NodeFSP.link(temporary, file);
    } catch (error) {
      if (errorCode(error) === "EEXIST") return false;
      throw error;
    } finally {
      await NodeFSP.rm(temporary, { force: true });
    }
    await hook("published", file);
    await syncDirectory(NodePath.dirname(file));
    return true;
  };

  const connectionFile = (connectionId: string) => {
    if (!isServerId(connectionId)) throw new Error("Invalid connection id.");
    return NodePath.join(connections, `${connectionId}.json`);
  };
  const receiptFile = (connectionId: string, requestId: string) => {
    if (!isServerId(connectionId) || !isServerId(requestId)) throw new Error("Invalid id.");
    return NodePath.join(receipts, connectionId, `${requestId}.json`);
  };

  const readConnection: OverleafStateStore["Service"]["readConnection"] = (connectionId) =>
    io("read", async (): Promise<OverleafConnectionRead> => {
      let text: string;
      try {
        text = await NodeFSP.readFile(connectionFile(connectionId), "utf8");
      } catch (error) {
        if (errorCode(error) === "ENOENT") return { _tag: "missing" };
        throw error;
      }
      // The current version, or an older one upgraded in memory.
      const decoded = decodeOverleafConnectionDocument(text);
      if (decoded !== null) {
        // A document filed under another name is not this connection's state.
        if (decoded.connectionId !== connectionId)
          return { _tag: "corrupt", shows: unreadableShows(decoded) };
        return { _tag: "ready", document: decoded };
      }
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch {
        return { _tag: "corrupt", shows: unreadableShows(undefined) };
      }
      const version = objectField(value, "schemaVersion");
      // A newer version is another release's; an older one that does not upgrade is damaged.
      return {
        _tag:
          typeof version === "number" && version > OVERLEAF_CONNECTION_SCHEMA_VERSION
            ? "unsupported"
            : "corrupt",
        shows: unreadableShows(value),
      };
    });

  const listConnections: OverleafStateStore["Service"]["listConnections"] = io("list", async () => {
    const entries = await NodeFSP.readdir(connections).catch((error: unknown) => {
      if (errorCode(error) === "ENOENT") return [];
      throw error;
    });
    return entries
      .filter((entry) => entry.endsWith(".json") && !entry.startsWith("."))
      .map((entry) => entry.slice(0, -".json".length))
      .filter((id) => isServerId(id))
      .sort();
  });

  const requireValid = (record: "connection" | "receipt", value: unknown) =>
    (
      record === "connection"
        ? Exit.isSuccess(validateConnection(value))
        : Exit.isSuccess(validateReceipt(value))
    )
      ? Effect.void
      : Effect.fail(new OverleafRecordInvalidError({ record }));

  const createConnection: OverleafStateStore["Service"]["createConnection"] = (document) =>
    withLease(
      Effect.gen(function* () {
        yield* requireValid("connection", document);
        const created = yield* io("write", () =>
          createDurably(connectionFile(document.connectionId), encodeConnection(document)),
        );
        if (!created)
          return yield* new OverleafConnectionExistsError({
            connectionId: document.connectionId,
          });
      }),
    );

  const replaceConnection: OverleafStateStore["Service"]["replaceConnection"] = (input) =>
    withLease(
      Effect.gen(function* () {
        const connectionId = input.next.connectionId;
        yield* requireValid("connection", input.next);
        const current = yield* readConnection(connectionId);
        if (current._tag !== "ready")
          return yield* new OverleafConnectionUnavailableError({
            connectionId,
            condition: current._tag,
          });
        if (current.document.revision !== input.expectedRevision)
          return yield* new OverleafConnectionStaleError({
            connectionId,
            expectedRevision: input.expectedRevision,
            actualRevision: current.document.revision,
          });
        const now = yield* Clock.currentTimeMillis;
        const violation = overleafTransitionViolation(current.document, input.next, now);
        if (violation !== null)
          return yield* new OverleafTransitionRejectedError({ connectionId, violation });
        yield* io("write", () =>
          replaceDurably(connectionFile(connectionId), encodeConnection(input.next)),
        );
      }),
    );

  const quarantineConnection: OverleafStateStore["Service"]["quarantineConnection"] = (
    connectionId,
    options,
  ) =>
    withLease(
      Effect.gen(function* () {
        const current = yield* readConnection(connectionId);
        if (current._tag === "ready" || current._tag === "missing")
          return yield* new OverleafConnectionUnavailableError({
            connectionId,
            condition: current._tag === "ready" ? "valid" : "missing",
          });
        const rule = unreadableSetAside(current);
        if (rule === "held" || (rule === "confirm" && options?.acceptUnfinished !== true))
          return yield* new OverleafConnectionUnavailableError({
            connectionId,
            condition: "unfinished",
          });
        const now = yield* Clock.currentTimeMillis;
        return yield* io("quarantine", async () => {
          const name = `${connectionId}.${now}.${NodeCrypto.randomUUID()}.json`;
          await NodeFSP.rename(connectionFile(connectionId), NodePath.join(quarantine, name));
          await syncDirectory(quarantine);
          await syncDirectory(connections);
          return name;
        });
      }),
    );

  /** A receipt filed under another request's name is not that request's receipt. */
  const readReceipt = (file: string, connectionId: string, requestId: string) =>
    io("read", async () => {
      const decoded = decodeReceipt(await NodeFSP.readFile(file, "utf8"));
      if (
        Exit.isFailure(decoded) ||
        decoded.value.connectionId !== connectionId ||
        decoded.value.requestId !== requestId
      )
        throw new Error("Unreadable Overleaf request receipt.");
      return decoded.value;
    });

  const beginReceipt: OverleafStateStore["Service"]["beginReceipt"] = (receipt) =>
    withLease(
      Effect.gen(function* () {
        yield* requireValid("receipt", receipt);
        const file = yield* io("write", async () => {
          const file = receiptFile(receipt.connectionId, receipt.requestId);
          if (!(await privateDirectory(NodePath.dirname(file), userId, publicationHelper)))
            throw new Error("Overleaf receipt directory is not private.");
          return file;
        });
        const created = yield* io("write", () => createDurably(file, encodeReceipt(receipt)));
        if (created) return { _tag: "created" as const };
        const existing = yield* readReceipt(file, receipt.connectionId, receipt.requestId);
        if (existing.kind !== receipt.kind || existing.payloadDigest !== receipt.payloadDigest)
          return yield* new OverleafRequestReusedError({
            connectionId: receipt.connectionId,
            requestId: receipt.requestId,
          });
        return { _tag: "existing" as const, receipt: existing };
      }),
    );

  const finishReceipt: OverleafStateStore["Service"]["finishReceipt"] = (input) =>
    withLease(
      Effect.gen(function* () {
        const file = yield* io("write", async () =>
          receiptFile(input.connectionId, input.requestId),
        );
        const existing = yield* readReceipt(file, input.connectionId, input.requestId);
        // A terminal receipt is final; a second terminal status cannot replace it.
        if (existing.status !== "running") {
          if (existing.status === input.status && existing.resultCategory === input.resultCategory)
            return;
          return yield* new OverleafRequestReusedError({
            connectionId: input.connectionId,
            requestId: input.requestId,
          });
        }
        const finished: OverleafOperationReceipt = {
          ...existing,
          status: input.status,
          resultCategory: input.resultCategory,
          updatedAt: DateTime.formatIso(yield* DateTime.now),
        };
        yield* requireValid("receipt", finished);
        yield* io("write", () => replaceDurably(file, encodeReceipt(finished)));
      }),
    );

  const locateRetention = Effect.fnUntraced(function* (
    input: Parameters<OverleafStateStore["Service"]["prepareRetention"]>[0],
  ) {
    const located = yield* io("prepare-retention", () => {
      if (!isServerId(input.connectionId) || !isServerId(input.environmentId))
        throw new Error("Invalid connection or environment id.");
      return locateOverleafRetention({
        stateRetained: retained,
        environmentId: input.environmentId,
        connectionId: input.connectionId,
        checkoutRoot: input.checkoutRoot,
        userId,
        publicationHelper: input.publicationHelper,
        expected: input.expected,
        volumeUuid,
      });
    });
    if (located._tag === "refused")
      return yield* new OverleafRetentionUnavailableError({ reason: located.reason });
    return { directory: located.directory, identity: located.identity };
  });
  const prepareRetention: OverleafStateStore["Service"]["prepareRetention"] = (input) =>
    withLease(locateRetention(input));

  return OverleafStateStore.of({
    readConnection,
    listConnections,
    admitWritable,
    createConnection,
    replaceConnection,
    quarantineConnection,
    beginReceipt,
    finishReceipt,
    prepareRetention,
    findRetention: locateRetention,
  });
});

/** @public */
export const layer = Layer.effect(
  OverleafStateStore,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    return yield* make({
      root: NodePath.join(config.stateDir, "overleaf"),
      filePublicationHelperPath: config.filePublicationHelperPath,
    });
  }),
);
