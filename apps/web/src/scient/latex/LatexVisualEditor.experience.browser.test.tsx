import type { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

import { setLatexParagraphDirection } from "./latexParagraphDirection";
import { mountVisual, caretAfter, typeQuickly, article as doc } from "./latexVisualBrowser.testkit";
import "./scient-latex.css";

const mount = (source: string, width = 1200) =>
  mountVisual("browser-experience", source, { width });

const TABLE =
  "\\begin{table}\n\\caption{A table.}\n\\label{tab:one}\n\\begin{tabular}{ll}\na & b \\\\\n\\end{tabular}\n\\end{table}";

it.each([
  ["inside a word", "runs lo", ""],
  ["at a space", "runs long", ""],
  [
    "in Hebrew",
    "המאמר",
    "\\usepackage{polyglossia}\n\\setdefaultlanguage{hebrew}\n\\setotherlanguage{english}\n",
  ],
])("Backspace joins back what Enter split in a quote, %s", async (_case, before, preamble) => {
  const original = doc(
    preamble.includes("hebrew")
      ? "\\begin{quote}\nציטוט ארוך מתוך המאמר המקורי, שנמשך לאורך.\n\\end{quote}\n\nסוף."
      : "\\begin{quote}\nA quoted paragraph that runs long enough to wrap.\n\\end{quote}\n\nNext.",
    preamble,
  );
  await using visual = await mount(original);
  const { editor } = visual;
  caretAfter(editor, before);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(visual.source).not.toBe(original));
  expect(editor.state.doc.firstChild!.childCount).toBe(2);
  await userEvent.keyboard("{Backspace}");
  await vi.waitFor(() => expect(visual.source).toBe(original));
  expect(editor.state.doc.firstChild!.type.name).toBe("blockquote");
  expect(editor.state.doc.firstChild!.childCount).toBe(1);
});

it("Escape in the search field forgets the search and returns to the text", async () => {
  await using visual = await mount(doc("A cohort of words.\n\nAnother cohort."));
  const { editor } = visual;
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
  await vi.waitFor(() => expect(visual.source).toContain("x"));
});

it.each([
  ["Backspace", String.raw`\mystery{*}`],
  ["Delete", String.raw`\mystery{*}`],
  ["Backspace", String.raw`\verb|sample| \mystery{*}`],
  ["Delete", String.raw`\verb|sample| \mystery{*}`],
])("%s removes an ordinary source box containing %s", async (key, raw) => {
  const original = doc(`\\section{Boxes}\nBefore the box.\n\n${raw}\n\nAfter the box.`);
  await using visual = await mount(original);
  const { editor } = visual;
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
  expect(visual.source).toBe(original);
  await userEvent.keyboard(`{${key}}`);
  await vi.waitFor(() => expect(visual.source).toBe(original.replace(raw, "")));
  expect(editor.state.doc.textContent).not.toContain("mystery");
  editor.commands.undo();
  await vi.waitFor(() => expect(visual.source).toBe(original));
});

it("protects a saved verbatim block from deletion and opens its exact location in Source", async () => {
  const saved = String.raw`\begin{SaveVerbatim}{sample}
\begin{itemize}
\end{SaveVerbatim}`;
  const original = doc(`Before.\n\n${saved}\n\nAfter.`, "\\usepackage{fancyvrb}\n");
  const onOpenSourceAt = vi.fn();
  await using visual = await mountVisual("browser-experience", original, { onOpenSourceAt });
  const { editor } = visual;
  caretAfter(editor, "Before.");
  await userEvent.keyboard("{ArrowDown}");
  expect(editor.state.selection).toBeInstanceOf(NodeSelection);
  expect(editor.state.selection).toMatchObject({
    node: {
      type: { name: "latexRawBlock" },
      attrs: { raw: saved },
    },
  });
  for (const key of ["{Backspace}", "{Delete}"]) {
    await userEvent.keyboard(key);
    expect(editor.state.selection).toBeInstanceOf(NodeSelection);
    expect(visual.source).toBe(original);
  }
  expect(visual.container.textContent).toContain("This edit is unavailable in Visual");
  await page.getByRole("button", { name: "Select this LaTeX block" }).click();
  await page.getByRole("button", { name: "View LaTeX", exact: true }).click();
  const field = page.getByRole("textbox", { name: "Selection LaTeX" });
  await expect.element(field).toHaveValue(saved);
  await expect.element(field).toHaveAttribute("readonly");
  await page
    .getByRole("dialog", { name: "View LaTeX" })
    .getByRole("button", { name: "Open Source", exact: true })
    .click();
  expect(onOpenSourceAt).toHaveBeenCalledWith(original.indexOf(saved));
  expect(visual.source).toBe(original);
});

