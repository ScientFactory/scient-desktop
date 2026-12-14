import { render as _fixtureRender } from "../../../test/render";
import type { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { useState, type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

import { LatexVisualEditor } from "./LatexVisualEditor";
import { useLatexVisualTestOwner } from "./latexVisualTestOwner";
import { clearVisualDraft } from "./visualDrafts";
import { setLatexParagraphDirection } from "./latexParagraphDirection";
import "./scient-latex.css";

const draftKey = "browser-experience";
let latest = "";

async function mount(stack: AsyncDisposableStack, initial: string, width = 1200) {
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
  Object.assign(container.style, { width: `${width}px`, height: "900px" });
  document.body.append(container);
  stack.defer(() => {
    container.remove();
    clearVisualDraft(draftKey);
  });
  stack.use(await _fixtureRender(<Harness />, { container, router: false }));
  await expect
    .poll(
      () =>
        (
          container.querySelector(".scient-latex-visual-document") as
            | (HTMLElement & { editor?: Editor })
            | null
        )?.editor,
    )
    .toBeTruthy();
  const editor = (
    container.querySelector(".scient-latex-visual-document") as HTMLElement & { editor: Editor }
  ).editor;
  await expect
    .poll(() => editor.view.dom.hasAttribute("data-latex-loading"), { timeout: 15000 })
    .toBe(false);
  return { editor, container };
}

/** Puts the caret after the first occurrence of `before` in the document text. */
function caretAfter(editor: Editor, before: string) {
  let target = -1;
  editor.state.doc.descendants((node, position) => {
    if (target >= 0 || !node.isText) return target < 0;
    const at = node.text!.indexOf(before);
    if (at >= 0) target = position + at + before.length;
    return false;
  });
  expect(target, before).toBeGreaterThan(0);
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, target)),
  );
  editor.view.focus();
}

const doc = (body: string, preamble = "") =>
  `\\documentclass{article}\n${preamble}\\begin{document}\n${body}\n\\end{document}\n`;

it.each([
  ["inside a word", "runs lo", ""],
  ["at a space", "runs long", ""],
  [
    "in Hebrew",
    "המאמר",
    "\\usepackage{polyglossia}\n\\setdefaultlanguage{hebrew}\n\\setotherlanguage{english}\n",
  ],
])("Backspace joins back what Enter split in a quote, %s", async (_case, before, preamble) => {
  await using stack = new AsyncDisposableStack();
  const original = doc(
    preamble.includes("hebrew")
      ? "\\begin{quote}\nציטוט ארוך מתוך המאמר המקורי, שנמשך לאורך.\n\\end{quote}\n\nסוף."
      : "\\begin{quote}\nA quoted paragraph that runs long enough to wrap.\n\\end{quote}\n\nNext.",
    preamble,
  );
  const { editor } = await mount(stack, original);
  caretAfter(editor, before);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(latest).not.toBe(original));
  expect(editor.state.doc.firstChild!.childCount).toBe(2);
  await userEvent.keyboard("{Backspace}");
  await vi.waitFor(() => expect(latest).toBe(original));
  expect(editor.state.doc.firstChild!.type.name).toBe("blockquote");
  expect(editor.state.doc.firstChild!.childCount).toBe(1);
});

it("Escape in the search field forgets the search and returns to the text", async () => {
  await using stack = new AsyncDisposableStack();
  const { editor } = await mount(stack, doc("A cohort of words.\n\nAnother cohort."));
  const field = page.getByRole("textbox", { name: /^Search/u });
  for (const query of ["cohort", ""]) {
    await field.click();
    if (query) await userEvent.keyboard(query);
    await expect.element(field).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(field).toHaveValue("");
    expect(editor.view.hasFocus(), query).toBe(true);
  }
  await userEvent.keyboard("x");
  await vi.waitFor(() => expect(latest).toContain("x"));
});

