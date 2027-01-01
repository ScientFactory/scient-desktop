import type { ReactNode } from "react";

import type { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { EditorState, NodeSelection, TextSelection } from "@tiptap/pm/state";
import { EditorView } from "@tiptap/pm/view";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";
import { projectLatexVisualDocument } from "./latexVisualDocument";
import {
  scientMarkdownParser,
  scientMarkdownSchema,
} from "~/scient/markdownEditor/prosemirror/schema";

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

import { mountVisual, type MountedVisual } from "./latexVisualBrowser.testkit";
import { AfterDisplayCaret } from "./latexObjectCaret";
import { createWorkspaceFocusController } from "~/lib/workspaceFocus";
import "./scient-latex.css";

const draftKey = "clipboard-regression";
const document = (body: string, packages = "amsmath,hyperref,natbib") =>
  `\\documentclass{article}\n\\usepackage{${packages}}\n\\begin{document}\n${body}\n\\end{document}`;

/** Some clipboard operations reopen the same file. */
function clipboardFixture() {
  let current: MountedVisual | undefined;
  const close = async () => current?.[Symbol.asyncDispose]();
  return {
    async mount(
      body: string,
      disabled = false,
      packages?: string,
      projectIncomplete = false,
      eol = "\n",
    ) {
      current = await mountVisual(draftKey, document(body, packages).replaceAll("\n", eol), {
        viewport: [1300, 900],
        width: 1100,
        height: 850,
        disabled,
        projectIncomplete,
        renderEmptyFirst: true,
      });
      return current.editor;
    },
    get host() {
      return current!.container;
    },
    get source() {
      return current!.source;
    },
    get edits() {
      return current!.edits;
    },
    close,
    [Symbol.asyncDispose]: close,
  };
}

function clipboard(editor: Editor, type: "copy" | "cut" | "paste", data = new DataTransfer()) {
  editor.view.dom.dispatchEvent(
    new ClipboardEvent(type, { clipboardData: data, bubbles: true, cancelable: true }),
  );
  return data;
}

function selectCommand(editor: Editor, index = 0) {
  let found: number | null = null;
  let seen = 0;
  editor.state.doc.descendants((node, position) => {
    if (found === null && node.type.name === "latexInlineCommand" && seen++ === index)
      found = position;
  });
  expect(found).not.toBeNull();
  editor.view.dispatch(
    editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, found!)),
  );
}

it("copies and pastes mixed commands, escaping and Hebrew, then undoes to the exact source", async () => {
  await using fixture = clipboardFixture();
  const body = String.raw`לפני 50\% \ref{sec:one} \citep[see][p.~7]{alpha,beta} \href{https://example.test}{Read this} \footnote{Footnote text.} אחרי.`;
  const editor = await fixture.mount(body + "\n\nDestination.");
  const original = fixture.source;
  editor.commands.setTextSelection({ from: 1, to: editor.state.doc.firstChild!.nodeSize - 1 });
  const transfer = clipboard(editor, "copy");
  expect(transfer.getData("text/plain")).toBe(body);
  expect(fixture.source).toBe(original);
  expect(fixture.edits).toBe(0);
  editor.commands.setTextSelection(editor.state.doc.content.size - 1);
  clipboard(editor, "paste", transfer);
  await expect.poll(() => fixture.source).not.toBe(original);
  expect(fixture.source.match(/\\ref\{sec:one\}/gu)).toHaveLength(2);
  expect(fixture.source.match(/\\citep\[see\]\[p\.~7\]\{alpha,beta\}/gu)).toHaveLength(2);
  expect(fixture.source.match(/\\href\{https:\/\/example\.test\}\{Read this\}/gu)).toHaveLength(2);
  expect(fixture.source.match(/\\footnote\{Footnote text\.\}/gu)).toHaveLength(2);
  editor.commands.undo();
  await expect.poll(() => fixture.source).toBe(original);
});

it("cuts the selected command to the clipboard and undo restores exact source", async () => {
  await using fixture = clipboardFixture();
  const editor = await fixture.mount(String.raw`Before \ref{sec:one} after.`);
  const original = fixture.source;
  selectCommand(editor);
  expect(clipboard(editor, "cut").getData("text/plain")).toBe(String.raw`\ref{sec:one}`);
  await expect.poll(() => fixture.source).not.toBe(original);
  expect(fixture.source).not.toContain(String.raw`\ref{sec:one}`);
  editor.commands.undo();
  await expect.poll(() => fixture.source).toBe(original);
});

/** The position just after the first text match. */
function after(editor: Editor, text: string) {
  let at = -1;
  editor.state.doc.descendants((node, position) => {
    const index = node.isText ? node.text!.indexOf(text) : -1;
    if (at < 0 && index >= 0) at = position + index + text.length;
  });
  expect(at).toBeGreaterThan(0);
  return at;
}

/** Drags a command chip, the first unless told, to a position. */
function drag(editor: Editor, to: number, index = 0) {
  selectCommand(editor, index);
  const { view } = editor;
  const transfer = new DataTransfer();
  const event = (type: string, position: number, offset: number) => {
    const box = view.coordsAtPos(position);
    view.dom.dispatchEvent(
      new DragEvent(type, {
        dataTransfer: transfer,
        bubbles: true,
        cancelable: true,
        clientX: box.left + offset,
        clientY: (box.top + box.bottom) / 2,
      }),
    );
  };
  event("dragstart", view.state.selection.from, 2);
  event("drop", to, -1);
  event("dragend", to, -1);
}

it("moves a locked note across words by cut and paste and by drag, both ways", async () => {
  await using fixture = clipboardFixture();
  // The review's probe, and an ordinary note beside them.
  for (const note of [
    String.raw`\marginpar{R}`,
    String.raw`\footnotemark`,
    String.raw`\footnotemark[3]`,
    String.raw`\footnotetext{N}`,
    String.raw`\footnote{Body}`,
  ]) {
    const editor = await fixture.mount(`One${note} word end.`);
    selectCommand(editor);
    const cut = clipboard(editor, "cut");
    await expect.poll(() => fixture.source).toBe(document("One word end."));
    editor.commands.setTextSelection(after(editor, "One word end"));
    clipboard(editor, "paste", cut);
    await expect.poll(() => fixture.source).toBe(document(`One word end${note}.`));
    drag(editor, after(editor, "One"));
    await expect.poll(() => fixture.source).toBe(document(`One${note} word end.`));
    drag(editor, after(editor, " word end"));
    await expect.poll(() => fixture.source).toBe(document(`One word end${note}.`));
    await fixture.close();
  }
});

// Once the caret leaves a paragraph, the browser finds no text in it until its next frame.
it("drops a note at the pointer in a paragraph the caret has just left", async () => {
  await using fixture = clipboardFixture();
  const editor = await fixture.mount(String.raw`One \marginpar{A} word.` + "\n\nNext Yon.");
  const moved = document(String.raw`One  word.` + "\n\n" + String.raw`Next Yon\marginpar{A}.`);
  drag(editor, after(editor, "Yon"));
  await expect.poll(() => fixture.source).toBe(moved);
  // The first drop's rendering of the paragraph has ended: the second must do it again.
  const target = editor.view.nodeDOM(editor.state.doc.firstChild!.nodeSize) as HTMLElement;
  expect(target.textContent).toContain("Next Yon");
  await expect.poll(() => target.style.contentVisibility).toBe("");
  editor.commands.undo();
  drag(editor, after(editor, "Yon"));
  await expect.poll(() => fixture.source).toBe(moved);
});