it.each([
  ["Backspace", "table", TABLE],
  ["Delete", "table", TABLE],
  ["Backspace", "display equation", "\\[\nF = m a\n\\]"],
  ["Delete", "verbatim block", "\\begin{verbatim}\nraw text\n\\end{verbatim}"],
])("%s beside a %s selects it, and only a second press removes it", async (key, _kind, block) => {
  const original = doc(`Before.\n\n${block}\n\nAfter.`);
  await using visual = await mount(original);
  const { editor } = visual;
  if (key === "Delete") caretAfter(editor, "Before.");
  else {
    caretAfter(editor, "After.");
    editor.commands.setTextSelection(editor.state.selection.$from.start());
  }
  const { doc: shown } = editor.state;
  await userEvent.keyboard(`{${key}}`);
  // A held key never deletes what it selected.
  editor.view.dom.dispatchEvent(
    new KeyboardEvent("keydown", { key, repeat: true, bubbles: true, cancelable: true }),
  );
  expect(editor.state.doc.eq(shown)).toBe(true);
  expect(editor.state.selection).toMatchObject({ from: shown.firstChild!.nodeSize });
  expect(editor.state.selection).toBeInstanceOf(NodeSelection);
  await userEvent.keyboard(`{${key}}`);
  await vi.waitFor(() => expect(visual.source).not.toContain(block));
  expect(visual.source).toContain("Before.");
  expect(visual.source).toContain("After.");
  editor.commands.undo();
  await vi.waitFor(() => expect(visual.source).toBe(original));
});

it("a click in a paragraph after selecting table cells puts the caret there", async () => {
  const original = doc(`Before.\n\n${TABLE}\n\nAfter.`);
  await using visual = await mountVisual("browser-experience", original, { hosted: true });
  const { editor, container } = visual;
  const cell = (at: string) => container.querySelector(`[data-table-cell="${at}"]`)!;
  caretAfter(editor, "Before.");
  await userEvent.dragAndDrop(cell("0-0"), cell("0-1"));
  expect(container.querySelector('[data-table-selection="cells"]')).not.toBeNull();
  await userEvent.click(page.getByText("After.", { exact: true }));
  await vi.waitFor(() => expect(editor.state.selection.$from.parent.textContent).toBe("After."));
  await userEvent.keyboard("{End}x");
  await vi.waitFor(() => expect(visual.source).toBe(original.replace("After.", "After.x")));
  // In a narrow panel the footer keeps the label field readable: the position gives way.
  await userEvent.click(cell("0-0"));
  const footer = page.getByRole("contentinfo", { name: "Document status" });
  const label = footer.getByRole("textbox", { name: /reference label/iu });
  await expect.element(label).toHaveValue("tab:one");
  for (const width of [540, 480]) {
    container.style.width = `${width}px`;
    const place = footer.getByText("Table · row 1, column 1").element();
    await vi.waitFor(() => expect(footer.element().clientWidth).toBeLessThanOrEqual(width));
    expect(label.element().getBoundingClientRect().right).toBeLessThanOrEqual(
      place.getBoundingClientRect().left,
    );
    expect(label.element().getBoundingClientRect().right).toBeLessThanOrEqual(
      footer.element().getBoundingClientRect().right,
    );
  }
});

it("Escape cancels an open source box's draft from its field or from the text", async () => {
  const original = doc("Before the box.\n\n\\mystery{*}\n\nAfter the box.");
  await using visual = await mount(original);
  const { editor } = visual;
  const openPanel = async () => {
    await page.getByRole("button", { name: "Select this LaTeX block" }).click();
    await page.getByRole("button", { name: "Edit LaTeX", exact: true }).click();
  };
  const field = page.getByRole("textbox", { name: "Selection LaTeX" });
  for (const from of ["field", "text"]) {
    await openPanel();
    await expect.element(field).toHaveFocus();
    await userEvent.keyboard("qzp");
    await expect.element(field).toHaveValue("qzp\\mystery{*}");
    if (from === "text") caretAfter(editor, "After the box.");
    await userEvent.keyboard("{Escape}");
    await expect.element(field).not.toBeInTheDocument();
    expect(visual.source, from).toBe(original);
  }
  await openPanel();
  await expect.element(field).toHaveValue("\\mystery{*}");
});

