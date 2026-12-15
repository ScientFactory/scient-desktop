// @effect-diagnostics nodeBuiltinImport:off
/** Durable intent, exact-object retention and bounded compensation under native ownership. */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type { ScientOverleafFilesystemRefusalReason } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  bindNativeFilePublication,
  removeNativeRetainedEntry,
  bindNativeFilePublicationParent,
  observedDirectoryBinding,
  nativeFilePublicationCapabilities,
  hasNativeFileAuthority,
  ensureNativePrivateRetentionDirectory,
  withNativeFilePublicationLease,
  type NativeFileBinding,
  type NativeFileIdentity,
  type NativeFilePublicationLease,
  type NativeFileLeaseBinding,
  type NativeFilePublicationResult,
} from "./NativeFilePublication.ts";

import { windowsFileIdentity, windowsNativeFile } from "./WindowsNativeFile.ts";
import { runWindowsRetainedMutation } from "./WindowsRetainedFileMutation.ts";
import { isAbsentError as absent, isNodeError } from "./WorkspaceFileErrors.ts";

const Identity = Schema.Struct({ dev: Schema.String, ino: Schema.String });
const Binding = Schema.Struct({
  rootPath: Schema.String,
  parentRelativePath: Schema.String,
  recordPath: Schema.String,
  rootIdentity: Identity,
  parentIdentity: Identity,
  recordIdentity: Identity,
});
const LegacyJournal = Schema.Struct({
  version: Schema.Literal(1),
  target: Schema.String,
  expected: Schema.NullOr(Schema.String),
  desired: Schema.NullOr(Schema.String),
  mechanism: Schema.Literals(["exchange", "move-aside"]),
  phase: Schema.Literals([
    "preparing",
    "prepared",
    "displaced",
    "installing",
    "installed",
    "restoring",
    "returning-newer",
    "done",
  ]),
  installBoundary: Schema.optionalKey(Schema.Literal(true)),
  stagedIdentity: Schema.NullOr(Identity),
  restoreSlot: Schema.NullOr(Identity),
  restoreTarget: Schema.NullOr(Identity),
  restoreSlotRevision: Schema.NullOr(Schema.String),
  restoreTargetRevision: Schema.NullOr(Schema.String),
  rounds: Schema.Number,
  visibleRetentionPath: Schema.NullOr(Schema.String),
  outcome: Schema.NullOr(Schema.Literals(["done", "skipped", "attention"])),
});
const Journal = Schema.Struct({
  version: Schema.Literal(2),
  mutationId: Schema.String,
  target: Schema.String,
  requestedPath: Schema.optionalKey(Schema.String),
  requestedDestination: Schema.optionalKey(Schema.String),
  expectedMutationEpoch: Schema.optionalKey(Schema.String),
  publicationEpoch: Schema.optionalKey(Schema.String),
  destination: Schema.NullOr(Schema.String),
  kind: Schema.Literals(["write", "create", "rename", "delete", "prune"]),
  condition: Schema.Literals(["revision", "unguarded", "absent"]),
  publication: Schema.Literals(["exchange", "create", "capture"]),
  expected: Schema.NullOr(Schema.String),
  desired: Schema.NullOr(Schema.String),
  executable: Schema.Boolean,
  guardMaxBytes: Schema.NullOr(Schema.Number),
  /** Files published together with this one; see `RetainedMutationInput.peerGuards`. */
  peerGuards: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        path: Schema.String,
        revision: Schema.NullOr(Schema.String),
        directory: Schema.optionalKey(Schema.Literal(true)),
        only: Schema.optionalKey(Schema.Array(Schema.String)),
      }),
    ),
  ),
  binding: Schema.NullOr(Binding),
  destinationBinding: Schema.NullOr(Binding),
  /**
   * Change time (nanoseconds) of the target's folder just before a create's native
   * call. A create leaves no trace in this record's folder, so recovery reads it here.
   */
  parentChange: Schema.optionalKey(Schema.String),
  phase: Schema.Literals([
    "preparing",
    "prepared",
    "publishing",
    "displaced",
    "installing",
    "installed",
    "restoring",
    "done",
  ]),
  installBoundary: Schema.Literal(true),
  stagedIdentity: Schema.NullOr(Identity),
  capturedIdentity: Schema.NullOr(Identity),
  provisionalIdentity: Schema.NullOr(Identity),
  publishedIdentity: Schema.NullOr(Identity),
  publishedRevision: Schema.NullOr(Schema.String),
  currentRevision: Schema.NullOr(Schema.String),
  sourceMutation: Schema.optionalKey(Schema.Boolean),
  failure: Schema.NullOr(
    Schema.Literals(["revision", "exists", "target", "unavailable", "recovery"]),
  ),
  visibleRetentionPath: Schema.NullOr(Schema.String),
  retainedAt: Schema.Number,
  generation: Schema.Number,
  discarded: Schema.Array(Schema.String),
  /**
   * Copies a discard is removing: written (with `discarded`) before the first
   * removal and dropped once the copy and its view are gone and synced, so a
   * discard a crash interrupts is found and finished (`settle`).
   */
  discarding: Schema.optionalKey(
    Schema.Array(Schema.Literals(["slot", "retained", "provisional"])),
  ),
  reviewedBinding: Schema.NullOr(Binding),
  reviewedRevision: Schema.NullOr(Schema.String),
  outcome: Schema.NullOr(Schema.Literals(["done", "skipped", "attention"])),
});
const StagedCreateJournal = Schema.Struct({
  ...Journal.fields,
  publication: Schema.Literal("staged-create"),
  createStageName: Schema.String.check(Schema.isPattern(/^\.scient-overleaf-apply-[a-f0-9]{64}$/u)),
  createStageIdentity: Schema.NullOr(Identity),
});
export const WindowsJournal = Schema.Struct({
  ...Journal.fields,
  publication: Schema.Literals(["windows-move-install", "windows-stage-create", "windows-capture"]),
  originalIdentity: Schema.NullOr(Identity),
  stageName: Schema.String,
  originalSecurity: Schema.Literal("original-security"),
  originalDescriptor: Schema.NullOr(Schema.String),
  /** Recorded before the restriction runs; recovery restores policy only then. */
  restrictedOriginal: Schema.optionalKey(Schema.Boolean),
  nativeFailure: Schema.optionalKey(
    Schema.Struct({ operation: Schema.String, code: Schema.Number, outcome: Schema.String }),
  ),
});
export type WindowsRetainedRecord = typeof WindowsJournal.Type;
export type AnyRetainedRecord =
  | typeof Journal.Type
  | typeof StagedCreateJournal.Type
  | WindowsRetainedRecord;
export type RetainedRecord = AnyRetainedRecord;
type PosixRetainedRecord = typeof Journal.Type | typeof StagedCreateJournal.Type;
const validateRecord = Schema.decodeUnknownSync(Schema.Union([Journal, StagedCreateJournal]));
export const decodeRetainedRecord = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Union([Journal, StagedCreateJournal, WindowsJournal, LegacyJournal]),
  ),
);

export type Identity = NativeFileIdentity;
export interface RetainedMutationInput {
  readonly cwd: string;
  readonly relativePath: string;
  readonly requestedPath?: string;
  readonly requestedDestination?: string;
  /** Server-generated private directory on the authorized parent's volume. */
  readonly retentionDirectory: string;
  readonly id: string;
  readonly mutationId?: string;
  readonly expectedRevision: string | null;
  /** undefined on recovery; null means deletion. */
  readonly bytes?: Uint8Array | null | undefined;
  readonly executable?: boolean;
  readonly expectedRootIdentity?: Identity;
  readonly visibleRetentionPath?: string;
  readonly nativePublicationHelper?: string;
  readonly kind?: "write" | "create" | "rename" | "delete" | "prune";
  readonly condition?: "revision" | "unguarded" | "absent";
  readonly destination?: string;
  readonly guardMaxBytes?: number;
  /**
   * Peer guards must hold when publication becomes visible and remain in crash records for
   * recovery. Null revision means absence, never directory/link; explicit directories may contain
   * only listed paths. Ancestor/path changes skip the group rather than publishing against stale
   * peers.
   */
  readonly peerGuards?: ReadonlyArray<{
    readonly path: string;
    readonly revision: string | null;
    readonly directory?: true;
    readonly only?: ReadonlyArray<string>;
  }>;
  readonly expectedMutationEpoch?: string;
  readonly retentionLimitBytes?: number | null;
  /** Internal ownership only; never accepted from a transport. */
  readonly binding?: NativeFileBinding;
  readonly destinationBinding?: NativeFileBinding;
  readonly lease?: NativeFilePublicationLease;
}
export interface RetainedMutationResult {
  readonly outcome: "done" | "skipped" | "attention";
  readonly recordDirectory: string;
  readonly retainedPath: string | null;
  readonly retainedRevision: string | null;
  readonly retainedIdentity: Identity | null;
  readonly mutationId?: string;
  readonly revision?: string | null;
  readonly currentRevision?: string | null;
  readonly failure?: "revision" | "exists" | "target" | "unavailable" | "recovery" | null;
  readonly retainedPaths?: ReadonlyArray<string>;
  readonly sourceMutation?: boolean;
  /** Exact epoch captured under the original publication fence; replay never refreshes it. */
  readonly publicationEpoch?: string;
}
export type MutationPoint =
  | "intent"
  | "restricted"
  | "captured"
  | "staged"
  | "create-staged"
  | "prepared"
  | "checked"
  | "called"
  | "displaced"
  | "install-intent"
  | "installed"
  | "restore-intent"
  | "restored"
  | "return-intent"
  | "returned"
  | "between-rounds"
  | "round-admitted"
  | "done";
