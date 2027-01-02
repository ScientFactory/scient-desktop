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

// Feed the next key to the caret the editor actually published. A correct
// assembled string alone cannot prove the key went to the intended file.
const root = "Start.\n\n\\input{chapter}\n\nEnd.";
it.each([
  [root.replaceAll("\n", "\r\n"), "First.\n\nBody.\n", 2, 5, 2, "First.\n\nBody.\n\n\n\nZ\n"],
  [root, "Body.\r\n", 0, 6, 2, "Body.\r\n"],
  [
    root.replaceAll("\n", "\r\n"),
    "\\section{Intro}\n\nBody.",
    1,
    5,
    1,
    "\\section{Intro}\n\nZ\n\nBody.",
  ],
  [root.replaceAll("\n", "\r\n"), "\\section{Intro}\n", 1, 5, 1, "\\section{Intro}\n\nZ\n"],
] as const)(
  "keeps Enter and typing in the intended file with %j and %j",
  (main, chapter, block, at, count, expected) => {
    using f = multiOwnerFixture(main, chapter);
    const session = open(f);
    const { paper } = session;
    let caret = point(block, at);
    paper.subscribe((next) => {
      caret = next;
    });
    for (let i = 0; i < count; i++)
      expect(paper.transform!(paper.revision, caret, caret.caret, "split")).toBe(true);
    expect(paper.block(caret.block).fields[caret.field]?.text).toBe("");
    expect(paper.replace(paper.revision, { ...caret, caret: 1 }, "Z")).toBe(true);
    const verify = () => {
      expect(f.root.getSnapshot().draftSource).toBe(
        block === 0 ? main.replace("Start.", "Start.\n\n\n\nZ") : main,
      );
      expect(f.chapter.getSnapshot().draftSource).toBe(expected);
      expect(session.current()).toBe(f.read().editorSnapshot);
    };
    verify();
    for (let i = 0; i <= count; i++) expect(paper.history(false)).toBe(true);
    expect(f.root.getSnapshot().draftSource).toBe(main);
    expect(f.chapter.getSnapshot().draftSource).toBe(chapter);
    for (let i = 0; i <= count; i++) expect(paper.history(true)).toBe(true);
    verify();
  },
);

it("replays a deletion at an inline include boundary in its original file", () => {
  for (const tail of ["", "\n"]) {
    const main = "Start.\n\nP. \\input{chapter}\n\nEnd.";
    using f = multiOwnerFixture(main, "C" + tail);
    const { paper } = open(f);
    expect(paper.replace(0, point(0, 7), "Start.!")).toBe(true);
    const field = paper.block(1).fields.findIndex(({ text }) => text.includes("C"));
    const text = paper.block(1).fields[field]!.text;
    expect(
      paper.replace(
        paper.revision,
        { block: 1, field, caret: text.indexOf("C") },
        text.replace("C", ""),
      ),
    ).toBe(true);
    for (const redo of [false, true, false]) {
      expect(paper.history(redo)).toBe(true);
      expect(f.chapter.getSnapshot().draftSource).toBe(redo ? tail : "C" + tail);
      expect(f.root.getSnapshot().draftSource).toBe(main.replace("Start.", "Start.!"));
    }
    expect(paper.history(false)).toBe(true);
    expect(f.root.getSnapshot().draftSource).toBe(main);
  }
});

it("restores the original mixed line endings without invalidating earlier steps", () => {
  const chapter = "First\nline.\r\n\r\nSecond.";
  using f = multiOwnerFixture(root, chapter);
  const { paper } = open(f);
  expect(paper.replace(0, point(3, 3), "End!")).toBe(true);
  expect(paper.transform!(paper.revision, point(2, 0), 0, "joinPrevious")).toBe(true);
  expect(f.chapter.getSnapshot().draftSource).toBe("First\nline.Second.");
  expect(paper.history(false)).toBe(true);
  expect(f.chapter.getSnapshot().draftSource).toBe(chapter);
  expect(paper.history(false)).toBe(true);
  expect(f.root.getSnapshot().draftSource).toBe(root);
});

it("types before the first word of a chapter after splitting at its start", () => {
  using f = multiOwnerFixture(root, "Body.");
  const { paper } = open(f);
  expect(paper.transform!(0, point(1, 0), 0, "split")).toBe(true);
  expect(paper.replace(paper.revision, point(1, 1), "Z")).toBe(true);
  expect(f.root.getSnapshot().draftSource).toBe(root);
  expect(f.chapter.getSnapshot().draftSource).toBe("Z\n\nBody.");
});