it.each(["Backspace", "Delete"])(
  "%s removes a source box an arrow key selected, as its Delete button does",
  async (key) => {
    await using stack = new AsyncDisposableStack();
    const original = doc("\\section{Boxes}\nBefore the box.\n\n\\mystery{*}\n\nAfter the box.");
    const { editor } = await mount(stack, original);
    caretAfter(editor, key === "Backspace" ? "Before the box." : "");
    if (key === "Delete") {
      let after = -1;
      editor.state.doc.forEach((node, offset) => {
        if (node.textContent === "After the box.") after = offset + 1;
      });
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, after)),
      );
    }
    await userEvent.keyboard(key === "Backspace" ? "{ArrowDown}" : "{ArrowLeft}");
    expect(editor.state.selection).toBeInstanceOf(NodeSelection);
    // A held key never deletes it.
    editor.view.dom.dispatchEvent(
      new KeyboardEvent("keydown", { key, repeat: true, bubbles: true, cancelable: true }),
    );
    expect(latest).toBe(original);
    await userEvent.keyboard(`{${key}}`);
    await vi.waitFor(() => expect(latest).toBe(original.replace("\\mystery{*}", "")));
    expect(editor.state.doc.textContent).not.toContain("mystery");
    editor.commands.undo();
    await vi.waitFor(() => expect(latest).toBe(original));
  },
);

it("Escape cancels an open source box's draft from its field or from the text", async () => {
  await using stack = new AsyncDisposableStack();
  const original = doc("Before the box.\n\n\\mystery{*}\n\nAfter the box.");
  const { editor } = await mount(stack, original);
  for (const from of ["field", "text"]) {
    await page.getByRole("button", { name: "Edit this block’s LaTeX" }).click();
    const field = page.getByRole("textbox", { name: "Block LaTeX source" });
    await expect.element(field).toHaveFocus();
    await userEvent.keyboard("qzp");
    await expect.element(field).toHaveValue("qzp\\mystery{*}");
    if (from === "text") caretAfter(editor, "After the box.");
    await userEvent.keyboard("{Escape}");
    await expect.element(field).not.toBeInTheDocument();
    expect(latest, from).toBe(original);
  }
  await page.getByRole("button", { name: "Edit this block’s LaTeX" }).click();
  await expect
    .element(page.getByRole("textbox", { name: "Block LaTeX source" }))
    .toHaveValue("\\mystery{*}");
});

it("copies a selected source box with its source as the HTML part's text too", async () => {
  await using stack = new AsyncDisposableStack();
  const { editor } = await mount(stack, doc("Before.\n\n\\mystery{*} % all\n\nAfter."));
  caretAfter(editor, "Before.");
  await userEvent.keyboard("{ArrowDown}");
  expect(editor.state.selection).toBeInstanceOf(NodeSelection);
  const transfer = new DataTransfer();
  editor.view.dom.dispatchEvent(
    new ClipboardEvent("copy", { clipboardData: transfer, bubbles: true, cancelable: true }),
  );
  expect(transfer.getData("text/plain")).toBe("\\mystery{*} % all");
  const html = new DOMParser().parseFromString(transfer.getData("text/html"), "text/html");
  expect(html.body.textContent).toBe("\\mystery{*} % all");
});

it.each([1200, 540, 300])(
  "Fit width opens with body text of at least 12 px in a %i px panel, the page no wider than it",
  async (width) => {
    await using stack = new AsyncDisposableStack();
    const words = "Words that wrap across the line of a narrow page. ".repeat(12);
    const { editor, container } = await mount(stack, doc(`${words}\n\n${words}`), width);
    const scroll = container.querySelector<HTMLElement>(".scient-latex-visual-scroll")!;
    const paper = container.querySelector<HTMLElement>(".scient-latex-visual-paper")!;
    const paragraph = editor.view.dom.querySelector("p")!;
    await vi.waitFor(() => {
      const scale = paper.getBoundingClientRect().width / paper.offsetWidth;
      expect(
        Number.parseFloat(getComputedStyle(paragraph).fontSize) * scale,
      ).toBeGreaterThanOrEqual(11.99);
      expect(paper.getBoundingClientRect().width).toBeLessThanOrEqual(scroll.clientWidth);
      expect(paragraph.getBoundingClientRect().right).toBeLessThanOrEqual(
        paper.getBoundingClientRect().right,
      );
    });
    // The text reflows inside the page; nothing was written.
    expect(latest).toBe(doc(`${words}\n\n${words}`));
  },
);

