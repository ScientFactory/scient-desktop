// oxlint-disable effecttsgo/node-builtin-import -- Volume identity and capability probes need the real filesystem.
/**
 * Retained copies need the checkout's volume and must sit outside it. Persist volume UUID plus
 * folder ID, not device number, across remounts. Once recorded, missing/replaced vaults must be
 * reported, never silently recreated.
 */
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Schema from "effect/Schema";
import { windowsPrivateRetention, probeWindowsRetention } from "./WindowsOverleafRetention.ts";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { overleafCloudRoot } from "./overleafCloudRoots.ts";

import {
  platformFileIdentity,
  type StoredFileIdentity,
  type VolumeIdentityResolver,
} from "../workspace/PlatformFileIdentity.ts";

import { syncDirectory } from "../workspace/RetainedFileMutation.ts";

import {
  bindNativeFilePublication,
  observedDirectoryBinding,
  withNativeFilePublicationLease,
  removeNativeRetainedEntry,
  ensureNativePrivateRetentionDirectory,
  checkNativePrivateRetentionDirectory,
  nativeLinuxFileIdentity,
  nativeFilePublicationCapabilities,
  hasNativeFileAuthority,
} from "../workspace/NativeFilePublication.ts";

/** The hidden folder created beside a checkout on another disk. */
const OVERLEAF_VAULT_DIRECTORY = ".scient-overleaf";

export type OverleafVolumeFileIdentity = StoredFileIdentity;

export type OverleafRetentionRefusal =
  /** The checkout's disk is not mounted (unplugged, or its path is gone). */
  | "volume-unavailable"
  /** The disk reports no volume UUID (some network shares and formats). */
  | "no-volume-identity"
  /** The disk cannot exchange files atomically (exFAT, FAT), or link them in development fallback. */
  | "unsupported-filesystem"
  | "network-filesystem"
  | "volatile-filesystem"
  | "sync-managed-folder"
  | "read-only-parent"
  /** The folder beside the checkout belongs to another user. */
  | "shared-parent"
  /** The checkout is the root of its disk, so a folder beside it would be on another disk. */
  | "disk-root-checkout"
  /** A symlink, wrong owner or permissions where the folder must be. */
  | "unsafe-directory"
  /** The recorded folder is gone. Recovery waits for it; a fresh one is never made. */
  | "vault-missing"
  /** A folder exists at the location but is not the recorded one. */
  | "vault-replaced";

export type OverleafVolumeIdentityResolver = VolumeIdentityResolver;

const errorCode = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code;
/** Native helper failures carry their errno or Windows error numerically on the result. */
const isReadOnly = (error: unknown) => {
  if (["EACCES", "EPERM", "EROFS"].includes(errorCode(error) ?? "")) return true;
  const result = (
    error as { readonly result?: { readonly codeDomain: string; readonly code: number } | null }
  )?.result;
  return (
    (result?.codeDomain === "errno" && [1, 13, 30].includes(result.code)) ||
    // ERROR_ACCESS_DENIED, ERROR_WRITE_PROTECT
    (result?.codeDomain === "win32" && [5, 19].includes(result.code))
  );
};

class Refused extends Schema.TaggedError<Refused>()("OverleafRetentionRefused", {
  reason: Schema.declare((_: unknown): _ is OverleafRetentionRefusal => true),
}) {
  override get message(): string {
    return this.reason;
  }
}

const isRefused = Schema.is(Refused);

/** The helper's code for a volume that is not NTFS. */
const WINDOWS_UNSUPPORTED_FILESYSTEM = 0x20000006;
/** The refusal macOS and Linux give for what Windows' private-folder check threw, if any. */
export function windowsPrivateRefusal(error: unknown): Refused | null {
  // Missing and denied folders keep their code: the caller maps those.
  if (errorCode(error) !== undefined) return null;
  if (isReadOnly(error)) return new Refused({ reason: "read-only-parent" });
  const result = (error as { readonly result?: { readonly code: number } | null })?.result;
  if (result?.code === WINDOWS_UNSUPPORTED_FILESYSTEM)
    return new Refused({ reason: "unsupported-filesystem" });
  const reason = error instanceof Error ? error.message : "";
  return reason === "sync-managed-folder" ||
    reason === "unsafe-directory" ||
    reason === "unsupported-filesystem"
    ? new Refused({ reason })
    : null;
}