it("keeps a new paragraph after a heading separate from the next chapter on reopen", () => {
  for (const line of ["\n", "\r\n"]) {
    const main = "\\section{H}" + line + "\\input{chapter}";
    using f = multiOwnerFixture(main, line === "\n" ? "Body." : "% Chapter\nBody.");
    const { paper } = open(f);
    expect(paper.transform!(0, point(0, 1), 1, "split")).toBe(true);
    expect(paper.replace(paper.revision, point(1, 1), "Z")).toBe(true);
    const check = () => {
      expect(f.root.getSnapshot().draftSource).toBe(
        "\\section{H}" + line.repeat(2) + "Z" + line.repeat(2) + "\\input{chapter}",
      );
      const reopened = open(f).paper;
      expect(reopened.block(1).fields[0]!.text).toBe("Z");
      expect(reopened.block(2).fields[0]!.text).toBe("Body.");
    };
    check();
    expect(paper.history(false)).toBe(true);
    expect(paper.history(false)).toBe(true);
    expect(f.root.getSnapshot().draftSource).toBe(main);
    expect(paper.history(true)).toBe(true);
    expect(paper.history(true)).toBe(true);
    check();
  }
});

it("keeps a new paragraph in a chapter ending with a heading and no newline", () => {
  const main = "\\input{chapter} End.";
  const heading = "\\section{C}";
  using f = multiOwnerFixture(main, heading);
  const { paper } = open(f);
  expect(paper.transform!(0, point(0, 1), 1, "split")).toBe(true);
  expect(paper.replace(paper.revision, point(1, 1), "Q")).toBe(true);
  const check = () => {
    expect(f.root.getSnapshot().draftSource).toBe(main);
    expect(f.chapter.getSnapshot().draftSource).toBe(heading + "\n\nQ\n\n");
    const fresh = open(f).paper;
    expect(fresh.block(1).fields[0]!.text).toBe("Q");
    expect(fresh.block(2).fields[0]!.text).toBe("End.");
  };
  check();
  expect(paper.history(false)).toBe(true);
  expect(paper.history(false)).toBe(true);
  expect(f.chapter.getSnapshot().draftSource).toBe(heading);
  expect(paper.history(true)).toBe(true);
  expect(paper.history(true)).toBe(true);
  check();
});

it("keeps both neighbours separate when removing a heading style", () => {
  const main = "Before.\n\\section{Title}\nEnd.";
  using f = multiOwnerFixture(main);
  const { paper } = open(f);
  expect(paper.transform!(0, point(1), 2, "paragraph")).toBe(true);
  expect(f.root.getSnapshot().draftSource).toBe("Before.\n\nTitle\n\nEnd.");
  expect(open(f).paper.block(2).fields[0]!.text).toBe("End.");
  expect(paper.history(false)).toBe(true);
  expect(f.root.getSnapshot().draftSource).toBe(main);
});

it("can type before the first include after editing later in the parent", () => {
  const main = "Start. \\input{chapter}\n\nEnd.";
  const chapter = "\\section{H}";
  using f = multiOwnerFixture(main, chapter);
  const { paper } = open(f);
  expect(paper.replace(0, point(0, 0), "")).toBe(true);
  expect(paper.replace(paper.revision, point(2, 5), "End.!")).toBe(true);
  expect(paper.replace(paper.revision, point(0, 1), "Q")).toBe(true);
  expect(f.root.getSnapshot().draftSource).toBe("Q\\input{chapter}\n\nEnd.!");
  expect(f.chapter.getSnapshot().draftSource).toBe(chapter);
  for (let i = 0; i < 3; i++) expect(paper.history(false)).toBe(true);
  expect(f.root.getSnapshot().draftSource).toBe(main);
});

it("retains the blank chapter's owner through Undo of a join in the parent", () => {
  using f = multiOwnerFixture(root, "X");
  const { paper } = open(f);
  expect(paper.replace(0, point(1, 0), "")).toBe(true);
  expect(paper.transform!(paper.revision, point(2, 0), 0, "joinPrevious")).toBe(true);
  expect(paper.history(false)).toBe(true);
  expect(paper.replace(paper.revision, point(2, 5), "ZEnd.")).toBe(true);
  expect(paper.replace(paper.revision, point(1, 1), "Q")).toBe(true);
  expect(f.root.getSnapshot().draftSource).toBe(root.replace("End.", "ZEnd."));
  expect(f.chapter.getSnapshot().draftSource).toBe("Q");
});

it("rebinds the blank before an empty input to the same side after a later edit", () => {
  const main = "\\documentclass{article}\n\\begin{document}\n" + root + "\n\\end{document}";
  using f = multiOwnerFixture(main, "X");
  const { paper } = open(f);
  expect(paper.replace(0, point(1, 0), "")).toBe(true);
  expect(paper.transform!(paper.revision, point(1, 0), 0, "joinPrevious")).toBe(true);
  expect(paper.replace(paper.revision, point(0, 0), "")).toBe(true);
  expect(paper.transform!(paper.revision, point(1, 4), 4, "split")).toBe(true);
  expect(paper.replace(paper.revision, point(0, 1), "Q")).toBe(true);
  expect(f.root.getSnapshot().draftSource).toContain("\nQ\\input{chapter}");
  expect(f.chapter.getSnapshot().draftSource).toBe("");
  for (let i = 0; i < 5; i++) expect(paper.history(false)).toBe(true);
  expect(f.root.getSnapshot().draftSource).toBe(main);
  expect(f.chapter.getSnapshot().draftSource).toBe("X");
});

