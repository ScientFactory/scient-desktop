import type { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { TextSelection } from "@tiptap/pm/state";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vitest/browser";

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

import {
  mountVisual,
  caretAfter,
  article as doc,
  type MountedVisual,
} from "./latexVisualBrowser.testkit";
import "./scient-latex.css";

const mount = (source: string) => mountVisual("browser-paragraphs", source);

/** Types `mark` at the document start and waits for that write: an earlier write would land first. */
async function settle(visual: MountedVisual, mark: string) {
  const { editor } = visual;
  const before = visual.source;
  editor.view.dispatch(editor.state.tr.insertText(mark, 1));
  await vi.waitFor(() => expect(visual.source).not.toBe(before));
  return visual.source;
}

describe("leaving a list keeps the closing line and the next block as written", () => {
  it.each([
    ["itemize", "\n\n  After."],
    ["enumerate", ""],
  ])("%s, followed by %j", async (kind, following) => {
    const list = `\\begin{${kind}}\n\\item One\n\\end{${kind}} % end list`;
    await using visual = await mount(doc(`${list}${following}`));
    const { editor } = visual;
    caretAfter(editor, "One");
    await userEvent.keyboard("{Enter}{Enter}X");
    await vi.waitFor(() => expect(visual.source).toBe(doc(`${list}\n\nX${following}`)));
  });
});

describe("a new empty paragraph is written only once it has content", () => {
  // What may follow the caret is the boundary table's below.
  const original = doc("First.\n\n  Second.");
  const typed = doc("First.\n\nMid\n\n  Second.");

  it("Enter then Backspace leaves the file as it was", async () => {
    await using visual = await mount(original);
    const { editor } = visual;
    const blocks = editor.state.doc.childCount;
    caretAfter(editor, "First.");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(editor.state.doc.childCount).toBe(blocks + 1));
    expect(await settle(visual, "z")).toBe(original.replace("First.", "zFirst."));
    await userEvent.keyboard("{Backspace}");
    await vi.waitFor(() => expect(editor.state.doc.childCount).toBe(blocks));
    expect(await settle(visual, "y")).toBe(original.replace("First.", "yzFirst."));
  });

  it("typing in it inserts only the separator and the text", async () => {
    await using visual = await mount(original);
    const { editor } = visual;
    const blocks = editor.state.doc.childCount;
    caretAfter(editor, "First.");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(editor.state.doc.childCount).toBe(blocks + 1));
    await userEvent.keyboard("Mid");
    await vi.waitFor(() => expect(visual.source).toBe(typed));
    // A pause over half a second between keys starts a new undo step, as in ProseMirror.
    for (let step = 0; step < 3 && visual.source.includes("M"); step++) {
      const before = visual.source;
      await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
      await vi.waitFor(() => expect(visual.source).not.toBe(before));
    }
    expect(visual.source).toBe(original);
  });

  it.each([
    ["labelled", "\\section{Second heading}\\label{sec:two}"],
    ["labelled on the next line", "\\section{Second heading}\n\\label{sec:two}"],
    ["without a number", "\\section*{Second heading}"],
  ])("Enter at the end of a heading %s starts a plain paragraph", async (_case, heading) => {
    await using visual = await mount(doc(`${heading}\n\nAfter.`));
    caretAfter(visual.editor, "Second heading");
    await userEvent.keyboard("{Enter}Hi");
    await vi.waitFor(() => expect(visual.source).toBe(doc(`${heading}\n\nHi\n\nAfter.`)));
  });

  it("a save between the letters typed in it keeps them one undo step", async () => {
    await using visual = await mount(original);
    const { editor } = visual;
    caretAfter(editor, "First.");
    await userEvent.keyboard("{Enter}");
    // Each letter comes 10 ms after the last however long its save takes: one undo step.
    const start = editor.state.tr.time;
    for (const [index, key] of ["M", "i", "d"].entries()) {
      editor.view.dispatch(editor.state.tr.insertText(key).setTime(start + index * 10));
      await vi.waitFor(() => expect(visual.source).toContain("Mid".slice(0, index + 1)));
    }
    await vi.waitFor(() => expect(visual.source).toBe(typed));
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    await vi.waitFor(() => expect(visual.source).toBe(original));
  });

  it("keeps an authored \\par", async () => {
    const original = doc("First.\n\n\\par\n\nSecond.");
    await using visual = await mount(original);
    const { editor } = visual;
    caretAfter(editor, "Second.");
    await userEvent.keyboard("!");
    await vi.waitFor(() => expect(visual.source).toBe(doc("First.\n\n\\par\n\nSecond.!")));
    caretAfter(editor, "First.");
    await userEvent.keyboard("{Enter}{Backspace}");
    expect(await settle(visual, "z")).toBe(doc("zFirst.\n\n\\par\n\nSecond.!"));
  });
});

