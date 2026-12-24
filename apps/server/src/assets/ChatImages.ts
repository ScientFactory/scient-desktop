// oxlint-disable effecttsgo/node-builtin-import -- copies are content-addressed and published by rename.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { AssetResource } from "@t3tools/contracts/assets";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { hostPreviewMimeTypeFromExtension } from "@t3tools/shared/filePreview";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isWorkspaceImagePreviewPath } from "@t3tools/shared/mediaPreview";
import { isNetworkPath } from "@t3tools/shared/path";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { makeIsServerInternalPath } from "../auth/serverInternalPaths.ts";
import * as ServerConfig from "../config.ts";
import { toHostDrivePath } from "../workspace/hostDrivePath.ts";
import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";
import {
  HEADER_IMAGE_EXTENSIONS,
  openMediaFile,
  readImageDimensionsFromHeader,
  statMediaFile,
} from "./MediaFile.ts";

// chat-images/<thread>/<content>.png        a copy, named by its bytes, so it never changes
// chat-images/<thread>/paths/<path>         the name of the last copy shown from that path
const MAX_CHAT_IMAGE_BYTES = 25 * 1024 * 1024;
/** The start of a tool call is recorded slightly after the tool may have read the file. */
const OPENED_AT_MARGIN_MS = 1_000;

const CHAT_IMAGE_ID = /^([0-9a-f]{32})-([0-9a-f]{32}\.[a-z]{3,5})$/;
const CHAT_IMAGE_FILE = /^[0-9a-f]{32}\.[a-z]{3,5}$/;

class ChatImageError extends Schema.TaggedError<ChatImageError>()("ChatImageError", {
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "Failed to keep a copy of a chat image.";
  }
}

/** Folders of deleted threads: a copy still being written must not bring one back. */
const removedFolders = new Set<string>();

const digest = (value: string | Uint8Array) =>
  NodeCrypto.createHash("sha256").update(value).digest("hex").slice(0, 32);

const threadFolder = (stateDir: string, threadId: ThreadId) =>
  NodePath.join(stateDir, "chat-images", digest(threadId));

const absoluteKey = (path: string) => digest(`absolute:${path}`);
const relativeKey = (path: string) => digest(`relative:${path.replaceAll("\\", "/")}`);

/** Where the host finds a path a chat names, resolved like the live file's asset URL. */
const hostPathOf = Effect.fnUntraced(function* (path: string, workspaceRoot: string | undefined) {
  const requested = expandHomePath(yield* toHostDrivePath(path), yield* HostProcess.HomeDirectory);
  if (NodePath.isAbsolute(requested)) return NodePath.resolve(requested);
  return workspaceRoot === undefined ? null : NodePath.resolve(workspaceRoot, requested);
});

// A copy being written can refill the folder while it is emptied.
const removeFolder = (directory: string) =>
  NodeFSP.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });

async function publish(
  directory: string,
  name: string,
  bytes: Uint8Array | string,
  signal: AbortSignal,
) {
  await NodeFSP.mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = NodePath.join(directory, `.${name}.${NodeCrypto.randomUUID()}`);
  try {
    await NodeFSP.writeFile(temporary, bytes, { flag: "wx", mode: 0o600 });
    // A copy given up on must not replace the name a later one took.
    signal.throwIfAborted();
    await NodeFSP.rename(temporary, NodePath.join(directory, name));
  } finally {
    await NodeFSP.rm(temporary, { force: true });
  }
}

/** When the newest link on the way to a file was made: pointing a link elsewhere makes a new one. */
async function newestLinkAt(hostPath: string) {
  let newest = 0;
  for (let path = hostPath; path !== NodePath.dirname(path); path = NodePath.dirname(path)) {
    const info = await NodeFSP.lstat(path);
    if (info.isSymbolicLink()) newest = Math.max(newest, info.ctimeMs);
  }
  return newest;
}

/** The file's bytes, under the limits its asset URL has. Null when they cannot be shown. */
const readSource = Effect.fnUntraced(function* (hostPath: string, workspaceRoot: string) {
  // Opening a network path signs Windows in to its host, so only the workspace's own share may.
  if (isNetworkPath(hostPath) && !isWithinRoot(yield* Path.Path, hostPath, workspaceRoot)) {
    return null;
  }
  const fileSystem = yield* FileSystem.FileSystem;
  const canonical = yield* fileSystem.realPath(hostPath);
  if (yield* (yield* makeIsServerInternalPath)(canonical)) return null;
  // A link may name an image but lead to another kind of file.
  if (!isWorkspaceImagePreviewPath(canonical)) return null;
  const file = yield* openMediaFile(canonical);
  if (file === null || file.info.size <= 0n || file.info.size > BigInt(MAX_CHAT_IMAGE_BYTES)) {
    return null;
  }
  const [bytes, linkedAt] = yield* Effect.tryPromise({
    try: async () => [await file.handle.readFile(), await newestLinkAt(hostPath)] as const,
    catch: (cause) => new ChatImageError({ cause }),
  });
  const after = yield* statMediaFile(canonical, file);
  // Half of a file still being written is not what the chat shows.
  return after.mtimeNs === file.info.mtimeNs && BigInt(bytes.length) === file.info.size
    ? {
        bytes,
        extension: NodePath.extname(canonical).toLowerCase(),
        changedAt: Math.max(Number(file.info.ctimeMs), linkedAt),
      }
    : null;
}, Effect.scoped);

/**
 * Keeps the image at `path` and returns its id, or undefined when there is nothing to keep.
 * `returned` is the image the agent's tool gave it, often scaled down. It stands in for a file
 * that is gone, or that changed since `openedAt` and may hold a later picture.
 */
