// @effect-diagnostics nodeBuiltinImport:off -- Real files and File versions in a temporary project.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { notebookCodeHash } from "@t3tools/shared/notebookStaleness";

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

type Fixture = Parameters<Parameters<typeof fileMutationFixture>[0]>[0];
type Files = Awaited<ReturnType<Fixture["restart"]>>;

/**
 * A store over the real workspace files, with its own scope so a test can close it. `resolved`
 * hears each notebook path the store resolves.
 */
async function storeOver(h: Fixture, files: Files, resolved = () => {}) {
  const paths = Layer.effect(
    WorkspacePaths.WorkspacePaths,
    Effect.gen(function* () {
      const real = yield* WorkspacePaths.WorkspacePaths;
      return WorkspacePaths.WorkspacePaths.of({
        ...real,
        resolveRelativePathWithinRoot: (input) =>
          real.resolveRelativePathWithinRoot(input).pipe(Effect.tap(() => Effect.sync(resolved))),
      });
    }),
  ).pipe(Layer.provide(WorkspacePaths.layer), Layer.provide(NodeServices.layer));
  const scope = await h.run(Scope.make());
  const store = await h.run(
    NotebookStore.makeNotebookStore.pipe(
      Effect.provideService(Scope.Scope, scope),
      Effect.provideService(
        WorkspaceFileSystem.WorkspaceFileSystem,
        WorkspaceFileSystem.WorkspaceFileSystem.of(files as never),
      ),
      Effect.provide(paths),
    ),
  );
  return { store, close: () => h.run(Scope.close(scope, Exit.void)) };
}

/** Three versions: `first` and `second` in File versions, a Latin-1 one on disk. */
async function unreadableOverHistory(h: Fixture, files: Files, first: string, second: string) {
  const target = { cwd: h.cwd, relativePath: "study.ipynb" };
  const file = NodePath.join(h.cwd, target.relativePath);
  const firstBytes = Buffer.from(notebook(first), "utf8");
  const secondBytes = Buffer.from(notebook(second), "utf8");
  const latin1 = Buffer.from(notebook("Café"), "latin1");
  await NodeFSP.writeFile(file, firstBytes);
  for (const [bytes, over] of [
    [secondBytes, firstBytes],
    [latin1, secondBytes],
  ] as const) {
    await h.run(
      files.writeBinaryFile({
        ...target,
        bytes,
        expectedRevision: bytesRevision(over),
        keepPreviousVersion: true,
      }),
    );
  }
  const { versions } = await h.run(files.listFileVersions(target));
  const versionOf = (bytes: Buffer) =>
    versions.find((entry) => entry.revision === bytesRevision(bytes))!.versionId;
  return {
    address: { cwd: h.cwd, path: target.relativePath },
    file,
    firstBytes,
    first: versionOf(firstBytes),
    second: versionOf(secondBytes),
  };
}

/** The store holds the first version open while a Latin-1 one replaces it on disk. */
async function holdFirstUnderLatin1(
  h: Fixture,
  files: Files,
  store: NotebookStore.NotebookStore["Service"],
  setup: Awaited<ReturnType<typeof unreadableOverHistory>>,
) {
  await NodeFSP.writeFile(setup.file, setup.firstBytes);
  await h.run(store.read(setup.address));
  await h.run(
    files.writeBinaryFile({
      cwd: h.cwd,
      relativePath: setup.address.path,
      bytes: Buffer.from(notebook("Café"), "latin1"),
      expectedRevision: bytesRevision(setup.firstBytes),
    }),
  );
}

const titleOf = async (file: string) =>
  JSON.parse(await NodeFSP.readFile(file, "utf8")).cells.map(
    (cell: { source: ReadonlyArray<string> }) => cell.source.join(""),
  );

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

