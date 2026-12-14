import { updateClientSettings } from "../../hooks/useSettings";
import "../../index.css";
import "./scient-latex.css";
import { useState } from "react";
import type { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import type { MathfieldElement } from "mathlive";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";

import { act, render } from "../../../test/render";
import { LatexVisualEditor } from "./LatexVisualEditor";
import { ARROW_LEFT, batch, ENTER, ESCAPE, TAB, typing, UNDO } from "./latexCdpInput.testkit";
import {
  readMountedLatexVisualTestEditor,
  stubLatexReadingFonts,
  useLatexVisualTestOwner,
} from "./latexVisualTestOwner";
import { clearVisualDraft } from "./visualDrafts";
import { clearTypingDraft } from "./visualTyping";

vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

const KEY = "activation";
const KEYS = [...typing("q"), ...ARROW_LEFT, ...typing("𝛼"), ...UNDO, ...ESCAPE];
const document_ = (preamble: string, body: string) => String.raw`\documentclass{article}
${preamble}\begin{document}
${body}
\end{document}
`;
const PLAIN = document_("", "Before text after.");

async function mount(source: string) {
  // These commands start in the optional formatting row.
  await updateClientSettings({ formattingRowVisible: true });
  const shown = { source };
  function Harness() {
    const [value, setValue] = useState(source);
    const owner = useLatexVisualTestOwner(value);
    return (
      <LatexVisualEditor
        draftKey={KEY}
        fileRevision="r1"
        source={value}
        sourceSnapshot={owner.snapshot}
        disabled={false}
        onEditingChange={() => {}}
        onOpenSource={() => {}}
        onEdit={(request) => {
          const outcome = owner.edit(request);
          if (outcome.accepted) {
            shown.source = outcome.snapshot.source;
            setValue(outcome.snapshot.source);
          }
          return outcome;
        }}
      />
    );
  }
  const container = document.createElement("div");
  container.style.cssText = "display:flex;flex-direction:column;width:1000px;height:800px";
  document.body.append(container);
  const screen = await render(<Harness />, { container, router: false });
  let editor: Editor | null = null;
  await expect
    .poll(() => {
      editor = readMountedLatexVisualTestEditor(screen.container);
      return !!editor && editor.view.dom.dataset.latexLoading === undefined;
    })
    .toBe(true);
  return {
    editor: editor!,
    shown,
    [Symbol.asyncDispose]: async () => {
      await screen[Symbol.asyncDispose]();
      clearVisualDraft(KEY);
      clearTypingDraft(KEY);
    },
  };
}

/** What a key left behind: where focus is, that place's text, and its caret. */
function state() {
  const active = document.activeElement as HTMLElement | null;
  const place = active?.closest("[aria-label]")?.getAttribute("aria-label") ?? active?.tagName;
  if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement)
    return `${place}|${active.value}|${active.selectionStart}`;
  if (active?.tagName === "MATH-FIELD") {
    const math = active as MathfieldElement;
    return `${place}|${math.value}|${math.position}`;
  }
  const selection = document.getSelection();
  return `${place}|${active?.isContentEditable ? active.textContent : ""}|${selection?.anchorOffset}`;
}

/** Records the state after every key, as each keyup arrives. */
function recordKeys() {
  const states: string[] = [];
  const record = () => states.push(state());
  window.addEventListener("keyup", record, true);
  return {
    states,
    [Symbol.dispose]: () => window.removeEventListener("keyup", record, true),
  };
}

const atCaret = (editor: Editor) =>
  act(() => {
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, "Before".length + 1)),
    );
    editor.view.focus();
  });

/** Selects the first node of `type`, or the first block that is not a paragraph. */
const selectNode = (editor: Editor, type?: string) =>
  act(() => {
    let at = -1;
    editor.state.doc.descendants((node, position, parent) => {
      if (at >= 0) return false;
      if (
        type
          ? node.type.name === type
          : parent === editor.state.doc && node.type.name !== "paragraph"
      )
        at = position;
      return true;
    });
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, at)));
  });

async function chooseFromMenu(
  menu: string,
  submenus: readonly string[],
  item: RegExp,
  role: "menuitem" | "menuitemradio" = "menuitem",
) {
  await userEvent.click(page.getByRole("button", { name: menu, exact: true }));
  for (const name of submenus) await userEvent.click(page.getByRole("menuitem", { name }));
  await userEvent.hover(page.getByRole(role, { name: item }).first());
}

async function focusButton(name: string) {
  const button = page.getByRole("button", { name, exact: true });
  await expect.element(button).toBeEnabled();
  button.element().focus();
}

