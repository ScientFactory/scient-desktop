// @effect-diagnostics nodeBuiltinImport:off -- Real files and File versions in a temporary project.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";

import * as WorkspaceFileSystem from "../../workspace/WorkspaceFileSystem.ts";
import * as WorkspacePaths from "../../workspace/WorkspacePaths.ts";
import { fileMutationFixture } from "../workspace/fileExchange.testkit.ts";
import { bytesRevision } from "../workspace/RetainedFileMutation.ts";
import * as NotebookStore from "./NotebookStore.ts";

const notebook = (title: string) =>
  `${JSON.stringify(
    {
      cells: [{ cell_type: "markdown", id: "title", metadata: {}, source: [title] }],
      metadata: {},
      nbformat: 4,
      nbformat_minor: 5,
    },
    null,
    1,
  )}\n`;

// regression: after restoring a Latin-1 version, File versions could not put the good one back.
it.live("restores a valid version over a notebook that is not UTF-8", () =>
  fileMutationFixture(async (h) => {
    const files = await h.restart({ nativeSaves: false });
    const target = { cwd: h.cwd, relativePath: "study.ipynb" };
    const file = NodePath.join(h.cwd, target.relativePath);
    const valid = Buffer.from(notebook("Cafe"), "utf8");
    const latin1 = Buffer.from(notebook("Café"), "latin1");
    await NodeFSP.writeFile(file, valid);
    // The Latin-1 version on disk, the valid one in File versions.
    await h.run(
      files.writeBinaryFile({
        ...target,
        bytes: latin1,
        expectedRevision: bytesRevision(valid),
        keepPreviousVersion: true,
      }),
    );
    const scope = await h.run(Scope.make());
    const store = await h.run(
      NotebookStore.makeNotebookStore.pipe(
        Effect.provideService(Scope.Scope, scope),
        Effect.provideService(
          WorkspaceFileSystem.WorkspaceFileSystem,
          WorkspaceFileSystem.WorkspaceFileSystem.of(files as never),
        ),
        Effect.provide(WorkspacePaths.layer.pipe(Layer.provide(NodeServices.layer))),
      ),
    );
    const address = { cwd: h.cwd, path: target.relativePath };
    const setTitle = (title: string) =>
      store.edit({ ...address, edits: [{ _tag: "set-source", cellId: "title", source: title }] });

    expect(Exit.isFailure(await h.run(Effect.exit(setTitle("Café!"))))).toBe(true);
    expect(await NodeFSP.readFile(file)).toEqual(latin1);

    const before = await h.run(files.listFileVersions(target));
    const good = before.versions.find((entry) => entry.revision === bytesRevision(valid))!;
    await h.run(
      store.edit({
        ...address,
        edits: [{ _tag: "restore-file-version", versionId: good.versionId }],
      }),
    );
    expect(await NodeFSP.readFile(file)).toEqual(valid);
    const after = await h.run(files.listFileVersions(target));
    expect(after.versions.some((entry) => entry.revision === bytesRevision(latin1))).toBe(true);

    await h.run(setTitle("Café!"));
    await h.run(store.flush(address));
    expect(JSON.parse(await NodeFSP.readFile(file, "utf8")).cells[0].source).toEqual(["Café!"]);
    await h.run(Scope.close(scope, Exit.void));
  }),
);
