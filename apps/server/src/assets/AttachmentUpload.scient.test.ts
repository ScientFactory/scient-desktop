// @effect-diagnostics nodeBuiltinImport:off -- the tests hold a copy through node:fs/promises and remove files at once with node:fs.
import * as NodeFS from "node:fs";
import type * as NodeFSP from "node:fs/promises";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as AssetSigner from "./AssetSigner.ts";
import {
  ATTACHMENT_UPLOAD_ROUTE_PREFIX,
  FreeDiskBytes,
  issueAttachmentUploadUrl,
  storeAttachmentUpload,
  validateAttachmentUploadToken,
} from "./AttachmentUpload.ts";

const heldCopy = vi.hoisted(() => ({
  armed: false,
  started: () => {},
  release: Promise.resolve(),
}));

// A copy into the file's own name, as the store once made, stops halfway while armed.
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFSP>();
  return {
    ...actual,
    copyFile: async (from: string, to: string, mode?: number) => {
      if (!heldCopy.armed) return actual.copyFile(from, to, mode);
      const bytes = await actual.readFile(from);
      await actual.writeFile(to, bytes.subarray(0, bytes.byteLength / 2), { flag: "wx" });
      heldCopy.started();
      await heldCopy.release;
      await actual.writeFile(to, bytes);
    },
  };
});

const GiB = 1024 ** 3;

const layerTest = AssetSigner.layer.pipe(
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-attachment-move-" })),
  Layer.provideMerge(
    DocumentText.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
  ),
);

const claimsFor = Effect.fn(function* (sizeBytes: number) {
  const issued = yield* issueAttachmentUploadUrl({
    type: "file",
    name: "recording.mp4",
    mimeType: "video/mp4",
    sizeBytes,
  });
  const claims = yield* validateAttachmentUploadToken(
    issued.relativeUrl.slice(`${ATTACHMENT_UPLOAD_ROUTE_PREFIX}/`.length),
  );
  if (!claims) throw new Error("Expected upload claims");
  return claims;
});

/**
 * A file system without hard links whose move of `attachmentId` into place, or copy as before,
 * waits for `open` once it starts. Removals finish at once, so a stopped upload does all it can.
 */
const heldMoves = Effect.fn(function* (attachmentId: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const started = yield* Deferred.make<void>();
  let open = () => {};
  heldCopy.release = new Promise<void>((resolve) => {
    open = resolve;
  });
  heldCopy.started = () => Deferred.doneUnsafe(started, Exit.void);
  heldCopy.armed = true;
  const isFinal = (target: string) =>
    path.basename(target).startsWith(attachmentId) && !target.endsWith(".part");
  const withoutLinks: FileSystem.FileSystem = {
    ...fileSystem,
    link: (fromPath, toPath) =>
      Effect.fail(
        PlatformError.systemError({
          _tag: "Unknown",
          module: "FileSystem",
          method: "link",
          pathOrDescriptor: `${fromPath} -> ${toPath}`,
          description: "Hard links are not supported.",
        }),
      ),
    rename: (fromPath, toPath) =>
      isFinal(toPath)
        ? Effect.sync(heldCopy.started).pipe(
            Effect.andThen(Effect.promise(() => heldCopy.release)),
            Effect.andThen(fileSystem.rename(fromPath, toPath)),
          )
        : fileSystem.rename(fromPath, toPath),
    remove: (target, options) =>
      Effect.sync(() =>
        NodeFS.rmSync(target, {
          force: options?.force === true,
          recursive: options?.recursive === true,
        }),
      ),
  };
  const release = Effect.sync(() => {
    heldCopy.armed = false;
    open();
  });
  return { withoutLinks, started, release };
});

describe("AttachmentUpload moves", () => {
  it.effect("never leaves part of a file under its name where hard links are unsupported", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      const bytes = new Uint8Array(64 * 1024).map((_, index) => index % 251);
      const claims = yield* claimsFor(bytes.byteLength);
      const held = yield* heldMoves(claims.attachmentId);
      const finalPath = path.join(config.attachmentsDir, `${claims.attachmentId}.mp4`);
      return yield* Effect.gen(function* () {
        const storing = yield* storeAttachmentUpload(claims, Stream.make(bytes)).pipe(
          Effect.provideService(FileSystem.FileSystem, held.withoutLinks),
          Effect.forkChild,
        );
        yield* Deferred.await(held.started);
        // A crash now leaves nothing under the file's name, so its upload can start again.
        expect(yield* fileSystem.exists(finalPath)).toBe(false);

        yield* held.release;
        expect(yield* Fiber.join(storing)).toEqual({ ok: true });
        expect(yield* fileSystem.readFile(finalPath)).toEqual(Buffer.from(bytes));
      }).pipe(Effect.ensuring(held.release));
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("holds a large upload's disk room until its move into place settles", () => {
    const sizeBytes = PROVIDER_SEND_TURN_MAX_FILE_BYTES + 1;
    // Room for one large upload: its size twice, on top of the 1 GiB reserve.
    const freeDiskBytes = sizeBytes * 2 + GiB;
    return Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      const bytes = new Uint8Array(sizeBytes);
      const claims = yield* claimsFor(sizeBytes);
      const held = yield* heldMoves(claims.attachmentId);
      const otherClaims = yield* claimsFor(sizeBytes);
      // A large upload refused for room answers 507; one let in fails on its short body with 400.
      const roomLeft = storeAttachmentUpload(otherClaims, Stream.make(new Uint8Array(1)));
      return yield* Effect.gen(function* () {
        const storing = yield* storeAttachmentUpload(claims, Stream.make(bytes)).pipe(
          Effect.provideService(FileSystem.FileSystem, held.withoutLinks),
          Effect.forkChild,
        );
        yield* Deferred.await(held.started);

        // Its request goes while the file moves into place; the stop does all it can.
        const stopping = yield* Effect.sleep("1 second").pipe(
          Effect.andThen(Fiber.interrupt(storing)),
          Effect.forkChild,
        );
        yield* TestClock.adjust("1 second");
        expect(yield* roomLeft).toMatchObject({ ok: false, status: 507 });

        // Once the move is done, the stop ends the upload and its room is free.
        yield* held.release;
        yield* Fiber.join(stopping);
        expect(yield* roomLeft).toMatchObject({ ok: false, status: 400 });
        const finalPath = path.join(config.attachmentsDir, `${claims.attachmentId}.mp4`);
        expect(Number((yield* fileSystem.stat(finalPath)).size)).toBe(sizeBytes);
      }).pipe(Effect.ensuring(held.release));
    }).pipe(
      Effect.provideService(FreeDiskBytes, () => Effect.succeed(freeDiskBytes)),
      Effect.provide(layerTest),
    );
  });
});