/** Creates (or, with `create: false`, only checks) one owner-only, non-symlink directory. */
async function ensurePrivate(
  directory: string,
  userId: number | undefined,
  create: boolean,
  helper: string | null,
) {
  if (await overleafCloudRoot(directory)) throw new Refused({ reason: "sync-managed-folder" });
  if (HostProcess.Platform.defaultValue() === "linux") {
    if (!helper) throw new Refused({ reason: "unsupported-filesystem" });
    if (!create) await statOrRefuse(directory, "vault-missing");
    try {
      await (create ? ensureNativePrivateRetentionDirectory : checkNativePrivateRetentionDirectory)(
        helper,
        directory,
      );
    } catch (cause) {
      if (isReadOnly(cause)) throw new Refused({ reason: "read-only-parent" });
      throw new Refused({ reason: "unsafe-directory" });
    }
    return;
  }
  if (HostProcess.Platform.defaultValue() === "win32") {
    try {
      await windowsPrivateRetention(directory, create, helper);
    } catch (error) {
      throw windowsPrivateRefusal(error) ?? error;
    }
    return;
  }
  if (create)
    try {
      await NodeFSP.mkdir(directory, { mode: 0o700 });
      await syncDirectory(NodePath.dirname(directory));
    } catch (error) {
      if (errorCode(error) !== "EEXIST") {
        if (isReadOnly(error)) throw new Refused({ reason: "read-only-parent" });
        throw error;
      }
    }
  let stat;
  try {
    stat = await NodeFSP.lstat(directory);
  } catch (error) {
    if (errorCode(error) === "ENOENT") throw new Refused({ reason: "vault-missing" });
    throw error;
  }
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new Refused({ reason: "unsafe-directory" });
  if (userId !== undefined && stat.uid !== userId)
    throw new Refused({ reason: "unsafe-directory" });
  if ((stat.mode & 0o077) !== 0) throw new Refused({ reason: "unsafe-directory" });
}

/** Folders whose disk was proven in this process, by identity; a replaced folder is proven again. */
const proven = new Set<string>();
async function probeCapability(
  directory: string,
  identity: StoredFileIdentity,
  publicationHelper: string | null,
) {
  const key = JSON.stringify([publicationHelper, identity]);
  if (!proven.has(key)) {
    await proveCapability(directory, publicationHelper);
    proven.add(key);
    return;
  }
  // The disk's capability stands, but the folder can stop taking new files or folders
  // (Windows grants the two separately).
  const probe = NodePath.join(directory, `.probe-${NodeCrypto.randomUUID()}`);
  try {
    await NodeFSP.writeFile(probe, "", { flag: "wx", mode: 0o600 });
    await NodeFSP.mkdir(`${probe}-folder`, { mode: 0o700 });
  } catch (error) {
    if (isReadOnly(error)) throw new Refused({ reason: "read-only-parent" });
    throw error;
  } finally {
    await NodeFSP.rm(probe, { force: true });
    await NodeFSP.rm(`${probe}-folder`, { recursive: true, force: true });
  }
}

/**
 * Proves the folder's disk supports the replacement Scient will use: atomic
 * exchange through the publication helper, or hard links for the declared
 * development fallback when no helper is configured.
 */