export interface RetainedMutationHooks {
  readonly nativeProcess?: (processId: number | null) => void;
  readonly removal?: (when: "before" | "after", path: string) => Promise<void>;
  readonly at?: (point: MutationPoint) => Promise<void>;
}
/** Why a request was refused before anything changed, where a caller can say more. */
export type RetainedRefusal = "kept-folder-not-empty" | ScientOverleafFilesystemRefusalReason;
// @effect-diagnostics-next-line extendsNativeError:off - thrown from plain async filesystem code; apps/server/src/workspace/WorkspaceFileSystem.ts and 120+ throw sites build it positionally.
export class RetainedMutationError extends Error {
  readonly reason: "intent" | "unavailable" | "target" | "recovery";
  readonly recoveryId: string;
  readonly retainedPaths: ReadonlyArray<string>;
  readonly refusal: RetainedRefusal | undefined;
  constructor(
    reason: "intent" | "unavailable" | "target" | "recovery",
    message: string,
    recoveryId: string,
    retainedPaths: ReadonlyArray<string> = [],
    options?: ErrorOptions & { readonly refusal?: RetainedRefusal },
  ) {
    super(message, options);
    this.name = "RetainedMutationError";
    this.reason = reason;
    this.recoveryId = recoveryId;
    this.retainedPaths = retainedPaths;
    this.refusal = options?.refusal;
  }
}
export const bytesRevision = (bytes: Uint8Array) =>
  `sha256:${NodeCrypto.createHash("sha256").update(bytes).digest("hex")}`;
export const sameIdentity = (a: Identity | null | undefined, b: Identity | null | undefined) =>
  a != null && b != null && a.dev === b.dev && a.ino === b.ino;

/** Fresh discovery only; physical identity ordering is shared by aliases, nested roots and servers. */
export async function publicationLeaseBindings(
  helper: string,
  bindings: ReadonlyArray<NativeFileLeaseBinding>,
  privateDirectories: ReadonlyArray<string> = [],
): Promise<NativeFileLeaseBinding[]> {
  const parents = new Map<string, NativeFileLeaseBinding>();
  const identities = new Map<string, Identity>();
  const nativeParents = new Map<string, NativeFileLeaseBinding>();
  const expanded = new Set<string>();
  const keyFor = (identity: Identity) => `${identity.dev}:${identity.ino}`;
  const include = (binding: NativeFileLeaseBinding, mode: "shared" | "exclusive") => {
    const key = keyFor(binding.parentIdentity),
      previous = parents.get(key);
    if (!previous || mode === "exclusive")
      parents.set(key, binding.mode === mode ? binding : { ...binding, mode });
  };
  const identityFor = async (path: string) => {
    let identity = identities.get(path);
    if (!identity) {
      identity = await directoryIdentity(path, helper);
      identities.set(path, identity);
    }
    return identity;
  };
  const bindParent = async (path: string) => {
    let binding = nativeParents.get(path);
    if (!binding) {
      const identity = await identityFor(path);
      binding = await observedDirectoryBinding(helper, path);
      if (
        !sameIdentity(binding.rootIdentity, identity) ||
        !sameIdentity(binding.parentIdentity, identity)
      )
        throw new Error("Workspace directory binding changed.");
      nativeParents.set(path, binding);
    }
    return binding;
  };
  const expand = async (binding: NativeFileLeaseBinding, mode: "shared" | "exclusive") => {
    include(binding, mode);
    let parent = NodePath.join(binding.rootPath, binding.parentRelativePath);
    const volumeIdentity = binding.parentIdentity;
    while (!expanded.has(parent)) {
      expanded.add(parent);
      const next = NodePath.dirname(parent);
      if (next === parent || (await identityFor(next)).dev !== volumeIdentity.dev) break;
      include(await bindParent(next), "shared");
      parent = next;
    }
    if (!parents.has(keyFor(binding.rootIdentity))) {
      const root = await bindParent(binding.rootPath);
      if (!sameIdentity(root.parentIdentity, binding.rootIdentity))
        throw new Error("Workspace directory binding changed.");
      include(root, "shared");
    }
  };
  for (const binding of bindings) await expand(binding, binding.mode ?? "exclusive");
  // Completed records still own their private directory exclusively and every same-volume ancestor.
  for (const directory of privateDirectories)
    await expand(await bindParent(directory), "exclusive");
  return [...parents.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, binding]) => binding);
}
export const retainedFileNames = ["slot", "retained", "provisional"] as const;
export async function directoryIdentity(directory: string, helper?: string): Promise<Identity> {
  if (HostProcess.Platform.defaultValue() === "win32") {
    const identity = await windowsFileIdentity(directory, helper);
    if (!identity || identity.type !== "directory")
      throw new Error("Workspace directory binding changed.");
    return { dev: identity.dev, ino: identity.ino };
  }
  return hostDirectoryIdentity(directory);
}
/**
 * A directory's identity as the operating system reports it to Node, on every host: enough to
 * tell that a path still names the same directory a moment later. Plain reads and the workspace
 * epoch use it, so they never depend on the native helper; retained records and native
 * publication keep the helper's volume GUID and 128-bit file id.
 */
export async function hostDirectoryIdentity(directory: string): Promise<Identity> {
  const stat = await NodeFSP.lstat(directory, { bigint: true });
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new Error("Workspace directory binding changed.");
  // Windows reports 0 or all ones when a file system has no file id (some network shares give
  // every object 0); such an id can't tell that the folder stayed the same.
  if (
    HostProcess.Platform.defaultValue() === "win32" &&
    (stat.ino === 0n || stat.ino === 0xffff_ffff_ffff_ffffn)
  )
    throw new Error("This folder's file system gives it no stable identity.");
  return { dev: String(stat.dev), ino: String(stat.ino) };
}
export async function assertRootBinding(root: string, expected?: Identity, helper?: string) {
  if (expected && !sameIdentity(await directoryIdentity(root, helper), expected))
    throw new RetainedMutationError("target", "Workspace root identity changed.", "root-binding");
}
export async function fileIdentity(file: string, helper?: string): Promise<Identity | null> {
  if (HostProcess.Platform.defaultValue() === "win32") {
    const identity = await windowsFileIdentity(file, helper);
    return identity?.type === "file" ? { dev: identity.dev, ino: identity.ino } : null;
  }
  try {
    const stat = await NodeFSP.lstat(file, { bigint: true });
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    return { dev: String(stat.dev), ino: String(stat.ino) };
  } catch (e) {
    if (absent(e)) return null;
    throw e;
  }
}
/** Whole-file hashing is streaming; a prefix digest is never a manuscript CAS guard. */
/**
 * What stands at `path` below `root`, found without following any link: a link
 * anywhere on the way, or a special file, is `other`. A file where a folder on
 * the way should be means nothing can stand at `path`, but only if that file is
 * one of `planned`; any other file there is `other`.
 */
export async function peerEntry(
  root: string,
  path: string,
  planned: ReadonlySet<string>,
): Promise<
  | { readonly kind: "absent" | "directory" | "other" }
  | { readonly kind: "file"; readonly revision: string | null }
