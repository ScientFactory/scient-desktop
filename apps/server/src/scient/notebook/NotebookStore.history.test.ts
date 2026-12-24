// oxlint-disable effecttsgo/node-builtin-import -- Real files and File versions in a temporary project.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import type { NotebookEdit } from "@t3tools/contracts/scientNotebook";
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

const withCalc = (calc: string | null) =>
  `${JSON.stringify(
    {
      cells: [
        { cell_type: "markdown", id: "title", metadata: {}, source: ["Title"] },
        ...(calc === null
          ? []
          : [
              {
                cell_type: "code",
                execution_count: null,
                id: "calc",
                metadata: {},
                outputs: [],
                source: [calc],
              },
            ]),
      ],
      metadata: {},
      nbformat: 4,
      nbformat_minor: 5,
    },
    null,
    1,
  )}\n`;

// regression: a restore sent right after an edit replaced the cell, and the edit still succeeded.
const overlaps = [false, true].flatMap((nativeSaves) =>
  [false, true].flatMap((base) =>
    [false, true].map((durable) => ({
      nativeSaves,
      base,
      durable,
      label: `${nativeSaves ? "native" : "plain"} saves, ${base ? "with" : "no"} base, ${durable ? "durable" : "autosaved"}`,
    })),
  ),
);
it.live.each(overlaps)(
  "saves or refuses an edit a restore follows ($label)",
  ({ nativeSaves, base, durable }) =>
    fileMutationFixture(async (h) => {
      const plain = await h.restart({ nativeSaves: false });
      const target = { cwd: h.cwd, relativePath: "study.ipynb" };
      const file = NodePath.join(h.cwd, target.relativePath);
      const titleOnly = Buffer.from(withCalc(null), "utf8");
      const current = Buffer.from(withCalc("1+2"), "utf8");
      // File versions keeps the title-only version; the file has the code cell.
      await NodeFSP.writeFile(file, titleOnly);
      await h.run(
        plain.writeBinaryFile({
          ...target,
          bytes: current,
          expectedRevision: bytesRevision(titleOnly),
          keepPreviousVersion: true,
        }),
      );
      const older = (await h.run(plain.listFileVersions(target))).versions.find(
        (entry) => entry.revision === bytesRevision(titleOnly),
      )!;
      const files = nativeSaves ? await h.restart({ nativeSaves: true }) : plain;
      const { store, close } = await storeOver(h, files);
      const address = { cwd: h.cwd, path: target.relativePath };
      await h.run(store.read(address));

      const [edited] = await Promise.all([
        h.run(
          Effect.exit(
            store.edit({
              ...address,
              requestId: "typed",
              ...(durable ? { durable: true } : {}),
              edits: [
                {
                  _tag: "set-source",
                  cellId: "calc",
                  source: "important",
                  ...(base ? { base: notebookCodeHash("1+2") } : {}),
                },
              ],
            }),
          ),
        ),
        h.run(
          Effect.exit(
            store.edit({
              ...address,
              edits: [{ _tag: "restore-file-version", versionId: older.versionId }],
            }),
          ),
        ),
      ]);
      await h.run(store.edit({ ...address, edits: [], durable: true }));
      await h.run(store.flush(address));
      await close();

      const accepted = Exit.isSuccess(edited) && !edited.value.refused.includes("calc");
      // Accepted text is on disk, or in the version a later restore kept.
      const { versions } = await h.run(files.listFileVersions(target));
      const copies = await Promise.all([
        NodeFSP.readFile(file, "utf8"),
        ...versions.map((entry) => NodeFSP.readFile(entry.retainedPath, "utf8")),
      ]);
      expect(copies.some((copy) => copy.includes("important"))).toBe(accepted);
    }),
);

