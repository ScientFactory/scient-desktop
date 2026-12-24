// oxlint-disable effecttsgo/node-builtin-import -- Tests exercise real staging files and scope teardown.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthSessionId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { Project } from "@t3tools/contracts/project";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";

import * as ServerConfig from "../config.ts";
import * as ProjectFolderCopyService from "./ProjectFolderCopyService.ts";
import * as ProjectService from "./ProjectService.ts";

const projectId = ProjectId.make("source");
const session = (sessionId: string, proofKeyThumbprint?: string) => ({
  sessionId: AuthSessionId.make(sessionId),
  ...(proofKeyThumbprint === undefined ? {} : { proofKeyThumbprint }),
});

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.realPath(
    yield* fs.makeTempDirectoryScoped({ prefix: "scient-folder-copy-service-" }),
  );
  const from = NodePath.join(root, "source");
  yield* fs.makeDirectory(from);
  const configContext = yield* Layer.build(
    ServerConfig.layerTest(root, NodePath.join(root, "home")),
  );
  const { stateDir } = Context.get(configContext, ServerConfig.ServerConfig);
  const serverScope = yield* Scope.make();
  yield* Effect.addFinalizer(() => Scope.close(serverScope, Exit.void));
  const start = Layer.buildWithScope(
    ProjectFolderCopyService.layer.pipe(
      Layer.provide(
        Layer.mock(ProjectService.ProjectService)({
          getById: () => Effect.succeedSome({ workspaceRoot: from } as Project),
          create: () => Effect.die("no project should be registered"),
        }),
      ),
      Layer.provide(Layer.succeedContext(configContext)),
    ),
    serverScope,
  ).pipe(Effect.map(Context.get(ProjectFolderCopyService.ProjectFolderCopyService)));
  return {
    root,
    from,
    stateDir,
    staging: NodePath.join(stateDir, "project-folder-copies"),
    start,
  };
});

it.layer(NodeServices.layer)("ProjectFolderCopyService", (it) => {
  it.effect("continues across a renewed session for the same device and no other", () =>
    Effect.gen(function* () {
      const { from, start } = yield* setup;
      yield* Effect.promise(() => NodeFSP.writeFile(NodePath.join(from, "data"), "sample"));
      const copies = yield* start;
      const copyId = NodeCrypto.randomUUID();
      yield* copies.read(session("first", "device-a"), { _tag: "prepare", copyId, projectId });

      const chunk = { _tag: "chunk", copyId, offset: 0 } as const;
      expect(yield* copies.read(session("renewed", "device-a"), chunk)).toMatchObject({
        _tag: "chunk",
      });
      for (const other of [session("first", "device-b"), session("first"), session("device-a")]) {
        expect((yield* Effect.flip(copies.read(other, chunk))).message).toMatch(/another session/u);
      }
    }),
  );

  it.effect("reports why a finish failed when its first reply was lost", () =>
    Effect.gen(function* () {
      const { root, from, start } = yield* setup;
      yield* Effect.promise(() => NodeFSP.writeFile(NodePath.join(from, "data"), "sample"));
      const copies = yield* start;
      const copyId = NodeCrypto.randomUUID();
      const device = session("session");
      const prepared = yield* copies.read(device, { _tag: "prepare", copyId, projectId });
      if (prepared._tag !== "prepared") return expect.unreachable();
      const { size, unpackedSize, digest } = prepared;
      const destinationPath = NodePath.join(root, "copy");
      yield* copies.write(device, {
        _tag: "begin",
        copyId,
        projectId: ProjectId.make("copy"),
        title: "Copy",
        destinationPath,
        size,
        unpackedSize,
        digest,
      });
      const chunk = yield* copies.read(device, { _tag: "chunk", copyId, offset: 0 });
      if (chunk._tag !== "chunk") return expect.unreachable();
      yield* copies.write(device, { _tag: "chunk", copyId, offset: 0, bytes: chunk.bytes });
      yield* Effect.promise(() => NodeFSP.mkdir(destinationPath));
      for (const _attempt of [0, 1]) {
        expect(
          (yield* Effect.flip(copies.write(device, { _tag: "finish", copyId }))).message,
        ).toMatch(/already exists/u);
      }
    }),
  );

  it.effect("removes archives left by a stopped server and nothing else", () =>
    Effect.gen(function* () {
      const { staging, stateDir, start } = yield* setup;
      const kept = NodePath.join(stateDir, "unrelated");
      yield* Effect.promise(async () => {
        await NodeFSP.mkdir(NodePath.join(staging, "copy-old"), { recursive: true });
        await NodeFSP.writeFile(NodePath.join(staging, "copy-old", "archive"), "leftover");
        await NodeFSP.writeFile(kept, "keep");
      });
      yield* start;
      yield* Effect.promise(async () => {
        await expect(NodeFSP.stat(staging)).rejects.toMatchObject({ code: "ENOENT" });
        expect(await NodeFSP.readFile(kept, "utf8")).toBe("keep");
      });
    }),
  );
});