> {
  const segments = path.split("/");
  let current = root;
  for (const [index, segment] of segments.entries()) {
    current = NodePath.join(current, segment);
    const stat = await NodeFSP.lstat(current).catch((e: unknown) => {
      if (absent(e)) return null;
      throw e;
    });
    if (stat === null) return { kind: "absent" };
    if (stat.isSymbolicLink()) return { kind: "other" };
    if (index < segments.length - 1) {
      if (stat.isDirectory()) continue;
      return planned.has(segments.slice(0, index + 1).join("/"))
        ? { kind: "absent" }
        : { kind: "other" };
    }
    if (stat.isDirectory()) return { kind: "directory" };
    if (!stat.isFile()) return { kind: "other" };
    return { kind: "file", revision: await fileRevision(current) };
  }
  return { kind: "other" };
}
/**
 * Whether the folder `path` below `root` holds no file but those in `only`:
 * folders, empty ones included, may lead anywhere; any other file, link or
 * special entry fails. Links are never followed.
 */
export async function holdsOnly(root: string, path: string, only: ReadonlyArray<string>) {
  const allowed = new Set(only);
  const pending = [path];
  // Bounded: a folder the group empties holds its files and some folders, not a tree.
  let seen = 0;
  for (let folder = pending.pop(); folder !== undefined; folder = pending.pop()) {
    const entries = await NodeFSP.readdir(NodePath.join(root, folder), { withFileTypes: true });
    seen += entries.length;
    if (seen > allowed.size + 10_000) return false;
    for (const entry of entries) {
      const name = `${folder}/${entry.name}`;
      if (entry.isDirectory()) pending.push(name);
      else if (!(entry.isFile() && allowed.has(name))) return false;
    }
  }
  return true;
}
export async function fileRevision(file: string): Promise<string | null> {
  let handle;
  try {
    const named = await NodeFSP.lstat(file);
    if (!named.isFile() || named.isSymbolicLink()) return null;
    handle = await NodeFSP.open(
      file,
      NodeFS.constants.O_RDONLY |
        (NodeFS.constants.O_NOFOLLOW ?? 0) |
        (NodeFS.constants.O_NONBLOCK ?? 0),
    );
    if (!(await handle.stat()).isFile()) return null;
    const hash = NodeCrypto.createHash("sha256"),
      buffer = Buffer.alloc(256 * 1024);
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      hash.update(buffer.subarray(0, bytesRead));
    }
    return `sha256:${hash.digest("hex")}`;
  } catch (e) {
    if (absent(e) || (e as NodeJS.ErrnoException).code === "ELOOP") return null;
    throw e;
  } finally {
    await handle?.close();
  }
}

/**
 * Only text saves guard a write by its first MiB. They may replace UTF-8 text only: the editor
 * shows any other file decoded or not at all, so its text written back would change the bytes.
 */
export const replacesTextOnly = (intent: {
  readonly kind?: RetainedMutationInput["kind"];
  readonly guardMaxBytes?: number | undefined;
}) => intent.kind === "write" && intent.guardMaxBytes !== undefined;

/** Whether a text save may replace a file: all of it was read, it has no NUL and is UTF-8. */
export const replaceableText = (
  snapshot: { readonly byteLength: number; readonly binary: boolean; readonly utf8?: boolean },
  maxBytes: number,
) => snapshot.utf8 === true && !snapshot.binary && snapshot.byteLength <= maxBytes;

/** `text` also decodes the bytes as UTF-8, for a text save that may replace them. */
export async function inspectGuardedFile(
  file: string,
  maxBytes?: number,
  helper?: string,
  text = false,
) {
  let handle;
  try {
    handle = await NodeFSP.open(
      file,
      NodeFS.constants.O_RDONLY |
        (NodeFS.constants.O_NOFOLLOW ?? 0) |
        (NodeFS.constants.O_NONBLOCK ?? 0),
    );
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile()) return null;
    const hash = NodeCrypto.createHash("sha256"),
      leading = NodeCrypto.createHash("sha256"),
      buffer = Buffer.alloc(64 * 1024);
    const limit = maxBytes ?? Number.MAX_SAFE_INTEGER,
      leadingLimit = maxBytes ?? 1024 * 1024;
    let byteLength = 0,
      binary = false,
      utf8 = text;
    const decoder = new TextDecoder("utf-8", { fatal: true });
    while (byteLength <= limit) {
      const length = Math.min(buffer.length, limit + 1 - byteLength);
      if (length <= 0) break;
      const { bytesRead } = await handle.read(buffer, 0, length, null);
      if (!bytesRead) break;
      const chunk = buffer.subarray(0, bytesRead);
      hash.update(chunk);
      if (byteLength < leadingLimit)
        leading.update(chunk.subarray(0, Math.min(bytesRead, leadingLimit - byteLength)));
      binary ||= chunk.includes(0);
      if (utf8) {
        try {
          decoder.decode(chunk, { stream: true });
        } catch {
          utf8 = false;
        }
      }
      byteLength += bytesRead;
    }
    // A read the limit cut may end inside a character; only a whole file must end cleanly.
    if (utf8 && byteLength <= limit) {
      try {
        decoder.decode();
      } catch {
        utf8 = false;
      }
    }
    const after = await handle.stat({ bigint: true });
    if (
      stat.dev !== after.dev ||
      stat.ino !== after.ino ||
      stat.size !== after.size ||
      stat.mtimeNs !== after.mtimeNs ||
      stat.ctimeNs !== after.ctimeNs
    )
      throw new RetainedMutationError(
        "target",
        "The descriptor changed during revision inspection.",
        "revision-inspection",
      );
    return {
      identity:
        HostProcess.Platform.defaultValue() === "win32"
          ? (await fileIdentity(file, helper))!
          : { dev: String(stat.dev), ino: String(stat.ino) },
      byteLength,
      binary,
      ...(text ? { utf8 } : {}),
      revision: `sha256:${hash.digest("hex")}`,
      leadingRevision: `sha256:${leading.digest("hex")}`,
      /** The descriptor's metadata for the bytes just hashed. */
      stat: after,
    };
  } catch (cause) {
    if (absent(cause) || (cause as NodeJS.ErrnoException).code === "ELOOP") return null;
    throw cause;
  } finally {
    await handle?.close();
  }
}
/** Whether every file published together with one still stands as its group expects. */
export async function peersIntact(
  cwd: string,
  target: string,
  peerGuards: NonNullable<RetainedMutationInput["peerGuards"]>,
) {
  const planned = new Set([
    NodePath.relative(cwd, target).replaceAll(NodePath.sep, "/"),
    ...peerGuards.map((peer) => peer.path),
  ]);
  for (const peer of peerGuards) {
    const entry = await peerEntry(cwd, peer.path, planned);
    if (peer.revision !== null) {
      if (entry.kind !== "file" || entry.revision !== peer.revision) return false;
    } else if (entry.kind === "directory") {
      if (!peer.directory || (peer.only && !(await holdsOnly(cwd, peer.path, peer.only))))
        return false;
    } else if (entry.kind !== "absent") return false;
  }
  return true;
}
async function leadingFileRevision(file: string, maxBytes = 1024 * 1024): Promise<string> {
  const snapshot = await inspectGuardedFile(file, maxBytes);
  if (!snapshot) throw new Error("Captured entry is not a regular file.");
  return snapshot.leadingRevision;
}
export async function syncDirectory(directory: string) {
  // Win32 has no supported directory FlushFileBuffers; files are flushed before rename.
  if (HostProcess.Platform.defaultValue() === "win32") return;
  const handle = await NodeFSP.open(directory, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
/** Windows refuses to replace a file another program briefly holds open (indexers, antivirus). */
export async function replaceByRename(from: string, to: string, rename = NodeFSP.rename) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await rename(from, to);
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException).code ?? "";
      if (
        HostProcess.Platform.defaultValue() !== "win32" ||
        attempt >= 4 ||
        !["EPERM", "EACCES", "EBUSY"].includes(code)
      )
        throw cause;
      await NodeTimersPromises.setTimeout(50 * 2 ** attempt);
    }
  }
}
/** A save's temporary file beside its target: `.<name>.<uuid>.scient-tmp`, as every release names it. */
const PLAIN_TEMPORARY =
  /^\.(.+)\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.scient-tmp$/u;