it.each([520, 1200])(
  "Fit width keeps 12 px portrait text in a %i px panel beside a landscape page, which fits too",
  async (width) => {
    await using stack = new AsyncDisposableStack();
    const words = "Words that wrap across the line of a narrow page. ".repeat(6);
    const source = doc(
      `${words}\n\n\\begin{landscape}\nWide page.\n\\end{landscape}`,
      "\\usepackage{pdflscape}\n",
    );
    const { editor, container } = await mount(stack, source, width);
    const scroll = container.querySelector<HTMLElement>(".scient-latex-visual-scroll")!;
    const paper = container.querySelector<HTMLElement>(".scient-latex-visual-paper")!;
    const [portrait, wide] = [...editor.view.dom.querySelectorAll("p")];
    await vi.waitFor(() => {
      const scale = paper.getBoundingClientRect().width / paper.offsetWidth;
      for (const paragraph of [portrait!, wide!]) {
        expect(
          Number.parseFloat(getComputedStyle(paragraph).fontSize) * scale,
        ).toBeGreaterThanOrEqual(11.99);
        expect(paragraph.getBoundingClientRect().right).toBeLessThanOrEqual(
          scroll.getBoundingClientRect().right,
        );
      }
      expect(paper.getBoundingClientRect().width).toBeLessThanOrEqual(scroll.clientWidth);
    });
    expect(wide!.textContent).toBe("Wide page.");
    expect(latest).toBe(source);
  },
);

it.each([
  ["", "rgb(0, 255, 255)"],
  ["[colorlinks]", null],
  ["[hidelinks]", null],
])("a link takes hyperref's frame%s as in the PDF", async (options, frame) => {
  await using stack = new AsyncDisposableStack();
  const { container } = await mount(
    stack,
    doc("See \\href{https://example.org}{the site} now.", `\\usepackage${options}{hyperref}\n`),
  );
  const link = await vi.waitFor(() => {
    const found = container.querySelector<HTMLElement>('[data-link="url"] > button');
    expect(found).not.toBeNull();
    return found!;
  });
  const style = getComputedStyle(link);
  if (frame) {
    expect(style.outlineStyle).toBe("solid");
    expect(style.outlineColor).toBe(frame);
  } else expect(style.outlineColor).toBe("rgba(0, 0, 0, 0)");
});

const nestedLists = `\\begin{itemize}
\\item One
\\begin{itemize}
\\item Two
\\begin{itemize}
\\item Three
\\begin{itemize}
\\item Four
\\end{itemize}
\\end{itemize}
\\end{itemize}
\\end{itemize}

\\begin{enumerate}
\\item One
\\begin{enumerate}
\\item Two
\\begin{enumerate}
\\item Three
\\begin{enumerate}
\\item Four
\\end{enumerate}
\\end{enumerate}
\\end{enumerate}
\\end{enumerate}`;

function markers(container: HTMLElement) {
  return [...container.querySelectorAll<HTMLElement>(".scient-latex-visual-document li")].map(
    (item) => getComputedStyle(item, "::marker").content,
  );
}