async function proveCapability(directory: string, publicationHelper: string | null) {
  if (HostProcess.Platform.defaultValue() === "win32") {
    let qualified: boolean;
    try {
      qualified = await probeWindowsRetention(directory, publicationHelper);
    } catch (error) {
      if (isReadOnly(error)) throw new Refused({ reason: "read-only-parent" });
      throw error;
    }
    if (!qualified) throw new Refused({ reason: "unsupported-filesystem" });
    return;
  }
  // Seatbelt subpath rules use the data volume's ordinary spelling, not its firmlink alias.
  const prefix = "/System/Volumes/Data";
  if (directory.startsWith(`${prefix}/`)) {
    const ordinary = directory.slice(prefix.length);
    if (
      (await platformFileIdentity.key(ordinary).catch(() => null)) ===
      (await platformFileIdentity.key(directory))
    )
      directory = ordinary;
  }
  const stem = `.probe-${NodeCrypto.randomUUID()}`;
  const stage = `.scient-overleaf-apply-${NodeCrypto.randomUUID()}`;
  const [left, right, link] = [`${stem}-a`, `${stem}-b`, `${stem}-link`];
  const path = (name: string) => NodePath.join(directory, name);
  const create = async () => {
    try {
      await NodeFSP.writeFile(path(left), "a", { flag: "wx", mode: 0o600 });
      await NodeFSP.writeFile(path(right), "b", { flag: "wx", mode: 0o600 });
    } catch (error) {
      if (isReadOnly(error)) throw new Refused({ reason: "read-only-parent" });
      throw error;
    }
  };
  if (publicationHelper === null) {
    try {
      await create();
      try {
        await NodeFSP.link(path(left), path(link));
      } catch {
        throw new Refused({ reason: "unsupported-filesystem" });
      }
    } finally {
      await Promise.all([left, right, link].map((name) => NodeFSP.rm(path(name), { force: true })));
    }
    return;
  }
  // A missing helper is a configuration fault, not a property of the disk.
  await NodeFSP.access(publicationHelper, NodeFSP.constants.X_OK);
  const held = await observedDirectoryBinding(publicationHelper, directory);
  await withNativeFilePublicationLease(
    publicationHelper,
    [held],
    async (lease) => {
      try {
        await create();
        try {
          const binding = await bindNativeFilePublication(
            publicationHelper,
            {
              rootPath: directory,
              parentRelativePath: "",
              recordPath: directory,
            },
            "bound-object",
          );
          const result = await lease.run({
            binding,
            operation: "exchange",
            authority: "bound-object",
            sourceName: left,
            destinationName: right,
          });
          if (
            result.code !== 0 ||
            result.outcome !== "applied" ||
            Object.values(result.flush).some((value) => value > 0)
          )
            throw new Refused({ reason: "unsupported-filesystem" });
          if (HostProcess.Platform.defaultValue() === "linux") {
            const trial = async (
              operation: "stage-create" | "staged-create",
              sourceName: string,
              destinationName: string,
            ) =>
              lease.run({
                binding,
                operation,
                authority: "bound-object",
                sourceName,
                destinationName,
              });
            const staged = await trial("stage-create", left, stage);
            const installed = await trial("staged-create", stage, link);
            const restaged = await trial("stage-create", left, stage);
            const refused = await trial("staged-create", stage, link);
            if (
              [staged, installed, restaged].some(
                (reply) =>
                  reply.code !== 0 ||
                  reply.outcome !== "applied" ||
                  Object.values(reply.flush).some((value) => value > 0),
              ) ||
              installed.destinationAfter?.ino !== staged.destinationAfter?.ino ||
              installed.sourceAfter !== null ||
              refused.outcome !== "unchanged" ||
              refused.code !== 17 ||
              (await NodeFSP.readFile(path(link), "utf8")) !== "b"
            )
              throw new Refused({ reason: "unsupported-filesystem" });
          }
        } catch {
          throw new Refused({ reason: "unsupported-filesystem" });
        }
        // A driver can report success after a destructive rename instead of a swap.
        const swapped = await Promise.all([
          NodeFSP.readFile(path(left), "utf8"),
          NodeFSP.readFile(path(right), "utf8"),
        ]).then(
          ([l, r]) => l === "b" && r === "a",
          () => false,
        );
        if (!swapped) throw new Refused({ reason: "unsupported-filesystem" });
      } finally {
        for (const name of [left, right, link, stage])
          await removeNativeRetainedEntry(lease, directory, name);
      }
    },
    { mode: "exclusive" },
  );
}

type Stat = Awaited<ReturnType<typeof statOrRefuse>>;

/** stat that turns disappearance and denial into refusals instead of I/O errors. */
async function statOrRefuse(path: string, missing: OverleafRetentionRefusal) {
  try {
    return await NodeFSP.stat(path, { bigint: true });
  } catch (error) {
    const code = errorCode(error) ?? "";
    if (["ENOENT", "ENOTDIR"].includes(code)) throw new Refused({ reason: missing });
    if (["EACCES", "EPERM"].includes(code)) throw new Refused({ reason: "unsafe-directory" });
    throw error;
  }
}

/**
 * Whether `path` is physically inside (or is) the checkout. Compares device and
 * inode of each ancestor, so macOS firmlink aliases (`/Users` and
 * `/System/Volumes/Data/Users`), whose real paths differ, are still caught.
 */
async function physicallyInside(path: string, checkout: Stat): Promise<boolean> {
  for (let current = path; ; current = NodePath.dirname(current)) {
    const stat = await statOrRefuse(current, "vault-missing");
    if (stat.dev === checkout.dev && stat.ino === checkout.ino) return true;
    if (NodePath.dirname(current) === current) return false;
  }
}