describe("a paragraph the user empties is a deletion, and its place stays editable", () => {
  it.each([
    ["Backspace over the only paragraph", "X", false],
    // Selected from its end back to its start, as Shift+Home does on Linux and Windows.
    ["clearing a selected sentence", "One sentence here.", true],
  ])("%s, then typing", async (_case, body, selected) => {
    const original = doc(body);
    await using visual = await mount(original);
    const { editor } = visual;
    caretAfter(editor, body);
    const end = editor.state.selection.from;
    if (selected)
      editor.view.dispatch(
        editor.state.tr.setSelection(
          TextSelection.create(editor.state.doc, end, end - body.length),
        ),
      );
    await userEvent.keyboard("{Backspace}");
    await vi.waitFor(() => expect(visual.source).not.toBe(original));
    expect(visual.source).not.toContain(body);
    await userEvent.keyboard("Hello");
    await vi.waitFor(() => expect(visual.source).toBe(doc("Hello")));
    expect(editor.isEditable).toBe(true);
  });
});

const CLEARED = [
  ["the top level", false, (body: string) => body],
  ["the top level", true, (body: string) => body],
  ["a quote", false, (body: string) => `\\begin{quote}\n${body}\n\\end{quote}`],
  [
    "a list item",
    false,
    (body: string) =>
      `\\begin{itemize}\n\\item ${body.replaceAll("\n\n", "\n\n  ")}\n\\end{itemize}`,
  ],
] as const;

describe("emptying one of several paragraphs removes it from the file and keeps its place", () => {
  it.each(CLEARED)("in %s (typed first: %s)", async (_container, typedFirst, wrap) => {
    const document = (body: string) => doc(wrap(body));
    const lead = typedFirst ? "XFirst." : "First.";
    await using visual = await mount(document("First.\n\nSecond.\n\nThird."));
    const { editor } = visual;
    caretAfter(editor, "Second.");
    const end = editor.state.selection.from;
    // The letter and the key land in one task: the letter is not yet written when the key runs.
    if (typedFirst) {
      caretAfter(editor, "");
      editor.view.dispatch(editor.state.tr.insertText("X"));
    }
    editor.view.dispatch(
      editor.state.tr.setSelection(
        TextSelection.create(
          editor.state.doc,
          end + (typedFirst ? 1 : 0),
          end + (typedFirst ? 1 : 0) - 7,
        ),
      ),
    );
    editor.view.someProp("handleKeyDown", (handle) =>
      handle(editor.view, new KeyboardEvent("keydown", { key: "Backspace" })),
    );
    await vi.waitFor(() => expect(visual.source).toBe(document(`${lead}\n\nThird.`)));
    await userEvent.keyboard("Hi");
    // A new paragraph is a blank line and its text; the next one keeps its indentation.
    await vi.waitFor(() =>
      expect(visual.source).toBe(document(`${lead}\n\nHi\n\nThird.`).replace("  Hi", "Hi")),
    );
  });
});

