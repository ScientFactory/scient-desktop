import "../../index.css";
import "./scient-latex.css";
import { TextSelection } from "@tiptap/pm/state";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vitest/browser";

vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

import {
  article,
  mountVisual,
  position,
  typeQuickly,
  type MountedVisual,
} from "./latexVisualBrowser.testkit";

const EQUATION = "\\begin{equation}\n  a = b\n\\end{equation}";

const mount = (body: string) => mountVisual("browser-format-caret", article(body));

/** Puts the caret before `text`, or selects from there up to the end of `to`. */
function select({ editor }: MountedVisual, text: string, to?: string) {
  const start = position(editor, text, true);
  const end = to === undefined ? start : position(editor, to);
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, start, end)),
  );
  editor.view.focus();
}

/** The file and the caret's paragraph agree, and the next key still goes to the document. */
async function settled(visual: MountedVisual, body: string, before: string, after: string) {
  await vi.waitFor(() => expect(visual.source).toBe(article(body)));
  const { editor } = visual;
  const { $from, empty } = editor.state.selection;
  expect(empty).toBe(true);
  expect($from.parent.textBetween(0, $from.parentOffset)).toBe(before);
  expect($from.parent.textBetween($from.parentOffset, $from.parent.content.size)).toBe(after);
  expect(editor.view.hasFocus()).toBe(true);
}

const undo = () => userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");

const PREFIXES = {
  "# ": ["\\# ", (text: string) => `\\section{${text}}`],
  "- ": ["- ", (text: string) => `\\begin{itemize}\n\\item ${text}\n\\end{itemize}`],
  "1. ": ["1. ", (text: string) => `\\begin{enumerate}\n\\item ${text}\n\\end{enumerate}`],
  "> ": ["> ", (text: string) => `\\begin{quote}\n${text}\n\\end{quote}`],
} as const;

const PLACES = {
  "above a paragraph, after Enter": [1, "", "\n\nBelow."],
  "at the end of the document, after Enter twice": [2, "Above.\n\n", ""],
  "above an equation": [0, "", `\n\n${EQUATION}\n\nBelow.`],
  "above an equation, after Enter": [1, "Above.\n\n", `\n\n${EQUATION}`],
} as const;

describe("text typed right after a paragraph prefix stays in the block it made", () => {
  // Each prefix and each place once, and a heading and a list both below an Enter and in place.
  it.each([
    ["above a paragraph, after Enter", "# "],
    ["above a paragraph, after Enter", "- "],
    ["at the end of the document, after Enter twice", "> "],
    ["above an equation", "- "],
    ["above an equation", "# "],
    ["above an equation, after Enter", "1. "],
  ] as const)("%s: %j", async (place, keys) => {
    const [enters, above, below] = PLACES[place];
    const [literal, wrap] = PREFIXES[keys];
    const around = (text: string) => `${above}${text}${below}`;
    await using visual = await mount(around("Old words."));
    select(visual, "Old");
    // At any runner speed one Undo takes the whole word: only the conversion splits the steps.
    await typeQuickly(`${"{Enter}".repeat(enters)}${keys}New `);
    await settled(visual, around(wrap("New Old words.")), "New ", "Old words.");
    // Undo takes back the word, then the conversion alone: the typed prefix is text again.
    await undo();
    await settled(visual, around(wrap("Old words.")), "", "Old words.");
    await undo();
    await settled(visual, around(`${literal}Old words.`), keys, "Old words.");
    await userEvent.keyboard("Z");
    await settled(visual, around(`${literal}ZOld words.`), `${keys}Z`, "Old words.");
  });
});

describe("a format command keeps the selection in the text it formatted", () => {
  it.each([
    ["an equation", EQUATION],
    ["a paragraph", "Below."],
  ])("typing after a list shortcut above %s", async (_block, below) => {
    await using visual = await mount(`Old words.\n\n${below}`);
    select(visual, "words");
    await userEvent.keyboard("{ControlOrMeta>}{Shift>}8{/Shift}{/ControlOrMeta}New ");
    const list = (text: string) => `\\begin{itemize}\n\\item ${text}\n\\end{itemize}\n\n${below}`;
    await settled(visual, list("Old New words."), "Old New ", "words.");
  });

  it("keeps a selection over several paragraphs", async () => {
    await using visual = await mount(`One words.\n\nTwo words.\n\n${EQUATION}`);
    select(visual, "words", "Two");
    await userEvent.keyboard("{ControlOrMeta>}{Shift>}7{/Shift}{/ControlOrMeta}");
    await vi.waitFor(() => expect(visual.source).toContain("\\item Two words."));
    const { doc, selection } = visual.editor.state;
    expect(doc.textBetween(selection.from, selection.to, "|")).toBe("words.|Two");
    expect(visual.editor.view.hasFocus()).toBe(true);
  });
});