it("cuts, drags and pastes beside a piece by the piece's own bytes alone", async () => {
  await using fixture = clipboardFixture();
  // A drag moves only the chip: the words it crosses keep their spelling, spaces and comments.
  for (const between of [String.raw`\textit{word}`, "two   words", "two % hidden\nwords"]) {
    const editor = await fixture.mount(`One\\todo{x} ${between} end.`, false, "todonotes");
    drag(editor, after(editor, " end"));
    await expect
      .poll(() => fixture.source)
      .toBe(document(`One ${between} end\\todo{x}.`, "todonotes"));
    await fixture.close();
  }
  // A cut note takes its own comment along, and pasting it back writes the comment once.
  const note = "\\marginpar{R % title\ntext}";
  let editor = await fixture.mount(`One${note} word end.`);
  selectCommand(editor);
  const cut = clipboard(editor, "cut");
  await expect.poll(() => fixture.source).toBe(document("One word end."));
  editor.commands.setTextSelection(after(editor, "One word end"));
  clipboard(editor, "paste", cut);
  await expect.poll(() => fixture.source).toBe(document(`One word end${note}.`));
  await fixture.close();
  // A box cut from before a citation goes whole, and bold or italic text pastes before it.
  editor = await fixture.mount(String.raw`See\mbox{X}\cite{X} here.`);
  selectCommand(editor);
  clipboard(editor, "cut");
  await expect.poll(() => fixture.source).toBe(document(String.raw`See\cite{X} here.`));
  await fixture.close();
  for (const [tag, command] of [
    ["strong", "textbf"],
    ["em", "emph"],
  ] as const) {
    editor = await fixture.mount(String.raw`See \mbox{X} here.`);
    editor.commands.setTextSelection(after(editor, "See "));
    const transfer = new DataTransfer();
    transfer.setData("text/html", `<${tag}>Word</${tag}>`);
    transfer.setData("text/plain", "Word");
    clipboard(editor, "paste", transfer);
    await expect.poll(() => fixture.source).toBe(document(`See \\${command}{Word}\\mbox{X} here.`));
    await fixture.close();
  }
});

// Trusted pointer events: the synthetic drops above skip the pointer selection path.
it.each(
  [String.raw`\todo{x}`, String.raw`\marginpar{A}`, String.raw`\cite{a}`].flatMap((piece) => [
    { piece, layout: (text: string) => text },
    { piece, layout: (text: string) => `\\begin{itemize}\n\\item ${text}\n\\end{itemize}` },
  ]),
)(
  "drags a selected $piece with the pointer, in prose and in a list item",
  async ({ piece, layout }) => {
    await using fixture = clipboardFixture();
    const packages = "amsmath,hyperref,natbib,todonotes";
    const editor = await fixture.mount(layout(`One ${piece} word Zed.`), false, packages);
    // Selected first, as a click a moment before would; a click just before reads as a double.
    selectCommand(editor);
    const chip = editor.view.nodeDOM(editor.state.selection.from) as HTMLElement;
    // Just past the sentence's end, once the selected chip's layout has settled.
    let settled = Number.NaN;
    await expect
      .poll(() => {
        const right = editor.view.coordsAtPos(after(editor, "Zed.")).right;
        const same = right === settled;
        settled = right;
        return same;
      })
      .toBe(true);
    const drop = editor.view.coordsAtPos(after(editor, "Zed."));
    const box = editor.view.dom.getBoundingClientRect();
    await userEvent.dragAndDrop(page.elementLocator(chip), page.elementLocator(editor.view.dom), {
      targetPosition: { x: drop.right - box.left + 6, y: (drop.top + drop.bottom) / 2 - box.top },
    });
    await expect
      .poll(() => fixture.source)
      .toBe(document(layout(`One  word Zed.${piece}`), packages));
  },
);

// A paste goes back where the cut was only while the caret stays where the cut left it.
it.each([String.raw`\todo{x}`, String.raw`\marginpar{A}`, String.raw`\cite{a}`])(
  "pastes a cut %s at the next paragraph's start when the caret moved there",
  async (piece) => {
    await using fixture = clipboardFixture();
    const packages = "amsmath,hyperref,natbib,todonotes";
    const editor = await fixture.mount(`One ${piece}\n\nNext Yon.`, false, packages);
    selectCommand(editor);
    const transfer = clipboard(editor, "cut");
    await expect.poll(() => fixture.source).toBe(document("One \n\nNext Yon.", packages));
    editor.commands.setTextSelection(after(editor, "Next") - "Next".length);
    clipboard(editor, "paste", transfer);
    await expect.poll(() => fixture.source).toBe(document(`One \n\n${piece}Next Yon.`, packages));
  },
);

// Text before and after the piece; `P` is an identical piece beside it, and the second is moved.
// A third value is the whole text a cut leaves, when that is not the two joined.
const COMMON_SURROUNDINGS: [string, string, string?][] = [
  ["One ", " word"],
  ["One\n", "\nword", "One\nword"],
  ["One ", " % note\nword"],
];
const SURROUNDINGS: [string, string, string?][] = [
  ...COMMON_SURROUNDINGS,
  ["One   ", "   word"],
  ["One", " word"],
  // Alone on its line, the piece takes its whole line along: left, it would start a paragraph.
  ["One\n  ", "  \n  word", "One\n  word"],
  ["One.\n\n\n", "\n\n\nword", "One.\n\n\n\n\nword"],
  // A comment before the piece stays where it is.
  ["One % kept\n", " word"],
  [String.raw`One \textit{`, " word}"],
  ["One P ", " word"],
];
const LAYOUTS = [
  (text: string) => `${text} Zed.\n\nNext Yon.`,
  (text: string) => `\\begin{itemize}\n\\item ${text} Zed.\n\\item Next Yon.\n\\end{itemize}`,
];
/**
 * The carried bytes and the block around them are opaque to the move: every surrounding runs with
 * one piece in prose, each other piece, which draws and reads as its own kind, beside words, alone
 * on its line and before a comment, and a list item holds the first piece in those.
 */
const PIECE_CASES = [String.raw`\marginpar{A}`, String.raw`\todo{x}`, String.raw`\cite{a}`].flatMap(
  (piece, kind) =>
    (kind === 0 ? SURROUNDINGS : COMMON_SURROUNDINGS).flatMap(
      ([pre, post, left = `${pre}${post}`]) =>
        (kind === 0 && COMMON_SURROUNDINGS.some(([before]) => before === pre)
          ? LAYOUTS
          : LAYOUTS.slice(0, 1)
        ).map((layout, at) => ({ piece, pre, post, left, layout, list: at === 1 })),
    ),
);

it.each(PIECE_CASES)(
  "carries $piece by its own bytes between $pre and $post (list: $list): cut, paste back or elsewhere, drag",
  async ({ piece, pre, post, left, layout }) => {
    await using fixture = clipboardFixture();
    const packages = "amsmath,hyperref,natbib,todonotes";
    const failures: string[] = [];
    const settle = async (cell: string, expected: string) => {
      await expect
        .poll(() => fixture.source, { timeout: 2000 })
        .toBe(expected)
        .catch(() =>
          failures.push(
            `${cell}\n  expected ${JSON.stringify(expected)}\n  saved    ${JSON.stringify(fixture.source)}`,
          ),
        );
      return fixture.source === expected;
    };
    const before = pre.replace("P", piece);
    const index = pre.includes("P") ? 1 : 0;
    const body = layout(`${before}${piece}${post}`);
    const original = document(body, packages);
    const cutBody = document(layout(left.replace("P", piece)), packages);
    const movedTo = (place: string) => cutBody.replace(place, `${place}${piece}`);
    const editor = await fixture.mount(body, false, packages);
    const undoTo = async (operation: string, expected: string) => {
      editor.commands.undo();
      return settle(`${operation}, undo`, expected);
    };
    const cutAndPaste = async (operation: string, place: string | null) => {
      selectCommand(editor, index);
      const transfer = clipboard(editor, "cut");
      if (!(await settle(`cut to ${operation}`, cutBody))) return;
      if (place) editor.commands.setTextSelection(after(editor, place));
      clipboard(editor, "paste", transfer);
      if (await settle(operation, place ? movedTo(place) : original))
        await undoTo(operation, cutBody);
      await undoTo(`${operation}, cut`, original);
    };
    const operations = [
      async () => {
        selectCommand(editor, index);
        clipboard(editor, "cut");
        if (await settle("cut", cutBody)) await undoTo("cut", original);
      },
      () => cutAndPaste("paste back", null),
      () => cutAndPaste("paste elsewhere", "Zed"),
      // Within its paragraph or item, then into the next one.
      ...["Zed", "Yon"].map((place) => async () => {
        drag(editor, after(editor, place), index);
        if (await settle(`drag to ${place}`, movedTo(place)))
          await undoTo(`drag to ${place}`, original);
      }),
    ];
    for (const operation of operations) {
      if (fixture.source !== original) break;
      await operation();
    }
    expect(failures.join("\n")).toBe("");
  },
);