describe("every empty paragraph Enter makes waits for text", () => {
  it.each([
    ["at the top level", "First.\n\n  Second."],
    ["inside a quote", "\\begin{quote}\nFirst.\n\n  Second.\n\\end{quote}"],
  ])("%s, Enter three times writes nothing, then only the text typed", async (_case, body) => {
    const original = doc(`Lead.\n\n${body}`);
    await using visual = await mount(original);
    const { editor } = visual;
    const blocks = editor.state.doc.textContent;
    caretAfter(editor, "First.");
    await userEvent.keyboard("{Enter}{Enter}{Enter}");
    expect(editor.state.doc.textContent).toBe(blocks);
    expect(await settle(visual, "z")).toBe(original.replace("Lead.", "zLead."));
    await userEvent.keyboard("Hi");
    await vi.waitFor(() =>
      expect(visual.source).toBe(
        original.replace("Lead.", "zLead.").replace("First.", "First.\n\nHi"),
      ),
    );
  });
});

describe("a new empty paragraph keeps its place", () => {
  it.each([
    ["a quote", "\\begin{quote}\nFirst.\n\n  Second.\n\\end{quote}"],
    ["a theorem", "\\begin{theorem}\nFirst.\n\n  Second.\n\\end{theorem}"],
  ])("inside %s, as at the top level", async (_case, body) => {
    const original = doc(`Lead.\n\n${body}`, "\\newtheorem{theorem}{Theorem}\n");
    await using visual = await mount(original);
    const { editor } = visual;
    caretAfter(editor, "First.");
    await userEvent.keyboard("{Enter}");
    expect(await settle(visual, "z")).toBe(original.replace("Lead.", "zLead."));
    await userEvent.keyboard("{Backspace}");
    expect(await settle(visual, "y")).toBe(original.replace("Lead.", "yzLead."));
    caretAfter(editor, "First.");
    await userEvent.keyboard("{Enter}Hi");
    await vi.waitFor(() =>
      expect(visual.source).toBe(
        original.replace("Lead.", "yzLead.").replace("First.", "First.\n\nHi"),
      ),
    );
  });

  it.each([
    [
      "its paragraph changes",
      "First.\n\n  Second.",
      "First!\n\n  Second.",
      "First!\n\nHere\n\n  Second.",
    ],
    [
      "a paragraph with the same text follows",
      "First.\n\nOther.\n\nFirst.\n\n  Second.",
      "First!\n\nOther.\n\nFirst.\n\n  Second.",
      "First!\n\nHere\n\nOther.\n\nFirst.\n\n  Second.",
    ],
    [
      "a paragraph is added above",
      "First.\n\n  Second.",
      "Top.\n\nFirst.\n\n  Second.",
      "Top.\n\nFirst.\n\nHere\n\n  Second.",
    ],
  ])("when another writer changes the file and %s", async (_case, body, changed, typed) => {
    await using visual = await mount(doc(body));
    const { editor } = visual;
    caretAfter(editor, "First.");
    await userEvent.keyboard("{Enter}");
    visual.replaceSource(doc(changed));
    const shown = changed.replace(/\s/gu, "");
    await vi.waitFor(() => expect(editor.state.doc.textContent.replace(/\s/gu, "")).toBe(shown));
    await userEvent.keyboard("Here");
    await vi.waitFor(() => expect(visual.source).toBe(doc(typed)));
  });
});

it("a new empty paragraph keeps its place when another writer changes the first of two equal ones", async () => {
  await using visual = await mount(doc("First.\n\nOther.\n\nFirst.\n\n  Second."));
  const { editor } = visual;
  caretAfter(editor, "First.");
  await userEvent.keyboard("{Enter}");
  visual.replaceSource(doc("First!\n\nOther.\n\nFirst.\n\n  Second."));
  await vi.waitFor(() => expect(editor.state.doc.textContent).toContain("First!"));
  await userEvent.keyboard("Here");
  await vi.waitFor(() =>
    expect(visual.source).toBe(doc("First!\n\nHere\n\nOther.\n\nFirst.\n\n  Second.")),
  );
});