it("copies a selected source box with its source as the HTML part's text too", async () => {
  await using visual = await mount(doc("Before.\n\n\\mystery{*} % all\n\nAfter."));
  const { editor } = visual;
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

it.each([1200, 700.5, 540, 300])(
  "Fit width opens with body text of at least 12 px in a %i px panel, the page no wider than it",
  async (width) => {
    const words = "Words that wrap across the line of a narrow page. ".repeat(12);
    await using visual = await mount(doc(`${words}\n\n${words}`), width);
    const { editor, container } = visual;
    const scroll = container.querySelector<HTMLElement>(".scient-latex-visual-scroll")!;
    const paper = container.querySelector<HTMLElement>(".scient-latex-visual-paper")!;
    const paragraph = editor.view.dom.querySelector("p")!;
    await vi.waitFor(() => {
      const scale = paper.getBoundingClientRect().width / paper.offsetWidth;
      expect(
        Number.parseFloat(getComputedStyle(paragraph).fontSize) * scale,
      ).toBeGreaterThanOrEqual(11.99);
      expect(paper.getBoundingClientRect().left - scroll.getBoundingClientRect().left).toBeCloseTo(
        8,
        0,
      );
      expect(paper.getBoundingClientRect().width).toBeCloseTo(scroll.clientWidth, 0);
      expect(scroll.scrollWidth).toBe(scroll.clientWidth);
      expect(
        scroll.querySelector(".scient-latex-page-zoom-frame")!.getBoundingClientRect().width,
      ).toBeLessThanOrEqual(scroll.getBoundingClientRect().width - 16);
      expect(paragraph.getBoundingClientRect().right).toBeLessThanOrEqual(
        paper.getBoundingClientRect().right,
      );
    });
    // The page must fill the resized paper even before pagination replaces the old sheets.
    const sheet = await vi.waitFor(() => {
      const page = paper.querySelector<HTMLElement>(".scient-latex-page-sheet");
      expect(page).toBeTruthy();
      return page!;
    });
    expect(getComputedStyle(sheet).borderLeftWidth).toBe("0px");
    paper.style.width = "75%";
    expect(sheet.getBoundingClientRect().width).toBeCloseTo(paper.getBoundingClientRect().width);
    // The text reflows inside the page; nothing was written.
    expect(visual.source).toBe(doc(`${words}\n\n${words}`));
  },
);

it.each([520, 1200])(
  "Fit width keeps 12 px portrait text in a %i px panel beside a landscape page, which fits too",
  async (width) => {
    const words = "Words that wrap across the line of a narrow page. ".repeat(6);
    const source = doc(
      `${words}\n\n\\begin{landscape}\nWide page.\n\\end{landscape}`,
      "\\usepackage{pdflscape}\n",
    );
    await using visual = await mount(source, width);
    const { editor, container } = visual;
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
    // Cross the rotation threshold without giving pagination a frame to catch up.
    const sheet = await vi.waitFor(() => {
      const page = paper.querySelector<HTMLElement>('[data-orientation="portrait"]');
      expect(page).toBeTruthy();
      return page!;
    });
    paper.style.setProperty("--scient-latex-paper-width", "600px");
    paper.style.width = "800px";
    const box = paper.getBoundingClientRect();
    expect((sheet.getBoundingClientRect().left - box.left) / box.width).toBeCloseTo(0.125);
    expect(sheet.getBoundingClientRect().width / box.width).toBeCloseTo(0.75);
    expect(wide!.textContent).toBe("Wide page.");
    expect(visual.source).toBe(source);
  },
);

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
    await using visual = await mount(doc(nestedLists, preamble));
    const { container } = visual;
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

// Which body settings reach a list is latexListLabels.test.ts's table; this proves the editor
// reads the body and orders its lists against it.
it("a plain setting in the body before the list reaches its drawn label", async () => {
  const list = "\\begin{enumerate}\n\\item One\n\\end{enumerate}";
  await using visual = await mount(
    doc(`\\setlist[enumerate,1]{label=(\\alph*)}\n${list}`, "\\usepackage{enumitem}\n"),
  );
  const { container } = visual;
  await vi.waitFor(() =>
    expect(markers(container)).toEqual([
      expect.stringContaining('counter(list-item, lower-alpha) ") "'),
    ]),
  );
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
    await using visual = await mount(
      doc(`\\begin{description}\n\\item[${term}] ${body}\n\\end{description}`, preamble),
    );
    const { container } = visual;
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
  const source = doc(
    "נבדקו משתתפים בגילאים 18--65 ומקדם 0.35--0.49 בסך הכול.",
    "\\usepackage{polyglossia}\n\\setdefaultlanguage{hebrew}\n\\setotherlanguage{english}\n",
  );
  await using visual = await mount(source);
  const { editor } = visual;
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
  expect(visual.source).toBe(source);
});

it.each([
  ["itemize", "", ""],
  ["enumerate", "", "\n\n\\begin{itemize}\n\\item Next\n\\end{itemize}"],
  ["itemize", "\\maketitle\n\n", "\n\nLater."],
  ["enumerate", "\\maketitle\n\n", ""],
])(
  "Enter on an empty last %s item leaves the list, as in Markdown (%j before, %j after)",
  async (kind, top, after) => {
    const list = `\\begin{${kind}}\n\\item One\n\\item Two\n\\end{${kind}}`;
    const preamble = top ? "\\title{Stress}\n\\author{Ada}\n" : "";
    const original = doc(`${top}Before.\n\n${list}${after}`, preamble);
    await using visual = await mount(original);
    const { editor } = visual;
    caretAfter(editor, "Two");
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard("{Enter}");
    expect(editor.state.selection.$from.parent.type.name).toBe("paragraph");
    expect(editor.state.selection.$from.depth).toBe(1);
    await userEvent.keyboard("After list.");
    await vi.waitFor(() =>
      expect(visual.source).toBe(doc(`${top}Before.\n\n${list}\n\nAfter list.${after}`, preamble)),
    );
  },
);

it.each([
  ["\\usepackage{url}\n", "", "\\url{https://example.org/a_b}"],
  ["\\usepackage{hyperref}\n", "", "\\url{https://example.org/a_b}"],
  ["\\usepackage{hyperref}\n", "the site", "\\href{https://example.org/a_b}{the site}"],
])("a link with %j and text %j is written as %s", async (preamble, text, written) => {
  const original = doc("Visit now.", preamble);
  await using visual = await mount(original);
  const { editor } = visual;
  caretAfter(editor, "Visit ");
  await userEvent.keyboard("{ControlOrMeta>}k{/ControlOrMeta}");
  const destination = page.getByRole("textbox", { name: "Link destination" });
  await expect.element(destination).toBeVisible();
  if (text) await page.getByRole("textbox", { name: "Link text" }).fill(text);
  await destination.fill("https://example.org/a_b");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(visual.source).toBe(doc(`Visit ${written}now.`, preamble)));
});

it.each([
  ["", "\\usepackage{hyperref}\n", true],
  [
    "",
    "\\usepackage{polyglossia}\n\\setdefaultlanguage{english}\n\\setotherlanguage{hebrew}\n",
    true,
  ],
  ["% !TEX program = pdflatex\n", "", false],
])(
  "Right to left on a paragraph adds only the setup it lacks, undone in one step (%j, %j)",
  async (engine, preamble, allowed) => {
    const original = engine + doc("Text here.\n\nNeighbour.", preamble);
    await using visual = await mount(original);
    const { editor } = visual;
    caretAfter(editor, "Text");
    const setup = visual.source.slice(0, visual.source.indexOf("\\begin{document}"));
    setLatexParagraphDirection(
      editor.state,
      (tr) => editor.view.dispatch(tr),
      "rtl",
      visual.source,
      setup,
    );
    if (!allowed) {
      // Visual never rewrites a declared engine; pdfLaTeX cannot set bidi.
      expect(visual.source).toBe(original);
      return;
    }
    await vi.waitFor(() => expect(visual.source).toContain("\\begin{RTL}\nText here.\n\\end{RTL}"));
    const added = visual.source.slice(0, visual.source.indexOf("\\begin{document}"));
    expect(added.match(/% !TEX program/gu)?.length ?? 0).toBe(
      engine || !preamble.includes("polyglossia") ? 1 : 0,
    );
    if (engine) expect(added.startsWith(engine)).toBe(true);
    expect(added.includes("\\usepackage{bidi}")).toBe(!preamble.includes("polyglossia"));
    editor.view.focus();
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    await vi.waitFor(() => expect(visual.source).toBe(original));
  },
);

const twoItems = "\\item First\n\\item Second\n";
const inArticle = (preamble: string) => (body: string) => doc(body, preamble);
// Each list kind once, typed first or not, at the start of the body (where the list and its
// lifted paragraph share id 0) and after a paragraph. The Beamer overlay lift after typing is
// the one Linux dropped (e895a682e81).
const liftCases: readonly (readonly [string, boolean, (body: string) => string, string, string])[] =
  [
    ["a plain list", true, inArticle(""), "\\begin{enumerate}\n", ""],
    [
      "a template-label list after a paragraph",
      false,
      inArticle("\\usepackage{enumerate}\n"),
      "Intro.\n\n\\begin{enumerate}[(a)]\n",
      "\n\nAfter.",
    ],
    [
      "a Beamer overlay list",
      true,
      (body) => `\\documentclass{beamer}\n\\begin{document}\n${body}\n\\end{document}\n`,
      "\\begin{frame}\n\\begin{enumerate}[<+->]\n",
      "\n\\end{frame}",
    ],
  ];
it.each(liftCases)(
  "Backspace at the start of an item lifts it out of %s (typed first: %s)",
  async (_case, typed, file, open, after) => {
    // The lifted paragraph and the list both have id 0: neither is bound to the other.
    const original = file(`${open}${twoItems}\\end{enumerate}${after}`);
    await using visual = await mount(original);
    const { editor } = visual;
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
    await vi.waitFor(() => expect(visual.source).toBe(lifted));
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
      await using visual = await mount(file(body.replace("First", "FirstX")));
      const { editor } = visual;
      select(editor, at, whole);
      expect(press(editor, key)).toBe(true);
      await vi.waitFor(() => expect(visual.source).not.toBe(file(body.replace("First", "FirstX"))));
      saved = visual.source;
    }
    await using visual = await mount(file(body));
    const { editor } = visual;
    // The typing and the key run in one task: the typing is still unwritten when the key comes.
    caretAfter(editor, "First");
    editor.view.dispatch(editor.state.tr.insertText("X"));
    select(editor, at, whole);
    expect(press(editor, key)).toBe(true);
    await vi.waitFor(() => expect(visual.source).toBe(saved));
  },
);

