import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import { describe, expect, it } from "@effect/vitest";
import {
  AssetWorkspaceAssetNotFoundError,
  type AssetCreateUrlResult,
  type AssetResource,
} from "@t3tools/contracts/assets";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectFaviconResolver from "../project/ProjectFaviconResolver.ts";
import * as T3ProjectFileLoader from "../project/T3ProjectFileLoader.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import { ASSET_ROUTE_PREFIX, issueAssetUrl, resolveAsset } from "./AssetAccess.ts";
import * as AssetSigner from "./AssetSigner.ts";
import { withChatImageFallback } from "./ChatImageFallback.ts";
import { keepChatImage, readChatImage, removeChatImages } from "./ChatImages.ts";
import * as NativeAppIconResolver from "./NativeAppIconResolver.ts";
import * as WorkspacePreviewRevisions from "./WorkspacePreviewRevisions.ts";

const layerConfig = ServerConfig.ServerConfig.layerTest(process.cwd(), {
  prefix: "scient-chat-images-test-",
});
const layerTest = Layer.mergeAll(
  NodeHttpPlatform.layer,
  layerConfig,
  WorkspacePaths.layer,
  ProjectFaviconResolver.layer.pipe(
    Layer.provide(WorkspacePaths.layer),
    Layer.provide(T3ProjectFileLoader.layer),
  ),
  NativeAppIconResolver.layer.pipe(Layer.provide(layerConfig)),
  AssetSigner.layer.pipe(
    Layer.provideMerge(ServerSecretStore.layer.pipe(Layer.provide(layerConfig))),
  ),
  WorkspacePreviewRevisions.layer,
  Layer.mock(Orchestrator.OrchestratorV2)({}),
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

/** A PNG header with its own width, so each picture is told apart by its size and bytes. */
const png = (width: number) => {
  const bytes = new Uint8Array(64);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, 100);
  return bytes;
};
const threadId = ThreadId.make("thread-images");

const served = Effect.fnUntraced(function* (result: AssetCreateUrlResult) {
  const suffix = result.relativeUrl.slice(`${ASSET_ROUTE_PREFIX}/`.length);
  const at = suffix.indexOf("/");
  const asset = yield* resolveAsset(
    suffix.slice(0, at),
    decodeURIComponent(suffix.slice(at + 1)),
  ).pipe(Effect.scoped);
  if (asset?.kind !== "file") return null;
  const fileSystem = yield* FileSystem.FileSystem;
  return {
    bytes: Uint8Array.from(yield* fileSystem.readFile(asset.path)),
    mimeType: "mimeType" in asset ? asset.mimeType : null,
  };
});

const makeWorkspace = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "scient-chat-images-" }),
  );
});

interface TestThread {
  readonly forkedFrom?: ThreadId;
  readonly parent?: ThreadId;
  readonly worktreePath: string | null;
}

/** The asset request as the socket handler makes it. */
const request = (
  resource: AssetResource,
  options: {
    readonly workspaceRoot?: string;
    readonly threads?: Readonly<Record<string, TestThread>>;
  } = {},
) =>
  withChatImageFallback(
    issueAssetUrl({
      resource,
      ...(options.workspaceRoot ? { workspaceRoot: options.workspaceRoot } : {}),
    }),
    resource,
    {
      get: (id) => {
        const thread = options.threads?.[id];
        return thread === undefined
          ? Effect.fail({ _tag: "NoSuchThread" } as const)
          : Effect.succeed({
              projectId: ProjectId.make("project"),
              worktreePath: thread.worktreePath,
              forkedFrom: null,
              lineage: {
                parentThreadId: thread.parent ?? null,
                relationshipToParent: thread.parent ? "fork" : null,
                rootThreadId: threadId,
              },
            } as const);
      },
      workspaceRoot: () => Effect.succeedNone,
    },
  );