it("keeps the space just typed when another paragraph changes outside, and only while the file has it", async () => {
  const original = doc(
    "First.\n\n\\begin{itemize}\n\\item Point.\n\\item Next.\n\\end{itemize}\n\nResult\n\nResult follows.\n\nTail.",
  );
  await using visual = await mountVisual("browser-paragraphs", original);
  const { editor } = visual;
  const outside = async (source: string, shown: string) => {
    visual.replaceSource(source);
    await vi.waitFor(() => expect(editor.state.doc.textContent).toContain(shown));
  };
  for (const [index, text] of ["First.", "Point."].entries()) {
    caretAfter(editor, text);
    await userEvent.keyboard(" one ");
    await vi.waitFor(() => expect(visual.source).toContain(`${text} one `));
    await outside(visual.source.replace(/Tail.*/u, `Tail${index}`), `Tail${index}`);
    await userEvent.keyboard("two");
    await vi.waitFor(() => expect(visual.source).toContain(`${text} one two`));
  }
  // A list item leaves the old space at the end of its line, where LaTeX ignores it.
  expect(visual.source.replace(/ +$/gmu, "")).toBe(
    original
      .replace("First.", "First. one two")
      .replace("Point.", "Point. one two")
      .replace("Tail.", "Tail1"),
  );
  // The other writer takes the space away; the next paragraph has the same words and a space.
  caretAfter(editor, "Result");
  await userEvent.keyboard(" ");
  await vi.waitFor(() => expect(visual.source).toContain("Result \n"));
  await outside(visual.source.replace("Result \n", "Result\n").replace("Tail1", "Tail2"), "Tail2");
  await userEvent.keyboard("s");
  await vi.waitFor(() => expect(visual.source).toContain("\n\nResults\n\nResult follows."));
});

it("typing goes on in its place while words on both sides of it change outside", async () => {
  await using visual = await mountVisual("browser-paragraphs", doc("one $x$ two three $y$ four."));
  caretAfter(visual.editor, "two");
  for (const [key, before, after] of [
    ["X", "one $x$", "Once $x$"],
    ["Y", "three $y$", "Threes $y$"],
    ["Z", "Once $x$", "one more $x$"],
  ] as const) {
    await userEvent.keyboard(key);
    await vi.waitFor(() => expect(visual.source).toContain(key));
    // Both sides of the caret change in one save of the other program.
    visual.replaceSource(visual.source.replace(before, after).replace(/\.$/mu, "!."));
    await vi.waitFor(() =>
      expect(visual.editor.state.doc.textContent.match(/!/gu)).toHaveLength("XYZ".indexOf(key) + 1),
    );
  }
  await userEvent.keyboard("s");
  await vi.waitFor(() =>
    expect(visual.source).toBe(doc("one more $x$ twoXYZs Threes $y$ four!!!.")),
  );
});