it.each([
  ["a paragraph", "It is done."],
  ["a heading", "\\section{It is done}"],
  ["a list item", "\\begin{itemize}\n\\item It is done.\n\\end{itemize}"],
])("an apostrophe typed in %s is written as ' and shown as ’", async (_case, body) => {
  const original = doc(body);
  await using visual = await mount(original);
  const { editor } = visual;
  caretAfter(editor, "It is ");
  // At any runner speed the word is one Undo step, as for a quick typist.
  await typeQuickly("don't ");
  const typed = original.replace("It is ", "It is don't ");
  await vi.waitFor(() => expect(visual.source).toBe(typed));
  expect(editor.state.doc.textContent).toContain("don’t");
  caretAfter(editor, "done");
  await userEvent.keyboard("!");
  await vi.waitFor(() => expect(visual.source).toBe(typed.replace("done", "done!")));
  // The same undo steps as any typing: the letter, then the word with its apostrophe.
  await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
  await vi.waitFor(() => expect(visual.source).toBe(typed));
  await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
  await vi.waitFor(() => expect(visual.source).toBe(original));
});

it("a fresh open of a written apostrophe shows it as ’", async () => {
  await using visual = await mount(doc("It is don't done."));
  const { editor } = visual;
  expect(editor.state.doc.textContent).toBe("It is don’t done.");
});

