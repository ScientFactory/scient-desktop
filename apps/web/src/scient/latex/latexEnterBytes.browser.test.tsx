import { render as _fixtureRender } from "../../../test/render";
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { useState, type ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vitest/browser";

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

import { LatexVisualEditor } from "./LatexVisualEditor";
import { LATEX_LIST_ATTRIBUTES } from "./latexListAttributes";
import { useLatexVisualTestOwner } from "./latexVisualTestOwner";
import { clearVisualDraft } from "./visualDrafts";
import "./scient-latex.css";

const draftKey = "browser-enter-bytes";
let latest = "";

async function mount(stack: AsyncDisposableStack, initial: string) {
  latest = initial;
  clearVisualDraft(draftKey);
  function Harness() {
    const [source, setSource] = useState(initial);
    const owner = useLatexVisualTestOwner(source);
    return (
      <LatexVisualEditor
        sourceSnapshot={owner.snapshot}
        draftKey={draftKey}
        fileRevision="r1"
        source={source}
        disabled={false}
        onEditingChange={() => {}}
        onOpenSource={() => {}}
        onEdit={(request) => {
          const result = owner.edit(request);
          if (result.accepted) {
            latest = result.snapshot.source;
            setSource(result.snapshot.source);
          }
          return result;
        }}
      />
    );
  }
  await page.viewport(1400, 900);
  const container = document.createElement("div");
  Object.assign(container.style, { width: "1200px", height: "900px" });
  document.body.append(container);
  stack.defer(() => {
    container.remove();
    clearVisualDraft(draftKey);
  });
  stack.use(await _fixtureRender(<Harness />, { container, router: false }));
  const host = () =>
    container.querySelector(".scient-latex-visual-document") as
      | (HTMLElement & { editor?: Editor })
      | null;
  await expect.poll(() => host()?.editor).toBeTruthy();
  const editor = host()!.editor!;
  await expect
    .poll(() => editor.view.dom.hasAttribute("data-latex-loading"), { timeout: 15000 })
    .toBe(false);
  return editor;
}

/** The position just after the first `text` in the document, or before it with `before`. */
function position(editor: Editor, text: string, before = false): number {
  let target = -1;
  editor.state.doc.descendants((node, at) => {
    if (target >= 0 || !node.isText) return target < 0;
    const index = node.text!.indexOf(text);
    if (index >= 0) target = at + index + (before ? 0 : text.length);
    return false;
  });
  expect(target, text).toBeGreaterThan(0);
  return target;
}

function caretAt(editor: Editor, at: number) {
  editor.view.focus();
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at)).scrollIntoView(),
  );
}

/** A trusted key's down and up events, as Chromium receives them from the keyboard. */
const key = (name: string, code: string, keyCode: number, text?: string) => [
  {
    type: "keyDown" as const,
    key: name,
    code,
    windowsVirtualKeyCode: keyCode,
    ...(text ? { text } : {}),
  },
  { type: "keyUp" as const, key: name, code, windowsVirtualKeyCode: keyCode },
];
const letter = (char: string) =>
  key(char, `Key${char.toUpperCase()}`, char.toUpperCase().charCodeAt(0), char);