describe("a pending paragraph keeps its place through each separate outside change", () => {
  const containers = {
    "at the top level": ["First.\n\n  Second.", "First."],
    "in a quote": ["\\begin{quote}\nFirst.\n\n  Second.\n\\end{quote}", "First."],
    "after leaving a list": [
      "\\begin{itemize}\n\\item First.\n\\end{itemize}\n\n  Second.",
      "\\end{itemize}",
    ],
  } as const;
  const changes = {
    above: (body: string) => body.replace("First.", "First!"),
    below: (body: string) => body.replace("Second.", "Second!"),
    "on both sides": (body: string) =>
      body.replace("First.", "First!").replace("Second.", "Second!"),
    between: (body: string) => body.replace("\n\n  Second.", "\n\nAdded.\n\n  Second."),
    "before it": (body: string) => body.replace("First.", "Added.\n\nFirst."),
  } as const;
  // Every change at the top level; a container adds its own path back to the file, not a way
  // to find the place.
  it.each([
    ["at the top level", "above", "type"],
    ["at the top level", "above", "Backspace"],
    ["at the top level", "below", "type"],
    ["at the top level", "on both sides", "type"],
    ["at the top level", "between", "type"],
    ["at the top level", "before it", "type"],
    ["in a quote", "above", "type"],
    ["in a quote", "above", "Backspace"],
    ["in a quote", "on both sides", "type"],
    ["in a quote", "between", "type"],
    ["after leaving a list", "above", "type"],
    ["after leaving a list", "above", "Backspace"],
    ["after leaving a list", "between", "type"],
  ] as const)("%s, changed %s, then %s", async (where, when, then) => {
    const [body, above] = containers[where];
    const original = doc(`Lead.\n\n${body}\n\nTail.`);
    await using visual = await mountVisual("browser-paragraphs", original, { captureFinish: true });
    const { editor } = visual;
    caretAfter(editor, "First.");
    await userEvent.keyboard(above === "First." ? "{Enter}" : "{Enter}{Enter}");
    const changed = changes[when](original);
    visual.replaceSource(changed);
    await vi.waitFor(() =>
      expect(editor.state.doc.textContent).toContain(
        changed.includes("Added.") ? "Added." : changed.includes("First!") ? "First!" : "Second!",
      ),
    );
    const first = changed.includes("First!") ? "First!" : "First.";
    const anchor = above === "First." ? first : above;
    const expected =
      then === "type"
        ? changed.replace(anchor, `${anchor}\n\nHi`)
        : changed.replace(first, `${first}z`);
    await userEvent.keyboard(then === "type" ? "Hi" : "{Backspace}z");
    // Keep automatic publication for both actions in every container. The remaining
    // cases check the same placement at the editor's synchronous finish boundary.
    if (when === "above") await vi.waitFor(() => expect(visual.source).toBe(expected));
    else {
      expect(visual.finishEditing?.()).toBe(true);
      expect(visual.source).toBe(expected);
    }
  });
});

describe("a pending paragraph whose place cannot be proved leaves, and the caret shows where typing goes", () => {
  it.each([
    ["at the top level", "First.\n\n  Second.", "Lead.", "Lead.Hi"],
    ["in a quote", "\\begin{quote}\nFirst.\n\n  Second.\n\\end{quote}", "One.", "HiOne."],
  ])("%s", async (_case, body, _at, typed) => {
    const original = doc(`Lead.\n\n${body}\n\nTail.`);
    await using visual = await mount(original);
    const { editor } = visual;
    const blocks = editor.state.doc.childCount;
    caretAfter(editor, "First.");
    await userEvent.keyboard("{Enter}");
    const changed = original.replace("First.\n\n  Second.", "One.\n\nTwo.\n\nThree.");
    visual.replaceSource(changed);
    await vi.waitFor(() => expect(editor.state.doc.textContent).toContain("Three."));
    if (!body.includes("quote")) expect(editor.state.doc.childCount).toBe(blocks + 1);
    await userEvent.keyboard("Hi");
    await vi.waitFor(() =>
      expect(visual.source).toBe(changed.replace(typed.replace("Hi", ""), typed)),
    );
  });

  it("pending lines leave when another writer swaps the blocks around them", async () => {
    const original = doc("Lead.\n\nFirst.\n\nSecond.\n\nTail.");
    await using visual = await mount(original);
    const { editor } = visual;
    caretAfter(editor, "First.");
    await userEvent.keyboard("{Enter}{Enter}{Enter}{ArrowUp}");
    expect(editor.state.doc.childCount).toBe(7);
    visual.replaceSource(original.replace("First.\n\nSecond.", "Second.\n\nFirst."));
    await vi.waitFor(() => expect(editor.state.doc.textContent).toBe("Lead.Second.First.Tail."));
    expect(editor.state.doc.childCount).toBe(4);
  });

  it("a caret after a split stays where it was when another writer changes the formatting", async () => {
    await using visual = await mount(doc("Lead.\n\nA \\textbf{bright} day."));
    const { editor } = visual;
    caretAfter(editor, "bri");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(visual.source).toContain("\\textbf{bri}\n\n\\textbf{ght}"));
    visual.replaceSource(visual.source.replaceAll("\\textbf", "\\textit"));
    await vi.waitFor(() => expect(editor.state.doc.textContent).toContain("ght day."));
    await userEvent.keyboard("{Backspace}");
    await vi.waitFor(() => expect(visual.source).not.toContain("\\textit{bri}\n\n"));
    expect(visual.source).toContain("day.");
    expect(editor.state.doc.textContent).toContain("A bright day.");
  });
});