it("pasted and composed apostrophes in prose are written as '", async () => {
  const original = doc("It is done.");
  await using visual = await mount(original);
  const { editor } = visual;
  caretAfter(editor, "It is ");
  editor.view.pasteText("don't ");
  await vi.waitFor(() => expect(visual.source).toBe(original.replace("It is ", "It is don't ")));
  caretAfter(editor, "done");
  // The text a composition commits, as the editor reads it when the composition ends.
  editor.view.dispatch(editor.state.tr.insertText("'s").setMeta("composition", 7));
  await vi.waitFor(() =>
    expect(visual.source).toBe(original.replace("It is done", "It is don't done's")),
  );
  expect(editor.state.doc.textContent).toBe("It is don’t done’s.");
});

it("code keeps a straight quote, and an existing \\textquotesingle{} stays beside an edit", async () => {
  const original = doc("Use \\texttt{ab} and x\\textquotesingle{}y done.");
  await using visual = await mount(original);
  const { editor } = visual;
  caretAfter(editor, "a");
  await userEvent.keyboard("'");
  const coded = original.replace("\\texttt{ab}", "\\texttt{a\\textquotesingle{}b}");
  await vi.waitFor(() => expect(visual.source).toBe(coded));
  caretAfter(editor, "done");
  await userEvent.keyboard("!");
  await vi.waitFor(() => expect(visual.source).toBe(coded.replace("done", "done!")));
  expect(editor.state.doc.textContent).toBe("Use a'b and x'y done!.");
});