it.each([
  ["", true],
  [
    "\\renewcommand{\\labelitemii}{$\\star$}\n\\usepackage{enumitem}\n\\setlist[enumerate,2]{label=\\arabic*)}\n",
    false,
  ],
])(
  "nested lists take LaTeX's standard markers unless the document sets them (%j)",
  async (preamble, standard) => {
    await using stack = new AsyncDisposableStack();
    const { container } = await mount(stack, doc(nestedLists, preamble));
    await vi.waitFor(() => expect(markers(container)).toHaveLength(8));
    const shown = markers(container);
    if (standard) {
      expect(shown[1]).toMatch(/^"–/u);
      expect(shown[2]).toMatch(/^"∗/u);
      expect(shown[3]).toMatch(/^"·/u);
      expect(shown[5]).toMatch(/^"\(" counter\(list-item, lower-alpha\) "\) "$/u);
      expect(shown[6]).toContain("lower-roman");
      expect(shown[7]).toContain("upper-alpha");
    } else {
      // A redefined label command is drawn as its source; enumitem's label as it prints.
      expect(shown[1]).toBe('"\\\\labelitemii "');
      expect(shown[2]).toMatch(/^"∗/u);
      expect(shown[5]).toBe('counter(list-item) ") "');
      expect(shown[6]).toContain("lower-roman");
    }
  },
);

it.each([
  ["a definition in the body", "", "\\renewcommand*{\\labelenumi}{Q}\n", '"\\\\labelenumi "'],
  [
    "a setting in a group",
    "\\usepackage{enumitem}\n",
    "{\\setlist[enumerate,1]{label=Q}\n",
    '"\\\\labelenumi "',
  ],
  [
    "a plain setting in the body",
    "\\usepackage{enumitem}\n",
    "\\setlist[enumerate,1]{label=(\\alph*)}\n",
    'counter(list-item, lower-alpha) ") "',
  ],
])("%s before the list reaches its drawn label", async (_case, preamble, lead, marker) => {
  await using stack = new AsyncDisposableStack();
  const list = "\\begin{enumerate}\n\\item One\n\\end{enumerate}";
  const { container } = await mount(
    stack,
    doc(`${lead}${list}${lead.startsWith("{") ? "}" : ""}`, preamble),
  );
  await vi.waitFor(() => expect(markers(container)).toEqual([expect.stringContaining(marker)]));
});

it.each([
  ["English", "Independent variable", "The one the study sets.", ""],
  [
    "Hebrew",
    "משתנה בלתי תלוי",
    "המשתנה שהמחקר קובע.",
    "\\usepackage{polyglossia}\n\\setdefaultlanguage{hebrew}\n\\setotherlanguage{english}\n",
  ],
])(
  "a description term keeps LaTeX's label gap before its text in %s",
  async (_case, term, body, preamble) => {
    await using stack = new AsyncDisposableStack();
    const { container } = await mount(
      stack,
      doc(`\\begin{description}\n\\item[${term}] ${body}\n\\end{description}`, preamble),
    );
    const label = await vi.waitFor(() => {
      const found = container.querySelector<HTMLInputElement>("[data-description-item-label]");
      expect(found?.value).toBe(term);
      return found!;
    });
    const text = container.querySelector<HTMLElement>("dd textarea")!;
    const fontSize = Number.parseFloat(getComputedStyle(label).fontSize);
    const [termBox, textBox] = [label.getBoundingClientRect(), text.getBoundingClientRect()];
    const gap = preamble ? termBox.left - textBox.right : textBox.left - termBox.right;
    expect(gap).toBeGreaterThanOrEqual(0.45 * fontSize);
  },
);

it("draws a number range in a Hebrew line in the text's own direction, as the PDF prints 65--18", async () => {
  await using stack = new AsyncDisposableStack();
  const source = doc(
    "נבדקו משתתפים בגילאים 18--65 ומקדם 0.35--0.49 בסך הכול.",
    "\\usepackage{polyglossia}\n\\setdefaultlanguage{hebrew}\n\\setotherlanguage{english}\n",
  );
  const { editor } = await mount(stack, source);
  for (const [first, last] of [
    ["18", "65"],
    ["0.35", "0.49"],
  ] as const) {
    const box = (text: string) => {
      let found: DOMRect | null = null;
      editor.state.doc.descendants((node, position) => {
        const at = node.isText ? node.text!.indexOf(`${first}\u2013${last}`) : -1;
        if (found || at < 0) return !found;
        const offset = at + (text === first ? 0 : first.length + 1);
        const range = document.createRange();
        const start = editor.view.domAtPos(position + offset);
        range.setStart(start.node, start.offset);
        const end = editor.view.domAtPos(position + offset + text.length);
        range.setEnd(end.node, end.offset);
        found = range.getBoundingClientRect();
        return false;
      });
      expect(found, text).not.toBeNull();
      return found!;
    };
    expect(box(first).left, first).toBeGreaterThan(box(last).left);
  }
  expect(latest).toBe(source);
});

it.each([
  ["", "References"],
  [
    "\\usepackage{polyglossia}\n\\setdefaultlanguage{hebrew}\n\\setotherlanguage{english}\n",
    "מקורות",
  ],
])("the bibliography heading follows the document's language (%j)", async (preamble, heading) => {
  await using stack = new AsyncDisposableStack();
  const { container } = await mount(
    stack,
    doc(
      "Text \\cite{a}.\n\n\\begin{thebibliography}{9}\n\\bibitem{a} A. Author. Title. 2020.\n\\end{thebibliography}",
      preamble,
    ),
  );
  await vi.waitFor(() =>
    expect(container.querySelector(".scient-latex-bibliography-preview h2")?.textContent).toBe(
      heading,
    ),
  );
});

it.each([
  ["itemize", "", ""],
  ["enumerate", "", "\n\n\\begin{itemize}\n\\item Next\n\\end{itemize}"],
  ["itemize", "\\maketitle\n\n", "\n\nLater."],
  ["enumerate", "\\maketitle\n\n", ""],
])(
  "Enter on an empty last %s item leaves the list, as in Markdown (%j before, %j after)",
  async (kind, top, after) => {
    await using stack = new AsyncDisposableStack();
    const list = `\\begin{${kind}}\n\\item One\n\\item Two\n\\end{${kind}}`;
    const preamble = top ? "\\title{Stress}\n\\author{Ada}\n" : "";
    const original = doc(`${top}Before.\n\n${list}${after}`, preamble);
    const { editor } = await mount(stack, original);
    caretAfter(editor, "Two");
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard("{Enter}");
    expect(editor.state.selection.$from.parent.type.name).toBe("paragraph");
    expect(editor.state.selection.$from.depth).toBe(1);
    await userEvent.keyboard("After list.");
    await vi.waitFor(() =>
      expect(latest).toBe(doc(`${top}Before.\n\n${list}\n\nAfter list.${after}`, preamble)),
    );
  },
);

it.each([
  ["\\usepackage{url}\n", "", "\\url{https://example.org/a_b}"],
  ["\\usepackage{hyperref}\n", "", "\\url{https://example.org/a_b}"],
  ["\\usepackage{hyperref}\n", "the site", "\\href{https://example.org/a_b}{the site}"],
])("a link with %j and text %j is written as %s", async (preamble, text, written) => {
  await using stack = new AsyncDisposableStack();
  const original = doc("Visit now.", preamble);
  const { editor } = await mount(stack, original);
  caretAfter(editor, "Visit ");
  await userEvent.keyboard("{ControlOrMeta>}k{/ControlOrMeta}");
  const destination = page.getByRole("textbox", { name: "Link destination" });
  await expect.element(destination).toBeVisible();
  if (text) await page.getByRole("textbox", { name: "Link text" }).fill(text);
  await destination.fill("https://example.org/a_b");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(latest).toBe(doc(`Visit ${written}now.`, preamble)));
});

it.each([
  ["", "\\usepackage{hyperref}\n", true],
  ["% !TEX program = xelatex\n", "", true],
  [
    "",
    "\\usepackage{polyglossia}\n\\setdefaultlanguage{english}\n\\setotherlanguage{hebrew}\n",
    true,
  ],
  ["% !TEX program = pdflatex\n", "", false],
])(
  "Right to left on a paragraph adds only the setup it lacks, undone in one step (%j, %j)",
  async (engine, preamble, allowed) => {
    await using stack = new AsyncDisposableStack();
    const original = engine + doc("Text here.\n\nNeighbour.", preamble);
    const { editor } = await mount(stack, original);
    caretAfter(editor, "Text");
    const setup = latest.slice(0, latest.indexOf("\\begin{document}"));
    setLatexParagraphDirection(
      editor.state,
      (tr) => editor.view.dispatch(tr),
      "rtl",
      latest,
      setup,
    );
    if (!allowed) {
      // Visual never rewrites a declared engine; pdfLaTeX cannot set bidi.
      expect(latest).toBe(original);
      return;
    }
    await vi.waitFor(() => expect(latest).toContain("\\begin{RTL}\nText here.\n\\end{RTL}"));
    const added = latest.slice(0, latest.indexOf("\\begin{document}"));
    expect(added.match(/% !TEX program/gu)?.length ?? 0).toBe(
      engine || !preamble.includes("polyglossia") ? 1 : 0,
    );
    if (engine) expect(added.startsWith(engine)).toBe(true);
    expect(added.includes("\\usepackage{bidi}")).toBe(!preamble.includes("polyglossia"));
    editor.view.focus();
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    await vi.waitFor(() => expect(latest).toBe(original));
  },
);

const twoItems = "\\item First\n\\item Second\n";
const liftCases = [
  ["a plain list", "", "\\begin{enumerate}\n"],
  ["a template-label list", "\\usepackage{enumerate}\n", "\\begin{enumerate}[(a)]\n"],
].flatMap(([name, preamble, open]) =>
  [
    ["", ""],
    ["Intro.\n\n", "\n\nAfter."],
  ].map(([before, after]) => [
    `${name}${before ? " after a paragraph" : ""}`,
    (body: string) => doc(body, preamble),
    `${before}${open}`,
    after!,
  ]),
) as [string, (body: string) => string, string, string][];
liftCases.push([
  "a Beamer overlay list",
  (body) => `\\documentclass{beamer}\n\\begin{document}\n${body}\n\\end{document}\n`,
  "\\begin{frame}\n\\begin{enumerate}[<+->]\n",
  "\n\\end{frame}",
]);
it.each(
  liftCases.flatMap(([name, ...rest]) =>
    [false, true].map((typed) => [name, typed, ...rest] as const),
  ),
)(
  "Backspace at the start of an item lifts it out of %s (typed first: %s)",
  async (_case, typed, file, open, after) => {
    // The lifted paragraph and the list both have id 0: neither is bound to the other.
    await using stack = new AsyncDisposableStack();
    const original = file(`${open}${twoItems}\\end{enumerate}${after}`);
    const { editor } = await mount(stack, original);
    if (typed) {
      caretAfter(editor, "First");
      await userEvent.keyboard("X");
    }
    caretAfter(editor, "Second");
    const { from } = editor.state.selection;
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from - "Second".length)),
    );
    await userEvent.keyboard("{Backspace}");
    const first = typed ? "FirstX" : "First";
    const lifted = file(`${open}\\item ${first}\n\\end{enumerate}\n\nSecond${after}`);
    await vi.waitFor(() => expect(latest).toBe(lifted));
    const { $from } = editor.state.selection;
    expect($from.parent.textContent).toBe("Second");
    expect($from.node(-1).type.name).not.toBe("listItem");
  },
);