describe("an edit undone by hand writes back the bytes that were there", () => {
  const typeThenErase = async (visual: MountedVisual, original: string) => {
    const { editor } = visual;
    caretAfter(editor, "First.");
    await userEvent.keyboard("{Enter}Hi");
    await vi.waitFor(() => expect(visual.source).toContain("Hi"));
    await userEvent.keyboard("{Backspace}{Backspace}");
    await vi.waitFor(() => expect(visual.source).not.toContain("H"));
    expect(await settle(visual, "z")).toBe(original.replace("Lead.", "zLead."));
  };
  const splitThenJoin = async (visual: MountedVisual, original: string, at: string) => {
    const { editor } = visual;
    caretAfter(editor, at);
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(visual.source).not.toBe(original));
    await userEvent.keyboard("{Backspace}");
    expect(await settle(visual, "z")).toBe(original.replace("Lead.", "zLead."));
  };

  // At the top level, see "erasing a new paragraph keeps the next paragraph's indentation".
  it("typing a new paragraph then erasing it, inside a quote", async () => {
    const original = doc("Lead.\n\n\\begin{quote}\nFirst.\n\n  Second.\n\\end{quote}");
    await using visual = await mount(original);
    await typeThenErase(visual, original);
  });

  it.each([
    ["a group inside a quote", "\\begin{quote}\nA \\textbf{bright} day.\n\\end{quote}"],
    ["two authored groups side by side", "A \\textbf{bri}\\textbf{ght} day."],
  ])("splitting %s then joining it", async (_case, body) => {
    const original = doc(`Lead.\n\n${body}`);
    await using visual = await mount(original);
    await splitThenJoin(visual, original, "bri");
  });

  it("two authored groups side by side stay two when the paragraph changes", async () => {
    await using visual = await mount(doc("A \\textbf{bri}\\textbf{ght} day."));
    const { editor } = visual;
    caretAfter(editor, "day");
    await userEvent.keyboard("s");
    await vi.waitFor(() => expect(visual.source).toBe(doc("A \\textbf{bri}\\textbf{ght} days.")));
  });
});

describe("completing a new paragraph writes only what was typed", () => {
  const source = "First.\n\nOld % note\ntext.";
  const completed = doc("First.\n\nOld text.\n\nOld % note\ntext.");
  it.each([
    ["straight on", async () => {}],
    [
      "after a letter typed and undone",
      async (visual: MountedVisual) => {
        const { editor } = visual;
        editor.view.dispatch(closeHistory(editor.state.tr));
        await userEvent.keyboard("X");
        await vi.waitFor(() => expect(visual.source).toContain("texX"));
        await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
        await vi.waitFor(() => expect(visual.source).not.toContain("texX"));
      },
    ],
    [
      "after another writer changes the comment and back",
      async (visual: MountedVisual) => {
        const { editor } = visual;
        const written = visual.source;
        visual.replaceSource(written.replace("% note", "% changed"));
        await vi.waitFor(() => expect(editor.state.doc.textContent).toContain("Old tex"));
        visual.replaceSource(written);
        await vi.waitFor(() => expect(visual.source).toBe(written));
        caretAfter(editor, "Old tex");
      },
    ],
    [
      "after another writer changes the comment",
      async (visual: MountedVisual) => {
        const { editor } = visual;
        visual.replaceSource(visual.source.replace("% note", "% changed"));
        await vi.waitFor(() => expect(visual.source).toContain("% changed"));
        caretAfter(editor, "Old tex");
      },
    ],
  ])("%s", async (_case, between) => {
    await using visual = await mount(doc(source));
    const { editor } = visual;
    caretAfter(editor, "First.");
    await userEvent.keyboard("{Enter}Old tex");
    await vi.waitFor(() => expect(visual.source).toContain("Old tex\n"));
    await between(visual);
    await userEvent.keyboard("t.");
    const expected = visual.source.includes("% changed")
      ? completed.replace("% note", "% changed")
      : completed;
    await vi.waitFor(() => expect(visual.source).toBe(expected));
  });
});