describe("chat images", () => {
  it.effect("shows what the agent saw after the file is overwritten, moved and deleted", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workspaceRoot = yield* makeWorkspace;
      const file = path.join(workspaceRoot, "shot.png");
      const look = keepChatImage({ threadId, path: file, workspaceRoot });

      yield* fileSystem.writeFile(file, png(10));
      const before = yield* look;
      yield* fileSystem.writeFile(file, png(20));
      const after = yield* look;
      expect(before).not.toBe(after);
      yield* fileSystem.remove(workspaceRoot, { recursive: true });

      for (const [chatImageId, width] of [
        [before!, 10],
        [after!, 20],
      ] as const) {
        const issued = yield* issueAssetUrl({
          resource: { _tag: "media-file", threadId, path: file, chatImageId },
        });
        expect(issued.relativeUrl).toMatch(/\/shot\.png$/);
        expect(issued.imageDimensions).toEqual({ width, height: 100 });
        expect(yield* served(issued)).toEqual({ bytes: png(width), mimeType: "image/png" });
      }

      // With its copy gone, the look reports that rather than showing what the file holds now.
      yield* fileSystem.makeDirectory(workspaceRoot);
      yield* fileSystem.writeFile(file, png(40));
      yield* keepChatImage({ threadId, path: file, workspaceRoot });
      const lost = `${before!.slice(0, 33)}${"0".repeat(32)}.png`;
      const refusal = yield* Effect.flip(
        request({ _tag: "media-file", threadId, path: file, chatImageId: lost }),
      );
      expect(refusal).toBeInstanceOf(AssetWorkspaceAssetNotFoundError);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("follows the live file in a reply, and its last copy once the file is gone", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workspaceRoot = yield* makeWorkspace;
      const file = path.join(workspaceRoot, "plots", "fig 1.png");
      const resources: ReadonlyArray<AssetResource> = [
        { _tag: "media-file", threadId, path: file },
        {
          _tag: "workspace-file",
          threadId,
          path: file,
          cwd: workspaceRoot,
          relativePath: "plots/fig 1.png",
        },
      ];
      yield* fileSystem.makeDirectory(path.dirname(file));
      yield* fileSystem.writeFile(file, png(10));
      yield* keepChatImage({ threadId, path: file, workspaceRoot });
      yield* fileSystem.writeFile(file, png(20));

      for (const resource of resources) {
        expect((yield* served(yield* request(resource)))?.bytes).toEqual(png(20));
      }
      // A URL signed for the new picture never serves the older copy; a new URL does.
      const signed = yield* Effect.forEach(resources, (resource) => request(resource));
      yield* fileSystem.remove(workspaceRoot, { recursive: true });
      for (const result of signed) expect(yield* served(result)).toBeNull();
      for (const resource of resources) {
        expect((yield* served(yield* request(resource)))?.bytes).toEqual(png(10));
      }
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("finds a reply's image from a fork, and by relative path from a moved checkout", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workspaceRoot = yield* makeWorkspace;
      const movedTo = yield* makeWorkspace;
      const file = path.join(workspaceRoot, "shot.png");
      yield* fileSystem.writeFile(file, png(10));
      yield* keepChatImage({ threadId, path: file, workspaceRoot });
      yield* fileSystem.remove(file);

      const fork = ThreadId.make("thread-fork");
      const forkOfFork = ThreadId.make("thread-fork-of-fork");
      const threads = {
        [threadId]: { worktreePath: movedTo },
        [fork]: { parent: threadId, worktreePath: null },
        [forkOfFork]: { parent: fork, worktreePath: null },
      };
      const shown = yield* request(
        { _tag: "media-file", threadId: forkOfFork, path: file },
        { threads },
      );
      expect((yield* served(shown))?.bytes).toEqual(png(10));
      const moved = yield* request(
        {
          _tag: "media-file",
          threadId,
          path: path.join(movedTo, "shot.png"),
          hostOnly: true,
        },
        { threads, workspaceRoot: movedTo },
      );
      expect((yield* served(moved))?.bytes).toEqual(png(10));
      // An absolute path names one file, so another checkout's does not stand in for it.
      const refusal = yield* Effect.flip(
        request(
          { _tag: "media-file", threadId, path: path.join(movedTo, "shot.png") },
          { threads },
        ),
      );
      expect(refusal).toBeInstanceOf(AssetWorkspaceAssetNotFoundError);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("keeps the image the agent returned when the file is already gone", () =>
    Effect.gen(function* () {
      const workspaceRoot = yield* makeWorkspace;
      const id = yield* keepChatImage({
        threadId,
        path: "gone.png",
        workspaceRoot,
        returned: { bytes: png(30), extension: ".png" },
      });
      expect((yield* readChatImage(id!))?.dimensions).toEqual({ width: 30, height: 100 });
      expect(yield* keepChatImage({ threadId, path: "gone.png", workspaceRoot })).toBeUndefined();
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("keeps the returned image over a file that changed after it was opened", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workspaceRoot = yield* makeWorkspace;
      const file = path.join(workspaceRoot, "shot.png");
      yield* fileSystem.writeFile(file, png(20));
      const written = Number((yield* fileSystem.stat(file)).mtime.pipe(Option.getOrThrow));
      const keptWidth = Effect.fnUntraced(function* (openedAt?: number, extension = ".png") {
        const returned = { bytes: png(10), extension };
        const id = yield* keepChatImage({
          threadId,
          path: file,
          workspaceRoot,
          returned,
          openedAt,
        });
        return (yield* readChatImage(id!))?.dimensions?.width;
      });
      // A link made to point elsewhere since: the file is as old as ever, the picture is not.
      const link = path.join(workspaceRoot, "latest.png");
      yield* fileSystem.symlink(file, link);
      const linked = yield* keepChatImage({
        threadId,
        path: link,
        workspaceRoot,
        returned: { bytes: png(10), extension: ".png" },
        openedAt: written + 500,
      });
      expect((yield* readChatImage(linked!))?.dimensions?.width).toBe(10);
      // Opened before the last write: the file may hold a later picture than the agent saw.
      expect(yield* keptWidth(written - 60_000)).toBe(10);
      expect(yield* keptWidth()).toBe(10);
      // Unchanged since: the file is that picture at full size.
      expect(yield* keptWidth(written + 60_000)).toBe(20);
      expect(yield* keptWidth(written - 60_000, ".bin")).toBe(20);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("keeps only image files, and none of the server's own", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* ServerConfig.ServerConfig;
      const workspaceRoot = yield* makeWorkspace;
      const keep = (name: string) => keepChatImage({ threadId, path: name, workspaceRoot });
      yield* fileSystem.writeFileString(path.join(workspaceRoot, "notes.txt"), "notes");
      yield* fileSystem.symlink(
        path.join(workspaceRoot, "notes.txt"),
        path.join(workspaceRoot, "link.png"),
      );
      yield* fileSystem.makeDirectory(path.join(workspaceRoot, "folder.png"));
      yield* fileSystem.makeDirectory(config.secretsDir, { recursive: true });
      const secret = path.join(config.secretsDir, "key.png");
      yield* fileSystem.writeFile(secret, png(10));
      for (const name of ["notes.txt", "link.png", "folder.png", secret]) {
        expect(yield* keep(name), name).toBeUndefined();
      }
      for (const id of ["../../secrets/key.png", `${"a".repeat(32)}-../key.png`, ""]) {
        expect(yield* readChatImage(id), id).toBeNull();
      }
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("removes only the named threads' copies", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workspaceRoot = yield* makeWorkspace;
      yield* fileSystem.writeFile(path.join(workspaceRoot, "a.png"), png(10));
      const keep = (id: ThreadId) => keepChatImage({ threadId: id, path: "a.png", workspaceRoot });
      const other = ThreadId.make("thread-other");
      const deleted = ThreadId.make("thread-deleted");
      const [mine, theirs] = [yield* keep(deleted), yield* keep(other)];
      yield* removeChatImages([deleted]);
      expect(yield* readChatImage(mine!)).toBeNull();
      expect(yield* readChatImage(theirs!)).not.toBeNull();
      // A copy that finishes after the deletion does not bring the folder back.
      expect(yield* keep(deleted)).toBeUndefined();
      expect(yield* readChatImage(mine!)).toBeNull();

      // Nor do copies still being written while it happens.
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const folders = path.join(stateDir, "chat-images");
      const before = yield* fileSystem.readDirectory(folders);
      const racing = ThreadId.make("thread-racing");
      yield* Effect.all(
        [
          ...Array.from({ length: 12 }, () => keep(racing)),
          removeChatImages([racing]),
          keep(racing),
        ],
        { concurrency: "unbounded" },
      );
      expect(yield* fileSystem.readDirectory(folders)).toEqual(before);
    }).pipe(Effect.provide(layerTest)),
  );
});
