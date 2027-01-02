import { expect, it } from "vite-plus/test";
import { multiOwnerFixture } from "./inkMultiOwnerFixture";
import { compileScientex } from "./latexVisualDocument";
import {
  assembleVisualProject,
  planVisualProjectEdit,
  sameVisualIncludes,
} from "./latexProjectVisual";
import { createInkSession } from "./scientTeX/inkDocument";

const point = (block: number, caret = 2) => ({ block, field: 0, caret });

function open(f: ReturnType<typeof multiOwnerFixture>) {
  const initial = f.read().editorSnapshot;
  return createInkSession(compileScientex(initial.source, 0, initial.setupSource), initial, {
    read: f.read,
    write: f.write,
    reveal: () => {},
    projectSelection: true,
  });
}

it("replaces from the parent into an input and undoes both files in one step", () => {
  using f = multiOwnerFixture();
  const session = open(f);
  const { paper } = session;
  const old = session.current();
  const changed = old.rootSource!.replace("art.\r\n\r\n", "New");
  expect(paper.replaceSelection!(paper.revision, point(0), point(1), "New")).toBe(true);
  expect(f.root.getSnapshot().draftSource).toBe(changed);
  expect(f.chapter.getSnapshot().draftSource).toBe("dy.");
  expect(session.current().source).toBe(f.read().document.source);
  expect(paper.history(false)).toBe(true);
  expect(session.current().source).toBe(old.source);
  expect(f.root.getSnapshot().draftSource).toBe(old.rootSource);
  expect(f.chapter.getSnapshot().draftSource).toBe("Body.");
  expect(paper.history(true)).toBe(true);
  expect(f.root.getSnapshot().draftSource).toBe(changed);
  expect(f.chapter.getSnapshot().draftSource).toBe("dy.");
});

it("preserves both endpoints of a plain paste in one paragraph spanning two files", () => {
  using f = multiOwnerFixture("Lead \\input{chapter}\n\nEnd.");
  const { paper } = open(f);
  expect(paper.paste!(paper.revision, point(0), point(0, 7), { plain: "X", markup: "X" })).toBe(
    true,
  );
  expect(f.root.getSnapshot().draftSource).toBe("LeX\\input{chapter}\n\nEnd.");
  expect(f.chapter.getSnapshot().draftSource).toBe("dy.");
  expect(paper.history(false)).toBe(true);
  expect(f.root.getSnapshot().draftSource).toBe("Lead \\input{chapter}\n\nEnd.");
  expect(f.chapter.getSnapshot().draftSource).toBe("Body.");
});

it("pastes rich content into the leading chapter without writing synthetic EOF bytes", () => {
  using f = multiOwnerFixture();
  const session = open(f);
  const old = session.current();
  const { paper } = session;
  const markup = "\\textbf{New}";
  expect(paper.paste!(paper.revision, point(1), point(2), { plain: "New", markup })).toBe(true);
  expect(f.chapter.getSnapshot().draftSource).toBe("Bo" + markup);
  expect(f.root.getSnapshot().draftSource).toBe(old.rootSource!.replace("\r\n\r\nEnd.", "d."));
  expect(paper.history(false)).toBe(true);
  expect(session.current().source).toBe(old.source);
  expect(f.chapter.getSnapshot().draftSource).toBe("Body.");
});

it("keeps an emptied chapter attached between disjoint ranges of the same parent", () => {
  using f = multiOwnerFixture();
  const session = open(f);
  const before = f.read().document;
  const { paper } = session;
  expect(paper.replaceSelection!(paper.revision, point(0), point(2), "")).toBe(true);
  expect(f.chapter.getSnapshot().draftSource).toBe("");
  expect(f.root.getSnapshot().draftSource).toContain("St\\input{chapter}d.");
  expect(sameVisualIncludes(before, f.read().document)).toBe(true);
  expect(paper.history(false)).toBe(true);
  expect(session.current().source).toBe(before.source);
  expect(f.chapter.getSnapshot().draftSource).toBe("Body.");
});

it("refuses a repeated chapter even when the selected appearance is unambiguous", () => {
  using f = multiOwnerFixture("Lead\n\n\\input{chapter}\n\n\\input{chapter}\n\nEnd");
  const { paper } = open(f);
  const original = f.read().editorSnapshot;
  expect(paper.replaceSelection!(paper.revision, point(0), point(1), "New")).toBe(false);
  expect(f.read().editorSnapshot).toBe(original);
  expect(paper.history(false)).toBe(false);
});

it("rejects stale bytes, map holes, duplicate spans and generic cross-owner diffs", () => {
  using f = multiOwnerFixture();
  const { document, files } = f.read();
  const source = document.source;
  const start = source.indexOf("art.");
  const end = source.indexOf("Body.") + 2;
  const patch = { start, end, expected: source.slice(start, end), replacement: "New" };
  const edit = { source, patches: [patch], projectSelection: true } as const;
  const chapter = document.spans.find((span) => span.path === "chapter.tex")!;
  const stale = new Map(files);
  stale.set("chapter.tex", { ...files.get("chapter.tex")!, contents: "Moved." });
  for (const plan of [
    planVisualProjectEdit(document, edit, stale, "main.tex"),
    planVisualProjectEdit(document, { source, patches: [patch] }, files, "main.tex"),
    planVisualProjectEdit(
      { ...document, spans: document.spans.filter((s) => s !== chapter) },
      edit,
      files,
      "main.tex",
    ),
    planVisualProjectEdit(
      { ...document, spans: [...document.spans, chapter] },
      edit,
      files,
      "main.tex",
    ),
  ]) {
    expect(plan.error).not.toBeNull();
    expect(plan.edits.size).toBe(0);
  }
});

it("detects when an edit swallows an include command before publication", () => {
  using f = multiOwnerFixture();
  const { document, files } = f.read();
  const next = new Map(files);
  const root = next.get("main.tex")!;
  next.set("main.tex", { ...root, contents: root.contents.replace("\\input", "%\\input") });
  expect(sameVisualIncludes(document, assembleVisualProject("main.tex", next))).toBe(false);
});