export const keepChatImage = Effect.fn("ChatImages.keep")(function* (input: {
  readonly threadId: ThreadId;
  readonly path: string;
  readonly workspaceRoot: string;
  readonly returned?: { readonly bytes: Uint8Array; readonly extension: string } | undefined;
  readonly openedAt?: number | undefined;
}) {
  const hostPath = yield* hostPathOf(input.path, input.workspaceRoot);
  if (hostPath === null || !isWorkspaceImagePreviewPath(hostPath)) return undefined;
  const live = yield* readSource(hostPath, input.workspaceRoot).pipe(
    Effect.orElseSucceed(() => null),
  );
  const returned =
    input.returned !== undefined &&
    input.returned.bytes.length > 0 &&
    input.returned.bytes.length <= MAX_CHAT_IMAGE_BYTES &&
    isWorkspaceImagePreviewPath(`image${input.returned.extension}`)
      ? input.returned
      : null;
  const unchanged =
    live !== null &&
    input.openedAt !== undefined &&
    live.changedAt < input.openedAt - OPENED_AT_MARGIN_MS;
  const image = unchanged ? live : (returned ?? live);
  if (image === null) return undefined;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const directory = threadFolder(stateDir, input.threadId);
  const file = `${digest(image.bytes)}${image.extension}`;
  const relative = NodePath.relative(NodePath.resolve(input.workspaceRoot), hostPath);
  const insideWorkspace =
    relative !== "" && !relative.startsWith("..") && !NodePath.isAbsolute(relative);
  const published = yield* Effect.tryPromise({
    try: async (signal) => {
      if (removedFolders.has(directory)) return false;
      try {
        const kept = await NodeFSP.stat(NodePath.join(directory, file)).catch(() => null);
        if (kept?.size !== image.bytes.length) await publish(directory, file, image.bytes, signal);
        const paths = NodePath.join(directory, "paths");
        await publish(paths, absoluteKey(hostPath), file, signal);
        // A relative path outlives its workspace: the thread can move to another checkout.
        if (insideWorkspace) await publish(paths, relativeKey(relative), file, signal);
      } finally {
        if (removedFolders.has(directory)) await removeFolder(directory);
      }
      return !removedFolders.has(directory);
    },
    catch: (cause) => new ChatImageError({ cause }),
  });
  return published ? `${digest(input.threadId)}-${file}` : undefined;
});

/**
 * The resource's image path, when it names a chat's image file rather than a page or document.
 * Null for one that already names its copy: another picture must not stand in for it.
 */
export function chatImageResource(resource: AssetResource) {
  return (resource._tag === "media-file" || resource._tag === "workspace-file") &&
    resource.threadId !== undefined &&
    resource.path !== undefined &&
    !("chatImageId" in resource && resource.chatImageId !== undefined) &&
    isWorkspaceImagePreviewPath(resource.path)
    ? { threadId: resource.threadId, path: resource.path, resource }
    : null;
}

/** The copy the first of `threadIds` to show this file last showed. */
export const findChatImage = Effect.fn("ChatImages.find")(function* (
  threadIds: ReadonlyArray<ThreadId>,
  image: NonNullable<ReturnType<typeof chatImageResource>>,
  workspaceRoot?: string,
) {
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const { resource } = image;
  const hostPath = yield* hostPathOf(image.path, workspaceRoot);
  const keys = [
    ...(hostPath === null ? [] : [absoluteKey(hostPath)]),
    ...(resource._tag === "workspace-file" && resource.relativePath !== undefined
      ? [relativeKey(NodePath.normalize(resource.relativePath))]
      : []),
    ...(resource._tag === "media-file" &&
    resource.hostOnly === true &&
    hostPath !== null &&
    workspaceRoot !== undefined
      ? [relativeKey(NodePath.relative(NodePath.resolve(workspaceRoot), hostPath))]
      : []),
  ];
  return yield* Effect.promise(async () => {
    for (const threadId of threadIds) {
      for (const key of keys) {
        const file = await NodeFSP.readFile(
          NodePath.join(threadFolder(stateDir, threadId), "paths", key),
          "utf8",
        ).catch(() => "");
        if (CHAT_IMAGE_FILE.test(file)) return `${digest(threadId)}-${file}`;
      }
    }
    return undefined;
  });
});

/** The kept copy an id names. Null for any other string, and for a copy that is gone. */
export const readChatImage = Effect.fn("ChatImages.read")(function* (id: string) {
  const [, thread, file] = CHAT_IMAGE_ID.exec(id) ?? [];
  if (thread === undefined || file === undefined) return null;
  const extension = NodePath.extname(file);
  const mimeType = hostPreviewMimeTypeFromExtension(extension);
  if (mimeType === null || !mimeType.startsWith("image/")) return null;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* fileSystem
    .realPath(NodePath.join(stateDir, "chat-images", thread, file))
    .pipe(Effect.orElseSucceed(() => null));
  if (path === null) return null;
  return {
    path,
    mimeType,
    dimensions: HEADER_IMAGE_EXTENSIONS.has(extension)
      ? yield* readImageDimensionsFromHeader(path)
      : null,
  };
});

/** Removes every copy the threads kept. */
export const removeChatImages = Effect.fn("ChatImages.remove")(function* (
  threadIds: ReadonlyArray<ThreadId>,
) {
  const { stateDir } = yield* ServerConfig.ServerConfig;
  yield* Effect.forEach(
    threadIds,
    (threadId) =>
      Effect.tryPromise({
        try: () => {
          const folder = threadFolder(stateDir, threadId);
          removedFolders.add(folder);
          return removeFolder(folder);
        },
        catch: (cause) => new ChatImageError({ cause }),
      }),
    { discard: true },
  );
});
