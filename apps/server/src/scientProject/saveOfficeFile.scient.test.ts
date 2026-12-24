// oxlint-disable effecttsgo/node-builtin-import -- Exercise the real workspace writer on temporary files.
import * as NodeFSP from "node:fs/promises";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { zipBytesPromise } from "../scient/conversationFile/scic.test-fixtures.ts";
import {
  documentExportTestLayer,
  makeFixtureDirectory,
  writeFixtureFile,
} from "../scient/documentExport/DocumentExportTestUtils.ts";
import { revisionForBytes } from "../scient/workspace/WorkspaceFileMutations.ts";
import { WorkspaceFileSystem } from "../workspace/WorkspaceFileSystem.ts";
import { saveOfficeFile } from "./saveOfficeFile.ts";

const fixtures: string[] = [];
afterEach(async () => {
  await Promise.all(
    fixtures.splice(0).map((root) => NodeFSP.rm(root, { recursive: true, force: true })),
  );
});
const fixture = Effect.fnUntraced(function* (sheet = false) {
  const cwd = yield* Effect.promise(() => makeFixtureDirectory(fixtures, "office-save-"));
  const relativePath = sheet ? "Data.xlsx" : "Deck.pptx";
  const make = (label: string) =>
    Effect.promise(() =>
      zipBytesPromise([
        { path: "[Content_Types].xml", bytes: Buffer.from("<Types/>") },
        { path: sheet ? "xl/workbook.xml" : "ppt/presentation.xml", bytes: Buffer.from(label) },
      ]),
    );
  const original = yield* make("base");
  const file = yield* Effect.promise(() => writeFixtureFile(cwd, relativePath, original));
  const save = Effect.fnUntraced(function* (label: string, mutationId = label) {
    const bytes = yield* make(label);
    const temporaryPath = yield* Effect.promise(() => writeFixtureFile(cwd, label + ".tmp", bytes));
    return {
      cwd,
      relativePath,
      temporaryPath,
      mutationId,
      expectedRevision: revisionForBytes(original),
    };
  });
  return { save, file, original, read: Effect.promise(() => NodeFSP.readFile(file)) };
});
describe("Office project saves", () => {
  it.layer(Layer.orDie(documentExportTestLayer("office-upload-")))((it) => {
    it.effect("retains the original, replays an identical retry and refuses ID reuse", () =>
      Effect.gen(function* () {
        const f = yield* fixture(true);
        const a = yield* f.save("retry");
        const result = yield* saveOfficeFile(a);
        expect(result.revision).toEqual(revisionForBytes(yield* f.read));
        expect(yield* saveOfficeFile(a)).toEqual(result);
        const files = yield* WorkspaceFileSystem;
        const history = yield* files.listFileVersions(a);
        expect(JSON.stringify(history)).toContain(a.expectedRevision);
        const other = yield* f.save("other", "retry");
        expect(
          (yield* Effect.result(saveOfficeFile({ ...other, expectedRevision: result.revision })))
            ._tag,
        ).toBe("Failure");
        expect(revisionForBytes(yield* f.read)).toEqual(result.revision);
      }),
    );
    it.effect.each(["deck", "workbook"])(
      "checks the current %s before replaying a receipt",
      (kind) =>
        Effect.gen(function* () {
          const f = yield* fixture(kind === "workbook");
          const input = yield* f.save("edit-" + kind);
          const result = yield* saveOfficeFile(input);
          expect(yield* saveOfficeFile(input)).toEqual(result);
          yield* Effect.promise(() => NodeFSP.writeFile(f.file, f.original));
          expect(yield* Effect.result(saveOfficeFile(input))).toMatchObject({
            _tag: "Failure",
            failure: { failure: "revision_conflict", currentRevision: input.expectedRevision },
          });
          expect(yield* f.read).toEqual(f.original);
        }),
    );
    it.effect("admits only one of two concurrent edits and refuses a stale base", () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        const a = yield* f.save("first"),
          b = yield* f.save("second");
        const results = yield* Effect.all(
          [Effect.result(saveOfficeFile(a)), Effect.result(saveOfficeFile(b))],
          { concurrency: "unbounded" },
        );
        expect(results.filter((r) => r._tag === "Success")).toHaveLength(1);
        const disk = yield* f.read;
        expect(results.find((r) => r._tag === "Success")?.success.revision).toBe(
          revisionForBytes(disk),
        );
        expect(yield* Effect.result(saveOfficeFile(yield* f.save("late")))).toMatchObject({
          _tag: "Failure",
          failure: { failure: "revision_conflict" },
        });
        expect(yield* f.read).toEqual(disk);
      }),
    );
    it.effect("refuses wrong package types, missing files and owner-managed paths", () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        const a = yield* f.save("invalid");
        for (const relativePath of ["Other.pptx", "Deck.docx", "Deck.xlsx", ".git/Deck.pptx"]) {
          if (relativePath !== "Other.pptx")
            yield* Effect.promise(() => writeFixtureFile(a.cwd, relativePath, f.original));
          expect((yield* Effect.result(saveOfficeFile({ ...a, relativePath })))._tag).toBe(
            "Failure",
          );
        }
        expect(yield* f.read).toEqual(f.original);
      }),
    );
  });
});
