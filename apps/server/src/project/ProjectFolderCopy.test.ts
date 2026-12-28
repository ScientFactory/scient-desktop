// oxlint-disable effecttsgo/node-builtin-import -- Tests exercise real archive and filesystem round trips.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { PROJECT_FOLDER_COPY_CHUNK_BYTES } from "@t3tools/contracts/projectFolderCopy";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { makeProjectFolderCopy } from "./ProjectFolderCopy.ts";

const fixture = Effect.fn("ProjectFolderCopy.testFixture")(function* () {
  const root = yield* Effect.acquireRelease(
    Effect.promise(async () =>
      NodeFSP.realpath(
        await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-folder-copy-test-")),
      ),
    ),
    (root) => Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true })),
  );
  const staging = NodePath.join(root, "staging");
  const source = makeProjectFolderCopy(staging);
  const target = makeProjectFolderCopy(staging);
  yield* Effect.addFinalizer(() => Effect.all([source.close, target.close], { discard: true }));
  const id = NodeCrypto.randomUUID();
  const from = NodePath.join(root, "original");
  const to = NodePath.join(root, "copy");
  yield* Effect.promise(() => NodeFSP.mkdir(from));
  return { root, source, target, id, from, to };
});

describe("project folder copy", () => {
  it.effect("copies binary, hidden, executable and empty entries without a Git remote", () =>
    Effect.gen(function* () {
      const { source, target, id, from, to } = yield* fixture();
      const platform = yield* HostProcess.Platform;
      const binary = NodeCrypto.randomBytes(2 * PROJECT_FOLDER_COPY_CHUNK_BYTES + 512);
      const repetitive = Buffer.alloc(3 * PROJECT_FOLDER_COPY_CHUNK_BYTES, 83);
      yield* Effect.promise(async () => {
        await NodeFSP.mkdir(NodePath.join(from, "nested", "empty-directory"), { recursive: true });
        await NodeFSP.mkdir(NodePath.join(from, ".git"));
        await NodeFSP.writeFile(NodePath.join(from, ".git", "HEAD"), "local history");
        await NodeFSP.writeFile(NodePath.join(from, ".hidden"), "local settings");
        await NodeFSP.writeFile(NodePath.join(from, "empty-file"), "");
        await NodeFSP.writeFile(NodePath.join(from, "nested", "image.bin"), binary);
        await NodeFSP.writeFile(NodePath.join(from, "nested", "repetitive.bin"), repetitive);
        await NodeFSP.writeFile(NodePath.join(from, "run.sh"), "#!/bin/sh\n", { mode: 0o700 });
      });
      const { size, unpackedSize, digest } = yield* source.prepare(id, from);
      expect(size).toBeGreaterThan(PROJECT_FOLDER_COPY_CHUNK_BYTES);
      yield* target.begin(id, to, size, unpackedSize, digest);

      for (let offset = 0, length = 40_001; offset < size; length *= 3) {
        const limit = Math.min(length, PROJECT_FOLDER_COPY_CHUNK_BYTES);
        const { bytes } = yield* source.read(id, offset, limit);
        expect(bytes.length).toBe(Math.min(limit, size - offset));
        yield* target.write(id, offset, bytes);
        offset += bytes.length;
      }

      expect(yield* target.finish(id)).toBe(to);
      yield* Effect.promise(async () => {
        expect(await NodeFSP.readFile(NodePath.join(to, "nested", "image.bin"))).toEqual(binary);
        expect(await NodeFSP.readFile(NodePath.join(to, "nested", "repetitive.bin"))).toEqual(
          repetitive,
        );
        expect(await NodeFSP.readdir(NodePath.join(to, "nested", "empty-directory"))).toEqual([]);
        expect(await NodeFSP.readFile(NodePath.join(to, ".hidden"), "utf8")).toBe("local settings");
        expect(await NodeFSP.readFile(NodePath.join(to, "empty-file"), "utf8")).toBe("");
        expect(await NodeFSP.readdir(to)).not.toContain(".git");
        if (platform !== "win32") {
          expect((await NodeFSP.stat(NodePath.join(to, "run.sh"))).mode & 0o100).toBe(0o100);
        }
      });
    }),
  );

  it.effect("leaves an existing destination alone and lets an interrupted copy start again", () =>
    Effect.gen(function* () {
      const { source, target, id, from, to } = yield* fixture();
      const { size, unpackedSize, digest } = yield* source.prepare(id, from);
      yield* target.begin(id, to, size, unpackedSize, digest);
      expect((yield* Effect.flip(target.finish(id))).message).toMatch(/incomplete/u);
      yield* target.cancelWrite(id);
      yield* Effect.promise(() =>
        expect(NodeFSP.readdir(to)).rejects.toMatchObject({ code: "ENOENT" }),
      );

      yield* target.begin(id, to, size, unpackedSize, digest);
      const { bytes } = yield* source.read(id, 0);
      yield* target.write(id, 0, bytes);
      yield* Effect.promise(async () => {
        await NodeFSP.mkdir(to);
        await NodeFSP.writeFile(NodePath.join(to, "existing.txt"), "preserve me");
      });
      expect((yield* Effect.flip(target.finish(id))).message).toMatch(/already exists/u);
      expect(
        yield* Effect.promise(() => NodeFSP.readFile(NodePath.join(to, "existing.txt"), "utf8")),
      ).toBe("preserve me");
    }),
  );

  it.effect(
    "checks available space and the reported expanded size before creating a destination",
    () =>
      Effect.gen(function* () {
        const { source, target, id, from, to } = yield* fixture();
        yield* Effect.promise(() => NodeFSP.writeFile(NodePath.join(from, "data"), "sample"));
        const { size, unpackedSize, digest } = yield* source.prepare(id, from);
        expect(
          (yield* Effect.flip(target.begin(id, to, size, Number.MAX_SAFE_INTEGER, digest))).message,
        ).toMatch(/free disk space/u);
        yield* target.begin(id, to, size, unpackedSize + 1, digest);
        const { bytes } = yield* source.read(id, 0);
        yield* target.write(id, 0, bytes);
        expect((yield* Effect.flip(target.finish(id))).message).toMatch(/reported size/u);
        yield* Effect.promise(() =>
          expect(NodeFSP.readdir(to)).rejects.toMatchObject({ code: "ENOENT" }),
        );
      }),
  );

  it.effect("accepts a retry that repeats received bytes and adds more, but not altered ones", () =>
    Effect.gen(function* () {
      const { source, target, id, from, to } = yield* fixture();
      const contents = NodeCrypto.randomBytes(4_096);
      yield* Effect.promise(() => NodeFSP.writeFile(NodePath.join(from, "data"), contents));
      const { size, unpackedSize, digest } = yield* source.prepare(id, from);
      yield* target.begin(id, to, size, unpackedSize, digest);
      const { bytes } = yield* source.read(id, 0);
      yield* target.write(id, 0, bytes.subarray(0, 1_000));
      yield* target.write(id, 0, bytes.subarray(0, 600));
      const altered = Uint8Array.from(bytes.subarray(600, 1_800));
      altered[0] = altered[0]! ^ 1;
      expect((yield* Effect.flip(target.write(id, 600, altered))).message).toMatch(
        /did not match/u,
      );
      yield* target.write(id, 600, bytes.subarray(600, 1_800));
      yield* target.write(id, 1_800, bytes.subarray(1_800));
      expect(yield* target.finish(id)).toBe(to);
      expect(yield* Effect.promise(() => NodeFSP.readFile(NodePath.join(to, "data")))).toEqual(
        contents,
      );
    }),
  );

  it.effect("does not publish a destination when a transferred chunk changes", () =>
    Effect.gen(function* () {
      const { source, target, id, from, to } = yield* fixture();
      yield* Effect.promise(() => NodeFSP.writeFile(NodePath.join(from, "data"), "sample"));
      const { size, unpackedSize, digest } = yield* source.prepare(id, from);
      yield* target.begin(id, to, size, unpackedSize, digest);
      const { bytes } = yield* source.read(id, 0);
      bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 1;
      yield* target.write(id, 0, bytes);
      expect((yield* Effect.flip(target.finish(id))).message).toMatch(/did not match the source/u);
      yield* Effect.promise(() =>
        expect(NodeFSP.readdir(to)).rejects.toMatchObject({ code: "ENOENT" }),
      );
    }),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "fails on a symbolic link instead of following it",
    () =>
      Effect.gen(function* () {
        const { source, id, root, from } = yield* fixture();
        const link = NodePath.join(from, "link");
        yield* Effect.promise(() => NodeFSP.symlink(NodePath.join(root, "external.txt"), link));
        expect((yield* Effect.flip(source.prepare(id, from))).message).toMatch(/symbolic link/u);
        yield* Effect.promise(() => NodeFSP.unlink(link));
        expect(yield* source.prepare(id, from)).toMatchObject({ _tag: "prepared" });
      }),
  );
});