const article = (body: string) =>
  `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;
const exam = (body: string) =>
  `\\documentclass{exam}\n\\begin{document}\n\\begin{questions}\n${body}\n\\end{questions}\n\\end{document}\n`;

/** Where the text stands, and the bytes Enter writes between its two parts. */
const KINDS = [
  ["an exam question", (t: string) => exam(`\\question ${t}\n\\question Gamma`), "\n\\question "],
  [
    "an exam part",
    (t: string) => exam(`\\question Q\n\\begin{parts}\n\\part ${t}\n\\part Gamma\n\\end{parts}`),
    "\n\\part ",
  ],
  [
    "an exam choice",
    (t: string) =>
      exam(`\\question Q\n\\begin{choices}\n\\choice ${t}\n\\choice Gamma\n\\end{choices}`),
    "\n\\choice ",
  ],
  [
    "an article enumerate item",
    (t: string) => article(`\\begin{enumerate}\n\\item ${t}\n\\item Gamma\n\\end{enumerate}`),
    "\n\\item ",
  ],
  [
    "an itemize item",
    (t: string) => article(`\\begin{itemize}\n\\item ${t}\n\\item Gamma\n\\end{itemize}`),
    "\n\\item ",
  ],
  ["a plain paragraph", (t: string) => article(`${t}\n\nGamma`), "\n\n"],
] as const;

/**
 * Where the caret stands in the text: the text, a space typed first (if any), and the bytes
 * before and after the caret once that space is saved. The spaces after the caret are the
 * split's: TeX prints no part's first spaces.
 */
const PLACES = [
  ["before a space", "Alpha Beta", "", "Alpha", "Beta", (e: Editor) => position(e, "Alpha")],
  ["after a space", "Alpha Beta", "", "Alpha ", "Beta", (e: Editor) => position(e, "Beta", true)],
  [
    "between two spaces",
    "Alpha Beta",
    " ",
    "Alpha ",
    "Beta",
    (e: Editor) => position(e, "Alpha") + 1,
  ],
  ["at a line end", "Alpha", "", "Alpha", "", (e: Editor) => position(e, "Alpha")],
  // The caret at the text's end stands before the line's comment; the comment ends the line.
  ["before a comment", "Alpha% KEEP", "", "Alpha% KEEP", "", (e: Editor) => position(e, "Alpha")],
] as const;

describe("Enter changes no byte the user did not type, at any later save", () => {
  it.each(
    KINDS.flatMap(([kind, wrap, split]) =>
      PLACES.flatMap(([place, text, typedFirst, left, right, caret]) =>
        (["in one burst", "with a pause after each"] as const).map(
          (speed) =>
            [kind, place, speed, wrap, split, text, typedFirst, left, right, caret] as const,
        ),
      ),
    ),
  )(
    "in %s, %s, letters %s",
    async (...[, , speed, wrap, split, text, typedFirst, left, right, caret]) => {
      await using stack = new AsyncDisposableStack();
      const editor = await mount(stack, wrap(text));
      if (typedFirst) {
        caretAt(editor, position(editor, "Alpha"));
        await userEvent.keyboard(typedFirst);
        // A paragraph's second space prints nothing, so it may stay live and unwritten.
        await vi.waitFor(() => expect(editor.getText()).toContain(`Alpha${typedFirst} Beta`));
      }
      caretAt(editor, caret(editor));
      await expect.poll(() => editor.view.hasFocus()).toBe(true);
      const expected = (typed: string) => wrap(`${left}${split}${typed}${right}`);
      if (speed === "in one burst") {
        const events = [...key("Enter", "Enter", 13, "\r"), ...letter("z"), ...letter("y")];
        await Promise.all(events.map((event) => cdp().send("Input.dispatchKeyEvent", event)));
        await vi.waitFor(() => expect(latest).toBe(expected("zy")));
        await userEvent.keyboard("x");
        await vi.waitFor(() => expect(latest).toBe(expected("zyx")));
      } else {
        await userEvent.keyboard("{Enter}");
        if (typedFirst && split !== "\n\n")
          await vi.waitFor(() => expect(latest).toBe(expected("")));
        let typed = "";
        for (const char of "zyx") {
          await userEvent.keyboard(char);
          typed += char;
          await vi.waitFor(() => expect(latest).toBe(expected(typed)));
        }
      }
      // A later save writes the earlier bytes as they stand.
      await userEvent.keyboard("w");
      await vi.waitFor(() => expect(latest).toBe(expected("zyxw")));
    },
  );
});

it.each(["  ", "\t", "\n", " "])(
  "keeps the authored gap %j after splitting a question",
  async (gap) => {
    await using stack = new AsyncDisposableStack();
    const editor = await mount(stack, exam(`\\question Alpha${gap}Beta`));
    caretAt(editor, position(editor, "Beta", true));
    await userEvent.keyboard("{Enter}");
    const end = gap.endsWith("\n") ? gap : gap + "\n";
    await vi.waitFor(() => expect(latest).toBe(exam(`\\question Alpha${end}\\question Beta`)));
    for (const char of "zy") {
      const expected = latest.replace("Beta", char + "Beta");
      await userEvent.keyboard(char);
      await vi.waitFor(() => expect(latest).toContain(char + "Beta"));
      expect(latest).toBe(expected);
    }
  },
);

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
      "an answer switch",
      (t: string) =>
        `\\documentclass{exam}\n\\printanswers\n\\begin{document}\n\\begin{questions}\n\\question A\n\n\\noprintanswers\n\n\\question ${t}\n\\end{questions}\n\\end{document}\n`,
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
    [
      "a fallback command's call",
      (t: string) =>
        `\\documentclass{article}\n\\providecommand{\\mb}{\\mathbf}\n\\begin{document}\n\\begin{enumerate}\n\\item A $\\mb{0}$\n\\item ${t}\n\\end{enumerate}\n\\end{document}\n`,
      "\n\\item ",
    ],
  ] as const)("splits an item after %s", async (_case, wrap, split) => {
    await using stack = new AsyncDisposableStack();
    const editor = await mount(stack, wrap("Alpha Beta"));
    caretAt(editor, position(editor, "Alpha"));
    await userEvent.keyboard("{Enter}");
    let typed = "";
    for (const char of "zy") {
      await userEvent.keyboard(char);
      typed += char;
      await vi.waitFor(() => expect(latest).toBe(wrap(`Alpha${split}${typed}Beta`)));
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
  await using stack = new AsyncDisposableStack();
  const editor = await mount(stack, article("Alpha"));
  for (const [type, kinds] of Object.entries(LATEX_LIST_ATTRIBUTES)) {
    const declared = [...kinds.authored, ...kinds.derived, ...kinds.place];
    expect(new Set(declared).size, type).toBe(declared.length);
    expect(Object.keys(editor.schema.nodes[type]!.spec.attrs ?? {}).toSorted(), type).toEqual(
      declared.toSorted(),
    );
  }
});