/** Selects `text`, or puts the caret before it when `whole` is false. */
function select(editor: Editor, text: string, whole: boolean) {
  let from = -1;
  editor.state.doc.descendants((node, position) => {
    if (from >= 0 || !node.isText) return from < 0;
    const at = node.text!.indexOf(text);
    if (at >= 0) from = position + at;
    return false;
  });
  expect(from, text).toBeGreaterThan(0);
  editor.view.dispatch(
    editor.state.tr.setSelection(
      TextSelection.create(editor.state.doc, from, whole ? from + text.length : from),
    ),
  );
}

/** Presses `key` through the editor's own key handling, in the caller's task. */
const press = (editor: Editor, key: string) =>
  editor.view.someProp("handleKeyDown", (handle) =>
    handle(editor.view, new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })),
  );

const items = "\\begin{enumerate}\n\\item First\n\\item Second words\n\\end{enumerate}";
it.each([
  ["lifting an item", items, "Second", false, "Backspace"],
  ["sinking an item", items, "Second", false, "Tab"],
  ["joining two paragraphs", "First\n\nSecond words", "Second", false, "Backspace"],
  ["splitting a paragraph", "First\n\nSecond words", " words", false, "Enter"],
])(
  "%s in a theorem right after unwritten typing writes what it writes after a save",
  async (_case, body, at, whole, key) => {
    const file = (text: string) =>
      doc(`\\begin{theorem}\n${text}\n\\end{theorem}`, "\\newtheorem{theorem}{Theorem}\n");
    let saved = "";
    {
      await using stack = new AsyncDisposableStack();
      const { editor } = await mount(stack, file(body.replace("First", "FirstX")));
      select(editor, at, whole);
      expect(press(editor, key)).toBe(true);
      await vi.waitFor(() => expect(latest).not.toBe(file(body.replace("First", "FirstX"))));
      saved = latest;
    }
    await using stack = new AsyncDisposableStack();
    const { editor } = await mount(stack, file(body));
    // The typing and the key run in one task: the typing is still unwritten when the key comes.
    caretAfter(editor, "First");
    editor.view.dispatch(editor.state.tr.insertText("X"));
    select(editor, at, whole);
    expect(press(editor, key)).toBe(true);
    await vi.waitFor(() => expect(latest).toBe(saved));
  },
);