it("refuses, for cut and drag alike, a removal that would join a command to the letters after it", async () => {
  await using fixture = clipboardFixture();
  const body = String.raw`One \LaTeX\todo{x}word Zed.`;
  // A later edit saves on top of the unchanged source: nothing of the refused one reached it.
  const expectRefused = async (editor: Editor) => {
    editor.commands.insertContentAt(after(editor, "One"), "!");
    await expect
      .poll(() => fixture.source)
      .toBe(document(body.replace("One", "One!"), "todonotes"));
  };
  const select = (editor: Editor) => {
    let found = -1;
    editor.state.doc.descendants((node, position) => {
      if (found < 0 && node.attrs.raw === String.raw`\todo{x}`) found = position;
    });
    editor.view.dispatch(
      editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, found)),
    );
  };
  let editor = await fixture.mount(body, false, "todonotes");
  select(editor);
  clipboard(editor, "cut");
  await expectRefused(editor);
  expect(fixture.edits).toBe(1);
  await fixture.close();
  editor = await fixture.mount(body, false, "todonotes");
  select(editor);
  const { view } = editor;
  const transfer = new DataTransfer();
  const event = (type: string, position: number, offset: number) => {
    const box = view.coordsAtPos(position);
    view.dom.dispatchEvent(
      new DragEvent(type, {
        dataTransfer: transfer,
        bubbles: true,
        cancelable: true,
        clientX: box.left + offset,
        clientY: (box.top + box.bottom) / 2,
      }),
    );
  };
  event("dragstart", view.state.selection.from, 2);
  event("drop", after(editor, " Zed"), -1);
  await expectRefused(editor);
  expect(fixture.edits).toBe(1);
});

it("never writes a label key twice, and numbers no reference to a repeated key", async () => {
  await using fixture = clipboardFixture();
  const pasteLatex = (editor: Editor, text: string) => {
    editor.commands.setTextSelection(after(editor, "Next."));
    const transfer = new DataTransfer();
    transfer.setData("application/x-latex", text);
    transfer.setData("text/plain", text);
    clipboard(editor, "paste", transfer);
  };
  // The review's probes: whatever owns either label, and with or without a reference yet.
  for (const [body, packages] of [
    ["\\section{First}\\label{s}\n\n\\section{Second}\nNext.", undefined],
    ["\\begin{tcolorbox}\\label{s}Box\\end{tcolorbox}\n\nSee \\ref{s}. Next.", "tcolorbox"],
  ] as const) {
    for (const pasted of [
      String.raw`\marginpar{\label{s}} See \ref{s}.`,
      String.raw`\label{s} See.`,
    ]) {
      const editor = await fixture.mount(body, false, packages);
      const original = fixture.source;
      pasteLatex(editor, pasted);
      await expect
        .element(page.getByText("This edit is unavailable in Visual. Edit this part in Source."))
        .toBeVisible();
      expect(fixture.source).toBe(original);
      expect(fixture.edits).toBe(0);
      await fixture.close();
    }
  }
  // A new key pastes as before.
  let editor = await fixture.mount("\\section{First}\\label{s}\n\nNext.");
  pasteLatex(editor, String.raw`\label{t}`);
  await expect
    .poll(() => fixture.source)
    .toBe(document("\\section{First}\\label{s}\n\nNext.\\label{t}"));
  await fixture.close();
  // A reference to a key defined twice shows no number, though a note owns the second label.
  // The same reference with one label is numbered in the test below.
  editor = await fixture.mount(
    "\\section{First}\\label{s}\n\nSee \\ref{s}.\\marginpar{\\label{s}}",
  );
  await expect
    .poll(
      () =>
        Array.from(editor.view.dom.querySelectorAll("p"))
          .find((paragraph) => paragraph.textContent?.startsWith("See"))
          ?.textContent?.slice(0, "See [s].".length),
      { timeout: 10000 },
    )
    .toBe("See [s].");
});

// A key a label's type precedes is the key a paste repeats. The label inventory reads every
// other spelling, each in its unit tests (latexLabelInventory.test.ts). A pasted typed label is
// refused even with a new key, so it cannot show the repeat check.
it("refuses a paste defining a key a typed label already defines", async () => {
  await using fixture = clipboardFixture();
  const editor = await fixture.mount("\\section{First}\\label[section]{s}\n\nNext.");
  const original = fixture.source;
  editor.commands.setTextSelection(after(editor, "Next."));
  const transfer = new DataTransfer();
  transfer.setData("application/x-latex", String.raw`\label{s} See.`);
  transfer.setData("text/plain", String.raw`\label{s} See.`);
  clipboard(editor, "paste", transfer);
  await expect
    .element(page.getByText("This edit is unavailable in Visual. Edit this part in Source."))
    .toBeVisible();
  expect(fixture.source).toBe(original);
  expect(fixture.edits).toBe(0);
});

it("shows a label key without the comment written inside it, and keeps its bytes", async () => {
  await using fixture = clipboardFixture();
  const editor = await fixture.mount("\\section{First}\\label{s% c\n}\n\nNext.");
  await expect.poll(() => editor.view.dom.textContent).toContain("(s)");
  expect(editor.view.dom.textContent).not.toContain("%");
  expect(fixture.source).toBe(document("\\section{First}\\label{s% c\n}\n\nNext."));
});

it("numbers no reference to a key the inventory sees twice, nor while the project is incomplete", async () => {
  await using fixture = clipboardFixture();
  for (const [body, shown] of [
    ["\\section{First}\\label{s}\n\nSee \\ref{s}.", "See 1."],
    // Numbering reads the label inventory, whose unit tests cover each other spelling.
    [
      "\\section{First}\\label{s}\n\n\\section{Second}\\label[section]{s}\n\nSee \\ref{s}.",
      "See [s].",
    ],
  ] as const) {
    const editor = await fixture.mount(body);
    await expect
      .poll(
        () =>
          Array.from(editor.view.dom.querySelectorAll("p"))
            .find((paragraph) => paragraph.textContent?.startsWith("See"))
            ?.textContent?.slice(0, shown.length),
        { timeout: 10000 },
      )
      .toBe(shown);
    await fixture.close();
  }
  // While the project's assembly is incomplete, a reference shows its key, however the
  // document includes what it could not read; and what is not known refuses no paste.
  const body =
    "\\section{First}\\label{s}\n\nSee \\ref{s}.\n\nNext.\n\n\\subfile{chapter}\n\nAfter.";
  const editor = await fixture.mount(body, false, "subfiles", true);
  await expect
    .poll(
      () =>
        Array.from(editor.view.dom.querySelectorAll("p"))
          .find((paragraph) => paragraph.textContent?.startsWith("See"))
          ?.textContent?.slice(0, "See [s].".length),
      { timeout: 10000 },
    )
    .toBe("See [s].");
  // Only the text before the unexpanded chapter has known command meanings.
  expect(editor.state.doc.lastChild?.attrs.raw).toBe("After.");
  editor.commands.setTextSelection(after(editor, "Next."));
  const transfer = new DataTransfer();
  transfer.setData("application/x-latex", String.raw`\label{t}`);
  transfer.setData("text/plain", String.raw`\label{t}`);
  clipboard(editor, "paste", transfer);
  await expect
    .poll(() => fixture.source)
    .toBe(document(body.replace("Next.", "Next.\\label{t}"), "subfiles"));
});

it("preserves existing formula and table copy events", async () => {
  await using fixture = clipboardFixture();
  const table = String.raw`\begin{tabular}{ll}A & B \\ C & D\end{tabular}`;
  const editor = await fixture.mount("$x+1$\n\n" + table);
  const original = fixture.source;
  const nodes: { position: number; type: string }[] = [];
  editor.state.doc.descendants((node, position) => {
    if (node.type.name === "latexInlineMath" || node.attrs.kind === "table")
      nodes.push({ position, type: node.type.name });
  });
  expect(nodes).toHaveLength(2);
  for (const node of nodes) {
    editor.view.dispatch(
      editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, node.position)),
    );
    const transfer = clipboard(editor, "copy");
    expect(transfer.getData("text/plain")).toBe(node.type === "latexInlineMath" ? "$x+1$" : table);
    if (node.type === "latexInlineMath")
      expect(transfer.getData("application/x-latex")).toBe("$x+1$");
  }
  expect(fixture.source).toBe(original);
  expect(fixture.edits).toBe(0);
});