/** A name holds 255 UTF-8 bytes on Linux, 255 characters on APFS, 255 UTF-16 units on Windows and HFS+ (NFD). */
const PLAIN_TEMPORARY_PREFIX_LIMIT = 255 - ".".length - ".".length - 36 - ".scient-tmp".length;
const fitsPrefix = (prefix: string, limit: number) =>
  Buffer.byteLength(prefix) <= limit && prefix.normalize("NFD").length <= limit;
/** The whole name when it fits, else its start and a digest of all of it, so no two names share one. */
const plainTemporaryPrefix = (basename: string) => {
  if (fitsPrefix(basename, PLAIN_TEMPORARY_PREFIX_LIMIT)) return basename;
  const digest = `~${NodeCrypto.createHash("sha256").update(basename).digest("hex").slice(0, 16)}`;
  let prefix = "";
  for (const char of basename) {
    if (!fitsPrefix(prefix + char, PLAIN_TEMPORARY_PREFIX_LIMIT - digest.length)) break;
    prefix += char;
  }
  return prefix + digest;
};
export const plainTemporaryName = (basename: string) =>
  `.${plainTemporaryPrefix(basename)}.${NodeCrypto.randomUUID()}.scient-tmp`;
export const isPlainTemporaryName = (name: string) => PLAIN_TEMPORARY.test(name);
/** Whether `name` is a temporary file of a save of `basename`, by this release or an earlier one. */
export const isPlainTemporaryOf = (name: string, basename: string) => {
  const prefix = PLAIN_TEMPORARY.exec(name)?.[1];
  return prefix === basename || prefix === plainTemporaryPrefix(basename);
};
export async function durableJson(file: string, value: unknown) {
  const temporary = `${file}.tmp`;
  const handle = await NodeFSP.open(
    temporary,
    NodeFS.constants.O_WRONLY |
      NodeFS.constants.O_CREAT |
      NodeFS.constants.O_TRUNC |
      (NodeFS.constants.O_NOFOLLOW ?? 0),
    0o600,
  );
  try {
    await handle.writeFile(JSON.stringify(value));
    await handle.sync();
  } finally {
    await handle.close();
  }
  await replaceByRename(temporary, file);
  await syncDirectory(NodePath.dirname(file));
}
export async function assertPrivateRetention(directory: string, helper?: string) {
  if (HostProcess.Platform.defaultValue() === "win32") {
    const info = await windowsNativeFile(directory, "private", helper);
    if (info.code === 2 || info.code === 3)
      throw Object.assign(new Error("Missing private directory."), { code: "ENOENT" });
    if (info.code !== 0 || info.syncManaged)
      throw new RetainedMutationError(
        "unavailable",
        "Retention must be private and outside sync management.",
        "storage",
      );
  }
  if (!NodePath.isAbsolute(directory) || (await NodeFSP.realpath(directory)) !== directory)
    throw new RetainedMutationError(
      "unavailable",
      "Retention must be a canonical host-private directory.",
      "storage",
    );
  const stat = await NodeFSP.lstat(directory);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    (process.getuid && stat.uid !== process.getuid()) ||
    (HostProcess.Platform.defaultValue() !== "win32" && (stat.mode & 0o077) !== 0)
  )
    throw new RetainedMutationError(
      "unavailable",
      "Retention directory is not private to the server owner.",
      "storage",
    );
}
export async function prepareRetainedDirectory(retention: string, id: string, helper: string) {
  if (!/^[a-zA-Z0-9_-]{1,100}$/u.test(id))
    throw new RetainedMutationError("intent", "Invalid retained mutation identity.", id);
  await assertPrivateRetention(retention, helper);
  const directory = NodePath.join(retention, id);
  try {
    await assertPrivateRetention(directory, helper);
  } catch (cause) {
    if (!isNodeError(cause, "ENOENT")) throw cause;
    const prepared = await ensureNativePrivateRetentionDirectory(helper, directory);
    if (prepared !== directory)
      throw new RetainedMutationError(
        "target",
        "Retained directory authority changed during creation.",
        id,
      );
    await assertPrivateRetention(directory, helper);
  }
  return directory;
}
export async function retainedPaths(directory: string): Promise<string[]> {
  const paths: string[] = [];
  for (const leaf of retainedFileNames) {
    const file = NodePath.join(directory, leaf);
    try {
      await NodeFSP.lstat(file);
      paths.push(file);
    } catch (e) {
      if (!absent(e)) throw e;
    }
  }
  return paths;
}
export async function retainedStorageBytes(retention: string, helper?: string): Promise<number> {
  let total = 0;
  for (const entry of await NodeFSP.readdir(retention, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[a-zA-Z0-9_-]{1,100}$/u.test(entry.name)) continue;
    const directory = NodePath.join(retention, entry.name);
    await assertPrivateRetention(directory, helper);
    for (const file of await retainedPaths(directory)) total += (await NodeFSP.lstat(file)).size;
  }
  return total;
}
export async function readRetainedRecord(directory: string, helper?: string) {
  await assertPrivateRetention(directory, helper);
  return decodeRetainedRecord(
    await NodeFSP.readFile(NodePath.join(directory, "record.json"), "utf8"),
  );
}

export async function retainedMutationReceipt(
  directory: string,
  helper?: string,
): Promise<RetainedMutationResult | null> {
  const record = await readRetainedRecord(directory, helper);
  if (record.version !== 2 || record.phase !== "done") return null;
  return retainedReceipt(record, directory, helper);
}
/** A record's result, naming the `retained` copy (else the first one left) as the one kept. */
export async function retainedReceipt(
  record: RetainedRecord,
  directory: string,
  helper?: string,
): Promise<RetainedMutationResult> {
  const paths = await retainedPaths(directory);
  const kept = paths.find((path) => NodePath.basename(path) === "retained") ?? paths[0] ?? null;
  return {
    outcome: record.outcome ?? "attention",
    recordDirectory: directory,
    retainedPath: kept,
    retainedRevision: kept ? await fileRevision(kept) : null,
    retainedIdentity: kept ? await fileIdentity(kept, helper) : null,
    mutationId: record.mutationId,
    revision: record.publishedRevision,
    currentRevision: record.currentRevision,
    failure: record.failure,
    retainedPaths: paths,
    ...(record.sourceMutation === undefined ? {} : { sourceMutation: record.sourceMutation }),
    ...(record.publicationEpoch === undefined ? {} : { publicationEpoch: record.publicationEpoch }),
  };
}
/** Refuses a reused mutation id whose record holds a different intent. */
export function assertSameRetainedIntent(
  record: RetainedRecord,
  input: RetainedMutationInput,
  target: string,
  kind: RetainedRecord["kind"],
  condition: RetainedRecord["condition"],
  options: { readonly compareVisibleRetention: boolean },
) {
  if (
    record.mutationId !== (input.mutationId ?? input.id) ||
    record.target !== target ||
    record.destination !== (input.destination ?? null) ||
    record.kind !== kind ||
    record.condition !== condition ||
    record.expected !== input.expectedRevision ||
    record.executable !== (input.executable ?? false) ||
    record.guardMaxBytes !== (input.guardMaxBytes ?? null) ||
    JSON.stringify(record.peerGuards ?? []) !== JSON.stringify(input.peerGuards ?? []) ||
    (record.expectedMutationEpoch ?? null) !== (input.expectedMutationEpoch ?? null) ||
    (options.compareVisibleRetention &&
      record.visibleRetentionPath !== (input.visibleRetentionPath ?? null)) ||
    (input.bytes !== undefined &&
      record.desired !== (input.bytes === null ? null : bytesRevision(input.bytes)))
  )
    throw new RetainedMutationError(
      "intent",
      "Retained mutation id was reused with a different intent.",
      input.id,
    );
}
/** A hook point the caller may observe; the lease must be held on both sides of it. */
export const leasePoint =
  (lease: NativeFilePublicationLease, hooks: RetainedMutationHooks) =>
  async (name: MutationPoint) => {
    lease.assertHeld();
    await hooks.at?.(name);
    lease.assertHeld();
  };