const prose = (body: string, preamble = "") =>
  `\\documentclass{article}\n${preamble}\\begin{document}\n${body}\n\\end{document}\n`;

it.each([
  ["a paragraph", "It is done."],
  ["a heading", "\\section{It is done}"],
  ["a list item", "\\begin{itemize}\n\\item It is done.\n\\end{itemize}"],
])("an apostrophe typed in %s is written as ' and shown as ’", async (_case, body) => {
  await using stack = new AsyncDisposableStack();
  const original = prose(body);
  const { editor } = await mount(stack, original);
  caretAfter(editor, "It is ");
  await userEvent.keyboard("don't ");
  const typed = original.replace("It is ", "It is don't ");
  await vi.waitFor(() => expect(latest).toBe(typed));
  expect(editor.state.doc.textContent).toContain("don’t");
  caretAfter(editor, "done");
  await userEvent.keyboard("!");
  await vi.waitFor(() => expect(latest).toBe(typed.replace("done", "done!")));
  // The same undo steps as any typing: the letter, then the word with its apostrophe.
  await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
  await vi.waitFor(() => expect(latest).toBe(typed));
  await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
  await vi.waitFor(() => expect(latest).toBe(original));
});

it("a fresh open of a written apostrophe shows it as ’", async () => {
  await using stack = new AsyncDisposableStack();
  const { editor } = await mount(stack, prose("It is don't done."));
  expect(editor.state.doc.textContent).toBe("It is don’t done.");
});