it("remembers a blank inside the chapter even when no editable byte remains", () => {
  for (const chapter of [
    "X\\endinput",
    "\\documentclass[main]{subfiles}\\begin{document}X\\end{document}",
  ]) {
    const main = chapter.includes("subfiles") ? root.replace("\\input", "\\subfile") : root;
    using f = multiOwnerFixture(main, chapter);
    const { paper } = open(f);
    expect(paper.replace(0, point(1, 0), "")).toBe(true);
    expect(paper.replace(paper.revision, point(1, 1), "Z")).toBe(true);
    expect(f.chapter.getSnapshot().draftSource).toBe(chapter.replace("X", "Z"));
    expect(f.root.getSnapshot().draftSource).toBe(main);
  }
});

it.each(["", "\n", "\r\n"])(
  "keeps the caret in its chapter after Enter at EOF with final newline %j",
  (tail) => {
    using f = multiOwnerFixture(undefined, "Body." + tail);
    const session = open(f);
    const { paper } = session;
    const original = session.current();
    let caret = point(1, 5);
    paper.subscribe((next) => {
      caret = next;
    });
    const check = (source: string) => {
      expect(f.chapter.getSnapshot().draftSource).toBe(source);
      expect(f.root.getSnapshot().draftSource).toBe(original.rootSource);
      expect(session.current()).toBe(f.read().editorSnapshot);
      expect(session.valid()).toBe(true);
      expect(paper.block(caret.block).fields[caret.field]).toBeDefined();
    };
    expect(paper.transform!(paper.revision, caret, 5, "split")).toBe(true);
    const split = f.chapter.getSnapshot().draftSource;
    expect(split).toMatch(/^Body\.(?:\r?\n){2,3}$/u);
    check(split);
    expect(paper.block(caret.block).fields[caret.field]?.text).toBe("");
    expect(paper.replace(paper.revision, { ...caret, caret: 1 }, "X")).toBe(true);
    const typed = split.slice(0, split.length - tail.length) + "X" + tail;
    check(typed);
    for (const [redo, source] of [
      [false, split],
      [false, "Body." + tail],
      [true, split],
      [true, typed],
    ] as const) {
      expect(paper.history(redo)).toBe(true);
      check(source);
    }
    expect(paper.replace(paper.revision, point(caret.block + 1, 4), "Next.")).toBe(true);
    expect(f.chapter.getSnapshot().draftSource).toBe(typed);
    expect(f.root.getSnapshot().draftSource).toBe(original.rootSource!.replace("End.", "Next."));
  },
);

it("can type again into an emptied chapter and undo both changes", () => {
  using f = multiOwnerFixture(undefined, "X");
  const session = open(f);
  const { paper } = session;
  const original = session.current();
  expect(paper.replace(paper.revision, point(1, 0), "")).toBe(true);
  expect(f.chapter.getSnapshot().draftSource).toBe("");
  expect(session.valid()).toBe(true);
  expect(paper.replace(paper.revision, point(1, 1), "Z")).toBe(true);
  expect(f.chapter.getSnapshot().draftSource).toBe("Z");
  expect(paper.history(false)).toBe(true);
  expect(paper.history(false)).toBe(true);
  expect(f.chapter.getSnapshot().draftSource).toBe("X");
  expect(session.current().source).toBe(original.source);
  expect(f.root.getSnapshot().draftSource).toBe(original.rootSource);
});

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

it.each(["paste", "delete", "type", "insert"] as const)(
  "can %s within a table row owned by an included file",
  (kind) => {
    const main = "\\begin{tabular}{cc}\n\\input{chapter}\n\\end{tabular}";
    const chapter = "a&Blue dots\\\\\nb&Green";
    using f = multiOwnerFixture(main, chapter);
    const { paper } = open(f);
    const field = paper.block(0).fields.findIndex((item) => item.text === "Blue dots");
    expect(field).toBeGreaterThanOrEqual(0);
    const start = { block: 0, field, caret: 0 },
      end = { ...start, caret: kind === "insert" ? 0 : 4 };
    const value = kind === "delete" ? "" : "Red";
    const group = kind === "type" ? {} : undefined;
    const saved =
      kind === "paste" || kind === "insert"
        ? paper.paste!(paper.revision, start, end, { plain: value })
        : paper.replaceSelection!(paper.revision, start, end, value, undefined, group);
    expect(saved).toBe(true);
    expect(f.root.getSnapshot().draftSource).toBe(main);
    if (group)
      expect(paper.replace(paper.revision, { ...start, caret: 4 }, "Reds dots", group)).toBe(true);
    const edited = chapter.replace("Blue", kind === "insert" ? "RedBlue" : group ? "Reds" : value);
    expect(f.chapter.getSnapshot().draftSource).toBe(edited);
    expect(paper.history(false)).toBe(true);
    expect(f.chapter.getSnapshot().draftSource).toBe(chapter);
    expect(f.root.getSnapshot().draftSource).toBe(main);
    expect(paper.history(true)).toBe(true);
    expect(f.chapter.getSnapshot().draftSource).toBe(edited);
  },
);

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