it("copies read-only source without enabling cut or paste", async () => {
  await using fixture = clipboardFixture();
  const editor = await fixture.mount(String.raw`Before \ref{sec:one} after.`, true);
  const original = fixture.source;
  selectCommand(editor);
  expect(clipboard(editor, "copy").getData("text/plain")).toBe(String.raw`\ref{sec:one}`);
  clipboard(editor, "cut");
  const transfer = new DataTransfer();
  transfer.setData("text/plain", String.raw`\cite{other}`);
  clipboard(editor, "paste", transfer);
  expect(fixture.source).toBe(original);
  expect(fixture.edits).toBe(0);
});

it("copies whole paragraphs and a definition as their exact source", async () => {
  await using fixture = clipboardFixture();
  const paragraph = "Alpha   word % note\r\n and \\todo{check this} beta.";
  const definition = String.raw`\newcommand{\zoo}{Z}`;
  const editor = await fixture.mount(`${definition}\n\n${paragraph}\n\nNext.`, false, "todonotes");
  const original = fixture.source;
  const start = editor.state.doc.child(0).nodeSize;
  const end = start + editor.state.doc.child(1).nodeSize;
  editor.commands.setTextSelection({ from: start + 1, to: end - 1 });
  expect(clipboard(editor, "copy").getData("text/plain")).toBe(paragraph);
  editor.commands.setTextSelection({ from: start + 1, to: editor.state.doc.content.size - 1 });
  expect(clipboard(editor, "copy").getData("text/plain")).toBe(`${paragraph}\n\nNext.`);
  editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 0)));
  expect(clipboard(editor, "copy").getData("text/plain")).toBe(definition);
  expect(fixture.source).toBe(original);
  expect(fixture.edits).toBe(0);
});

it("pastes LaTeX into the text at the caret, a locked piece as its bytes", async () => {
  await using fixture = clipboardFixture();
  const editor = await fixture.mount(String.raw`Alpha \todo{check this} beta.`, false, "todonotes");
  const original = fixture.source;
  const paste = (text: string) => {
    editor.commands.setTextSelection(2);
    const transfer = new DataTransfer();
    transfer.setData("text/plain", text);
    clipboard(editor, "paste", transfer);
  };
  // A definition changes what follows: only Source adds one.
  paste(String.raw`\setcounter{section}{3}`);
  await expect
    .element(page.getByText("This edit is unavailable in Visual. Edit this part in Source."))
    .toBeVisible();
  expect(fixture.source).toBe(original);
  expect(fixture.edits).toBe(0);
  paste(String.raw`\textbf{x}`);
  await expect
    .poll(() => fixture.source)
    .toBe(original.replace("Alpha", String.raw`A\textbf{x}lpha`));
  paste(String.raw`\todo{X}`);
  await expect
    .poll(() => fixture.source)
    .toBe(original.replace("Alpha", String.raw`A\todo{X}\textbf{x}lpha`));
  expect(editor.state.doc.childCount).toBe(1);
  paste("plain");
  await expect.poll(() => fixture.source).toContain("Aplain");
});

it("moves a paragraph Visual would respell by cut and paste, keeping its bytes", async () => {
  await using fixture = clipboardFixture();
  // The review's probe: whole-paragraph copy gives these bytes; paste once refused them.
  const editor = await fixture.mount("A \\textit{word}.\n\nNext.");
  const original = fixture.source;
  editor.commands.setTextSelection({ from: 1, to: editor.state.doc.firstChild!.nodeSize - 1 });
  const copied = clipboard(editor, "copy");
  expect(copied.getData("text/plain")).toBe("A \\textit{word}.");
  const next = editor.state.doc.firstChild!.nodeSize;
  editor.commands.setTextSelection(next + 1);
  clipboard(editor, "paste", copied);
  await expect.poll(() => fixture.source).toBe(original.replace("Next.", "A \\textit{word}.Next."));
});

it("keeps the spaces around pasted LaTeX and a pasted formula", async () => {
  await using fixture = clipboardFixture();
  const table = "\\begin{tabular}{ll}\nName & Value \\\\\nA & 1 \\\\\n\\end{tabular}";
  const shown = "\\begin{equation}\ny = 2\n\\end{equation}";
  const raw = "\\begin{mystery}\nkept as written\n\\end{mystery}";
  const editor = await fixture.mount(
    `AB.\n\nNext.\n\nMiddle.\n\n${table}\n\nShown.\n\n${shown}\n\nRaw.\n\n${raw}\n\nEnd.`,
  );
  const original = fixture.source;
  const paste = (text: string, at = 2) => {
    editor.commands.setTextSelection(at);
    const transfer = new DataTransfer();
    transfer.setData("text/plain", text);
    clipboard(editor, "paste", transfer);
  };
  // The review's probes: both spaces were dropped.
  paste(" \\textbf{word} ");
  await expect.poll(() => fixture.source).toBe(original.replace("AB.", "A \\textbf{word} B."));
  paste(" $x$ ");
  await expect.poll(() => fixture.source).toBe(original.replace("AB.", "A $x$  \\textbf{word} B."));
  // Keys typed after an equation pasted at a paragraph's end go after it. The app gives focus
  // that a closing field drops to the nearest control in view: here, a cell of the table.
  fixture.host.dataset.workspaceArea = "panel";
  fixture.host.style.cssText = "display:flex;flex-direction:column;width:1100px;height:600px";
  const workspace = createWorkspaceFocusController(globalThis.document);
  using _workspace = { [Symbol.dispose]: workspace.dispose };
  const equation = "\\begin{equation}\nz = 1\n\\end{equation}";
  let expected = fixture.source;
  for (const [line, keys, below, typed] of [
    ["B.", "abc", "\n\nNext.", "\n\nabc\n\nNext."],
    ["Middle.", "def", `\n\n${table}`, `\n\ndef\n\n${table}`],
    ["End.", "ghi", "", "\n\nghi"],
    ["Next.", "{Delete}jk", "\n\nMiddle.", "\n\njkMiddle."],
    // Before an object Delete does nothing: it selected the object, and the next key replaced it.
    ["def", "{Delete}lm", `\n\n${table}`, `\n\nlm\n\n${table}`],
    ["Shown.", "{Delete}no", `\n\n${shown}`, `\n\nno\n\n${shown}`],
    ["Raw.", "{Delete}pq", `\n\n${raw}`, `\n\npq\n\n${raw}`],
  ] as const) {
    editor.view.focus();
    paste(equation, after(editor, line));
    await expect.poll(() => globalThis.document.activeElement).not.toBe(globalThis.document.body);
    editor.view.dispatch(closeHistory(editor.state.tr));
    await userEvent.keyboard(keys);
    const put = expected.replace(line + below, () => `${line}\n\n${equation}${below}`);
    expected = expected.replace(line + below, () => `${line}\n\n${equation}${typed}`);
    await expect.poll(() => fixture.source).toBe(expected);
    editor.commands.undo();
    await expect.poll(() => fixture.source).toBe(put);
    editor.commands.redo();
    await expect.poll(() => fixture.source).toBe(expected);
  }
  // The caret does not pass to the equation before when the pasted one is removed.
  paste(equation, after(editor, "End."));
  const { head } = editor.state.selection;
  const second = editor.schema.nodes.latexDisplayMath!.create({ tex: "w" });
  const two = editor.state.apply(editor.state.tr.insert(head, second));
  expect(two.selection).toBeInstanceOf(AfterDisplayCaret);
  expect(two.apply(two.tr.delete(head, head + 1)).selection).toBeInstanceOf(TextSelection);
});

