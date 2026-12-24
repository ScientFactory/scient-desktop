import * as NodeURL from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ComputeExecutionId, ComputeSessionId } from "@t3tools/contracts/scient-compute";
import { NotebookError, type NotebookEdit } from "@t3tools/contracts/scientNotebook";
import { notebookCodeHash } from "@t3tools/shared/notebookStaleness";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";

import * as WorkspaceFileSystem from "../../workspace/WorkspaceFileSystem.ts";
import * as WorkspacePaths from "../../workspace/WorkspacePaths.ts";
import { bytesRevision } from "../workspace/RetainedFileMutation.ts";
import * as NotebookStore from "./NotebookStore.ts";
import { indexNotebook, notebookBytes } from "./notebookIndex.ts";

const notebook = {
  cells: [
    { cell_type: "markdown", id: "title", metadata: {}, source: ["# Title"] },
    {
      cell_type: "code",
      execution_count: 1,
      id: "first",
      metadata: { tags: ["keep"] },
      outputs: [{ name: "stdout", output_type: "stream", text: ["one\n"] }],
      source: ["a = 1"],
    },
    {
      cell_type: "code",
      execution_count: null,
      id: "second",
      metadata: {},
      outputs: [],
      source: [],
    },
  ],
  metadata: { language_info: { name: "python" } },
  nbformat: 4,
  nbformat_minor: 5,
};

const path = "study.ipynb";

/** Set to make every write fail, as a full disk would. */
let refuseWrites = false;
/** Completed by the next write that succeeds. */
let written: Deferred.Deferred<void> | undefined;
/** What File versions lists for the notebook. */
let history: Array<{ versionId: string; revision: string; retainedPath: string }> = [];
const files = Layer.effect(
  WorkspaceFileSystem.WorkspaceFileSystem,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return {
      listFileVersions: () => Effect.succeed({ versions: history }),
      writeBinaryFile: (input: { cwd: string; relativePath: string; bytes: Uint8Array }) =>
        refuseWrites
          ? Effect.fail(new NotebookError({ message: "No space left on device" }))
          : fs
              .writeFile(`${input.cwd}/${input.relativePath}`, input.bytes)
              .pipe(
                Effect.orDie,
                Effect.andThen(
                  written === undefined ? Effect.void : Deferred.succeed(written, undefined),
                ),
              ),
    } as never;
  }),
);

const paths = Layer.succeed(WorkspacePaths.WorkspacePaths, {
  resolveRelativePathWithinRoot: (input: { workspaceRoot: string; relativePath: string }) =>
    Effect.succeed({
      absolutePath: `${input.workspaceRoot}/${input.relativePath}`,
      relativePath: input.relativePath,
    }),
} as never);

/** A store over a real notebook file in a temporary project. */
const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "scient-notebook-" });
  yield* fs.writeFileString(`${cwd}/${path}`, JSON.stringify(notebook, null, 1));
  const store = yield* NotebookStore.makeNotebookStore;
  const onDisk = Effect.map(
    fs.readFileString(`${cwd}/${path}`),
    (text) => JSON.parse(text) as typeof notebook,
  );
  const writeOutside = (text: string) => fs.writeFileString(`${cwd}/${path}`, text);
  return { cwd, store, onDisk, writeOutside };
});

const run = { execution: "run-1", code: "hash", at: "2026-10-30T10:00:00.000Z", ms: 12 };
const record = {
  path,
  cellId: "second",
  sessionId: ComputeSessionId.make("session"),
  executionId: ComputeExecutionId.make("run-1"),
  executionCount: null,
  run,
};