/** The folder beside the checkout, after checking it can be on the same disk and is ours. */
async function siblingLevels(
  checkout: string,
  checkoutStat: Stat,
  userId: number | undefined,
  environmentId: string,
  connectionId: string,
  helper: string | null,
) {
  const cloud = await overleafCloudRoot(checkout);
  const parent = NodePath.dirname(cloud ?? checkout);
  if (parent === checkout) throw new Refused({ reason: "disk-root-checkout" });
  const parentStat = await statOrRefuse(parent, "volume-unavailable");
  if (parentStat.dev !== checkoutStat.dev)
    throw new Refused({ reason: cloud ? "sync-managed-folder" : "disk-root-checkout" });
  if (await overleafCloudRoot(parent)) throw new Refused({ reason: "sync-managed-folder" });
  if (cloud && HostProcess.Platform.defaultValue() === "linux") {
    const checkoutIdentity = await platformFileIdentity.directory(
      checkout,
      undefined,
      helper ?? undefined,
    );
    const parentIdentity = await platformFileIdentity.directory(
      parent,
      undefined,
      helper ?? undefined,
    );
    if (
      checkoutIdentity?.platform !== "linux" ||
      parentIdentity?.platform !== "linux" ||
      checkoutIdentity.volume !== parentIdentity.volume ||
      checkoutIdentity.subvolumeId !== parentIdentity.subvolumeId
    )
      throw new Refused({ reason: "sync-managed-folder" });
  }
  // Checked on every use, not only the first: whoever owns the parent can replace its entries.
  if (userId !== undefined && Number(parentStat.uid) !== userId)
    throw new Refused({ reason: "shared-parent" });
  // A parent others can write to, without the sticky bit, lets them rename our folder away.
  // ACLs are not inspected; that remains a documented limit.
  if ((parentStat.mode & 0o022n) !== 0n && (parentStat.mode & 0o1000n) === 0n)
    throw new Refused({ reason: "shared-parent" });
  const base = NodePath.join(parent, OVERLEAF_VAULT_DIRECTORY);
  return [
    base,
    NodePath.join(base, environmentId),
    NodePath.join(base, environmentId, connectionId),
  ];
}

/** Real path and identity of a verified candidate folder. */
async function verifiedFolder(
  levels: ReadonlyArray<string>,
  checkoutStat: Stat,
  userId: number | undefined,
  volume: string,
  create: boolean,
  helper: string | null,
  checkoutIdentity: StoredFileIdentity | null,
) {
  let directory: string;
  try {
    for (const level of levels) await ensurePrivate(level, userId, create, helper);
    directory = await NodeFSP.realpath(levels.at(-1)!);
  } catch (error) {
    // Denial or disappearance of one candidate must not stop the search for another.
    const code = errorCode(error) ?? "";
    if (["ENOENT", "ENOTDIR"].includes(code)) throw new Refused({ reason: "vault-missing" });
    if (["EACCES", "EPERM"].includes(code)) throw new Refused({ reason: "unsafe-directory" });
    throw error;
  }
  const stat = await statOrRefuse(directory, "vault-missing");
  if (stat.dev !== checkoutStat.dev || (await physicallyInside(directory, checkoutStat)))
    throw new Refused({ reason: "unsafe-directory" });
  const identity = await platformFileIdentity.directory(
    directory,
    async () => volume,
    helper ?? undefined,
  );
  if (identity === null) throw new Refused({ reason: "vault-replaced" });
  if (
    checkoutIdentity?.platform === "linux" &&
    identity.platform === "linux" &&
    (identity.volume !== checkoutIdentity.volume ||
      identity.subvolumeId !== checkoutIdentity.subvolumeId)
  )
    throw new Refused({ reason: "unsupported-filesystem" });
  return { directory, identity };
}

/**
 * Chooses, creates (first time) or finds (recorded) the connection's retention
 * folder. Returns its real path and identity, or why it cannot be used.
 */
export async function locateOverleafRetention(input: {
  /** `stateDir/overleaf/retained`; its parent already exists and is private. */
  readonly stateRetained: string;
  readonly environmentId: string;
  readonly connectionId: string;
  readonly checkoutRoot: string;
  readonly userId: number | undefined;
  readonly publicationHelper: string | null;
  /** The identity recorded for this connection, or null for a new one. */
  readonly expected: OverleafVolumeFileIdentity | null;
  readonly volumeUuid?: OverleafVolumeIdentityResolver;
}): Promise<
  | {
      readonly _tag: "ready";
      readonly directory: string;
      readonly identity: OverleafVolumeFileIdentity;
    }
  | { readonly _tag: "refused"; readonly reason: OverleafRetentionRefusal }