it.each([
  ["CR LF", "an LF", "\r\n", "\n"],
  ["LF", "a CR LF", "\n", "\r\n"],
])("pastes text as typed and %s LaTeX as written, in %s file", async (_, _file, copied, eol) => {
  await using fixture = clipboardFixture();
  const editor = await fixture.mount("Alpha.", false, undefined, false, eol);
  const original = fixture.source;
  const paste = (text: string, type = "text/plain") => {
    editor.commands.setTextSelection(2);
    const transfer = new DataTransfer();
    transfer.setData(type, text);
    clipboard(editor, "paste", transfer);
  };
  // The review's probe: the comment and spacing are kept as written, or nothing is pasted.
  // Only its line end becomes this file's.
  paste(`A  \\textit{kept} % comment${copied}B.`, "application/x-latex");
  await expect
    .poll(() => fixture.source)
    .toBe(original.replace("Alpha.", `AA  \\textit{kept} % comment${eol}B.lpha.`));
  paste(String.raw`\textit{x} % end`, "application/x-latex");
  await expect
    .element(page.getByText("This edit is unavailable in Visual. Edit this part in Source."))
    .toBeVisible();
  const pasted = fixture.source;
  // The review's probe: the percent sign once hid the rest of the text.
  paste("Save 10% on $50");
  await expect.poll(() => fixture.source).toBe(pasted.replace("AA", "ASave 10\\% on \\$50A"));
  paste(String.raw`C:\ae\o`);
  await expect
    .poll(() => fixture.source)
    .toBe(
      pasted.replace("AA", String.raw`AC:\textbackslash{}ae\textbackslash{}oSave 10\% on \$50A`),
    );
});

it("pastes another app's link, table and spaces with their structure", async () => {
  await using fixture = clipboardFixture();
  const editor = await fixture.mount(
    "Alpha has several words.\n\n\\begin{itemize}\n\\item Item.\n\\end{itemize}",
  );
  const original = fixture.source;
  const paste = (at: number, plain: string, html: string) => {
    editor.commands.setTextSelection(at);
    const transfer = new DataTransfer();
    transfer.setData("text/plain", plain);
    transfer.setData("text/html", html);
    clipboard(editor, "paste", transfer);
  };
  // The review's probes: the address and the space before "see" were lost.
  paste(18, " see link here", ' see <a href="https://x.org/a%20b">link</a> here');
  const linked = original.replace(
    "several words.",
    "several see \\href{https://x.org/a\\%20b}{link} here words.",
  );
  await expect.poll(() => fixture.source).toBe(linked);
  // The review's probe: in a list item the caption, the link and the second row were lost.
  const totals = `<table><caption>Totals</caption><tr><td><a href="https://x.org">Source</a></td>
    <td>20</td></tr><tr><td>B</td><td>30</td></tr></table>`;
  // After "Item.": past the list, item and paragraph openings.
  paste(editor.state.doc.child(0).nodeSize + 3 + "Item.".length, "Source\t20\nB\t30", totals);
  await expect.poll(() => fixture.source).not.toBe(linked);
  const item = projectLatexVisualDocument(fixture.source).content.content![1]!.content![0]!;
  expect(item.content!.map((node) => node.attrs?.kind ?? node.type)).toEqual([
    "paragraph",
    "table",
  ]);
  expect(item.content![1]!.attrs).toMatchObject({
    caption: "Totals",
    rows: [
      ["\\href{https://x.org}{Source}", "20"],
      ["B", "30"],
    ],
  });
  // In a paragraph it is a table, as Insert › Table writes one.
  const lines = fixture.source;
  const table = "<table><tr><td>a</td><td>b &amp; c</td></tr><tr><td>d</td><td>e</td></tr></table>";
  paste(2, "a\tb & c\nd\te", table);
  await expect.poll(() => fixture.source).not.toBe(lines);
  expect(fixture.source).toContain(
    "\\begin{tabular}{|l|l|}\n\\hline\na & b \\& c \\\\\n\\hline\nd & e \\\\\n\\hline\n\\end{tabular}",
  );
  // A list holding the table, pasted into prose, keeps the table whole.
  const tabled = fixture.source;
  paste(2, "Here.\nSource\t20\nB\t30", `<ul><li><p>Here.</p>${totals}</li></ul>`);
  await expect.poll(() => fixture.source).not.toBe(tabled);
  expect(fixture.source).toContain(
    "AHere.\n\n\\begin{table}[htbp]\n\\centering\n\\caption{Totals}",
  );
  // Where no table can go, nothing is written: the grid is never flattened into lines.
  const listed = fixture.source;
  editor.commands.setTextSelection(1);
  editor.commands.setNode("heading", { level: 1 });
  await expect.poll(() => fixture.source).not.toBe(listed);
  const headed = fixture.source;
  const written = fixture.edits;
  paste(2, "Source\t20\nB\t30", totals);
  await expect
    .element(page.getByText("This edit is unavailable in Visual. Edit this part in Source."))
    .toBeVisible();
  expect(fixture.source).toBe(headed);
  expect(fixture.edits).toBe(written);
});

it("keeps a pasted table's grid and links, and its neighbours' words apart, or writes nothing", async () => {
  await using fixture = clipboardFixture();
  /** Pastes at the end of the first block and gives the saved blocks, or null when refused. */
  const pasted = async (body: string, plain: string, html = "") => {
    const editor = await fixture.mount(body);
    const original = fixture.source;
    editor.commands.setTextSelection(editor.state.doc.child(0).nodeSize - 1);
    const transfer = new DataTransfer();
    transfer.setData("text/plain", plain);
    if (html) transfer.setData("text/html", html);
    clipboard(editor, "paste", transfer);
    await expect
      .poll(
        () =>
          fixture.source !== original ||
          !!window.document.body.textContent?.includes("This edit is unavailable in Visual."),
      )
      .toBe(true);
    const saved = fixture.source === original ? null : fixture.source;
    await fixture.close();
    return (
      saved &&
      projectLatexVisualDocument(saved).content.content!.map((node) =>
        node.attrs?.kind === "table"
          ? { rows: node.attrs.rows, caption: node.attrs.caption ?? "" }
          : (node.content ?? []).map((child) => child.text ?? child.attrs?.raw).join(""),
      )
    );
  };
  // The review's probes: a link's outer spaces and lines keep the words apart, beside a table too.
  const table = "<table><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>";
  expect(
    await pasted(
      "Alpha.",
      "See here please\na\tb\nc\td",
      `<p>See<a href="https://x.org"> here </a>please</p>${table}`,
    ),
  ).toEqual([
    String.raw`Alpha.See \href{https://x.org}{here} please`,
    {
      rows: [
        ["a", "b"],
        ["c", "d"],
      ],
      caption: "",
    },
  ]);
  expect(
    await pasted("Alpha.", "First\nLast", '<a href="https://x.org">First<br>Last</a>'),
  ).toEqual([String.raw`Alpha.\href{https://x.org}{First Last}`]);
  // Empty cells and rows stay cells and rows; in a heading, where no table stands, nothing is written.
  const grid = "One\tTwo\nNorth\t\n\t\nSouth\t4";
  const gridHtml =
    "<table><tr><td>One</td><td>Two</td></tr><tr><td>North</td><td></td></tr>" +
    "<tr><td></td><td></td></tr><tr><td>South</td><td>4</td></tr></table>";
  const rows = [
    ["One", "Two"],
    ["North", ""],
    ["", ""],
    ["South", "4"],
  ];
  expect(await pasted("Alpha.", grid)).toEqual(["Alpha.", { rows, caption: "" }]);
  expect(await pasted("Alpha.", grid, gridHtml)).toEqual(["Alpha.", { rows, caption: "" }]);
  expect(await pasted(String.raw`\section{PrePost.}`, grid)).toBeNull();
  expect(await pasted(String.raw`\section{PrePost.}`, grid, gridHtml)).toBeNull();
  // A table that only wraps another one is layout: the inner grid is pasted.
  const counts = [
    ["Site", "N"],
    ["A", "20"],
    ["B", "30"],
  ];
  const inner =
    "<table><caption>Counts</caption><tr><td>Site</td><td>N</td></tr>" +
    "<tr><td>A</td><td>20</td></tr><tr><td>B</td><td>30</td></tr></table>";
  expect(
    await pasted("Alpha.", "Site\tN\nA\t20\nB\t30", `<table><tr><td>${inner}</td></tr></table>`),
  ).toEqual(["Alpha.", { rows: counts, caption: "Counts" }]);
  // Spreadsheet text keeps the links its HTML copy gives its cells.
  expect(
    await pasted(
      "Alpha.",
      "Source\t42\nOther\t33",
      '<pre><a href="https://x.org">Source</a>\t42\nOther\t33</pre>',
    ),
  ).toEqual([
    "Alpha.",
    {
      rows: [
        [String.raw`\href{https://x.org}{Source}`, "42"],
        ["Other", "33"],
      ],
      caption: "",
    },
  ]);
  // A quoted cell left open in spreadsheet text is refused, not turned into paragraphs.
  expect(await pasted("Alpha.", 'Site\tCount\n"New\tYork\t42\nBoston\t23')).toBeNull();
  // A linked image keeps its alt text and address; a relative address, its words alone.
  expect(
    await pasted(
      "Alpha.",
      "missing\tNotes\nA\tB",
      '<table><tr><td><a href="https://x.org"><img alt="missing" src="data:,"></a></td>' +
        '<td><a href="notes.html">Notes</a></td></tr><tr><td>A</td><td>B</td></tr></table>',
    ),
  ).toEqual([
    "Alpha.",
    {
      rows: [
        [String.raw`\href{https://x.org}{missing}`, "Notes"],
        ["A", "B"],
      ],
      caption: "",
    },
  ]);
});

