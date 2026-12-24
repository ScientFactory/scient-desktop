import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, userEvent } from "vitest/browser";

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

import { LATEX_LIST_ATTRIBUTES } from "./latexListAttributes";
import { mountVisual, position, key } from "./latexVisualBrowser.testkit";
import "./scient-latex.css";

const mount = (source: string) => mountVisual("browser-enter-bytes", source);

function caretAt(editor: Editor, at: number) {
  editor.view.focus();
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at)).scrollIntoView(),
  );
}

const letter = (char: string) =>
  key(char, `Key${char.toUpperCase()}`, char.toUpperCase().charCodeAt(0), char);

const article = (body: string) =>
  `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;
const exam = (body: string) =>
  `\\documentclass{exam}\n\\begin{document}\n\\begin{questions}\n${body}\n\\end{questions}\n\\end{document}\n`;

/**
 * Where the text stands, and the bytes Enter writes between its two parts: a top-level and a
 * nested exam list, an article list and a paragraph. Choices split as parts do and itemize as
 * enumerate. The exam and document writer suites check their distinct openers.
 */
const KINDS = {
  "an exam question": [(t: string) => exam(`\\question ${t}\n\\question Gamma`), "\n\\question "],
  "an exam part": [
    (t: string) => exam(`\\question Q\n\\begin{parts}\n\\part ${t}\n\\part Gamma\n\\end{parts}`),
    "\n\\part ",
  ],
  "an article enumerate item": [
    (t: string) => article(`\\begin{enumerate}\n\\item ${t}\n\\item Gamma\n\\end{enumerate}`),
    "\n\\item ",
  ],
  "a plain paragraph": [(t: string) => article(`${t}\n\nGamma`), "\n\n"],
} as const;

/**
 * Where the caret stands in the text: the text, a space typed first (if any), and the bytes
 * before and after the caret once that space is saved. The spaces after the caret are the
 * split's: TeX prints no part's first spaces.
 */
const PLACES = {
  "before a space": ["Alpha Beta", "", "Alpha", "Beta", (e: Editor) => position(e, "Alpha")],
  "after a space": ["Alpha Beta", "", "Alpha ", "Beta", (e: Editor) => position(e, "Beta", true)],
  "between two spaces": [
    "Alpha Beta",
    " ",
    "Alpha ",
    "Beta",
    (e: Editor) => position(e, "Alpha") + 1,
  ],
  "at a line end": ["Alpha", "", "Alpha", "", (e: Editor) => position(e, "Alpha")],
  // The caret at the text's end stands before the line's comment; the comment ends the line.
  "before a comment": ["Alpha% KEEP", "", "Alpha% KEEP", "", (e: Editor) => position(e, "Alpha")],
} as const;

const BURST = "in one burst";
const PAUSED = "with a pause after each";

describe("Enter changes no byte the user did not type, at any later save", () => {
  // Every place in a list item and in a paragraph, which split by different rules, and both
  // speeds in each. The other lists differ only in the opener they write.
  it.each([
    ["an exam question", "before a space", BURST],
    ["an exam question", "after a space", BURST],
    ["an exam question", "after a space", PAUSED],
    ["an exam question", "between two spaces", PAUSED],
    ["an exam question", "at a line end", BURST],
    ["an exam question", "before a comment", BURST],
    ["an exam part", "after a space", BURST],
    ["an article enumerate item", "after a space", BURST],
    ["an article enumerate item", "before a comment", PAUSED],
    ["a plain paragraph", "before a space", PAUSED],
    ["a plain paragraph", "after a space", BURST],
    ["a plain paragraph", "between two spaces", BURST],
    ["a plain paragraph", "at a line end", BURST],
    ["a plain paragraph", "before a comment", PAUSED],
  ] as const)("in %s, %s, letters %s", async (kind, place, speed) => {
    const [wrap, split] = KINDS[kind];
    const [text, typedFirst, left, right, caret] = PLACES[place];
    await using visual = await mount(wrap(text));
    const { editor } = visual;
    if (typedFirst) {
      caretAt(editor, position(editor, "Alpha"));
      await userEvent.keyboard(typedFirst);
      // A paragraph's second space prints nothing, so it may stay live and unwritten.
      await vi.waitFor(() => expect(editor.getText()).toContain(`Alpha${typedFirst} Beta`));
    }
    caretAt(editor, caret(editor));
    await expect.poll(() => editor.view.hasFocus()).toBe(true);
    const expected = (typed: string) => wrap(`${left}${split}${typed}${right}`);
    if (speed === BURST) {
      const events = [...key("Enter", "Enter", 13, "\r"), ...letter("z"), ...letter("y")];
      await Promise.all(events.map((event) => cdp().send("Input.dispatchKeyEvent", event)));
      await vi.waitFor(() => expect(visual.source).toBe(expected("zy")));
      await userEvent.keyboard("x");
      await vi.waitFor(() => expect(visual.source).toBe(expected("zyx")));
    } else {
      await userEvent.keyboard("{Enter}");
      if (typedFirst && split !== "\n\n")
        await vi.waitFor(() => expect(visual.source).toBe(expected("")));
      let typed = "";
      for (const char of "zyx") {
        await userEvent.keyboard(char);
        typed += char;
        await vi.waitFor(() => expect(visual.source).toBe(expected(typed)));
      }
    }
    // A later save writes the earlier bytes as they stand.
    await userEvent.keyboard("w");
    await vi.waitFor(() => expect(visual.source).toBe(expected("zyxw")));
  });
});

// A single space is the matrix's "after a space" in an exam question.
it.each(["  ", "\n"])("keeps the authored gap %j after splitting a question", async (gap) => {
  await using visual = await mount(exam(`\\question Alpha${gap}Beta`));
  const { editor } = visual;
  caretAt(editor, position(editor, "Beta", true));
  await userEvent.keyboard("{Enter}");
  const end = gap.endsWith("\n") ? gap : gap + "\n";
  await vi.waitFor(() => expect(visual.source).toBe(exam(`\\question Alpha${end}\\question Beta`)));
  for (const char of "zy") {
    const expected = visual.source.replace("Beta", char + "Beta");
    await userEvent.keyboard(char);
    await vi.waitFor(() => expect(visual.source).toContain(char + "Beta"));
    expect(visual.source).toBe(expected);
  }
});

describe("Enter after what only presentation reads", () => {
  it.each([
    [
      "a conditional question",
      (t: string) => exam(`\\question A \\iftrue\\question Secret\\fi\n\\question ${t}`),
      "\n\\question ",
    ],
    [
      "a question format change",
      (t: string) =>
        `\\documentclass{exam}\n\\qformat{\\thequestion\\hfill}\n\\begin{document}\n\\begin{questions}\n\\question A\n\n\\noqformat\n\n\\question ${t}\n\\end{questions}\n\\end{document}\n`,
      "\n\\question ",
    ],
    [
      "a conditional step in an article list",
      (t: string) =>
        article(
          `\\begin{enumerate}\n\\item A \\iftrue\\stepcounter{enumi}\\fi\n\\item ${t}\n\\end{enumerate}`,
        ),
      "\n\\item ",
    ],
  ] as const)("splits an item after %s", async (_case, wrap, split) => {
    await using visual = await mount(wrap("Alpha Beta"));
    const { editor } = visual;
    caretAt(editor, position(editor, "Alpha"));
    await userEvent.keyboard("{Enter}");
    let typed = "";
    for (const char of "zy") {
      await userEvent.keyboard(char);
      typed += char;
      await vi.waitFor(() => expect(visual.source).toBe(wrap(`Alpha${split}${typed}Beta`)));
    }
    // What holds at Alpha's opener holds at the new item's, read again from the source.
    const derived = (text: string) => {
      const item = [...editor.view.dom.querySelectorAll("li")].find((li) =>
        li.querySelector(":scope > p")?.textContent?.startsWith(text),
      );
      return Object.fromEntries(
        [...(item?.attributes ?? [])]
          .filter(({ name }) => /^data-latex-(item-numbers|exam-item-)/u.test(name))
          .map(({ name, value }) => [name, value]),
      );
    };
    await vi.waitFor(() => expect(derived("zyBeta")).toEqual(derived("Alpha")));
    expect(Object.keys(derived("Alpha")).length).toBeGreaterThan(0);
  });
});

it("declares every list and item attribute authored, derived or a place", async () => {
  await using visual = await mount(article("Alpha"));
  const { editor } = visual;
  for (const [type, kinds] of Object.entries(LATEX_LIST_ATTRIBUTES)) {
    const declared = [...kinds.authored, ...kinds.derived, ...kinds.place];
    expect(new Set(declared).size, type).toBe(declared.length);
    expect(Object.keys(editor.schema.nodes[type]!.spec.attrs ?? {}).toSorted(), type).toEqual(
      declared.toSorted(),
    );
  }
});
