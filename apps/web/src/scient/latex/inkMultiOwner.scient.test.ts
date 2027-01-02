import { expect, it, vi } from "vite-plus/test";
import { applyDocumentEditBatch } from "../markdownEditor/persistence/markdownPersistenceRegistry";
import { multiOwnerFixture } from "./inkMultiOwnerFixture";
import { createInkSession } from "./scientTeX/inkDocument";
import { compileScientex } from "./latexVisualDocument";
import { latexOwnedSourcePatch } from "./latexSourceEditPlan";

it("keeps earlier undo when the chapter normalizes a replacement back to its original newline", () => {
  using f = multiOwnerFixture(undefined, "One\nTwo.");
  const old = f.read().editorSnapshot;
  const session = createInkSession(compileScientex(old.source, 0, old.setupSource), old, {
    write: f.write,
    read: f.read,
    reveal: () => {},
  });
  const { paper } = session;
  expect(paper.replace(paper.revision, { block: 0, field: 0, caret: 7 }, "Start.!")).toBe(true);
  const typed = session.current();
  const at = typed.source.indexOf("One\n") + 3;
  const newline = { start: at, end: at + 1, expected: "\n", replacement: "\r\n" };
  expect(session.editSource({ source: typed.source, patches: [newline] }, typed)).toBe(true);
  expect(session.current()).toBe(typed);
  expect(paper.canUndo).toBe(true);
  const start = typed.source.indexOf("Start.!");
  expect(
    session.editSource(
      {
        source: typed.source,
        patches: [latexOwnedSourcePatch(typed.source, start, start + 5, "New")!, newline],
      },
      typed,
    ),
  ).toBe(true);
  expect(f.root.getSnapshot().draftSource).toContain("New.!");
  expect(f.chapter.getSnapshot().editVersion).toBe(0);
  expect(paper.history(false)).toBe(true);
  expect(session.current().rootSource).toBe(typed.rootSource);
  expect(paper.history(false)).toBe(true);
  expect(session.current().rootSource).toBe(old.rootSource);
  expect(f.chapter.getSnapshot().editVersion).toBe(0);
  expect(paper.history(false)).toBe(false);
});

it("writes, undoes and redoes a root declaration and chapter use as one observable edit", async () => {
  using f = multiOwnerFixture();
  const old = f.read().editorSnapshot;
  const root = old.rootSource!;
  const declaration = "\\newcommand{\\markbody}{Body.}\r\n";
  const next = root.replace("\\begin{document}", declaration + "\\begin{document}");
  const body = old.source.indexOf("Body.");
  const session = createInkSession(compileScientex(old.source, 0, old.setupSource), old, {
    write: f.write,
    read: f.read,
    reveal: () => {},
  });
  const seen: string[][] = [];
  const observe = () =>
    seen.push([f.root.getSnapshot().draftSource, f.chapter.getSnapshot().draftSource]);
  f.root.subscribe(observe);
  f.chapter.subscribe(observe);
  expect(
    session.editSource(
      {
        source: old.source,
        root: { source: root, patches: [latexOwnedSourcePatch(root, 0, root.length, next)!] },
        patches: [latexOwnedSourcePatch(old.source, body, body + 5, "\\markbody")!],
      },
      old,
    ),
  ).toBe(true);
  expect(seen.length).toBeGreaterThan(0);
  for (const pair of seen) expect(pair).toEqual([next, "\\markbody"]);
  seen.length = 0;
  expect(session.paper.history(false)).toBe(true);
  for (const pair of seen) expect(pair).toEqual([root, "Body."]);
  expect(session.current().source).toBe(old.source);
  seen.length = 0;
  expect(session.paper.history(true)).toBe(true);
  for (const pair of seen) expect(pair).toEqual([next, "\\markbody"]);
  expect(await Promise.all([f.root.flushNow(), f.chapter.flushNow()])).toEqual([true, true]);
  expect(f.root.getSnapshot().baselineSource).toBe(next);
  expect(f.chapter.getSnapshot().baselineSource).toBe("\\markbody");
});