/** Pastes at the end of the first block; the saved blocks as text and tables, or null when refused. */
async function pastedBlocks(
  fixture: ReturnType<typeof clipboardFixture>,
  body: string,
  plain: string,
  html = "",
) {
  const editor = await fixture.mount(body);
  const original = fixture.source;
  editor.commands.setTextSelection(editor.state.doc.child(0).nodeSize - 1);
  const transfer = new DataTransfer();
  transfer.setData("text/plain", plain);
  if (html) transfer.setData("text/html", html);
  clipboard(editor, "paste", transfer);
  await expect
    .poll(
      () =>
        fixture.source !== original ||
        !!window.document.body.textContent?.includes("This edit is unavailable in Visual."),
    )
    .toBe(true);
  const saved = fixture.source === original ? null : fixture.source;
  await fixture.close();
  return (
    saved &&
    projectLatexVisualDocument(saved).content.content!.map((node) =>
      node.attrs?.kind === "table"
        ? { rows: node.attrs.rows }
        : (node.content ?? []).map((child) => child.text ?? child.attrs?.raw).join(""),
    )
  );
}

// A link Visual can keep keeps its address; any other keeps its words, and a link without words its name.
it.each([
  ['<a href="tel:+12125550100">Contact</a>', String.raw`Alpha.\href{tel:+12125550100}{Contact}`],
  ['<a href="ftp://x.org/f">Files</a>', String.raw`Alpha.\href{ftp://x.org/f}{Files}`],
  [
    '<a href="https://x.org/d.pdf"><svg aria-label="Download PDF"></svg></a>',
    String.raw`Alpha.\href{https://x.org/d.pdf}{Download PDF}`,
  ],
  [
    '<a href="https://x.org/r" title="Report"></a>',
    String.raw`Alpha.\href{https://x.org/r}{Report}`,
  ],
  ['<a href="https://x.org/r"></a>', String.raw`Alpha.\href{https://x.org/r}{https://x.org/r}`],
  [
    '<a href="https://x.org/a b{c}">Spaced</a>',
    String.raw`Alpha.\href{https://x.org/a\%20b\%7Bc\%7D}{Spaced}`,
  ],
  ['<a href="javascript:alert(1)">Run</a>', "Alpha.Run"],
  ['<a href="#top">Top</a>', "Alpha.Top"],
  // A relative address is made absolute against the page the clipboard names, or kept as words.
  ['<a href="docs/notes_{draft}.html">Notes</a>', "Alpha.Notes"],
  ['<a href="notes.html">Notes</a>', "Alpha.Notes"],
  [
    '<base href="https://x.org/docs/page.html"><a href="../pub.pdf#figure">Report</a>',
    String.raw`Alpha.\href{https://x.org/pub.pdf\#figure}{Report}`,
  ],
  ['<base href="https://x.org/docs/"><a href="#top">Top</a>', "Alpha.Top"],
])("pastes the link %s as %s", async (html, saved) => {
  await using fixture = clipboardFixture();
  const plain = new DOMParser().parseFromString(html, "text/html").body.textContent ?? "";
  expect(await pastedBlocks(fixture, "Alpha.", plain, html)).toEqual([saved]);
});

it("keeps a table cell's link of any kind Visual can keep, and never refuses the table for one", async () => {
  await using fixture = clipboardFixture();
  const html =
    '<table><tr><td><a href="tel:+12125550100">Contact</a></td>' +
    '<td><a href="https://x.org/d.pdf"><svg aria-label="Download PDF"></svg></a></td></tr>' +
    '<tr><td><a href="javascript:void(0)">Run</a></td><td>4</td></tr></table>';
  expect(await pastedBlocks(fixture, "Alpha.", "Contact\t\nRun\t4", html)).toEqual([
    "Alpha.",
    {
      rows: [
        [
          String.raw`\href{tel:+12125550100}{Contact}`,
          String.raw`\href{https://x.org/d.pdf}{Download PDF}`,
        ],
        ["Run", "4"],
      ],
    },
  ]);
});

// A spreadsheet's linked icon has no words in the sheet's text: its cell keeps the link's name.
it.each([
  [
    '<a href="https://x.org/a"><svg aria-label="PDF"></svg></a>',
    String.raw`\href{https://x.org/a}{PDF}`,
  ],
  ['<a href="https://x.org/a" title="Sheet"></a>', String.raw`\href{https://x.org/a}{Sheet}`],
  ['<a href="https://x.org/a"></a>', String.raw`\href{https://x.org/a}{https://x.org/a}`],
  ['<a href="javascript:void(0)" aria-label="Run"></a>', "Run"],
])("keeps the spreadsheet cell link %s as %s", async (link, written) => {
  await using fixture = clipboardFixture();
  expect(
    await pastedBlocks(fixture, "Alpha.", "\t42\nSouth\t33", `<pre>${link}\t42\nSouth\t33</pre>`),
  ).toEqual([
    "Alpha.",
    {
      rows: [
        [written, "42"],
        ["South", "33"],
      ],
    },
  ]);
});

it("reads another editor's copy of a table as the table it is", async () => {
  await using fixture = clipboardFixture();
  // The Markdown editor's own copy: ProseMirror's serializer, data-pm-slice on the table.
  const markdown = scientMarkdownParser.parse(
    "| A | B |\n| --- | --- |\n| North | 42 |\n| South | 33 |\n",
  );
  const host = window.document.createElement("div");
  const view = new EditorView(host, {
    state: EditorState.create({ schema: scientMarkdownSchema, doc: markdown }),
  });
  const copy = view.serializeForClipboard(markdown.slice(0, markdown.content.size));
  view.destroy();
  const html = copy.dom.innerHTML;
  expect(html).toMatch(/^<table data-pm-slice=/u);
  const rows = {
    rows: [
      ["A", "B"],
      ["North", "42"],
      ["South", "33"],
    ],
  };
  expect(await pastedBlocks(fixture, "Alpha.", copy.text, html)).toEqual(["Alpha.", rows]);
  expect(
    await pastedBlocks(fixture, "\\begin{itemize}\n\\item One.\n\\end{itemize}", copy.text, html),
  ).toMatchObject([expect.anything()]);
  expect(fixture.source).toContain("\\item One.\n\n\\begin{table}");
  expect(await pastedBlocks(fixture, String.raw`\section{PrePost.}`, copy.text, html)).toBeNull();
});

/** The Markdown editor's own copy of `part` of `markdown`, or of all of it: ProseMirror's serializer. */
function markdownCopy(markdown: string, part?: string) {
  const doc = scientMarkdownParser.parse(markdown);
  let from = 0;
  let to = doc.content.size;
  if (part)
    doc.descendants((node, position) => {
      if (node.isText && node.text!.includes(part)) {
        from = position + node.text!.indexOf(part);
        to = from + part.length;
      }
    });
  const view = new EditorView(window.document.createElement("div"), {
    state: EditorState.create({ schema: scientMarkdownSchema, doc }),
  });
  const copy = view.serializeForClipboard(doc.slice(from, to));
  view.destroy();
  return { html: copy.dom.innerHTML, text: copy.text };
}