describe("an edit between equal-looking paragraphs keeps the one the user kept", () => {
  /** Selects from the start of the paragraph holding `from` to the start of the one holding `to`. */
  const selectStarts = (editor: Editor, from: number, to: number, backward: boolean) => {
    const start = (index: number) => {
      let position = 0;
      for (let at = 0; at < index; at++) position += editor.state.doc.child(at).nodeSize;
      return position + 1;
    };
    const [anchor, head] = backward ? [start(to), start(from)] : [start(from), start(to)];
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, anchor, head)),
    );
    editor.view.focus();
  };
  it.each([
    // A deleted paragraph's comment stays, on a line of its own.
    ["Old % note\ntext.\n\nOld text.\n\nTail.", false, "% note\n\nOld text.\n\nTail."],
    ["Old text.\n\nOld % note\ntext.\n\nTail.", true, "Old % note\ntext.\n\nTail."],
  ])("deleting the first of %j (backward: %s), then typing", async (body, backward, deleted) => {
    await using visual = await mount(doc(body));
    const { editor } = visual;
    selectStarts(editor, 0, 1, backward);
    await userEvent.keyboard("{Backspace}");
    await vi.waitFor(() => expect(visual.source).toBe(doc(deleted)));
    await userEvent.keyboard("X");
    await vi.waitFor(() => expect(visual.source).toBe(doc(deleted.replace("Old", "XOld"))));
  });

  it.each([
    ["before", "First.", "First.\n\nOld text.X\n\nOld % note\ntext."],
    ["after", "text.", "First.\n\nOld % note\ntext.\n\nOld text.X"],
  ])("pasting equal text %s it, then typing", async (_case, at, typed) => {
    await using visual = await mount(doc("First.\n\nOld % note\ntext."));
    const { editor } = visual;
    caretAfter(editor, at);
    await userEvent.keyboard("{Enter}");
    editor.view.pasteText("Old text.");
    await userEvent.keyboard("X");
    await vi.waitFor(() => expect(visual.source).toBe(doc(typed)));
  });
});

describe("erasing a new paragraph keeps the next paragraph's indentation", () => {
  // Inside a quote, see "typing a new paragraph then erasing it, inside a quote" above.
  it("with and without an edit to that paragraph between", async () => {
    const original = doc("Lead.\n\nFirst.\n\n  Second.");
    await using visual = await mount(original);
    const { editor } = visual;
    for (const edited of [false, true]) {
      const before = visual.source;
      caretAfter(editor, "First.");
      await userEvent.keyboard("{Enter}Hi");
      await vi.waitFor(() => expect(visual.source).toContain("Hi"));
      if (edited) {
        caretAfter(editor, "Second.");
        await userEvent.keyboard("x");
        await vi.waitFor(() => expect(visual.source).toContain("Second.x"));
        caretAfter(editor, "Hi");
      }
      await userEvent.keyboard("{Backspace}{Backspace}");
      const expected = edited ? before.replace("Second.", "Second.x") : before;
      await vi.waitFor(() => expect(visual.source).toBe(expected));
      await userEvent.keyboard("{Backspace}");
    }
  });
});