type Case = {
  readonly name: string;
  readonly source: string;
  /** Leaves focus where the activating key goes. */
  readonly prepare: (editor: Editor) => Promise<unknown>;
  /** Whether the place the command opens has focus. */
  readonly opened: (editor: Editor) => boolean;
};

const focusedLabel = (label: string) => () =>
  document.activeElement?.closest("[aria-label]")?.getAttribute("aria-label") === label;
const inDialog = () => !!document.activeElement?.closest("[role=dialog]");
const inMath = () => document.activeElement?.tagName === "MATH-FIELD";

const CASES: readonly Case[] = [
  {
    name: "Footnote",
    source: PLAIN,
    prepare: async (editor) => {
      await atCaret(editor);
      await chooseFromMenu("Insert", ["References"], /^Footnote/u);
    },
    opened: focusedLabel("Footnote text"),
  },
  {
    name: "Table",
    source: PLAIN,
    prepare: async (editor) => {
      await atCaret(editor);
      await chooseFromMenu("Insert", ["Table"], /^Insert table with/u);
    },
    opened: () => document.activeElement?.getAttribute("data-table-cell") === "0-0",
  },
  {
    name: "Theorem",
    source: PLAIN,
    prepare: async (editor) => {
      await atCaret(editor);
      await chooseFromMenu("Insert", ["Theorems & proofs"], /^Theorem$/u);
    },
    opened: (editor) =>
      editor.view.hasFocus() && editor.state.selection.$from.node(1)?.type.name !== "paragraph",
  },
  ...[/^Inline math/u, /^Display math/u].map((item) => ({
    name: String(item),
    source: PLAIN,
    prepare: async (editor: Editor) => {
      await atCaret(editor);
      await chooseFromMenu("Math", [], item, "menuitemradio");
    },
    opened: inMath,
  })),
  ...[/^Citation/u, /^Cross-reference/u, /^Link/u].map((item) => ({
    name: String(item),
    source: PLAIN,
    prepare: async (editor: Editor) => {
      await atCaret(editor);
      await chooseFromMenu("Insert", ["References"], item);
    },
    opened: inDialog,
  })),
  {
    name: "Symbols search",
    source: PLAIN,
    prepare: async (editor) => {
      await atCaret(editor);
      await chooseFromMenu("Math", [], /^Symbols/u);
    },
    opened: focusedLabel("Search symbols"),
  },
  {
    name: "References search",
    source: PLAIN,
    prepare: () => chooseFromMenu("Document", [], /^References$/u),
    opened: focusedLabel("Search bibliography entries"),
  },
  {
    name: "Edit title",
    source: document_("\\title{Lines}\n", "\\maketitle\nBefore text after."),
    prepare: () => chooseFromMenu("Document", ["Title & authors"], /^Edit title/u),
    opened: focusedLabel("Document title"),
  },
  {
    name: "Edit footnote text",
    source: document_("", "Before\\footnote{note} text after."),
    prepare: async (editor) => {
      await selectNode(editor, "latexInlineCommand");
      await focusButton("Edit text");
    },
    opened: focusedLabel("Footnote text"),
  },
  {
    name: "Edit LaTeX of a formula",
    source: document_("", "Before $x$ text after."),
    prepare: async (editor) => {
      await selectNode(editor, "latexInlineMath");
      await expect.poll(inMath).toBe(true);
      await focusButton("Edit formula as LaTeX");
    },
    opened: focusedLabel("LaTeX formula code"),
  },
  {
    name: "Figure caption",
    source: document_(
      "\\usepackage{graphicx}\n",
      "Before.\n\n\\begin{figure}\\includegraphics{f}\\end{figure}",
    ),
    prepare: async (editor) => {
      await selectNode(editor);
      await focusButton("Add figure caption");
    },
    opened: focusedLabel("Figure caption"),
  },
  {
    name: "Table caption",
    source: document_(
      "",
      "Before.\n\n\\begin{table}\\begin{tabular}{l}a\\end{tabular}\\end{table}",
    ),
    prepare: async (editor) => {
      await selectNode(editor);
      await focusButton("Add table caption");
    },
    opened: focusedLabel("Table caption"),
  },
  {
    name: "Listing caption",
    source: document_(
      "\\usepackage{listings}\n",
      "Before.\n\n\\begin{lstlisting}\nx = 1\n\\end{lstlisting}",
    ),
    prepare: async (editor) => {
      await selectNode(editor);
      await focusButton("Add code caption");
    },
    opened: focusedLabel("Listing caption"),
  },
  {
    name: "Algorithm caption",
    source: document_(
      "\\usepackage{algorithm}\n\\usepackage{algpseudocode}\n",
      "Before.\n\n\\begin{algorithm}\n\\begin{algorithmic}\n\\State x\n\\end{algorithmic}\n\\end{algorithm}",
    ),
    prepare: async (editor) => {
      await selectNode(editor);
      await focusButton("Add algorithm caption");
    },
    opened: focusedLabel("Algorithm caption"),
  },
];