it.each([
  [
    "[Report](https://example.org/report)",
    "Report",
    String.raw`\href{https://example.org/report}{Report}`,
  ],
  ["[Call](tel:+12125550100)", "Call", String.raw`\href{tel:+12125550100}{Call}`],
])(
  "keeps the address of %s copied in the Markdown editor, in prose, a heading, a cell and a caption",
  async (markdown, part, written) => {
    await using fixture = clipboardFixture();
    const copy = markdownCopy(markdown, part);
    expect(copy.html).toContain("data-pm-slice");
    const transfer = () => {
      const data = new DataTransfer();
      data.setData("text/plain", copy.text);
      data.setData("text/html", copy.html);
      return data;
    };
    for (const body of ["PrePost.", String.raw`\section{PrePost.}`]) {
      const editor = await fixture.mount(body);
      editor.commands.setTextSelection(after(editor, "Pre"));
      clipboard(editor, "paste", transfer());
      await expect
        .poll(() => fixture.source)
        .toBe(document(body.replace("PrePost", `Pre${written}Post`)));
      await fixture.close();
    }
    const body =
      "\\begin{tabular}{|l|l|}\n\\hline\nPrePost & b \\\\\n\\hline\n\\end{tabular}\n\n" +
      "\\begin{figure}\n\\centering\n\\includegraphics{a.png}\n\\caption{Pre $x$ PrePost.}\n\\end{figure}";
    await fixture.mount(body);
    for (const cell of ["0-0", "caption"]) {
      await expect
        .poll(() => fixture.host.querySelector(`[data-table-cell="${cell}"]`))
        .not.toBeNull();
      const field = fixture.host.querySelector<HTMLElement & { editor: Editor }>(
        `[data-table-cell="${cell}"]`,
      )!.editor;
      let position = 0;
      field.state.doc.descendants((node, offset) => {
        if (node.isText && node.text!.includes("PrePost"))
          position = offset + node.text!.indexOf("PrePost") + "Pre".length;
      });
      field.commands.setTextSelection(position);
      const original = fixture.source;
      field.view.dom.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: transfer(), bubbles: true, cancelable: true }),
      );
      await expect
        .poll(() => fixture.source)
        .toBe(original.replace("PrePost", `Pre${written}Post`));
    }
  },
);

it("pastes a whole linked paragraph from the Markdown editor into a heading without splitting it", async () => {
  await using fixture = clipboardFixture();
  const copy = markdownCopy("See [Report](https://example.org/report) now.\n");
  expect(copy.html).toMatch(/^<p data-pm-slice="0 0 \[\]">/u);
  const editor = await fixture.mount(String.raw`\section{PrePost.}`);
  editor.commands.setTextSelection(after(editor, "Pre"));
  const data = new DataTransfer();
  data.setData("text/plain", copy.text);
  data.setData("text/html", copy.html);
  clipboard(editor, "paste", data);
  await expect
    .poll(() => fixture.source)
    .toBe(
      document(String.raw`\section{PreSee \href{https://example.org/report}{Report} now.Post.}`),
    );
});

it("refuses a table pasted into a cell or a caption, and keeps a pasted link there", async () => {
  await using fixture = clipboardFixture();
  const body =
    "\\begin{tabular}{|l|l|}\n\\hline\nPrePost & b \\\\\n\\hline\n\\end{tabular}\n\n" +
    "\\begin{figure}\n\\centering\n\\includegraphics{a.png}\n\\caption{Pre $x$ PrePost.}\n\\end{figure}";
  await fixture.mount(body);
  const table =
    '<table><tr><td><a href="https://x.org">North</a></td><td>42</td></tr>' +
    "<tr><td>South</td><td>33</td></tr></table>";
  for (const cell of ["0-0", "caption"]) {
    await expect
      .poll(() => fixture.host.querySelector(`[data-table-cell="${cell}"]`))
      .not.toBeNull();
    const field = fixture.host.querySelector<HTMLElement & { editor: Editor }>(
      `[data-table-cell="${cell}"]`,
    )!.editor;
    const paste = (plain: string, html: string) => {
      let position = 0;
      field.state.doc.descendants((node, offset) => {
        if (node.isText && node.text!.includes("PrePost"))
          position = offset + node.text!.indexOf("PrePost") + "Pre".length;
      });
      expect(position).toBeGreaterThan(0);
      field.commands.setTextSelection(position);
      const transfer = new DataTransfer();
      transfer.setData("text/plain", plain);
      if (html) transfer.setData("text/html", html);
      field.view.dom.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }),
      );
    };
    const original = fixture.source;
    const written = fixture.edits;
    paste("North\t42\nSouth\t33", table);
    await expect
      .element(page.getByText("This edit is unavailable in Visual. Edit this part in Source."))
      .toBeVisible();
    expect(fixture.source).toBe(original);
    expect(fixture.edits).toBe(written);
    paste("Contact", '<a href="tel:+12125550100">Contact</a>');
    await expect
      .poll(() => fixture.source)
      .toBe(original.replace("PrePost", String.raw`Pre\href{tel:+12125550100}{Contact}Post`));
  }
});