// regression: an edit without `base` to a cell a restore removed was answered as applied.
it.live("refuses an edit to a cell a restore removed, so the editor keeps the text", () =>
  fileMutationFixture(async (h) => {
    const files = await h.restart({ nativeSaves: false });
    const target = { cwd: h.cwd, relativePath: "study.ipynb" };
    const file = NodePath.join(h.cwd, target.relativePath);
    const titleOnly = Buffer.from(withCalc(null), "utf8");
    const current = Buffer.from(withCalc("1+2"), "utf8");
    await NodeFSP.writeFile(file, titleOnly);
    await h.run(
      files.writeBinaryFile({
        ...target,
        bytes: current,
        expectedRevision: bytesRevision(titleOnly),
        keepPreviousVersion: true,
      }),
    );
    const older = (await h.run(files.listFileVersions(target))).versions.find(
      (entry) => entry.revision === bytesRevision(titleOnly),
    )!;
    const { store, close } = await storeOver(h, files);
    const address = { cwd: h.cwd, path: target.relativePath };
    await h.run(store.read(address));
    await h.run(
      store.edit({
        ...address,
        edits: [{ _tag: "restore-file-version", versionId: older.versionId }],
      }),
    );

    const edited = await h.run(
      store.edit({
        ...address,
        durable: true,
        edits: [{ _tag: "set-source", cellId: "calc", source: "important" }],
      }),
    );
    expect(edited.refused).toEqual(["calc"]);
    expect(await NodeFSP.readFile(file)).toEqual(titleOnly);
    await close();
  }),
);

const cellsOf = (cells: ReadonlyArray<Record<string, unknown>>) =>
  `${JSON.stringify({ cells, metadata: {}, nbformat: 4, nbformat_minor: 5 }, null, 1)}\n`;
const titleCell = { cell_type: "markdown", id: "title", metadata: {}, source: ["Title"] };
const codeCell = (id: string, source: string) => ({
  cell_type: "code",
  execution_count: null,
  id,
  metadata: {},
  outputs: [],
  source: [source],
});

/** A store over `cells`, on either publication path, whose next write can be held. */
async function openCells(
  h: Fixture,
  nativeSaves: boolean,
  cells: ReadonlyArray<Record<string, unknown>>,
) {
  const base = await h.restart({ nativeSaves });
  let held: { readonly reached: () => void; readonly released: Promise<void> } | null = null;
  const files: Files = {
    ...base,
    writeBinaryFile: (input) => {
      const hold = held;
      held = null;
      return hold === null
        ? base.writeBinaryFile(input)
        : Effect.promise(async () => {
            hold.reached();
            await hold.released;
          }).pipe(Effect.andThen(base.writeBinaryFile(input)));
    },
  };
  const file = NodePath.join(h.cwd, "study.ipynb");
  await NodeFSP.writeFile(file, cellsOf(cells));
  const { store, close } = await storeOver(h, files);
  const address = { cwd: h.cwd, path: "study.ipynb" };
  await h.run(store.read(address));
  const edit = (edits: ReadonlyArray<NotebookEdit>, durable = false) =>
    h.run(store.edit({ ...address, edits, ...(durable ? { durable: true } : {}) }));
  /** Holds the next write until `release`, and resolves once it is held. */
  const holdNextWrite = () => {
    let reached!: () => void;
    let release!: () => void;
    const reachedWrite = new Promise<void>((resolve) => (reached = resolve));
    held = { reached, released: new Promise<void>((resolve) => (release = resolve)) };
    return { reachedWrite, release };
  };
  const onDisk = async () =>
    JSON.parse(await NodeFSP.readFile(file, "utf8")).cells as ReadonlyArray<{
      id: string;
      cell_type: string;
      source: ReadonlyArray<string>;
    }>;
  return { edit, holdNextWrite, onDisk, file, close };
}