export async function mutateRetainedFile(
  input: RetainedMutationInput,
  target: string,
  hooks: RetainedMutationHooks = {},
): Promise<RetainedMutationResult> {
  const helper = input.nativePublicationHelper;
  if (!helper)
    throw new RetainedMutationError(
      "unavailable",
      "Native file publication helper is unavailable; no fallback is permitted.",
      input.id,
    );
  const kind = input.kind ?? (input.bytes === null ? "delete" : "write"),
    condition = input.condition ?? (input.expectedRevision === null ? "absent" : "revision");
  const capabilities = await nativeFilePublicationCapabilities(helper, input.cwd);
  if (
    !hasNativeFileAuthority(capabilities) ||
    !capabilities.publicationLease ||
    !capabilities.exclusiveMove ||
    !capabilities.exclusiveLink
  )
    throw new RetainedMutationError(
      "unavailable",
      "This host has not qualified retained publication ownership.",
      input.id,
    );
  const parent = await bindNativeFilePublicationParent(
    helper,
    input.cwd,
    NodePath.relative(input.cwd, NodePath.dirname(target)),
  );
  const parentCapabilities = await nativeFilePublicationCapabilities(
    helper,
    NodePath.join(parent.rootPath, parent.parentRelativePath),
  );
  const creation =
    kind === "create" ||
    condition === "absent" ||
    (kind === "write" &&
      condition === "unguarded" &&
      (await fileIdentity(target, helper)) === null);
  if (
    (kind === "write" || kind === "create") &&
    !(creation
      ? (capabilities.atomicCreateMetadata && parentCapabilities.atomicCreateMetadata) ||
        (capabilities.windowsMoveInstall === true && parentCapabilities.windowsMoveInstall === true)
      : capabilities.atomicExchange || capabilities.windowsMoveInstall)
  ) {
    let previous;
    try {
      previous = await readRetainedRecord(
        NodePath.join(input.retentionDirectory, input.id),
        helper,
      );
    } catch (cause) {
      if (!absent(cause)) throw cause;
    }
    if (!previous) {
      if (kind !== "write" || condition === "absent" || input.bytes == null)
        throw new RetainedMutationError(
          "unavailable",
          "This host does not support the required atomic file publication operation.",
          input.id,
        );
      const publicationParent = parent;
      const qualifyNoop = async () => {
        const snapshot = await inspectGuardedFile(target, input.guardMaxBytes, helper);
        const current = await bindNativeFilePublicationParent(
          helper,
          publicationParent.rootPath,
          publicationParent.parentRelativePath,
        );
        return (
          snapshot !== null &&
          snapshot.revision === bytesRevision(input.bytes!) &&
          (condition !== "revision" || snapshot.revision === input.expectedRevision) &&
          (input.guardMaxBytes === undefined ||
            (snapshot.byteLength <= input.guardMaxBytes && !snapshot.binary)) &&
          sameIdentity(snapshot.identity, await fileIdentity(target, helper)) &&
          sameIdentity(current.rootIdentity, publicationParent.rootIdentity) &&
          sameIdentity(current.parentIdentity, publicationParent.parentIdentity)
        );
      };
      const noop = input.lease
        ? await qualifyNoop()
        : await withNativeFilePublicationLease(
            helper,
            await publicationLeaseBindings(helper, [publicationParent]),
            qualifyNoop,
            { mode: "exclusive" },
          );
      if (!noop)
        throw new RetainedMutationError(
          "unavailable",
          "New-byte publication was refused before retained admission or staging.",
          input.id,
        );
    }
  }
  const directory = await prepareRetainedDirectory(input.retentionDirectory, input.id, helper);
  const binding =
    input.binding ??
    (await bindNativeFilePublication(helper, {
      rootPath: input.cwd,
      parentRelativePath: NodePath.relative(input.cwd, NodePath.dirname(target)),
      recordPath: directory,
    }));
  if (binding.recordPath !== directory)
    throw new RetainedMutationError("target", "Retained record binding mismatch.", input.id);
  await assertRootBinding(binding.rootPath, input.expectedRootIdentity, helper);
  const destinationBinding =
    input.destinationBinding ??
    (input.destination
      ? await bindNativeFilePublication(helper, {
          rootPath: input.cwd,
          parentRelativePath: NodePath.relative(input.cwd, NodePath.dirname(input.destination)),
          recordPath: directory,
        })
      : undefined);
  const boundInput = { ...input, binding, ...(destinationBinding ? { destinationBinding } : {}) };
  if (input.lease) return run(boundInput, target, directory, input.lease, hooks);
  const bindings = await publicationLeaseBindings(
    helper,
    destinationBinding ? [binding, destinationBinding] : [binding],
    [directory],
  );
  return withNativeFilePublicationLease(
    helper,
    bindings,
    (lease) => run(boundInput, target, directory, lease, hooks),
    { mode: "exclusive" },
  );
}