> {
  try {
    let checkout: string;
    try {
      checkout = await NodeFSP.realpath(input.checkoutRoot);
    } catch (error) {
      const code = errorCode(error) ?? "";
      if (["ENOENT", "ENOTDIR"].includes(code)) throw new Refused({ reason: "volume-unavailable" });
      if (["EACCES", "EPERM"].includes(code)) throw new Refused({ reason: "unsafe-directory" });
      throw error;
    }
    const checkoutStat = await statOrRefuse(checkout, "volume-unavailable");
    const linux =
      HostProcess.Platform.defaultValue() === "linux"
        ? await nativeLinuxFileIdentity(checkout, true, input.publicationHelper ?? undefined)
        : null;
    if (linux?.reason) throw new Refused({ reason: linux.reason });
    if (
      HostProcess.Platform.defaultValue() === "linux" &&
      (!input.publicationHelper ||
        !hasNativeFileAuthority(
          await nativeFilePublicationCapabilities(input.publicationHelper, checkout),
        ))
    )
      throw new Refused({ reason: "unsupported-filesystem" });
    const checkoutIdentity = linux?.identity ?? null;
    const volume =
      checkoutIdentity?.volume ??
      (await (input.volumeUuid ?? platformFileIdentity.volume)(checkout));
    if (volume === null) throw new Refused({ reason: "no-volume-identity" });

    const stateLevels = [
      input.stateRetained,
      NodePath.join(input.stateRetained, input.connectionId),
    ];
    let found: { directory: string; identity: OverleafVolumeFileIdentity };
    if (input.expected === null) {
      // Only a new connection chooses a location. Recovery checks each candidate on its
      // own, so an unreadable state directory cannot hide a recorded folder elsewhere.
      let stateRoot: string;
      try {
        stateRoot = await NodeFSP.realpath(NodePath.dirname(input.stateRetained));
      } catch (error) {
        if (["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(errorCode(error) ?? ""))
          throw new Refused({ reason: "unsafe-directory" });
        throw error;
      }
      const stateUsable =
        (await statOrRefuse(stateRoot, "unsafe-directory")).dev === checkoutStat.dev &&
        !(await physicallyInside(stateRoot, checkoutStat));
      const levels = stateUsable
        ? stateLevels
        : await siblingLevels(
            checkout,
            checkoutStat,
            input.userId,
            input.environmentId,
            input.connectionId,
            input.publicationHelper,
          );
      found = await verifiedFolder(
        levels,
        checkoutStat,
        input.userId,
        volume,
        true,
        input.publicationHelper,
        checkoutIdentity,
      );
    } else {
      // Find the recorded folder wherever it was placed; never create one.
      // Where it is placed can change (state moved, checkout remounted), its identity cannot.
      const expected = input.expected;
      const candidates: Array<() => Promise<ReadonlyArray<string>>> = [
        async () => stateLevels,
        () =>
          siblingLevels(
            checkout,
            checkoutStat,
            input.userId,
            input.environmentId,
            input.connectionId,
            input.publicationHelper,
          ),
      ];
      let replaced = false;
      let refusal: Refused | null = null;
      let match: typeof found | null = null;
      for (const candidate of candidates) {
        try {
          const folder = await verifiedFolder(
            await candidate(),
            checkoutStat,
            input.userId,
            volume,
            false,
            input.publicationHelper,
            checkoutIdentity,
          );
          if (platformFileIdentity.equal(folder.identity, expected)) {
            match = folder;
            break;
          }
          replaced = true;
        } catch (error) {
          if (!isRefused(error)) throw error;
          // A location that cannot exist for this checkout is simply not a candidate.
          if (error.reason !== "vault-missing" && error.reason !== "disk-root-checkout")
            refusal ??= error;
        }
      }
      if (match === null) {
        if (replaced) throw new Refused({ reason: "vault-replaced" });
        throw refusal ?? new Refused({ reason: "vault-missing" });
      }
      found = match;
    }
    await probeCapability(found.directory, found.identity, input.publicationHelper);
    // Another process may have swapped the folder while it was probed. This closes
    // the window up to here; the coordinator (step 3) must re-verify the identity
    // before each later use, because nothing below this module does.
    const after = await verifiedFolder(
      [found.directory],
      checkoutStat,
      input.userId,
      volume,
      false,
      input.publicationHelper,
      checkoutIdentity,
    );
    if (!platformFileIdentity.equal(after.identity, found.identity))
      throw new Refused({ reason: "vault-replaced" });
    return { _tag: "ready", ...found };
  } catch (error) {
    if (isRefused(error)) return { _tag: "refused", reason: error.reason };
    throw error;
  }
}
