// oxlint-disable effecttsgo/node-builtin-import -- the tests hold a copy through node:fs/promises and remove files at once with node:fs.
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
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as References from "effect/References";
import * as Scheduler from "effect/Scheduler";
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
  reserveLargeUploadSpace,
  storeAttachmentUpload,
  takeDiskRoom,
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

/** A link refused as Node reports it, with its error code. */
const linkRefused = (code: string, fromPath: string, toPath: string) =>
  PlatformError.systemError({
    _tag: code === "EPERM" ? "PermissionDenied" : "Unknown",
    module: "FileSystem",
    method: "link",
    pathOrDescriptor: `${fromPath} -> ${toPath}`,
    cause: Object.assign(new Error(`${code}: link '${fromPath}' -> '${toPath}'`), { code }),
  });

/** A logger that signals `seen` once `message` is logged. */
const signalOnLog = (message: string, seen: Deferred.Deferred<void>) =>
  Logger.layer([
    Logger.make(({ message: logged }) => {
      if (Array.isArray(logged) && logged[0] === message) Deferred.doneUnsafe(seen, Exit.void);
    }),
  ]);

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
    link: (fromPath, toPath) => Effect.fail(linkRefused("ENOTSUP", fromPath, toPath)),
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

describe("AttachmentUpload publication", () => {
  it.effect("never lets one upload of a file replace another's", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      const claims = yield* claimsFor(64 * 1024);
      const finalPath = path.join(config.attachmentsDir, `${claims.attachmentId}.mp4`);
      const first = new Uint8Array(64 * 1024).fill(1);
      const second = new Uint8Array(64 * 1024).fill(2);
      const moving = yield* Deferred.make<void>();
      const mayMove = yield* Deferred.make<void>();
      const secondPublishing = yield* Deferred.make<void>();
      let links = 0;
      // The first upload's link is refused, as Windows may while a scanner holds the file, so it
      // moves its file into place instead; the second links as usual.
      const racing: FileSystem.FileSystem = {
        ...fileSystem,
        link: (fromPath, toPath) =>
          Effect.suspend(() => {
            links += 1;
            return links === 1
              ? Effect.fail(linkRefused("EPERM", fromPath, toPath))
              : fileSystem
                  .link(fromPath, toPath)
                  .pipe(Effect.ensuring(Deferred.succeed(secondPublishing, undefined)));
          }),
        rename: (fromPath, toPath) =>
          toPath === finalPath
            ? Deferred.succeed(moving, undefined).pipe(
                Effect.andThen(Deferred.await(mayMove)),
                Effect.andThen(fileSystem.rename(fromPath, toPath)),
              )
            : fileSystem.rename(fromPath, toPath),
      };
      const store = (bytes: Uint8Array) =>
        storeAttachmentUpload(claims, Stream.make(bytes)).pipe(
          Effect.provideService(FileSystem.FileSystem, racing),
        );
      return yield* Effect.gen(function* () {
        const storingFirst = yield* store(first).pipe(Effect.forkChild);
        yield* Deferred.await(moving);

        // The second publishes, or waits to, after the first found the name free and before it
        // moved its file there.
        const storingSecond = yield* store(second).pipe(Effect.forkChild);
        yield* Deferred.await(secondPublishing);
        yield* Deferred.succeed(mayMove, undefined);
        expect(yield* Fiber.join(storingFirst)).toEqual({ ok: true });
        expect(yield* Fiber.join(storingSecond)).toEqual({
          ok: false,
          status: 409,
          detail: "Attachment already uploaded.",
        });
        expect(yield* fileSystem.readFile(finalPath)).toEqual(Buffer.from(first));
      }).pipe(
        Effect.ensuring(Deferred.succeed(mayMove, undefined)),
        Effect.provide(
          signalOnLog("Waiting for another upload of this file to be published.", secondPublishing),
        ),
        Effect.provideService(References.MinimumLogLevel, "Debug"),
      );
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("fails an upload whose link fails for a reason a move would hide", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      const bytes = new Uint8Array(64 * 1024).fill(3);
      const claims = yield* claimsFor(bytes.byteLength);
      const failingDisk: FileSystem.FileSystem = {
        ...fileSystem,
        link: (fromPath, toPath) => Effect.fail(linkRefused("EIO", fromPath, toPath)),
      };
      expect(
        yield* storeAttachmentUpload(claims, Stream.make(bytes)).pipe(
          Effect.provideService(FileSystem.FileSystem, failingDisk),
        ),
      ).toEqual({ ok: false, status: 500, detail: "Failed to persist upload." });
      expect(
        yield* fileSystem.exists(path.join(config.attachmentsDir, `${claims.attachmentId}.mp4`)),
      ).toBe(false);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("moves a file into place when its link is refused for permission", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      const bytes = new Uint8Array(64 * 1024).fill(4);
      const claims = yield* claimsFor(bytes.byteLength);
      // As on a vfat volume, or under protected hard links.
      const refusing: FileSystem.FileSystem = {
        ...fileSystem,
        link: (fromPath, toPath) => Effect.fail(linkRefused("EPERM", fromPath, toPath)),
      };
      expect(
        yield* storeAttachmentUpload(claims, Stream.make(bytes)).pipe(
          Effect.provideService(FileSystem.FileSystem, refusing),
        ),
      ).toEqual({ ok: true });
      expect(
        yield* fileSystem.readFile(path.join(config.attachmentsDir, `${claims.attachmentId}.mp4`)),
      ).toEqual(Buffer.from(bytes));
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("keeps a refused link's error in the log when the move fails too", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const bytes = new Uint8Array(64 * 1024).fill(5);
      const claims = yield* claimsFor(bytes.byteLength);
      let refusal: PlatformError.PlatformError | null = null;
      const logged: Array<unknown> = [];
      const refusing: FileSystem.FileSystem = {
        ...fileSystem,
        link: (fromPath, toPath) => Effect.fail((refusal = linkRefused("EPERM", fromPath, toPath))),
        rename: (fromPath, toPath) =>
          toPath.endsWith(".mp4")
            ? Effect.fail(
                PlatformError.systemError({
                  _tag: "PermissionDenied",
                  module: "FileSystem",
                  method: "rename",
                  pathOrDescriptor: toPath,
                  cause: Object.assign(new Error("EACCES"), { code: "EACCES" }),
                }),
              )
            : fileSystem.rename(fromPath, toPath),
      };
      expect(
        yield* storeAttachmentUpload(claims, Stream.make(bytes)).pipe(
          Effect.provideService(FileSystem.FileSystem, refusing),
          Effect.provide(Logger.layer([Logger.make(({ message }) => void logged.push(message))])),
        ),
      ).toEqual({ ok: false, status: 500, detail: "Failed to persist upload." });
      expect(refusal).not.toBeNull();
      expect(
        logged.some(
          (message) =>
            Array.isArray(message) &&
            message.some(
              (part) =>
                typeof part === "object" &&
                part !== null &&
                "linkError" in part &&
                part.linkError === refusal,
            ),
        ),
      ).toBe(true);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("fails an upload whose link error has no code", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      const bytes = new Uint8Array(64 * 1024).fill(6);
      const claims = yield* claimsFor(bytes.byteLength);
      const uncoded: FileSystem.FileSystem = {
        ...fileSystem,
        link: (fromPath, toPath) =>
          Effect.fail(
            PlatformError.systemError({
              _tag: "Unknown",
              module: "FileSystem",
              method: "link",
              pathOrDescriptor: `${fromPath} -> ${toPath}`,
            }),
          ),
      };
      expect(
        yield* storeAttachmentUpload(claims, Stream.make(bytes)).pipe(
          Effect.provideService(FileSystem.FileSystem, uncoded),
        ),
      ).toEqual({ ok: false, status: 500, detail: "Failed to persist upload." });
      expect(
        yield* fileSystem.exists(path.join(config.attachmentsDir, `${claims.attachmentId}.mp4`)),
      ).toBe(false);
    }).pipe(Effect.provide(layerTest)),
  );
});

describe("AttachmentUpload admission", () => {
  it.effect(
    "admits a large upload only against a free-space sample no claim changed during",
    () => {
      const sizeBytes = PROVIDER_SEND_TURN_MAX_FILE_BYTES + 1;
      return Effect.gen(function* () {
        // Room for one large upload: its size twice, on top of the 1 GiB reserve.
        let freeDiskBytes = sizeBytes * 2 + GiB;
        const sampling = yield* Deferred.make<void>();
        const sampled = yield* Deferred.make<void>();
        let samples = 0;
        // Each sample reads the free space as it starts; the first is slow to return it.
        const readFreeDiskBytes = () =>
          Effect.suspend(() => {
            samples += 1;
            const reading = freeDiskBytes;
            return samples === 1
              ? Deferred.succeed(sampling, undefined).pipe(
                  Effect.andThen(Deferred.await(sampled)),
                  Effect.as(reading),
                )
              : Effect.succeed(reading);
          });
        const store = (claims: Parameters<typeof storeAttachmentUpload>[0]) =>
          storeAttachmentUpload(claims, Stream.make(new Uint8Array(sizeBytes))).pipe(
            Effect.provideService(FreeDiskBytes, readFreeDiskBytes),
          );
        const slowClaims = yield* claimsFor(sizeBytes);
        const quickClaims = yield* claimsFor(sizeBytes);
        return yield* Effect.gen(function* () {
          const slow = yield* store(slowClaims).pipe(Effect.forkChild);
          yield* Deferred.await(sampling);

          // Meanwhile another upload takes the room, stores its file and gives its claim back.
          expect(yield* store(quickClaims)).toEqual({ ok: true });
          freeDiskBytes -= sizeBytes;
          yield* Deferred.succeed(sampled, undefined);
          expect(yield* Fiber.join(slow)).toMatchObject({ ok: false, status: 507 });
          expect(samples).toBe(3);
        }).pipe(Effect.ensuring(Deferred.succeed(sampled, undefined)));
      }).pipe(Effect.provide(layerTest));
    },
  );

  it.effect("asks a large upload to come back while other claims keep changing", () => {
    const sizeBytes = PROVIDER_SEND_TURN_MAX_FILE_BYTES + 1;
    return Effect.gen(function* () {
      const claims = yield* claimsFor(sizeBytes);
      // Another upload takes and gives back room during every sample.
      const readFreeDiskBytes = (directory: string) =>
        Effect.sync(() => {
          takeDiskRoom(directory, 1)();
          return sizeBytes * 2 + GiB;
        });
      expect(
        yield* storeAttachmentUpload(claims, Stream.die("A refused upload must not be read.")).pipe(
          Effect.provideService(FreeDiskBytes, readFreeDiskBytes),
        ),
      ).toEqual({ ok: false, status: 503, detail: "The server is busy with other uploads." });
    }).pipe(Effect.provide(layerTest));
  });

  it.effect("admits a large upload while others only take room during its sample", () => {
    const sizeBytes = PROVIDER_SEND_TURN_MAX_FILE_BYTES + 1;
    const others: Array<() => void> = [];
    return Effect.gen(function* () {
      const claims = yield* claimsFor(sizeBytes);
      // Another upload starts during each sample; what is left still fits this one exactly.
      const readFreeDiskBytes = (directory: string) =>
        Effect.sync(() => {
          others.push(takeDiskRoom(directory, 1));
          return sizeBytes * 2 + GiB + 1;
        });
      expect(
        yield* storeAttachmentUpload(claims, Stream.make(new Uint8Array(sizeBytes))).pipe(
          Effect.provideService(FreeDiskBytes, readFreeDiskBytes),
        ),
      ).toEqual({ ok: true });
      expect(others).toHaveLength(1);
    }).pipe(
      Effect.ensuring(Effect.sync(() => others.forEach((giveBack) => giveBack()))),
      Effect.provide(layerTest),
    );
  });

  it.effect("admits one of two large uploads the room fits, however their steps interleave", () => {
    const sizeBytes = PROVIDER_SEND_TURN_MAX_FILE_BYTES + 1;
    return Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      // Room for one: both sample before either is admitted, then they take turns at every step.
      const bothSampling = yield* Deferred.make<void>();
      let sampling = 0;
      const readFreeDiskBytes = () =>
        Effect.suspend(() => {
          sampling += 1;
          if (sampling === 2) Deferred.doneUnsafe(bothSampling, Exit.void);
          return Deferred.await(bothSampling).pipe(Effect.as(sizeBytes * 2 + GiB));
        });
      const reserve = reserveLargeUploadSpace(config.attachmentsDir, sizeBytes);
      const results = yield* Effect.all([reserve, reserve], { concurrency: "unbounded" }).pipe(
        Effect.provideService(FreeDiskBytes, readFreeDiskBytes),
        Effect.provideService(Scheduler.MaxOpsBeforeYield, 1),
        Effect.scoped,
      );
      expect(results.toSorted((a, b) => Number(b.ok) - Number(a.ok))).toEqual([
        { ok: true },
        { ok: false, status: 507, detail: "Not enough disk space for this file." },
      ]);
    }).pipe(Effect.provide(layerTest));
  });
});