it("pasted and composed apostrophes in prose are written as '", async () => {
  await using stack = new AsyncDisposableStack();
  const original = prose("It is done.");
  const { editor } = await mount(stack, original);
  caretAfter(editor, "It is ");
  editor.view.pasteText("don't ");
  await vi.waitFor(() => expect(latest).toBe(original.replace("It is ", "It is don't ")));
  caretAfter(editor, "done");
  // The text a composition commits, as the editor reads it when the composition ends.
  editor.view.dispatch(editor.state.tr.insertText("'s").setMeta("composition", 7));
  await vi.waitFor(() => expect(latest).toBe(original.replace("It is done", "It is don't done's")));
  expect(editor.state.doc.textContent).toBe("It is don’t done’s.");
});

it("code keeps a straight quote, and an existing \\textquotesingle{} stays beside an edit", async () => {
  await using stack = new AsyncDisposableStack();
  const original = prose("Use \\texttt{ab} and x\\textquotesingle{}y done.");
  const { editor } = await mount(stack, original);
  caretAfter(editor, "a");
  await userEvent.keyboard("'");
  const coded = original.replace("\\texttt{ab}", "\\texttt{a\\textquotesingle{}b}");
  await vi.waitFor(() => expect(latest).toBe(coded));
  caretAfter(editor, "done");
  await userEvent.keyboard("!");
  await vi.waitFor(() => expect(latest).toBe(coded.replace("done", "done!")));
  expect(editor.state.doc.textContent).toBe("Use a'b and x'y done!.");
});