describe("NotebookStore", () => {
  const testLayer = Layer.mergeAll(
    Layer.provide(files, NodeServices.layer),
    paths,
    NodeServices.layer,
  );
  const scoped = <A, E>(
    effect: Effect.Effect<A, E, Layer.Success<typeof testLayer> | Scope.Scope>,
  ) => effect.pipe(Effect.provide(testLayer), Effect.scoped);

  it.effect("preserves a notebook byte for byte and matches nbformat when a fold is edited", () =>
    scoped(
      Effect.gen(function* () {
        const { cwd, store } = yield* fixture;
        const fs = yield* FileSystem.FileSystem;
        const load = (name: string) =>
          fs.readFile(NodeURL.fileURLToPath(new URL(`./fixtures/${name}.ipynb`, import.meta.url)));
        const attached = yield* load("attachments");
        const older = yield* load("transfusion-excerpt");
        const expected = yield* load("attachments-folded");
        for (const notebook of [attached, older]) {
          const index = indexNotebook(Buffer.from(notebook));
          expect(notebookBytes(index).equals(notebook)).toBe(true);
        }
        const oldIndex = indexNotebook(Buffer.from(older));
        expect(oldIndex.minor).toBe(4);
        expect(oldIndex.cells.every((cell) => cell.fields.id === undefined && cell.id !== "")).toBe(
          true,
        );

        yield* fs.writeFile(`${cwd}/${path}`, attached);
        yield* store.read({ cwd, path });
        yield* store.flush({ cwd, path });
        expect(Buffer.from(yield* fs.readFile(`${cwd}/${path}`)).equals(attached)).toBe(true);
        yield* store.edit({
          cwd,
          path,
          edits: [{ _tag: "set-fold", cellId: "analysis", part: "outputs", folded: true }],
        });
        yield* store.flush({ cwd, path });
        expect(Buffer.from(yield* fs.readFile(`${cwd}/${path}`)).equals(expected)).toBe(true);
      }),
    ),
  );

  // regression: an edit turned a Latin-1 "é" (E9) in a cell into "\uFFFD" and wrote it back.
  it.effect("opens no notebook for editing whose bytes are not UTF-8, on open or refresh", () =>
    scoped(
      Effect.gen(function* () {
        const { cwd, store } = yield* fixture;
        const fs = yield* FileSystem.FileSystem;
        const latin1 = Buffer.from(
          JSON.stringify(notebook, null, 1).replace("# Title", "Caf\u00e9"),
          "latin1",
        );
        const edit = store.edit({
          cwd,
          path,
          edits: [{ _tag: "set-source", cellId: "title", source: "Café!" }],
        });
        const unchanged = Effect.map(fs.readFile(`${cwd}/${path}`), (bytes) =>
          Buffer.from(bytes).equals(latin1),
        );

        yield* fs.writeFile(`${cwd}/${path}`, latin1);
        expect((yield* Effect.exit(edit))._tag).toBe("Failure");
        expect(yield* unchanged).toBe(true);

        // Open while UTF-8, then changed on disk.
        const other = "other.ipynb";
        yield* fs.writeFileString(`${cwd}/${other}`, JSON.stringify(notebook, null, 1));
        yield* store.read({ cwd, path: other });
        yield* fs.writeFile(`${cwd}/${other}`, latin1);
        const refreshed = yield* store
          .edit({ cwd, path: other, edits: [{ _tag: "set-source", cellId: "title", source: "x" }] })
          .pipe(Effect.exit);
        expect(refreshed._tag).toBe("Failure");
        yield* Effect.exit(store.flush({ cwd, path: other }));
        expect(Buffer.from(yield* fs.readFile(`${cwd}/${other}`)).equals(latin1)).toBe(true);
      }),
    ),
  );

  // regression: restoring a Latin-1 version and editing at once saved U+FFFD in its place.
  it.effect("restores a version that is not UTF-8 exactly, then takes no edit", () =>
    scoped(
      Effect.gen(function* () {
        const { cwd, store } = yield* fixture;
        const fs = yield* FileSystem.FileSystem;
        const latin1 = Buffer.from(
          JSON.stringify(notebook, null, 1).replace("# Title", "Caf\u00e9"),
          "latin1",
        );
        const retainedPath = `${cwd}/kept.ipynb`;
        yield* fs.writeFile(retainedPath, latin1);
        const revision = bytesRevision(latin1);
        history = [{ versionId: `history:1-${"a".repeat(64)}.ipynb`, revision, retainedPath }];
        yield* store.read({ cwd, path });

        yield* store.edit({
          cwd,
          path,
          edits: [{ _tag: "restore-file-version", versionId: history[0]!.versionId }],
        });
        expect(Buffer.from(yield* fs.readFile(`${cwd}/${path}`)).equals(latin1)).toBe(true);
        const edited = yield* store
          .edit({ cwd, path, edits: [{ _tag: "set-source", cellId: "title", source: "Café!" }] })
          .pipe(Effect.exit);
        expect(edited._tag).toBe("Failure");
        yield* Effect.exit(store.flush({ cwd, path }));
        expect(Buffer.from(yield* fs.readFile(`${cwd}/${path}`)).equals(latin1)).toBe(true);
        history = [];
      }),
    ),
  );

  it.effect(
    "saves a clean run with its overrides and refuses the old snapshot after publication",
    () =>
      scoped(
        Effect.gen(function* () {
          const { cwd, store, onDisk } = yield* fixture;
          const address = { cwd, path };
          yield* store.edit({
            ...address,
            edits: [{ _tag: "set-parameters", cellId: "first", enabled: true }],
          });
          const snapshot = yield* store.freshSnapshot(address);
          const attempt = {
            ...address,
            snapshot: snapshot.executionBasis,
            parameterCellId: "first",
            injection: { id: "injected", source: "# Parameters\na = 2.0" },
            parameters: { a: "2.0" },
            overrides: { a: 2 },
            codeSha256: "digest",
            executionId: "fresh-execution",
            results: [],
          };
          yield* store.reserveFreshRun(address);
          const denied = yield* store
            .edit({
              ...address,
              edits: [{ _tag: "set-source", cellId: "title", source: "new text" }],
            })
            .pipe(Effect.flip);
          expect(denied.message).toBe("Editing resumes when the fresh run finishes.");
          yield* store.edit({
            ...address,
            edits: [{ _tag: "set-fold", cellId: "title", part: "section", folded: true }],
          });
          yield* store.saveFreshRun(attempt);
          const saved = yield* onDisk;
          const fs = yield* FileSystem.FileSystem;
          expect(yield* fs.readFileString(`${cwd}/${path}`)).toContain('"a": 2.0');
          expect(saved.cells.map((cell) => cell.id)).toEqual([
            "title",
            "first",
            "injected",
            "second",
          ]);
          expect(saved.cells[0]?.metadata).toMatchObject({ "jp-MarkdownHeadingCollapsed": true });
          expect(saved.cells[1]?.metadata.tags).toEqual(["keep", "parameters"]);
          expect(saved.cells[2]?.metadata.tags).toEqual(["injected-parameters"]);
          expect(saved.metadata).toMatchObject({
            papermill: { parameters: { a: 2 } },
            scient: { notebookRun: { executionId: "fresh-execution", parameters: { a: "2.0" } } },
          });
          const after = yield* store.read(address);
          expect(after?.cells[1]?.savedParameters).toEqual({ a: "2.0" });
          expect((yield* store.saveFreshRun(attempt).pipe(Effect.exit))._tag).toBe("Failure");
          expect(yield* onDisk).toEqual(saved);
        }),
      ),
  );

  it.effect("saves edits to the file and keeps other cells as they were", () =>
    scoped(
      Effect.gen(function* () {
        const { cwd, store, onDisk } = yield* fixture;
        yield* store.edit({
          cwd,
          path,
          edits: [
            { _tag: "set-source", cellId: "second", source: "b = 2\nc = 3" },
            { _tag: "move", cellId: "second", offset: -1 },
            { _tag: "insert", cellId: "new", afterCellId: null, cellType: "code", source: "x" },
          ],
        });
        yield* store.flush({ cwd, path });
        const saved = yield* onDisk;
        expect(saved.cells.map((cell) => cell.id)).toEqual(["new", "title", "second", "first"]);
        expect(saved.cells[2]?.source).toEqual(["b = 2\n", "c = 3"]);
        expect(saved.cells[3]).toEqual(notebook.cells[1]);
      }),
    ),
  );

  it.effect("restores a deleted cell with its outputs", () =>
    scoped(
      Effect.gen(function* () {
        const { cwd, store, onDisk } = yield* fixture;
        yield* store.edit({ cwd, path, edits: [{ _tag: "delete", cellId: "first" }] });
        yield* store.edit({
          cwd,
          path,
          edits: [{ _tag: "restore", cellId: "first", afterCellId: "title" }],
        });
        yield* store.flush({ cwd, path });
        expect((yield* onDisk).cells[1]).toEqual(notebook.cells[1]);
      }),
    ),
  );

  it.effect("adopts an outside edit and keeps edits not yet written", () =>
    scoped(
      Effect.gen(function* () {
        const { cwd, store, onDisk, writeOutside } = yield* fixture;
        yield* store.read({ cwd, path });
        yield* store.edit({
          cwd,
          path,
          edits: [{ _tag: "set-source", cellId: "second", source: "mine" }],
        });
        const outside = structuredClone(notebook);
        outside.cells[0]!.source = ["# Changed outside"];
        yield* writeOutside(`${JSON.stringify(outside, null, 1)}\n`);
        const view = yield* store.read({ cwd, path });
        expect(view?.cells[0]?.source).toBe("# Changed outside");
        expect(view?.cells[2]?.source).toBe("mine");
        yield* store.flush({ cwd, path });
        const saved = yield* onDisk;
        expect(saved.cells[0]?.source).toEqual(["# Changed outside"]);
        expect(saved.cells[2]?.source).toEqual(["mine"]);
      }),
    ),
  );

  it.effect("records a run once, keeping the kernel's count", () =>
    scoped(
      Effect.gen(function* () {
        const { cwd, store, onDisk } = yield* fixture;
        let reads = 0;
        const first = yield* store.recordRun({ ...record, cwd, executionCount: 7 }, () =>
          Effect.sync(() => {
            reads += 1;
            return {
              outputs: [{ output_type: "stream", name: "stdout", text: "two\n" }],
              executionCount: null,
              truncated: false,
            };
          }),
        );
        expect(first.cell?.executionCount).toBe(7);
        expect(first.cell?.run?.ms).toBe(12);
        const again = yield* store.recordRun({ ...record, cwd }, () => Effect.die("read twice"));
        expect(again.cell?.executionCount).toBe(7);
        expect(reads).toBe(1);
        yield* store.flush({ cwd, path });
        const saved = (yield* onDisk).cells[2] as unknown as Record<string, unknown>;
        expect(saved.outputs).toEqual([{ output_type: "stream", name: "stdout", text: "two\n" }]);
        expect(saved.metadata).toEqual({ scient: run });
      }),
    ),
  );

  it.effect("gives two windows opening at once the same notebook", () =>
    scoped(
      Effect.gen(function* () {
        const { cwd, store, onDisk } = yield* fixture;
        yield* Effect.all(
          [
            store.edit({
              cwd,
              path,
              edits: [{ _tag: "set-source", cellId: "first", source: "from one" }],
            }),
            store.edit({
              cwd,
              path,
              edits: [{ _tag: "set-source", cellId: "second", source: "from two" }],
            }),
          ],
          { concurrency: "unbounded" },
        );
        yield* store.flush({ cwd, path });
        const saved = yield* onDisk;
        expect(saved.cells[1]?.source).toEqual(["from one"]);
        expect(saved.cells[2]?.source).toEqual(["from two"]);
      }),
    ),
  );

  it.effect("keeps a recorded result when the file changes before it is saved", () =>
    scoped(
      Effect.gen(function* () {
        const { cwd, store, onDisk, writeOutside } = yield* fixture;
        yield* store.recordRun({ ...record, cwd }, () =>
          Effect.succeed({
            outputs: [{ output_type: "stream", name: "stdout", text: "kept\n" }],
            executionCount: null,
            truncated: false,
          }),
        );
        const outside = structuredClone(notebook);
        outside.cells[0]!.source = ["# Changed outside"];
        yield* writeOutside(`${JSON.stringify(outside, null, 1)}\n`);
        yield* store.flush({ cwd, path });
        const saved = (yield* onDisk).cells as unknown as ReadonlyArray<Record<string, unknown>>;
        expect(saved[0]?.source).toEqual(["# Changed outside"]);
        expect(saved[2]?.outputs).toEqual([
          { output_type: "stream", name: "stdout", text: "kept\n" },
        ]);
      }),
    ),
  );

  it.effect("an older result leaves a newer run still expected", () =>
    scoped(
      Effect.gen(function* () {
        const { cwd, store } = yield* fixture;
        yield* store.edit({
          cwd,
          path,
          edits: [{ _tag: "expect-run", cellId: "second", execution: "run-2" }],
        });
        const recorded = yield* store.recordRun({ ...record, cwd }, () =>
          Effect.succeed({ outputs: [], executionCount: null, truncated: false }),
        );
        expect(recorded.cell?.pendingExecution).toBe("run-2");
      }),
    ),
  );

  it.effect("a rerun whose output was not kept leaves the saved output as its own run's", () =>
    scoped(
      Effect.gen(function* () {
        const { cwd, store, onDisk } = yield* fixture;
        yield* store.edit({
          cwd,
          path,
          edits: [{ _tag: "expect-run", cellId: "first", execution: run.execution }],
        });
        const recorded = yield* store.recordRun({ ...record, cwd, cellId: "first" }, () =>
          Effect.succeed({ outputs: [], executionCount: null, truncated: true }),
        );
        expect(recorded.cell?.pendingExecution).toBeNull();
        yield* store.flush({ cwd, path });
        const saved = (yield* onDisk).cells[1] as unknown as Record<string, unknown>;
        expect(saved.outputs).toEqual(notebook.cells[1]?.outputs);
        expect(saved.execution_count).toBe(1);
        expect(saved.metadata).toMatchObject({ tags: ["keep"], scient: {} });
        expect((saved.metadata as { scient: object }).scient).not.toHaveProperty("execution");
      }),
    ),
  );

  it.effect("keeps a raw cell's waiting text raw, so Run all does not run it", () =>
    scoped(
      Effect.gen(function* () {
        const { cwd, store, onDisk, writeOutside } = yield* fixture;
        const raw = structuredClone(notebook);
        raw.cells[0]!.cell_type = "raw";
        yield* writeOutside(`${JSON.stringify(raw, null, 1)}\n`);
        yield* store.read({ cwd, path });
        yield* store.edit({
          cwd,
          path,
          edits: [
            {
              _tag: "set-source",
              cellId: "title",
              source: "print('mine')",
              base: notebookCodeHash("# Title"),
            },
          ],
        });
        raw.cells[0]!.source = ["from outside"];
        yield* writeOutside(`${JSON.stringify(raw, null, 1)}\n`);
        yield* store.flush({ cwd, path });
        expect((yield* onDisk).cells[1]).toMatchObject({
          cell_type: "raw",
          source: ["print('mine')"],
        });
      }),
    ),
  );

  it.effect("keeps text waiting to be saved when the file's cell changes underneath it", () =>
    scoped(
      Effect.gen(function* () {
        const { cwd, store, onDisk, writeOutside } = yield* fixture;
        const base = notebookCodeHash("a = 1");
        yield* store.read({ cwd, path });
        yield* store.edit({
          cwd,
          path,
          edits: [
            { _tag: "set-source", cellId: "first", source: "mine", base },
            {
              _tag: "set-source",
              cellId: "first",
              source: "mine too",
              base: notebookCodeHash("mine"),
            },
          ],
        });
        const outside = structuredClone(notebook);
        outside.cells[1]!.source = ["from outside"];
        yield* writeOutside(`${JSON.stringify(outside, null, 1)}\n`);
        yield* store.flush({ cwd, path });
        const saved = (yield* onDisk).cells;
        expect(saved).toHaveLength(4);
        expect(saved[1]?.source).toEqual(["from outside"]);
        expect(saved[2]?.source).toEqual(["mine too"]);
      }),
    ),
  );

  // regression: replay sent unguarded text for a removed cell to a copy the edits after it missed.
  it.effect.each([
    { kind: "delete", next: [{ _tag: "delete", cellId: "second" }], kept: [] },
    {
      kind: "undo of a delete",
      next: [
        { _tag: "delete", cellId: "second" },
        { _tag: "restore", cellId: "second", afterCellId: "first" },
      ],
      kept: ["second"],
    },
    { kind: "move", next: [{ _tag: "move", cellId: "second", offset: -1 }], kept: [] },
    {
      kind: "convert",
      next: [{ _tag: "convert", cellId: "second", cellType: "markdown" }],
      kept: [],
    },
    {
      kind: "set-parameters",
      next: [{ _tag: "set-parameters", cellId: "second", enabled: true }],
      kept: [],
    },
    {
      kind: "set-fold",
      next: [{ _tag: "set-fold", cellId: "second", part: "source", folded: true }],
      kept: [],
    },
    {
      kind: "insert after it",
      next: [
        { _tag: "insert", cellId: "added", afterCellId: "second", cellType: "code", source: "" },
      ],
      kept: [],
    },
  ] satisfies ReadonlyArray<{
    kind: string;
    next: ReadonlyArray<NotebookEdit>;
    kept: ReadonlyArray<string>;
  }>)("replays text for a cell removed outside as main does, followed by $kind", ({ next, kept }) =>
    scoped(
      Effect.gen(function* () {
        const { cwd, store, onDisk, writeOutside } = yield* fixture;
        yield* store.read({ cwd, path });
        for (const edits of [[{ _tag: "set-source", cellId: "second", source: "typed" }], next])
          yield* store.edit({ cwd, path, edits: edits as ReadonlyArray<NotebookEdit> });
        const outside = structuredClone(notebook);
        outside.cells.pop();
        yield* writeOutside(`${JSON.stringify(outside, null, 1)}\n`);
        yield* store.flush({ cwd, path });
        const holding = (yield* onDisk).cells.filter(
          (cell) => (cell.source as ReadonlyArray<string>).join("") === "typed",
        );
        expect(holding.map((cell) => cell.id)).toEqual(kept);
      }),
    ),
  );

  it.effect("keeps a newer result when an older one arrives late", () =>
    scoped(
      Effect.gen(function* () {
        const { cwd, store } = yield* fixture;
        const text = (value: string) => () =>
          Effect.succeed({
            outputs: [{ output_type: "stream", name: "stdout", text: value }],
            executionCount: null,
            truncated: false,
          });
        yield* store.recordRun(
          {
            ...record,
            cwd,
            executionId: ComputeExecutionId.make("run-new"),
            run: { ...run, execution: "run-new", at: "2026-11-01T00:00:00.000Z" },
          },
          text("new\n"),
        );
        const late = yield* store.recordRun(
          { ...record, cwd, run: { ...run, at: "2026-10-01T00:00:00.000Z" } },
          text("old\n"),
        );
        expect(late.cell?.run?.execution).toBe("run-new");
        expect(late.cell?.outputs[0]?.json).toContain("new");
      }),
    ),
  );

  it.effect("refuses an edit to a cell that moved on, and neither writer loses text", () =>
    scoped(
      Effect.gen(function* () {
        const { cwd, store, onDisk } = yield* fixture;
        const base = notebookCodeHash("a = 1");
        const agent = yield* store.edit({
          cwd,
          path,
          edits: [{ _tag: "set-source", cellId: "first", source: "a = 2", base }],
        });
        expect(agent.refused).toEqual([]);
        const person = yield* store.edit({
          cwd,
          path,
          edits: [
            { _tag: "set-source", cellId: "first", source: "a = 3", base },
            { _tag: "set-source", cellId: "second", source: "b = 1", base: notebookCodeHash("") },
            { _tag: "set-source", cellId: "gone", source: "c = 1", base },
          ],
        });
        expect(person.refused).toEqual(["first", "gone"]);
        yield* store.flush({ cwd, path });
        const saved = yield* onDisk;
        expect(saved.cells[1]?.source).toEqual(["a = 2"]);
        expect(saved.cells[2]?.source).toEqual(["b = 1"]);
      }),
    ),
  );

  it.effect("does not call the same text from two writers a conflict", () =>
    scoped(
      Effect.gen(function* () {
        const { cwd, store } = yield* fixture;
        const edit = {
          _tag: "set-source",
          cellId: "first",
          source: "a = 2",
          base: notebookCodeHash("a = 1"),
        } as const;
        yield* store.edit({ cwd, path, edits: [edit] });
        expect((yield* store.edit({ cwd, path, edits: [edit] })).refused).toEqual([]);
      }),
    ),
  );

  it.effect("undo still works after other notebooks pushed this one out", () =>
    scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { cwd, store, onDisk } = yield* fixture;
        yield* store.edit({ cwd, path, edits: [{ _tag: "delete", cellId: "first" }] });
        yield* store.flush({ cwd, path });
        for (const other of ["a", "b", "c", "d", "e"]) {
          yield* fs.writeFileString(`${cwd}/${other}.ipynb`, JSON.stringify(notebook));
          yield* store.read({ cwd, path: `${other}.ipynb` });
        }
        yield* store.edit({
          cwd,
          path,
          edits: [{ _tag: "restore", cellId: "first", afterCellId: "title" }],
        });
        yield* store.flush({ cwd, path });
        expect((yield* onDisk).cells[1]).toEqual(notebook.cells[1]);
      }),
    ),
  );

  it.effect("applies a batch sent again after a lost reply only once", () =>
    scoped(
      Effect.gen(function* () {
        const { cwd, store, onDisk } = yield* fixture;
        const batch = {
          cwd,
          path,
          requestId: "batch-1",
          edits: [
            { _tag: "insert", cellId: "new", afterCellId: null, cellType: "code", source: "x" },
            { _tag: "move", cellId: "second", offset: -1 },
          ],
        } as const;
        yield* store.edit(batch);
        yield* store.edit(batch);
        yield* store.flush({ cwd, path });
        expect((yield* onDisk).cells.map((cell) => cell.id)).toEqual([
          "new",
          "title",
          "second",
          "first",
        ]);
      }),
    ),
  );

  it.effect("reports a save that failed and saves on its own once writing works again", () =>
    scoped(
      Effect.gen(function* () {
        const { cwd, store, onDisk } = yield* fixture;
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            refuseWrites = false;
            written = undefined;
          }),
        );
        const problem = store.read({ cwd, path }).pipe(Effect.map((view) => view?.saveProblem));
        refuseWrites = true;
        yield* store.edit({
          cwd,
          path,
          edits: [{ _tag: "set-source", cellId: "second", source: "kept" }],
        });
        yield* Effect.flip(store.flush({ cwd, path }));
        expect(yield* problem).toContain("No space left on device");

        refuseWrites = false;
        written = yield* Deferred.make<void>();
        yield* TestClock.adjust("1 second");
        yield* Deferred.await(written);
        expect((yield* onDisk).cells[2]?.source).toEqual(["kept"]);
        // Waits for that save to finish, which clears the problem.
        yield* store.flush({ cwd, path });
        expect(yield* problem).toBeUndefined();
      }),
    ),
  );

  it.effect("keeps one owner for a notebook opened while others hold undo history", () =>
    scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { cwd, store, onDisk } = yield* fixture;
        for (const other of ["a", "b", "c", "d"]) {
          yield* fs.writeFileString(`${cwd}/${other}.ipynb`, JSON.stringify(notebook));
          yield* store.edit({
            cwd,
            path: `${other}.ipynb`,
            edits: [{ _tag: "delete", cellId: "first" }],
          });
          yield* store.flush({ cwd, path: `${other}.ipynb` });
        }
        yield* store.edit({
          cwd,
          path,
          edits: [{ _tag: "set-source", cellId: "first", source: "a = 2" }],
        });
        yield* store.edit({
          cwd,
          path,
          edits: [{ _tag: "set-source", cellId: "second", source: "b = 3" }],
        });
        yield* store.flush({ cwd, path });
        const saved = yield* onDisk;
        expect(saved.cells.map((cell) => cell.source.join(""))).toEqual([
          "# Title",
          "a = 2",
          "b = 3",
        ]);
      }),
    ),
  );

  it.effect("keeps a pending run in the file until its result is recorded", () =>
    scoped(
      Effect.gen(function* () {
        const { cwd, store, onDisk } = yield* fixture;
        yield* store.edit({
          cwd,
          path,
          edits: [{ _tag: "expect-run", cellId: "second", execution: "run-9" }],
        });
        expect((yield* store.read({ cwd, path }))?.cells[2]?.pendingExecution).toBe("run-9");
        yield* store.flush({ cwd, path });
        const saved = (yield* onDisk).cells[2] as unknown as Record<string, unknown>;
        expect(saved.metadata).toEqual({ scient: { pending: "run-9" } });
      }),
    ),
  );
});