it("an apostrophe typed in a caption or the title is written as ' and shown as ’", async () => {
  const original = doc(
    "\\maketitle\nBody.\n\n\\begin{figure}\n\\caption{A cat}\n\\end{figure}",
    "\\title{The cat}\n",
  );
  await using visual = await mount(original);
  const { container } = visual;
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
  await vi.waitFor(() => expect(visual.source).toBe(captioned));
  expect(caption.value).toBe("A cat’s");
  const title = container.querySelector<HTMLTextAreaElement>(
    "textarea[aria-label='Document title']",
  )!;
  title.focus();
  title.setSelectionRange(title.value.length, title.value.length);
  await userEvent.keyboard("'s");
  await vi.waitFor(() => expect(visual.source).toBe(captioned.replace("{The cat}", "{The cat's}")));
  expect(title.value).toBe("The cat’s");
});

// The bytes after the written one (spaces, a comment) are latexApostropheText.test.ts's table.
it("an apostrophe typed beside a written one keeps that byte and prints as an apostrophe", async () => {
  await using visual = await mount(doc("Cat'."));
  const { editor } = visual;
  caretAfter(editor, "Cat’");
  await userEvent.keyboard("'");
  await vi.waitFor(() => expect(visual.source).toBe(doc("Cat'{}'.")));
  expect(editor.state.doc.textContent).toContain("Cat’’");
});

it("an apostrophe typed into a new link's text, a link's text or a description label is prose", async () => {
  const preamble = "\\usepackage{hyperref}\n";
  const original = doc(
    "Visit now and \\href{https://example.org}{Cat} too.\n\n\\begin{description}\n\\item[Dog] runs.\n\\end{description}",
    preamble,
  );
  await using visual = await mount(original);
  const { editor, container } = visual;
  caretAfter(editor, "Visit ");
  await userEvent.keyboard("{ControlOrMeta>}k{/ControlOrMeta}");
  const destination = page.getByRole("textbox", { name: "Link destination" });
  await expect.element(destination).toBeVisible();
  await page.getByRole("textbox", { name: "Link text" }).click();
  await userEvent.keyboard("Bo's");
  await destination.fill("https://example.com");
  await userEvent.keyboard("{Enter}");
  const linked = original.replace("Visit ", "Visit \\href{https://example.com}{Bo's}");
  await vi.waitFor(() => expect(visual.source).toBe(linked));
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
  await vi.waitFor(() => expect(visual.source).toBe(relinked));
  expect(field.value).toBe("Cat’s");
  const label = container.querySelector<HTMLInputElement>("[data-description-item-label]")!;
  label.focus();
  label.setSelectionRange(3, 3);
  await userEvent.keyboard("'s");
  await vi.waitFor(() =>
    expect(visual.source).toBe(relinked.replace("\\item[Dog]", "\\item[Dog's]")),
  );
  expect(label.value).toBe("Dog’s");
});