/**
 * Activates, then sends `KEYS`: in the same batch, or once the opened place has focus. With
 * `expected`, waits for that source; without, reads it once every key is in.
 */
async function run(test: Case, timeout: number, together: boolean, expected?: string) {
  using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
  await using mounted = await mount(test.source);
  await test.prepare(mounted.editor);
  using keys = recordKeys();
  if (together) await batch([...ENTER, ...KEYS]);
  else {
    await batch(ENTER);
    await expect.poll(() => test.opened(mounted.editor), { timeout }).toBe(true);
    await batch(KEYS);
  }
  await expect.poll(() => keys.states.length, { timeout }).toBe(6);
  if (expected !== undefined)
    await expect.poll(() => mounted.shown.source, { timeout }).toBe(expected);
  return { states: [...keys.states], source: mounted.shown.source };
}

// A command opens its place in the task that accepts the key, so keys sent with
// the activation do exactly what they do once that place visibly has focus.
describe("keys sent with a command that opens a field", () => {
  it.for(CASES)("reach the field as if it had focus already ($name)", async (test, context) => {
    const timeout = context.task.timeout;
    const focused = await run(test, timeout, false);
    const together = await run(test, timeout, true, focused.source);
    expect(together.states).toEqual(focused.states);
  });
});

describe("Enter and Tab in a table cell", () => {
  const TABLE = document_("", "\\begin{tabular}{ll}\na & b \\\\\nc & d\n\\end{tabular}");
  const MOVES = [ENTER, typing("x"), TAB, typing("y"), TAB, typing("z")];

  async function move(together: boolean) {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mount(TABLE);
    await act(() => {
      const field = document.querySelector<HTMLElement & { editor?: Editor }>(
        '[data-table-cell="0-1"]',
      )!.editor!;
      field.commands.setTextSelection(field.state.doc.content.size - 1);
      field.view.focus();
    });
    using keys = recordKeys();
    if (together) await batch(MOVES.flat());
    else
      for (const [index, key] of MOVES.entries()) {
        await batch(key);
        await expect.poll(() => keys.states.length).toBe(index + 1);
      }
    await expect.poll(() => mounted.shown.source).toMatch(/z/u);
    return { states: [...keys.states], source: mounted.shown.source };
  }

  it("keep the block typing goes to rendered, the cell's and not the caret's", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mount(
      document_("", "Before.\n\n\\begin{tabular}{l}\na\n\\end{tabular}"),
    );
    const marked = () => document.querySelector("[data-latex-caret]");
    await act(() => {
      mounted.editor.commands.setTextSelection(2);
      mounted.editor.view.focus();
    });
    expect(marked()?.textContent).toBe("Before.");
    const cell = document.querySelector<HTMLElement & { editor?: Editor }>(
      '[data-table-cell="0-0"]',
    )!;
    await act(() => cell.editor!.view.focus());
    expect(marked()?.contains(cell)).toBe(true);
    await act(() => mounted.editor.view.focus());
    expect(marked()?.textContent).toBe("Before.");
  });

  it("reach the next cell, and a new row's, in the task of the key", async () => {
    const typed = await move(false);
    const together = await move(true);
    expect(typed.source).toMatch(/a & b \\\\\s*cx & dy\s*\\\\\s*z/u);
    expect(together.states).toEqual(typed.states);
    expect(together.source).toBe(typed.source);
  });
});

describe("a command whose field cannot open", () => {
  it("is not offered: a caption kept as source, a note across paragraphs", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mount(
      document_(
        "\\usepackage{graphicx}\n",
        "One.\n\nTwo.\n\n\\begin{figure}\\includegraphics{f}\\caption{Beta% kept\nnext}\\end{figure}",
      ),
    );
    await selectNode(mounted.editor);
    await expect
      .element(page.getByRole("button", { name: "Edit figure caption", exact: true }))
      .toBeDisabled();
    await act(() => {
      mounted.editor.commands.setTextSelection({ from: 2, to: 8 });
      mounted.editor.view.focus();
    });
    await userEvent.click(page.getByRole("button", { name: "Insert", exact: true }));
    await userEvent.click(page.getByRole("menuitem", { name: "References" }));
    await expect
      .element(page.getByRole("menuitem", { name: /^Footnote/u }))
      .toHaveAttribute("aria-disabled", "true");
  });
});