it("an apostrophe typed in a caption or the title is written as ' and shown as ’", async () => {
  await using stack = new AsyncDisposableStack();
  const original = prose(
    "\\maketitle\nBody.\n\n\\begin{figure}\n\\caption{A cat}\n\\end{figure}",
    "\\title{The cat}\n",
  );
  const { container } = await mount(stack, original);
  const caption = await vi.waitFor(() => {
    const found = container.querySelector<HTMLTextAreaElement>(
      "textarea[aria-label='Figure caption']",
    );
    expect(found).toBeTruthy();
    return found!;
  });
  caption.focus();
  caption.setSelectionRange(caption.value.length, caption.value.length);
  await userEvent.keyboard("'s");
  const captioned = original.replace("{A cat}", "{A cat's}");
  await vi.waitFor(() => expect(latest).toBe(captioned));
  expect(caption.value).toBe("A cat’s");
  const title = container.querySelector<HTMLTextAreaElement>(
    "textarea[aria-label='Document title']",
  )!;
  title.focus();
  title.setSelectionRange(title.value.length, title.value.length);
  await userEvent.keyboard("'s");
  await vi.waitFor(() => expect(latest).toBe(captioned.replace("{The cat}", "{The cat's}")));
  expect(title.value).toBe("The cat’s");
});

it.each([
  ["Cat'.", "Cat'{}'."],
  ["Cat'   sat.", "Cat'{}'   sat."],
  ["Cat' % hi\nsat.", "Cat'{}' % hi\nsat."],
])(
  "an apostrophe typed beside a written one keeps that byte and prints as an apostrophe (%j)",
  async (body, written) => {
    await using stack = new AsyncDisposableStack();
    const { editor } = await mount(stack, prose(body));
    caretAfter(editor, "Cat’");
    await userEvent.keyboard("'");
    await vi.waitFor(() => expect(latest).toBe(prose(written)));
    expect(editor.state.doc.textContent).toContain("Cat’’");
  },
);

it("an apostrophe typed into a new link's text, a link's text or a description label is prose", async () => {
  await using stack = new AsyncDisposableStack();
  const preamble = "\\usepackage{hyperref}\n";
  const original = prose(
    "Visit now and \\href{https://example.org}{Cat} too.\n\n\\begin{description}\n\\item[Dog] runs.\n\\end{description}",
    preamble,
  );
  const { editor, container } = await mount(stack, original);
  caretAfter(editor, "Visit ");
  await userEvent.keyboard("{ControlOrMeta>}k{/ControlOrMeta}");
  const destination = page.getByRole("textbox", { name: "Link destination" });
  await expect.element(destination).toBeVisible();
  await page.getByRole("textbox", { name: "Link text" }).click();
  await userEvent.keyboard("Bo's");
  await destination.fill("https://example.com");
  await userEvent.keyboard("{Enter}");
  const linked = original.replace("Visit ", "Visit \\href{https://example.com}{Bo's}");
  await vi.waitFor(() => expect(latest).toBe(linked));
  await vi.waitFor(() => expect(editor.view.dom.textContent).toContain("Bo’s"));
  const link = [...container.querySelectorAll<HTMLElement>(".ProseMirror *")].find(
    (element) => element.textContent === "Cat" && !element.children.length,
  )!;
  await userEvent.click(link);
  const field = await vi.waitFor(() => {
    const found = container.querySelector<HTMLTextAreaElement>("textarea[aria-label='Link text']");
    expect(found).toBeTruthy();
    return found!;
  });
  field.focus();
  field.setSelectionRange(3, 3);
  await userEvent.keyboard("'s");
  const relinked = linked.replace("{Cat}", "{Cat's}");
  await vi.waitFor(() => expect(latest).toBe(relinked));
  expect(field.value).toBe("Cat’s");
  const label = container.querySelector<HTMLInputElement>("[data-description-item-label]")!;
  label.focus();
  label.setSelectionRange(3, 3);
  await userEvent.keyboard("'s");
  await vi.waitFor(() => expect(latest).toBe(relinked.replace("\\item[Dog]", "\\item[Dog's]")));
  expect(label.value).toBe("Dog’s");
});