async function run(
  input: RetainedMutationInput & { binding: NativeFileBinding },
  target: string,
  directory: string,
  lease: NativeFilePublicationLease,
  hooks: RetainedMutationHooks,
): Promise<RetainedMutationResult> {
  if (HostProcess.Platform.defaultValue() === "win32")
    return runWindowsRetainedMutation(input, target, directory, lease, hooks);
  const journalPath = NodePath.join(directory, "record.json"),
    slot = NodePath.join(directory, "slot"),
    retained = NodePath.join(directory, "retained"),
    provisional = NodePath.join(directory, "provisional");
  const point = leasePoint(lease, hooks);
  const kind = input.kind ?? (input.bytes === null ? "delete" : "write");
  const condition = input.condition ?? (input.expectedRevision === null ? "absent" : "revision");
  let record: PosixRetainedRecord;
  let previous;
  try {
    previous = await readRetainedRecord(directory);
  } catch (e) {
    if (!absent(e)) throw e;
  }
  if (previous?.version === 1) {
    // A legacy journal has no authority identities. Preserve all entries, never adopt a reused root/path.
    throw new RetainedMutationError(
      "recovery",
      "Legacy retained operation requires explicit recovery; its root binding is unknown.",
      input.id,
      await retainedPaths(directory),
    );
  }
  if (previous && "originalSecurity" in previous)
    throw new RetainedMutationError(
      "recovery",
      "Windows record requires its native host.",
      input.id,
    );
  if (previous) {
    record = previous;
    assertSameRetainedIntent(record, input, target, kind, condition, {
      compareVisibleRetention: true,
    });
  } else {
    if (input.bytes === undefined && !["rename", "delete", "prune"].includes(kind))
      throw new RetainedMutationError("recovery", "No durable intent to recover.", input.id);
    const entry = await NodeFSP.lstat(target).catch((e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") return null;
      throw e;
    });
    const publication =
      kind === "create" ||
      condition === "absent" ||
      (kind === "write" && condition === "unguarded" && entry === null)
        ? HostProcess.Platform.defaultValue() === "linux"
          ? "staged-create"
          : "create"
        : kind === "write"
          ? "exchange"
          : "capture";
    record = validateRecord({
      version: 2,
      mutationId: input.mutationId ?? input.id,
      target,
      ...(input.requestedPath ? { requestedPath: input.requestedPath } : {}),
      destination: input.destination ?? null,
      kind,
      condition,
      publication,
      ...(publication === "staged-create"
        ? {
            createStageName: `.scient-overleaf-apply-${NodeCrypto.createHash("sha256").update(directory).digest("hex")}`,
            createStageIdentity: null,
          }
        : {}),
      expected: input.expectedRevision,
      desired: input.bytes == null ? null : bytesRevision(input.bytes),
      executable: input.executable ?? false,
      guardMaxBytes: input.guardMaxBytes ?? null,
      ...(input.peerGuards ? { peerGuards: input.peerGuards } : {}),
      binding: input.binding,
      destinationBinding: input.destinationBinding ?? null,
      phase: "preparing",
      installBoundary: true,
      stagedIdentity: null,
      capturedIdentity: null,
      provisionalIdentity: null,
      publishedIdentity: null,
      publishedRevision: null,
      currentRevision: null,
      failure: null,
      visibleRetentionPath: input.visibleRetentionPath ?? null,
      retainedAt: await Effect.runPromise(Clock.currentTimeMillis),
      generation: 0,
      discarded: [],
      reviewedBinding: null,
      reviewedRevision: null,
      outcome: null,
    });
    if (input.requestedDestination)
      record = { ...record, requestedDestination: input.requestedDestination };
    record = {
      ...record,
      sourceMutation: false,
      ...(input.expectedMutationEpoch === undefined
        ? {}
        : { expectedMutationEpoch: input.expectedMutationEpoch }),
    };
  }
  const save = async (patch: Partial<PosixRetainedRecord>) => {
    lease.assertHeld();
    record = validateRecord({ ...record, ...patch, generation: record.generation + 1 });
    await durableJson(journalPath, record);
  };
  const result = () => retainedReceipt(record, directory);
  const finish = async (
    outcome: RetainedMutationResult["outcome"],
    failure: RetainedRecord["failure"] = null,
  ) => {
    if (record.publication === "staged-create") {
      const stage = NodePath.join(NodePath.dirname(target), record.createStageName);
      const identity = await fileIdentity(stage);
      if (identity !== null) {
        if (!sameIdentity(identity, record.createStageIdentity)) {
          outcome = "attention";
          failure = "recovery";
        } else {
          const captured = await lease.run({
            binding: input.binding,
            operation: "capture",
            sourceName: record.createStageName,
            destinationName: "provisional",
          });
          if (
            captured.code !== 0 ||
            captured.outcome !== "applied" ||
            Object.values(captured.flush).some((value) => value > 0) ||
            !sameIdentity(captured.destinationAfter, record.createStageIdentity)
          ) {
            outcome = "attention";
            failure = "recovery";
          } else await save({ provisionalIdentity: captured.destinationAfter });
        }
      }
    }
    await save({ phase: "done", outcome, failure });
    await point("done");
    return result();
  };
  const bindingMatches = (a: NativeFileBinding | null, b: NativeFileBinding | undefined) =>
    a != null &&
    b != null &&
    a.rootPath === b.rootPath &&
    a.parentRelativePath === b.parentRelativePath &&
    sameIdentity(a.rootIdentity, b.rootIdentity) &&
    sameIdentity(a.parentIdentity, b.parentIdentity) &&
    sameIdentity(a.recordIdentity, b.recordIdentity);
  if (record.phase === "done") return result(); // Receipt, not equality or permission to reapply.
  if (previous && record.sourceMutation === undefined) return finish("attention", "recovery");
  if (
    !bindingMatches(record.binding, input.binding) ||
    (record.destination !== null &&
      !bindingMatches(record.destinationBinding, input.destinationBinding))
  )
    return finish("attention", "target");
  const capabilities = await nativeFilePublicationCapabilities(
    input.nativePublicationHelper!,
    input.binding.rootPath,
  );
  if (
    !hasNativeFileAuthority(capabilities) ||
    !capabilities.publicationLease ||
    !capabilities.exclusiveMove ||
    !capabilities.exclusiveLink
  )
    throw new RetainedMutationError(
      "unavailable",
      "Qualified native publication capability is unavailable.",
      input.id,
    );
  const command = async (
    operation:
      | "capture"
      | "create"
      | "stage-create"
      | "staged-create"
      | "exchange"
      | "link"
      | "restore"
      | "move"
      | "rmdir",
    sourceName: string,
    destinationName: string,
    binding = input.binding,
  ): Promise<NativeFilePublicationResult> =>
    lease.run({ operation, sourceName, destinationName, binding });
  const good = (reply: NativeFilePublicationResult) =>
    reply.outcome === "applied" &&
    reply.code === 0 &&
    Object.values(reply.flush).every((v) => v <= 0) &&
    reply.containment !== "bound-object";
  const regular = async (file: string) => {
    try {
      const stat = await NodeFSP.lstat(file);
      return stat.isFile() && !stat.isSymbolicLink();
    } catch (e) {
      if (absent(e)) return false;
      throw e;
    }
  };
  const guarded = async (file: string) => {
    if (!(await regular(file))) return false;
    const textOnly = replacesTextOnly({ kind, guardMaxBytes: input.guardMaxBytes });
    if (condition !== "revision" && !textOnly) return true;
    const snapshot = await inspectGuardedFile(file, input.guardMaxBytes, undefined, textOnly);
    if (!snapshot) return false;
    if (condition === "revision")
      record = {
        ...record,
        currentRevision:
          input.guardMaxBytes === undefined ? snapshot.revision : snapshot.leadingRevision,
      };
    if (textOnly && !replaceableText(snapshot, input.guardMaxBytes!)) return false;
    if (condition !== "revision") return true;
    if (
      input.guardMaxBytes !== undefined &&
      (snapshot.byteLength > input.guardMaxBytes || snapshot.binary)
    )
      return false;
    return snapshot.revision === record.expected;
  };
  const entryIdentity = async (path: string): Promise<Identity | null> => {
    const stat = await NodeFSP.lstat(path, { bigint: true }).catch((e: unknown) => {
      if (absent(e)) return null;
      throw e;
    });
    return stat && { dev: String(stat.dev), ino: String(stat.ino) };
  };
  /** Whether a `publishing` record's call ran: false if not, the phase it reached if so, null if unknown. */
  const publicationRan = async (): Promise<false | Partial<PosixRetainedRecord> | null> => {
    if (record.publication === "staged-create") {
      const stage = NodePath.join(NodePath.dirname(target), record.createStageName);
      if (record.createStageIdentity === null) return null;
      if (sameIdentity(await fileIdentity(stage), record.createStageIdentity)) return false;
      return sameIdentity(await fileIdentity(target), record.createStageIdentity) &&
        (await fileRevision(target)) === record.desired
        ? {
            phase: "installed",
            publishedIdentity: record.createStageIdentity,
            publishedRevision: record.desired,
          }
        : null;
    }
    if (record.publication === "exchange") {
      // An exchange swaps the staged copy with the live file.
      const held = await fileIdentity(slot);
      if (sameIdentity(held, record.stagedIdentity)) return false;
      return held && sameIdentity(await fileIdentity(target), record.stagedIdentity)
        ? { phase: "displaced", capturedIdentity: held }
        : null;
    }
    if (record.publication === "capture") {
      // A capture moves the live entry into this record's folder.
      const held = await entryIdentity(retained);
      return held === null ? false : { phase: "displaced", capturedIdentity: held };
    }
    // A create clones the staged copy and leaves it in place, so only the target's
    // folder shows it ran: unchanged since, with nothing at the target, it did not.
    // A file there may be the clone or another writer's; same bytes prove nothing.
    if ((await entryIdentity(target)) !== null) return null;
    const folder = await NodeFSP.lstat(NodePath.dirname(target), { bigint: true }).catch(
      (e: unknown) => {
        if (absent(e)) return null;
        throw e;
      },
    );
    return record.parentChange !== undefined &&
      folder?.isDirectory() &&
      String(folder.ctimeNs) === record.parentChange &&
      sameIdentity(
        { dev: String(folder.dev), ino: String(folder.ino) },
        record.binding?.parentIdentity,
      )
      ? false
      : null;
  };
  const peersIntact = async () => {
    const root = input.binding.rootPath;
    const planned = new Set([
      NodePath.relative(root, target),
      ...(record.peerGuards ?? []).map((peer) => peer.path),
    ]);
    for (const peer of record.peerGuards ?? []) {
      const entry = await peerEntry(root, peer.path, planned);
      if (peer.revision !== null) {
        if (entry.kind !== "file" || entry.revision !== peer.revision) return false;
      } else if (entry.kind === "directory") {
        if (!peer.directory) return false;
        if (peer.only && !(await holdsOnly(root, peer.path, peer.only))) return false;
      } else if (entry.kind !== "absent") return false;
    }
    return true;
  };
  // After the native lease retires, a publishing record's call either ran or never will. Reprepare
  // untouched steps with fresh guards, resume confirmed calls, and leave every ambiguous state for
  // review.
  if (record.phase === "publishing") {
    const ran = await publicationRan();
    if (ran === false) await save({ phase: "prepared", sourceMutation: false });
    else if (ran !== null) await save(ran);
  }
  // A fenced publication is made only by its own caller, which checks the
  // workspace epoch under the root lease first. Recovery, which has no bytes,
  // cannot check it, so it never makes one: nothing was published, and the
  // caller's next attempt starts afresh.
  if (
    input.bytes === undefined &&
    record.expectedMutationEpoch !== undefined &&
    record.sourceMutation === false &&
    (record.phase === "preparing" || record.phase === "prepared")
  )
    return finish("skipped", "revision");
  // This durable refusal is definitive: no native source syscall was admitted. A text save
  // also refuses here, unguarded, a standing file that is not whole UTF-8 text.
  if (
    record.sourceMutation === false &&
    (record.phase === "preparing" || record.phase === "prepared") &&
    (condition === "revision" ||
      (replacesTextOnly({ kind, guardMaxBytes: input.guardMaxBytes }) &&
        (await regular(target)))) &&
    !(await guarded(target))
  )
    return finish("skipped", record.currentRevision === null ? "target" : "revision");
  if (
    record.sourceMutation === false &&
    (record.phase === "preparing" || record.phase === "prepared") &&
    !(await peersIntact())
  )
    return finish("skipped", "revision");
  if (
    record.sourceMutation === false &&
    (record.phase === "preparing" || record.phase === "prepared") &&
    kind === "rename" &&
    record.destination !== null
  ) {
    const occupied = await NodeFSP.lstat(record.destination).then(
      () => true,
      (cause: NodeJS.ErrnoException) => {
        if (cause.code === "ENOENT") return false;
        throw cause;
      },
    );
    if (occupied) return finish("skipped", "exists");
  }
  const restoreCaptured = async (
    fileName: "slot" | "retained",
    conflict: "revision" | "target" | "exists",
  ) => {
    await save({ phase: "restoring", failure: conflict });
    await point("restore-intent");
    const reply = await command(
      (await regular(NodePath.join(directory, fileName))) ? "link" : "restore",
      fileName,
      NodePath.basename(target),
    );
    await point("restored");
    if (!good(reply)) return finish("attention", "recovery");
    return finish("attention", conflict);
  };
  const compensateExchange = async (conflict: "revision" | "target") => {
    // Capture whatever now occupies the live name. Never check-then-unlink or overwrite during compensation.
    await save({ phase: "restoring", failure: conflict });
    await point("restore-intent");
    const capture = await command("capture", NodePath.basename(target), "provisional");
    if (!good(capture)) return finish("attention", "recovery");
    const actual = await fileIdentity(provisional);
    await save({ provisionalIdentity: actual });
    if (
      !sameIdentity(actual, record.stagedIdentity) ||
      (await fileRevision(provisional)) !== record.desired
    ) {
      // A foreign D was captured; return D exclusively. B and C remain private; no second capture loop.
      await command(
        (await regular(provisional)) ? "link" : "restore",
        "provisional",
        NodePath.basename(target),
      );
      return finish("attention", "recovery");
    }
    const restoration = await command(
      (await regular(slot)) ? "link" : "restore",
      "slot",
      NodePath.basename(target),
    );
    await point("restored");
    return finish("attention", good(restoration) ? conflict : "recovery");
  };
  if (!previous) {
    await save({});
    await point("intent");
  }
  if (
    record.phase === "preparing" &&
    record.sourceMutation === false &&
    kind === "write" &&
    condition !== "absent" &&
    record.desired !== null
  ) {
    const snapshot = await inspectGuardedFile(target, input.guardMaxBytes);
    if (
      snapshot &&
      (input.guardMaxBytes === undefined ||
        (snapshot.byteLength <= input.guardMaxBytes && !snapshot.binary)) &&
      snapshot.revision === record.desired &&
      sameIdentity(snapshot.identity, await fileIdentity(target))
    ) {
      const currentBinding = await bindNativeFilePublication(input.nativePublicationHelper!, {
        rootPath: input.binding.rootPath,
        parentRelativePath: input.binding.parentRelativePath,
        recordPath: directory,
      });
      if (!bindingMatches(input.binding, currentBinding)) return finish("attention", "target");
      await save({
        publishedIdentity: snapshot.identity,
        publishedRevision: record.desired,
        currentRevision: record.desired,
        sourceMutation: false,
      });
      return finish("done");
    }
  }
  if (
    ((record.publication === "create" || record.publication === "staged-create") &&
      !capabilities.atomicCreateMetadata) ||
    (record.publication === "exchange" && !capabilities.atomicExchange)
  )
    return finish(record.sourceMutation === false ? "skipped" : "attention", "unavailable");
  // Reconstruct effects by private object identity, never by a same-content live pathname.
  if (!["preparing", "prepared"].includes(record.phase)) {
    if (
      record.publication === "create" &&
      record.publishedIdentity &&
      sameIdentity(record.publishedIdentity, record.stagedIdentity)
    )
      return finish("attention", "unavailable");
    if (
      record.publication === "exchange" &&
      kind === "write" &&
      ["publishing", "displaced"].includes(record.phase)
    ) {
      if (sameIdentity(await fileIdentity(slot), record.stagedIdentity))
        return finish("attention", "recovery");
      if (
        !sameIdentity(await fileIdentity(slot), record.capturedIdentity) ||
        !(await guarded(slot))
      )
        return finish("attention", "recovery");
      if (
        !sameIdentity(await fileIdentity(target), record.stagedIdentity) ||
        (await fileRevision(target)) !== record.desired
      )
        return finish("attention", "recovery");
      await save({ publishedIdentity: record.stagedIdentity, publishedRevision: record.desired });
      return finish("done");
    }
    if (
      kind === "delete" &&
      ["publishing", "displaced"].includes(record.phase) &&
      sameIdentity(await fileIdentity(retained), record.capturedIdentity) &&
      (await guarded(retained))
    )
      return finish("done");
    // A folder captured for pruning sits in this private record until removed: finish
    // removing it if still empty, put it back if anything appeared in it. Once the
    // capture is recorded, its absence here means the removal already happened.
    if (kind === "prune" && ["publishing", "displaced"].includes(record.phase)) {
      const held = await NodeFSP.lstat(retained, { bigint: true }).catch((e: unknown) => {
        if (absent(e)) return null;
        throw e;
      });
      if (held === null) {
        if (record.phase === "displaced") return finish("done");
      } else if (
        held.isDirectory() &&
        (record.capturedIdentity === null ||
          (String(held.dev) === record.capturedIdentity.dev &&
            String(held.ino) === record.capturedIdentity.ino))
      ) {
        if ((await NodeFSP.readdir(retained)).length === 0) {
          const removed = await command("rmdir", "retained", "retained");
          return good(removed) ? finish("done") : finish("attention", "recovery");
        }
        await save({ phase: "restoring", failure: "target" });
        const restored = await command("restore", "retained", NodePath.basename(target));
        return finish("attention", good(restored) ? "target" : "recovery");
      }
    }
    if (
      (record.phase === "installing" || record.phase === "installed") &&
      record.publishedIdentity &&
      sameIdentity(await fileIdentity(record.destination ?? target), record.publishedIdentity)
    ) {
      if (kind !== "rename" && (await fileRevision(target)) !== record.desired)
        return finish("attention", "recovery");
      return finish("done");
    }
    if (
      record.phase === "restoring" &&
      record.failure &&
      sameIdentity(
        await fileIdentity(target),
        await fileIdentity(record.publication === "exchange" ? slot : retained),
      )
    )
      return finish("attention", record.failure);
    return finish("attention", "recovery");
  }
  if (record.phase === "preparing") {
    const space = await NodeFSP.statfs(directory, { bigint: true });
    const capturedBytes = await NodeFSP.lstat(target).then(
      (stat) => stat.size,
      (e: NodeJS.ErrnoException) => {
        if (e.code === "ENOENT") return 0;
        throw e;
      },
    );
    const required = BigInt(input.bytes?.byteLength ?? 0) + BigInt(capturedBytes) + 16384n;
    if (
      space.bavail * space.bsize < required ||
      (input.retentionLimitBytes != null &&
        (await retainedStorageBytes(input.retentionDirectory)) + Number(required) >
          input.retentionLimitBytes)
    )
      throw new RetainedMutationError(
        "unavailable",
        "Retained storage cannot admit this mutation without deleting unresolved versions.",
        input.id,
      );
    if (record.desired !== null) {
      // A slot whose identity was never recorded was still being written when the
      // process died. It is private and was never published: discard it and stage
      // again, or, without the bytes, close the step unpublished.
      if (
        record.stagedIdentity === null &&
        (await fileIdentity(slot)) !== null &&
        (await fileRevision(slot)) !== record.desired
      ) {
        await hooks.removal?.("before", slot);
        await removeNativeRetainedEntry(lease, directory, "slot");
        await hooks.removal?.("after", slot);
      }
      if ((await fileIdentity(slot)) === null) {
        if (input.bytes == null) return finish("skipped", "unavailable");
        const mode =
          record.publication === "create" || record.publication === "staged-create"
            ? record.executable
              ? 0o777
              : 0o666
            : 0o600;
        const handle = await NodeFSP.open(slot, "wx", mode);
        try {
          await handle.writeFile(input.bytes);
          await handle.sync();
        } finally {
          await handle.close();
        }
        await syncDirectory(directory);
      }
      if ((await fileRevision(slot)) !== record.desired) return finish("attention", "recovery");
      await point("staged");
      await save({ stagedIdentity: await fileIdentity(slot) });
    }
    await save({ phase: "prepared" });
    await point("prepared");
  }
  if (
    record.desired !== null &&
    (!sameIdentity(await fileIdentity(slot), record.stagedIdentity) ||
      (await fileRevision(slot)) !== record.desired)
  )
    return finish("attention", "recovery");
  // Staging takes time; the group is checked again just before anything becomes visible.
  if (!(await peersIntact())) return finish("skipped", "revision");
  if (record.publication === "staged-create") {
    const name = record.createStageName;
    const stage = NodePath.join(NodePath.dirname(target), name);
    if (record.createStageIdentity === null) {
      const reply = await command("stage-create", "slot", name);
      if (!good(reply) || !reply.destinationAfter) return finish("attention", "recovery");
      await save({ createStageIdentity: reply.destinationAfter });
      await point("create-staged");
    }
    if (
      !sameIdentity(await fileIdentity(stage), record.createStageIdentity) ||
      (await fileRevision(stage)) !== record.desired
    )
      return finish("attention", "recovery");
    await save({ phase: "publishing", sourceMutation: true });
    await point("checked");
    await point("install-intent");
    const reply = await command("staged-create", name, NodePath.basename(target));
    await point("called");
    if (reply.outcome === "unchanged") {
      await save({ sourceMutation: false });
      const captured = await command("capture", name, "provisional");
      if (!good(captured) || !sameIdentity(captured.destinationAfter, record.createStageIdentity))
        return finish("attention", "recovery");
      return finish("skipped", reply.code === 17 ? "exists" : "unavailable");
    }
    if (
      !good(reply) ||
      !sameIdentity(reply.sourceBefore, record.createStageIdentity) ||
      reply.sourceAfter !== null ||
      !sameIdentity(reply.destinationAfter, record.createStageIdentity)
    )
      return finish("attention", "recovery");
    await save({
      phase: "installed",
      publishedIdentity: record.createStageIdentity,
      publishedRevision: record.desired,
    });
    await point("installed");
    if (
      !sameIdentity(await fileIdentity(target), record.createStageIdentity) ||
      (await fileRevision(target)) !== record.desired
    )
      return finish("attention", "recovery");
    return finish("done");
  }
  if (record.publication === "create") {
    await save({
      phase: "publishing",
      publishedIdentity: null,
      publishedRevision: null,
      sourceMutation: true,
      parentChange: String(
        (await NodeFSP.lstat(NodePath.dirname(target), { bigint: true })).ctimeNs,
      ),
    });
    await point("checked");
    await point("install-intent");
    const reply = await command("create", "slot", NodePath.basename(target));
    await point("called");
    if (reply.outcome === "unchanged") {
      await save({ sourceMutation: false });
      return finish("skipped", reply.code === 17 ? "exists" : "unavailable");
    }
    if (reply.destinationAfter) await save({ publishedIdentity: reply.destinationAfter });
    if (
      !good(reply) ||
      !record.publishedIdentity ||
      sameIdentity(record.publishedIdentity, record.stagedIdentity) ||
      !sameIdentity(reply.sourceBefore, record.stagedIdentity) ||
      !sameIdentity(reply.sourceAfter, record.stagedIdentity)
    )
      return finish("attention", "recovery");
    await save({ phase: "installed", publishedRevision: record.desired });
    await point("installed");
    if (
      !sameIdentity(await fileIdentity(target), record.publishedIdentity) ||
      (await fileRevision(target)) !== record.desired
    )
      return finish("attention", "recovery");
    return finish("done");
  }
  if (kind === "write") {
    await save({ phase: "publishing", sourceMutation: true });
    await point("checked");
    const reply = await command("exchange", "slot", NodePath.basename(target));
    await point("called");
    if (reply.outcome === "unchanged") {
      await save({ sourceMutation: false });
      return finish("skipped", "target");
    }
    if (reply.outcome !== "applied") return finish("attention", "recovery");
    await save({ phase: "displaced", capturedIdentity: reply.sourceAfter });
    await point("displaced");
    if (!sameIdentity(await fileIdentity(slot), record.capturedIdentity))
      return finish("attention", "recovery");
    if (!(await regular(slot))) return compensateExchange("target");
    if (!(await guarded(slot))) return compensateExchange("revision");
    if (
      !good(reply) ||
      !sameIdentity(reply.destinationAfter, record.stagedIdentity) ||
      !sameIdentity(await fileIdentity(target), record.stagedIdentity)
    )
      return finish("attention", "recovery");
    await save({ publishedIdentity: record.stagedIdentity, publishedRevision: record.desired });
    await point("installed");
    return finish("done");
  }
  await save({ phase: "publishing", sourceMutation: true });
  await point("checked");
  const capture = await command("capture", NodePath.basename(target), "retained");
  await point("called");
  if (capture.outcome === "unchanged") {
    await save({ sourceMutation: false });
    return finish("skipped", "target");
  }
  if (!good(capture)) return finish("attention", "recovery");
  await save({ phase: "displaced", capturedIdentity: capture.destinationAfter });
  await point("displaced");
  if (
    kind !== "prune" &&
    (await regular(retained)) &&
    !sameIdentity(await fileIdentity(retained), record.capturedIdentity)
  )
    return finish("attention", "recovery");
  if (kind === "prune") {
    const stat = await NodeFSP.lstat(retained);
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      (await NodeFSP.readdir(retained)).length !== 0
    ) {
      await save({ phase: "restoring", failure: "target" });
      const restored = await command("restore", "retained", NodePath.basename(target));
      return finish("attention", good(restored) ? "target" : "recovery");
    }
    const removed = await command("rmdir", "retained", "retained");
    return good(removed) ? finish("done") : finish("attention", "recovery");
  }
  if (!(await regular(retained))) return restoreCaptured("retained", "target");
  if (!(await guarded(retained))) return restoreCaptured("retained", "revision");
  if (kind === "delete") return finish("done");
  if (!record.destination || !input.destinationBinding) return finish("attention", "recovery");
  const revision = await leadingFileRevision(retained);
  await save({
    phase: "installing",
    publishedIdentity: record.capturedIdentity,
    publishedRevision: revision,
  });
  await point("install-intent");
  const published = await command(
    "link",
    "retained",
    NodePath.basename(record.destination),
    input.destinationBinding,
  );
  if (!good(published)) {
    if (published.outcome === "unchanged") return restoreCaptured("retained", "exists");
    return finish("attention", "recovery");
  }
  await point("installed");
  if (
    !sameIdentity(published.destinationAfter, record.capturedIdentity) ||
    !sameIdentity(await fileIdentity(record.destination), record.capturedIdentity)
  )
    return finish("attention", "recovery");
  await save({ phase: "installed" });
  return finish("done");
}

/** Late handles remain observable; neither completion nor matching bytes authorize deletion. */
export async function recheckRetainedFile(
  result: RetainedMutationResult,
  expectedRevision: string | null,
) {
  const revision = result.retainedPath ? await fileRevision(result.retainedPath) : null;
  return { ...result, retainedRevision: revision, changed: revision !== expectedRevision };
}

/** The view name is fixed by the server; a hardlink retains the very same late-writable object. */
export async function retainedViewPath(
  directory: string,
  leaf: (typeof retainedFileNames)[number],
  target: string,
  helper?: string,
) {
  await assertPrivateRetention(directory, helper);
  const source = NodePath.join(directory, leaf),
    identity = await fileIdentity(source, helper);
  if (!identity) return source;
  const extension = NodePath.extname(target);
  const safeExtension = /^\.[a-zA-Z0-9]{1,16}$/u.test(extension) ? extension : ".txt";
  const view = NodePath.join(directory, `view-${leaf}${safeExtension}`);
  try {
    await NodeFSP.link(source, view);
    await syncDirectory(directory);
  } catch (e) {
    if (!isNodeError(e, "EEXIST") || !sameIdentity(await fileIdentity(view, helper), identity))
      throw e;
  }
  return view;
}