// regression: an edit queued behind a restore was acknowledged, then never saved.
it.live("saves or refuses an edit sent with a restore, never acknowledges and loses it", () =>
  fileMutationFixture(async (h) => {
    const files = await h.restart({ nativeSaves: false });
    const setup = await unreadableOverHistory(h, files, "1+2", "3+4");
    const { store, close } = await storeOver(h, files);
    await holdFirstUnderLatin1(h, files, store, setup);

    const [, edited] = await Promise.all([
      h.run(
        store.edit({
          ...setup.address,
          edits: [{ _tag: "restore-file-version", versionId: setup.first }],
        }),
      ),
      h.run(
        Effect.exit(
          store.edit({
            ...setup.address,
            requestId: "important",
            edits: [
              {
                _tag: "set-source",
                cellId: "title",
                source: "important",
                base: notebookCodeHash("1+2"),
              },
            ],
          }),
        ),
      ),
    ]);
    await h.run(store.edit({ ...setup.address, edits: [], durable: true }));
    await h.run(store.flush(setup.address));
    // Closing stops the autosave, so only what was saved is on disk.
    await close();
    const accepted = Exit.isSuccess(edited) && edited.value.refused.length === 0;
    expect(await titleOf(setup.file)).toEqual([accepted ? "important" : "1+2"]);
  }),
);

// regression: a deletion accepted while a restore read File versions did not stop the next restore.
it.live("an edit accepted behind a restore stops the next restore", () =>
  fileMutationFixture(async (h) => {
    const base = await h.restart({ nativeSaves: false });
    let entered!: () => void;
    const inLookup = new Promise<void>((resolve) => (entered = resolve));
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    // The first lookup of File versions waits, as a slow one would.
    let lookups = 0;
    const files: Files = {
      ...base,
      listFileVersions: (input) =>
        (lookups += 1) === 1
          ? Effect.promise(async () => {
              entered();
              await released;
            }).pipe(Effect.andThen(base.listFileVersions(input)))
          : base.listFileVersions(input),
    };
    // Once the deletion resolves its path, it holds the open notebook.
    let watching = false;
    let holding!: () => void;
    const holds = new Promise<void>((resolve) => (holding = resolve));
    const setup = await unreadableOverHistory(h, base, "1+2", "3+4");
    const { store, close } = await storeOver(h, files, () => {
      if (watching) holding();
    });
    await holdFirstUnderLatin1(h, base, store, setup);

    const restoring = h.run(
      store.edit({
        ...setup.address,
        edits: [{ _tag: "restore-file-version", versionId: setup.first }],
      }),
    );
    await inLookup;
    watching = true;
    const deleting = h.run(
      store.edit({ ...setup.address, edits: [{ _tag: "delete", cellId: "title" }] }),
    );
    await holds;
    release();
    await restoring;
    expect((await deleting).refused).toEqual([]);

    const next = await h.run(
      Effect.exit(
        store.edit({
          ...setup.address,
          edits: [{ _tag: "restore-file-version", versionId: setup.second }],
        }),
      ),
    );
    expect(Exit.isFailure(next)).toBe(true);
    await h.run(store.flush(setup.address));
    expect(await titleOf(setup.file)).toEqual([]);
    await close();
  }),
);

// regression: a restore sent again with its request ID put the old version back over newer work.
it.live("answers a restore sent again instead of restoring over newer work", () =>
  fileMutationFixture(async (h) => {
    const files = await h.restart({ nativeSaves: false });
    const setup = await unreadableOverHistory(h, files, "1+2", "3+4");
    const { store, close } = await storeOver(h, files);
    const restore = store.edit({
      ...setup.address,
      requestId: "restore",
      edits: [{ _tag: "restore-file-version", versionId: setup.first }],
    });

    await h.run(restore);
    expect(await titleOf(setup.file)).toEqual(["1+2"]);
    await h.run(
      store.edit({
        ...setup.address,
        edits: [{ _tag: "set-source", cellId: "title", source: "newer" }],
      }),
    );
    await h.run(store.flush(setup.address));
    await h.run(restore);
    expect(await titleOf(setup.file)).toEqual(["newer"]);
    await close();
  }),
);