const publication = [{ saves: "plain" }, { saves: "native" }] as const;
const typed = (source: string, base?: string): NotebookEdit => ({
  _tag: "set-source",
  cellId: "calc",
  source,
  ...(base === undefined ? {} : { base: notebookCodeHash(base) }),
});
const deleteUndo: ReadonlyArray<ReadonlyArray<NotebookEdit>> = [
  [{ _tag: "delete", cellId: "calc" }],
  [{ _tag: "restore", cellId: "calc", afterCellId: "title" }],
];

// regression: replay across Delete and Undo split one cell in two, and refused the next edit.
it.live.each(publication)(
  "keeps one cell through edit, delete, undo and edit replayed over an outside change ($saves saves)",
  ({ saves }) =>
    fileMutationFixture(async (h) => {
      const nb = await openCells(h, saves === "native", [titleCell, codeCell("calc", "1+2")]);
      for (const edits of [[typed("first")], ...deleteUndo, [typed("second", "first")]])
        await nb.edit(edits);
      await NodeFSP.writeFile(nb.file, cellsOf([titleCell]));
      expect((await nb.edit([], true)).saveProblem).toBeUndefined();
      expect((await nb.edit([typed("third", "second")], true)).refused).toEqual([]);
      expect((await nb.onDisk()).map((cell) => [cell.id, cell.source.join("")])).toEqual([
        ["title", "Title"],
        ["calc", "third"],
      ]);
      await nb.close();
    }),
);

it.live.each(publication)(
  "keeps one cell when the outside change lands during the durable write ($saves saves)",
  ({ saves }) =>
    fileMutationFixture(async (h) => {
      const nb = await openCells(h, saves === "native", [titleCell, codeCell("calc", "1+2")]);
      for (const edits of [[typed("first")], ...deleteUndo, [typed("second", "first")]])
        await nb.edit(edits);
      const write = nb.holdNextWrite();
      const saving = nb.edit([], true);
      await write.reachedWrite;
      await NodeFSP.writeFile(nb.file, cellsOf([titleCell]));
      write.release();
      expect((await saving).saveProblem).toBeUndefined();
      expect((await nb.edit([typed("third", "second")], true)).refused).toEqual([]);
      expect((await nb.onDisk()).map((cell) => [cell.id, cell.source.join("")])).toEqual([
        ["title", "Title"],
        ["calc", "third"],
      ]);
      await nb.close();
    }),
);

it.live.each(publication)(
  "saves one copy of text kept through delete and undo over an outside change ($saves saves)",
  ({ saves }) =>
    fileMutationFixture(async (h) => {
      const nb = await openCells(h, saves === "native", [titleCell, codeCell("calc", "1+2")]);
      for (const edits of [[typed("first")], ...deleteUndo]) await nb.edit(edits);
      await NodeFSP.writeFile(nb.file, cellsOf([titleCell]));
      await nb.edit([], true);
      expect((await nb.onDisk()).map((cell) => [cell.id, cell.source.join("")])).toEqual([
        ["title", "Title"],
        ["calc", "first"],
      ]);
      await nb.close();
    }),
);

// regression: a raw or Markdown cell's text came back as a code cell, which Run all would run.
it.live.each(publication)(
  "never turns a raw or Markdown cell's text into code when the cell is removed outside ($saves saves)",
  ({ saves }) =>
    fileMutationFixture(async (h) => {
      const nb = await openCells(h, saves === "native", [
        titleCell,
        { cell_type: "raw", id: "raw", metadata: {}, source: ["raw"] },
        { cell_type: "markdown", id: "prose", metadata: {}, source: ["prose"] },
      ]);
      await nb.edit([
        { _tag: "set-source", cellId: "raw", source: "rm -rf data" },
        { _tag: "set-source", cellId: "prose", source: "Some prose" },
      ]);
      await NodeFSP.writeFile(nb.file, cellsOf([titleCell]));
      await nb.edit([], true);
      expect((await nb.onDisk()).filter((cell) => cell.cell_type === "code")).toEqual([]);
      await nb.close();
    }),
);