it.each(["stale", "wrong bytes", "stale document", "released", "duplicate"] as const)(
  "does not publish a partial edit when the second owner is %s",
  (failure) => {
    using f = multiOwnerFixture();
    const observer = vi.fn();
    const initial = f.root.getSnapshot();
    const entry = (lease: typeof f.root) => ({
      lease,
      edit: {
        documentId: lease.documentId,
        basedOnVersion: 0,
        patches: [
          { start: 0, end: 1, expected: lease.getSnapshot().draftSource[0]!, replacement: "!" },
        ],
      },
    });
    const first = entry(f.root);
    const second = entry(f.chapter);
    if (failure === "stale") second.edit.basedOnVersion++;
    if (failure === "wrong bytes") second.edit.patches[0]!.expected = "X";
    if (failure === "stale document") second.edit.documentId = "moved";
    if (failure === "released") f.chapter.release();
    f.root.subscribe(observer);
    expect(applyDocumentEditBatch([first, failure === "duplicate" ? first : second]).accepted).toBe(
      false,
    );
    expect(f.root.getSnapshot()).toBe(initial);
    expect(observer).not.toHaveBeenCalled();
    expect(f.chapter.getSnapshot().draftSource).toBe("Body.");
  },
);

function editBoth(f: ReturnType<typeof multiOwnerFixture>, replacement: string) {
  return applyDocumentEditBatch(
    [f.root, f.chapter].map((lease) => {
      const { editVersion, draftSource } = lease.getSnapshot();
      return {
        lease,
        edit: {
          documentId: lease.documentId,
          basedOnVersion: editVersion,
          patches: [{ start: 0, end: 1, expected: draftSource[0]!, replacement }],
        },
      };
    }),
  );
}

it("publishes both durable drafts in one guarded request when only the chapter is saved", async () => {
  const batches: string[][] = [];
  using f = multiOwnerFixture(undefined, undefined, undefined, async (files) => {
    batches.push(files.map((file) => file.contents));
    expect(files.map((file) => file.expectedRevision)).toEqual(["main-0", "chapter-0"]);
    expect(new Set(files.map((file) => file.mutationId)).size).toBe(2);
    return {
      files: files.map(({ relativePath, mutationId }) => ({
        relativePath,
        mutationId,
        revision: relativePath + "-saved",
      })),
    };
  });
  expect(editBoth(f, "X").accepted).toBe(true);
  expect(editBoth(f, "Y").accepted).toBe(true);
  expect(await f.chapter.flushNow()).toBe(true);
  expect(batches).toEqual([[f.root.getSnapshot().draftSource, "Yody."]]);
  expect(f.root.getSnapshot().baselineRevision).toBe("main.tex-saved");
  expect(f.chapter.getSnapshot().baselineRevision).toBe("chapter.tex-saved");
});

it("refuses to acknowledge either file when the server returns only one receipt", async () => {
  using f = multiOwnerFixture(undefined, undefined, undefined, async ([first]) => ({
    files: [
      { relativePath: first!.relativePath, mutationId: first!.mutationId, revision: "partial" },
    ],
  }));
  expect(editBoth(f, "X").accepted).toBe(true);
  expect(await f.root.flushNow({ stopOnConflict: true })).toBe(false);
  expect(f.root.getSnapshot().baselineRevision).toBe("main-0");
  expect(f.chapter.getSnapshot().baselineRevision).toBe("chapter-0");
  expect(f.chapter.getSnapshot().pending).toBe(true);
});

it("forgets the save group on an undo before either write starts", async () => {
  const unexpected = vi.fn(async () => ({ files: [] }));
  using f = multiOwnerFixture(undefined, undefined, undefined, unexpected);
  const originals = [f.root, f.chapter].map((lease) => lease.getSnapshot().draftSource);
  expect(editBoth(f, "X").accepted).toBe(true);
  const undo = [f.root, f.chapter].map((lease, i) => ({
    lease,
    edit: {
      documentId: lease.documentId,
      basedOnVersion: lease.getSnapshot().editVersion,
      patches: [{ start: 0, end: 1, expected: "X", replacement: originals[i]![0]! }],
    },
  }));
  expect(applyDocumentEditBatch(undo).accepted).toBe(true);
  expect(await f.chapter.flushNow()).toBe(true);
  expect(await f.root.flushNow()).toBe(true);
  expect(unexpected).not.toHaveBeenCalled();
  expect(f.chapter.getSnapshot().pending).toBe(false);
  expect(f.root.getSnapshot().pending).toBe(false);
});