describe("a new paragraph is written as a separator and its text at the boundary", () => {
  // A paragraph below takes a separator after the text ("typing in it inserts only the separator
  // and the text"); a display, which has its own insertion
  // rule, and a box take none (as a heading, list or figure would); the end of the body has
  // nothing below.
  it.each([
    ["a display", "First.\n\\[x\\]", "First.\n\nHi\n\\[x\\]"],
    [
      "an environment box",
      "First.\n\\begin{center}\nBox\n\\end{center}",
      "First.\n\nHi\n\\begin{center}\nBox\n\\end{center}",
    ],
    ["the end of the body", "First.", "First.\n\nHi"],
  ])("before %s", async (_case, body, typed) => {
    await using visual = await mount(doc(body));
    const { editor } = visual;
    caretAfter(editor, "First.");
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard("Hi");
    await vi.waitFor(() => expect(visual.source).toBe(doc(typed)));
  });

  it("after a line with a trailing comment", async () => {
    await using visual = await mount(doc("First. % kept\n\nSecond."));
    const { editor } = visual;
    caretAfter(editor, "First.");
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard("Hi");
    await vi.waitFor(() => expect(visual.source).toBe(doc("First. % kept\n\nHi\n\nSecond.")));
  });

  it("at the start of the body", async () => {
    await using visual = await mount(doc("First.\n\n  Second."));
    const { editor } = visual;
    caretAfter(editor, "");
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1)));
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(editor.state.doc.firstChild?.content.size).toBe(0));
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1)));
    await userEvent.keyboard("Hi");
    await vi.waitFor(() => expect(visual.source).toBe(doc("Hi\n\nFirst.\n\n  Second.")));
  });
});

describe("the first paragraph of a list item keeps the next gap", () => {
  const list = (body: string) => doc("\\begin{itemize}\n\\item " + body + "\n\\end{itemize}");
  const selectMid = (editor: Editor) => {
    caretAfter(editor, "Mid");
    const end = editor.state.selection.from;
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, end - 3, end)),
    );
  };
  it("clears the first slot and refills it", async () => {
    await using visual = await mount(list("Mid\n\n  Last."));
    const { editor } = visual;
    selectMid(editor);
    await userEvent.keyboard("{Backspace}");
    await vi.waitFor(() => expect(visual.source).toBe(list("\n\n  Last.")));
    await userEvent.keyboard("New");
    await vi.waitFor(() => expect(visual.source).toBe(list("New\n\n  Last.")));
  });
  it.each(["\n\n% keep\n  Last.", "\\par\n  Last."])("splits with %j", async (gap) => {
    await using visual = await mount(list("First." + gap));
    const { editor } = visual;
    caretAfter(editor, "First.");
    await userEvent.keyboard("{Enter}New");
    await vi.waitFor(() => expect(visual.source).toBe(list("First.\n\\item New" + gap)));
  });
});

it("Enter splits a macro's argument only where the build takes a paragraph", async () => {
  // \textbf reads a short argument, which a blank line ends; the second one stands in a group.
  const setup = String.raw`\newcommand{\banner}[2]{{\textbf{#1}\par}{#2\par}}` + "\n";
  await using visual = await mount(doc("\\banner{Own title}{Own subtitle}", setup));
  const { editor } = visual;
  caretAfter(editor, "Own ti");
  await userEvent.keyboard("{Enter}");
  await expect
    .poll(() => visual.container.textContent)
    .toContain("This edit is unavailable in Visual");
  await userEvent.keyboard("Z");
  await vi.waitFor(() =>
    expect(visual.source).toBe(doc("\\banner{Own tiZtle}{Own subtitle}", setup)),
  );
  caretAfter(editor, "Own sub");
  await userEvent.keyboard("{Enter}Z");
  await vi.waitFor(() =>
    expect(visual.source).toBe(doc("\\banner{Own tiZtle}{Own sub\n\nZtitle}", setup)),
  );
  const paste = (text: string) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    editor.view.dom.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
    );
  };
  caretAfter(editor, "Own tiZ");
  paste("one\n\ntwo");
  await expect
    .poll(() => visual.container.textContent)
    .toContain("This edit is unavailable in Visual");
  paste("P");
  await vi.waitFor(() =>
    expect(visual.source).toBe(doc("\\banner{Own tiZPtle}{Own sub\n\nZtitle}", setup)),
  );
});