it("pastes a table at its place, on its logical grid, between the text around it", async () => {
  await using fixture = clipboardFixture();
  const editor = await fixture.mount("Alpha.", false, "amsmath");
  const paste = (plain: string, html: string, image = false) => {
    editor.commands.setTextSelection(1 + "Alpha.".length);
    const transfer = new DataTransfer();
    transfer.setData("text/plain", plain);
    if (html) transfer.setData("text/html", html);
    if (image)
      transfer.items.add(new File([new Uint8Array(8)], "table.png", { type: "image/png" }));
    clipboard(editor, "paste", transfer);
  };
  /** The blocks of the saved source: tables by rows and caption, other blocks by text. */
  const blocks = () =>
    projectLatexVisualDocument(fixture.source).content.content!.map((node) =>
      node.attrs?.kind === "table"
        ? { rows: node.attrs.rows, caption: node.attrs.caption }
        : (node.content ?? []).map((child) => child.text ?? child.attrs?.raw).join(""),
    );
  const grid = "<table><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>";
  const before = fixture.source;
  // The review's probe: text, a table and text ran together as "abcd".
  paste("Table follows\na\tb\nc\td\nEnd", `<p>Table follows</p>${grid}<p>End</p>`);
  await expect.poll(() => fixture.source).not.toBe(before);
  expect(blocks()).toEqual([
    "Alpha.Table follows",
    {
      rows: [
        ["a", "b"],
        ["c", "d"],
      ],
      caption: "",
    },
    "End",
  ]);
  // A spanning cell keeps every value under its heading; a cell's paragraphs and lines are a
  // space apart, its link stays a link and the caption is the table's.
  const spans = `<table><caption>Totals</caption>
    <tr><th>Site</th><th>Year</th><th>n</th></tr>
    <tr><td rowspan="2">A</td><td>2020</td><td>12</td></tr>
    <tr><td>2021</td><td>34</td></tr>
    <tr><td><p>First</p><p>Second</p></td><td>first<br>last</td><td><a href="https://x.org">site</a></td></tr>
    <tr><td colspan="2">wide</td><td>5</td></tr>
  </table>`;
  const mixed = fixture.source;
  paste("Site\tYear\tn", spans);
  await expect.poll(() => fixture.source).not.toBe(mixed);
  expect(blocks()[1]).toEqual({
    rows: [
      ["Site", "Year", "n"],
      ["A", "2020", "12"],
      ["", "2021", "34"],
      ["First Second", "first last", "\\href{https://x.org}{site}"],
      ["wide", "", "5"],
    ],
    caption: "Totals",
  });
  expect(fixture.source).toContain("\\usepackage{hyperref}");
  // The review's probes: a link's lines and the words around it stay apart.
  const links = `<table><tr><td><a href="https://x.org">First<br>Last</a></td>
    <td>See<a href="https://x.org"> here </a>please</td></tr></table>`;
  const unlinked = fixture.source;
  paste("First Last\tSee here please", links);
  await expect.poll(() => fixture.source).not.toBe(unlinked);
  expect(blocks()[1]).toEqual({
    rows: [["\\href{https://x.org}{First Last}", "See \\href{https://x.org}{here} please"]],
    caption: "",
  });
  // The review's probe: a span stops at the end of its body, so B and 3 keep their row.
  const bodies = `<table><thead><tr><th>Site</th><th>n</th></tr></thead>
    <tbody><tr><td rowspan="0">A</td><td>1</td></tr><tr><td>2</td></tr></tbody>
    <tbody><tr><td rowspan="5">B</td><td>3</td></tr></tbody></table>`;
  const grouped = fixture.source;
  paste("Site\tn", bodies);
  await expect.poll(() => fixture.source).not.toBe(grouped);
  expect(blocks()[1]).toEqual({
    rows: [
      ["Site", "n"],
      ["A", "1"],
      ["", "2"],
      ["B", "3"],
    ],
    caption: "",
  });
  // Tab-separated text, an empty column and more than twenty rows: still a table.
  const tall = Array.from({ length: 21 }, (_, row) => `${row}\t\t${row * 3}`).join("\n");
  const spanned = fixture.source;
  paste(tall, "");
  await expect.poll(() => fixture.source).not.toBe(spanned);
  expect(blocks()[1]).toEqual({
    rows: Array.from({ length: 21 }, (_, row) => [`${row}`, "", `${row * 3}`]),
    caption: "",
  });
  // The review's probes: a spreadsheet's quoted cell holds its tab and line break, a blank
  // first column keeps its place, and a pre or an image of the grid leaves it a table.
  for (const [plain, html, image, rows] of [
    [
      'Site\tCount\n"New\tYork"\t42\n"Bos\nton ""MA"""\t23',
      "",
      false,
      [
        ["Site", "Count"],
        ["New York", "42"],
        ['Bos ton "MA"', "23"],
      ],
    ],
    [
      "a\tb\nc\td",
      "<pre>a\tb\nc\td</pre>",
      true,
      [
        ["a", "b"],
        ["c", "d"],
      ],
    ],
    [
      "\tA\tB\n\t1\t2",
      "",
      false,
      [
        ["", "A", "B"],
        ["", "1", "2"],
      ],
    ],
  ] as const) {
    const pasted = fixture.source;
    paste(plain, html, image);
    await expect.poll(() => fixture.source).not.toBe(pasted);
    expect(blocks()[1], plain).toEqual({ rows, caption: "" });
  }
  // A quote that never closes leaves two readings: nothing is written.
  const quoted = fixture.source;
  paste('"x\ty\nz\tw', "");
  await expect
    .element(page.getByText("This edit is unavailable in Visual. Edit this part in Source."))
    .toBeVisible();
  expect(fixture.source).toBe(quoted);
  // Tabs only before the text are indentation.
  paste("\tone\n\ttwo", "");
  await expect.poll(() => fixture.source).not.toBe(quoted);
  expect(blocks()[1]).not.toHaveProperty("rows");
  // The image of a table comes with it: the table wins.
  const tabled = fixture.source;
  paste("x\ty", "<table><tr><td>x</td><td>y</td></tr></table>", true);
  await expect.poll(() => fixture.source).not.toBe(tabled);
  expect(blocks()[1]).toEqual({ rows: [["x", "y"]], caption: "" });
});

it("keeps the spaces where the text around a pasted table joins the destination", async () => {
  await using fixture = clipboardFixture();
  // The review's probe: the outer paragraphs joined A and B as ASee and hereB.
  const editor = await fixture.mount("AB.");
  const original = fixture.source;
  editor.commands.setTextSelection(2);
  const transfer = new DataTransfer();
  transfer.setData("text/plain", " See \na\tb\nc\td\n here ");
  transfer.setData(
    "text/html",
    "<p> See </p><table><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table><p> here </p>",
  );
  clipboard(editor, "paste", transfer);
  await expect.poll(() => fixture.source).not.toBe(original);
  expect(fixture.source).toContain("A See\n");
  expect(fixture.source).toContain("\nhere B.");
});

it("leaves the gaps a paste does not touch", async () => {
  await using fixture = clipboardFixture();
  // The review's probe: the single line end after the heading became a blank line.
  const heading = "\\section{Introduction}\\label{sec:intro}\nAlpha.";
  const editor = await fixture.mount(`${heading}\nIt continues.`);
  const paste = (plain: string, html: string) => {
    let at = 0;
    editor.state.doc.descendants((node, position) => {
      if (node.isText && node.text!.startsWith("Alpha.")) at = position + "Alpha.".length;
    });
    editor.commands.setTextSelection(at);
    const transfer = new DataTransfer();
    transfer.setData("text/plain", plain);
    transfer.setData("text/html", html);
    clipboard(editor, "paste", transfer);
  };
  const original = fixture.source;
  paste("a\tb", "<table><tr><td>a</td><td>b</td></tr></table>");
  await expect.poll(() => fixture.source).not.toBe(original);
  expect(fixture.source).toContain(`${heading}\n\n\\begin{table}`);
  // Two pasted paragraphs: the heading's gap stays too.
  const tabled = fixture.source;
  paste("X\n\nY", "<p>X</p><p>Y</p>");
  await expect.poll(() => fixture.source).not.toBe(tabled);
  expect(fixture.source).toContain(`${heading}X\n\nY`);
});

const inlinePieces = [String.raw`\cite{a}`, String.raw`\marginpar{A}`, String.raw`\todo{x}`];
const piecePackages = "amsmath,hyperref,natbib,todonotes";
// The removal is the carried move's, blind to which piece it takes: both keys run on one piece.
it.each(
  inlinePieces.flatMap((piece) =>
    (piece === inlinePieces[1] ? ["Delete", "Backspace"] : ["Backspace"]).map((key) => ({
      piece,
      key,
    })),
  ),
)(
  "removes only the selected $piece with $key and refuses a control word join",
  async ({ piece, key }) => {
    for (const [before, afterText] of [
      ["One\n  " + piece + " \nword end.", "One\nword end."],
      ["One " + piece + " % KEEP\nword end.", "One  % KEEP\nword end."],
      ["One \\LaTeX" + piece + "word end.", null],
    ] as const) {
      await using fixture = clipboardFixture();
      const editor = await fixture.mount(before, false, piecePackages);
      selectCommand(editor, afterText === null ? 1 : 0);
      const old = editor.state.doc;
      editor.view.dom.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      );
      if (afterText === null) {
        await expect
          .poll(() => fixture.host.querySelector(".scient-latex-visual-notice"))
          .toBeTruthy();
        expect(editor.state.doc.eq(old)).toBe(true);
        expect(fixture.edits).toBe(0);
      } else expect(fixture.source).toBe(document(afterText, piecePackages));
    }
  },
);
it.each(inlinePieces)("forgets the cut line of %s after moving away and back", async (piece) => {
  await using fixture = clipboardFixture();
  const editor = await fixture.mount(`One\n${piece}\nword end.`, false, piecePackages);
  selectCommand(editor);
  const transfer = clipboard(editor, "cut");
  await expect.poll(() => fixture.source).toBe(document("One\nword end.", piecePackages));
  const at = editor.state.selection.from;
  editor.commands.setTextSelection(at + 1);
  editor.commands.setTextSelection(at);
  clipboard(editor, "paste", transfer);
  await expect.poll(() => fixture.source).toBe(document(`One\n${piece}word end.`, piecePackages));
});
it("resolves links beside and inside a table against the clipboard page", async () => {
  await using fixture = clipboardFixture();
  const html =
    '<base href="https://x.org/doc/"><p><a href="../p">Report</a></p><table><tr><td><a href="a">1</a></td><td>2</td></tr></table>';
  expect(await pastedBlocks(fixture, "Alpha.", "Report\n1\t2", html)).toEqual([
    String.raw`Alpha.\href{https://x.org/p}{Report}`,
    { rows: [[String.raw`\href{https://x.org/doc/a}{1}`, "2"]] },
  ]);
});
