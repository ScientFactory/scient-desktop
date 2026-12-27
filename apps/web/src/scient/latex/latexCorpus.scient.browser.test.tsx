import "../../index.css";
import "./scient-latex.css";
import { useState } from "react";
import type { Editor } from "@tiptap/core";
import { expect, it } from "vite-plus/test";
import { cdp, page, userEvent } from "vitest/browser";

import { act, render } from "../../../test/render";
import { LatexVisualEditor } from "./LatexVisualEditor";
import { insertLatexBlock } from "./latexInsertion";
import { pagedLayoutSettled } from "./latexPagedGeometry";
import { projectLatexVisualDocument } from "./latexVisualDocument";
import {
  readMountedLatexVisualTestEditor,
  stubLatexReadingFonts,
  useLatexVisualTestOwner,
} from "./latexVisualTestOwner";
import { clearVisualDraft } from "./visualDrafts";
import { position } from "./latexVisualBrowser.testkit";
import { batch, click, drag, press, typing } from "./latexCdpInput.testkit";
import { clearTypingDraft } from "./visualTyping";

const KEY = "corpus-preview";
const SOURCE =
  "\\documentclass{article}\n\\usepackage{tikz}\n\\definecolor{ink}{HTML}{18405A}\n\\newcommand{\\station}[1]{\\textsf{\\textcolor{ink}{#1}}}\n\\newcommand{\\mesh}[1]{\\begin{tikzpicture}\\draw #1;\\end{tikzpicture}}\n\\newtheorem{conjecture}{Conjecture}\n\\begin{document}\nVisit \\station{B}.\n\n\\begin{conjecture}[A~\\cite{Key}]\nBefore.\n\\end{conjecture}\n\n\\[\\mesh{(1,1)}\\]\n\\end{document}";
/** Places the caret after `anchor` in the document's text and types `keys`. */
async function typeAfter(editor: Editor, anchor: string, keys: string) {
  let caret = -1;
  editor.state.doc.descendants((node, position) => {
    if (caret < 0 && node.isText && node.text!.includes(anchor))
      caret = position + node.text!.indexOf(anchor) + anchor.length;
    return caret < 0;
  });
  expect(caret).toBeGreaterThan(0);
  await act(() => {
    editor.commands.setTextSelection(caret);
    editor.view.focus();
  });
  await userEvent.keyboard(keys);
}

async function withDocument(
  source: string,
  run: (editor: Editor, container: HTMLElement, read: () => string) => Promise<void>,
) {
  using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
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
  await using screen = await render(<Harness />, { container, router: false });
  using _drafts = {
    [Symbol.dispose]: () => {
      clearVisualDraft(KEY);
      clearTypingDraft(KEY);
    },
  };
  let editor: Editor | null = null;
  await expect
    .poll(() => (editor = readMountedLatexVisualTestEditor(screen.container)))
    .not.toBeNull();

  await run(editor!, container, () => shown.source);
}

const patternDefinition = String.raw`\newcommand{\pattern}[4]{% mesh pattern
  \raisebox{0.6ex}{
    \begin{tikzpicture}[scale=0.35, baseline=(current bounding box.center), #1]
      \foreach \x/\y in {#4} \fill[gray!50] (\x,\y) rectangle +(1,1);
      \draw (0.01,0.01) grid (#2+0.99,#2+0.99);
      \foreach \x/\y in {#3} \filldraw (\x,\y) circle (6pt);
    \end{tikzpicture}}
}`;

it("preserves grid table rows and opens the exact float, including its caption and label", async () => {
  const grid = "\\pattern{scale=0.6}{1}{1/1}{0/1}";
  const table = [
    "\\begin{table}[ht]",
    "{\\renewcommand{\\arraystretch}{1.5}",
    "\\begin{center}\\begin{tabular}{|c c|}",
    "\\hline \\footnotesize{Nr.} & \\footnotesize{Patterns} \\\\",
    "\\cline {1-2} \\footnotesize{A1} & \\multicolumn{1}{c|}{$" + grid + grid + "$} \\\\[5pt]",
    "\\hline\\end{tabular}\\end{center}}",
    "\\caption{Pattern pairs}\\label{tbl:test}\\end{table}",
  ].join("\n");
  const source = [
    "\\documentclass{article}",
    "\\usepackage{tikz}",
    patternDefinition,
    "\\begin{document}",
    table,
    "\\end{document}",
  ].join("\n");
  await withDocument(source, async (_editor, container, read) => {
    const preview = container.querySelector<HTMLElement>("[data-grid-table]")!;
    expect(preview?.querySelectorAll('[role="row"]').length).toBe(2);
    expect(preview.querySelectorAll("svg").length).toBe(2);
    expect(preview.textContent).toContain("Pattern pairs");
    expect(preview.isContentEditable).toBe(false);
    const directory = import.meta.env.VITE_SCIENT_LATEX_GRID_SCREENSHOTS;
    if (directory) await page.screenshot({ path: `${directory}/table-light.png` });
    await userEvent.click(preview.querySelector("svg")!);
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(
        () => document.querySelector<HTMLTextAreaElement>(".scient-local-panel textarea")?.value,
      )
      .toBe(table);
    await userEvent.keyboard("{Escape}");
    expect(read()).toBe(source);
  });
});

it("keeps code examples protected and whole, and opens the entire unmodified environment", async () => {
  const lines = "  [Top [Left] [Right]]\n".repeat(90).trimEnd();
  const code = `\\begin{forestexample}\n${lines}\n\\end{forestexample}`;
  const unknown = `\\mystery{${"Very long content ".repeat(300)}}`;
  const source = SOURCE.replace("\\[\\mesh{(1,1)}\\]", `${code}\n\n${unknown}\n\nAfter.`);
  await withDocument(source, async (editor, container, read) => {
    const pre = container.querySelector<HTMLElement>('[data-reading-layout="code"] pre')!;
    expect(pre?.textContent).toBe(lines);
    // Nothing scrolls inside a block, even one taller than a page: the pages go on below it.
    await expect
      .poll(() => {
        const sheets = container.querySelectorAll(".scient-latex-page-sheet");
        const after = editor.view.dom.lastElementChild!.getBoundingClientRect();
        return (
          sheets.length > 2 &&
          sheets[sheets.length - 1]!.getBoundingClientRect().bottom >= after.bottom &&
          after.top >=
            editor.view.dom
              .querySelector('[data-reading-layout="literal"]')!
              .getBoundingClientRect().bottom
        );
      })
      .toBe(true);
    for (const box of container.querySelectorAll(".scient-latex-visual-raw pre"))
      expect(box.scrollHeight).toBe(box.clientHeight);
    expect(pre.isContentEditable).toBe(false);
    await userEvent.click(pre);
    expect(container.querySelector(".scient-local-panel")).toBeNull();
    await userEvent.click(container.querySelector<HTMLButtonElement>(".scient-local-action")!);
    await expect
      .poll(
        () => container.querySelector<HTMLTextAreaElement>(".scient-local-panel textarea")?.value,
      )
      .toBe(code);
    await userEvent.keyboard("{Escape}");
    await typeAfter(editor, "Before", "K");
    await expect.poll(read).toBe(source.replace("Before.", "BeforeK."));
  });
});

it("keeps the consumed separator when immediately joining a split word boundary", async () => {
  const source = "\\documentclass{article}\n\\begin{document}\nAlpha Beta.\n\\end{document}";
  await withDocument(source, async (editor, _container, read) => {
    await typeAfter(editor, "Alpha", "{Enter}");
    await expect.poll(read).toContain("Alpha\n\nBeta.");
    await userEvent.keyboard("{Backspace}");
    await expect.poll(read).toBe(source);
    expect(editor.state.doc.textContent).toContain("Alpha Beta.");
  });
});

it.each([
  // Independent presses keep clickCount 1, like returning from the workspace.
  [
    "three independent clicks",
    "A piecewise example.",
    5,
    [1, 1, 1],
    "x",
    "A piexcewise example.",
    7,
  ],
  ["a double click", "Change a word in it.", 11, [1, 2], "term", "Change a term in it.", 14],
] as const)(
  "types where %s left the selection",
  async (_name, text, at, counts, keys, next, end) => {
    const source = `\\documentclass{article}\n\\begin{document}\n${text}\n\\end{document}`;
    await withDocument(source, async (editor, container, read) => {
      container.querySelector<HTMLElement>(".tiptap p")!.scrollIntoView({ block: "center" });
      const caret = editor.view.coordsAtPos(at + 1);
      const pressAt = click(caret.left + 1, (caret.top + caret.bottom) / 2);
      await batch([
        ...counts.flatMap((clickCount) =>
          pressAt.map((input) =>
            input.method === "Input.dispatchMouseEvent"
              ? { ...input, event: { ...input.event, clickCount } }
              : input,
          ),
        ),
        ...typing(keys),
      ]);
      await expect.poll(read).toBe(source.replace(text, next));
      expect(editor.state.selection.from).toBe(end);
      expect(editor.state.selection.empty).toBe(true);
    });
  },
);

it("keeps what a repeated click selected, and drags by words across a formula", async () => {
  const source =
    "\\documentclass{article}\n\\begin{document}\nChange a term in this $x+1$ whole paragraph.\n\\end{document}";
  await withDocument(source, async (editor, container) => {
    container.querySelector<HTMLElement>(".tiptap p")!.scrollIntoView({ block: "center" });
    const selected = () => {
      const { from, to } = editor.state.selection;
      return editor.state.doc.textBetween(from, to, "", "|");
    };
    const over = (text: string) => {
      const { left, top, bottom } = editor.view.coordsAtPos(position(editor, text) - 1);
      return [left, (top + bottom) / 2] as const;
    };
    // Each repeated press keeps its selection at the release, also over one already there.
    const [x, y] = over("term");
    await batch([
      ...click(...over("whole")),
      ...[1, 2, 3, 1, 2, 3].flatMap((count) => click(x, y, count)),
    ]);
    expect(document.getSelection()!.isCollapsed).toBe(false);
    await expect.poll(selected).toBe("Change a term in this | whole paragraph.");
    // A drag from the second press takes whole words, over a formula too.
    const formula = container.querySelector(".node-latexInlineMath")!.getBoundingClientRect();
    const inFormula = [formula.x + formula.width / 2, y] as const;
    await batch([
      ...click(x, y),
      ...drag([[x, y], over("this"), inFormula, over("whole"), over("paragraph")], 2),
    ]);
    await expect.poll(selected).toBe("term in this | whole paragraph");
  });
});

it("inserts an equation and a captioned figure, references it, and undoes only a cell change", async () => {
  const preamble = "\\documentclass{article}\n\\usepackage{graphicx}\n\\begin{document}\n";
  const table = "\\begin{tabular}{ll}\nOne & Two\\\\\n\\end{tabular}";
  const initial = preamble + "Start.\n\nSee Figure.\n\n" + table + "\n\\end{document}";
  const equation = "\\[x=2\\]";
  const figure =
    "\\begin{figure}\\includegraphics[width=0.2\\linewidth]{sample-edited.pdf}\\caption{Sample page}\\label{fig:page}\\end{figure}";
  let saved = "";
  await withDocument(initial, async (editor, container, read) => {
    await act(() => {
      editor.commands.setTextSelection(7);
      const objects = projectLatexVisualDocument(
        preamble + equation + "\n\n" + figure + "\n\\end{document}",
      ).content.content!;
      expect(objects.map((obj) => obj.type)).toEqual(["latexDisplayMath", "latexRichPreview"]);
      expect(insertLatexBlock(editor, objects)).toBe(true);
    });
    await expect.poll(read).toContain("sample-edited.pdf");
    await act(() => {
      editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === "See Figure.")
          editor
            .chain()
            .setTextSelection(pos + 10)
            .insertContent([
              { type: "text", text: " " },
              {
                type: "latexInlineCommand",
                attrs: { name: "ref", argument: "fig:page", raw: "\\ref{fig:page}" },
              },
            ])
            .run();
      });
    });
    await expect.poll(read).toContain("See Figure \\ref{fig:page}.");
    const before = read();
    expect(before).toContain("x=2");
    expect(before).toContain("\\caption{Sample page}\\label{fig:page}");
    const cell = container.querySelector<HTMLElement>("[data-table-cell]")!;
    cell.focus();
    await userEvent.keyboard("{End}Z");
    saved = before.replace("One &", "OneZ &");
    await expect.poll(read).toBe(saved);
    expect(saved).toBe(
      initial
        .replace("Start.", "Start.\n\n\\[\nx=2\n\\]\n\n" + figure)
        .replace("See Figure.", "See Figure \\ref{fig:page}.")
        .replace("One &", "OneZ &"),
    );
    await userEvent.keyboard("{Control>}z{/Control}");
    await expect.poll(read).toBe(before);
    await userEvent.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
    await expect.poll(read).toBe(saved);
  });
  await withDocument(saved, async (_editor, container, read) => {
    await expect.poll(() => container.querySelector("[data-table-cell]")?.textContent).toBe("OneZ");
    expect(container.querySelector("figcaption")?.textContent).toContain("Sample page");
    expect(read()).toBe(saved);
  });
});

it("exits display math onto a table without adding a phantom undo step", async () => {
  const source =
    "\\documentclass{article}\n\\begin{document}\nIntro.\n\\[2\\]\n\\begin{tabular}{ll}\nA & B\\\\\n\\end{tabular}\n\\end{document}";
  await withDocument(source, async (editor, container, read) => {
    let pos = -1;
    editor.state.doc.forEach((node, offset) => {
      if (node.type.name === "latexDisplayMath") pos = offset;
    });
    expect(pos).toBeGreaterThan(0);
    editor.commands.setNodeSelection(pos);
    editor.view.focus();
    await expect.poll(() => container.querySelector("math-field"), { timeout: 10000 }).toBeTruthy();
    const field = container.querySelector<HTMLElement>("math-field")!;
    field.focus();
    await userEvent.keyboard("{End}7");
    await expect.poll(read).toContain("\\[27\\]");
    await userEvent.keyboard("{Escape}");
    await expect
      .poll(() => editor.state.selection.$from.nodeAfter?.type.name)
      .toBe("latexRichPreview");
    await userEvent.keyboard("{Control>}z{/Control}");
    await expect.poll(read).toBe(source);
  });
});

it("keeps Ctrl+End and the immediate next key in a table cell", async () => {
  await page.viewport(1100, 860);
  const source =
    "\\documentclass{article}\n\\begin{document}\nIntro.\n\\begin{tabular}{ll}\nA & B\\\\\n\\end{tabular}\nAfter.\n\\end{document}";
  await withDocument(source, async (_, container, read) => {
    const cell = container.querySelector<HTMLElement>('[data-table-cell="0-0"]')!;
    await expect
      .poll(() => {
        const rect = cell.getBoundingClientRect();
        return (
          !cell.closest("[inert]") &&
          cell.contains(
            document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2),
          )
        );
      })
      .toBe(true);
    const b = cell.getBoundingClientRect();
    await batch([
      ...click(b.left + b.width / 2, b.top + b.height / 2),
      ...press("End", "End", 35, { modifiers: 2 }),
      ...press("x", "KeyX", 88, { text: "x" }),
    ]);
    expect(document.activeElement === cell).toBe(true);
    expect(cell.textContent).toBe("Ax");
    await userEvent.keyboard("{Tab}");
    await expect.poll(read).toBe(source.replace("A & B", "Ax & B"));
  });
});

it.each([
  ["from math", false, "irst $x+1$"],
  ["to math", true, "irst.\n\n\\[\nx+1\n\\]"],
  ["from active math", true, "irst.\n\n\\[\nx+1\n\\]"],
] as const)(
  "copies math selected across the prose boundary %s (display %s)",
  async (direction, display, copied) => {
    const source = display
      ? "\\documentclass{article}\n\\begin{document}\nFirst.\n\n\\[x+1\\]\n\nLast.\n\\end{document}"
      : "\\documentclass{article}\n\\begin{document}\nFirst $x+1$ last.\n\\end{document}";
    await withDocument(source, async (editor, container, read) => {
      const formula = container.querySelector<HTMLElement>(
        display ? ".node-latexDisplayMath" : ".node-latexInlineMath",
      )!;
      formula.scrollIntoView({ block: "center" });
      await expect.poll(() => formula.getBoundingClientRect().width).toBeGreaterThan(8);
      await expect.poll(() => pagedLayoutSettled(editor.view)).toBe(true);
      if (direction === "from active math") {
        await userEvent.click(formula.querySelector<HTMLElement>(".scient-latex-math-preview")!);
        await expect.poll(() => formula.querySelector("math-field:focus-within")).toBeTruthy();
      }
      const rect = formula.getBoundingClientRect();
      const before = editor.view.coordsAtPos(2);
      const frame = window.frameElement!.getBoundingClientRect();
      const ink = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      const prose = { x: before.left + 1, y: (before.top + before.bottom) / 2 };
      const [start, end] = direction === "to math" ? [prose, ink] : [ink, prose];
      await batch([click(start.x, start.y)[0]!]);
      await cdp().send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: frame.left + end.x,
        y: frame.top + end.y,
        button: "left",
        buttons: 1,
      });
      await batch([click(end.x, end.y)[1]!]);
      await expect
        .poll(() => editor.view.serializeForClipboard(editor.state.selection.content()).text)
        .toBe(copied);
      const data = new DataTransfer();
      editor.view.dom.dispatchEvent(
        new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }),
      );
      expect(data.getData("text/plain")).toBe(copied);
      expect(read()).toBe(source);
    });
  },
);

it("leaves a caret after applying display equation code", async () => {
  const source =
    "\\documentclass{article}\n\\begin{document}\nFirst.\n\n\\[x+1\\]\n\nLast.\n\\end{document}";
  await withDocument(source, async (editor, container, read) => {
    await userEvent.click(container.querySelector<HTMLElement>(".scient-latex-math-preview")!);
    await userEvent.click(container.querySelector<HTMLButtonElement>(".scient-local-action")!);
    const field = page.getByRole("textbox", { name: "Selection LaTeX" });
    await userEvent.fill(field, "\\[x+2\\]");
    await userEvent.click(page.getByRole("button", { name: "Apply", exact: true }));
    await expect.poll(read).toContain("x+2");
    expect(editor.state.selection.empty).toBe(true);
    expect(editor.view.hasFocus()).toBe(true);
    expect(container.querySelector(".scient-latex-range-selection")).toBeNull();
  });
});

it.each([
  [
    "prose on both sides of a display",
    "First.\n\n\\[x+1\\]\n\nLast.",
    12,
    "irst.\n\n\\[\nx+1\n\\]\n\nLa",
    "Airst.\n\n\\[\nx+1\n\\]\n\nLaB",
  ],
  ["prose between two formulas", "$x$ and $y$.", 8, "$x$ and $y$", "A$x$ and $y$B"],
] as const)("copies and pastes %s", async (_name, body, to, copied, pasted) => {
  const source = `\\documentclass{article}\n\\begin{document}\n${body}\n\nAB\n\\end{document}`;
  await withDocument(source, async (editor, _container, read) => {
    editor.view.focus();
    editor.commands.setTextSelection({ from: body.startsWith("$") ? 1 : 2, to });
    const data = new DataTransfer();
    editor.view.dom.dispatchEvent(
      new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }),
    );
    expect(data.getData("text/plain")).toBe(copied);
    editor.commands.setTextSelection(editor.state.doc.content.size - 2);
    editor.view.dom.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    );
    await expect.poll(read).toBe(source.replace("AB", () => pasted));
  });
});

const updateEquation = String.raw`\begin{equation}\label{eq:update}
 \vect p_{t+1}=\vect p_t P,\qquad
 P=\begin{pmatrix}
 \tfrac{31}{2}&\tfrac12&0\\[2pt]
 \tfrac14&\tfrac12&\tfrac14\\[2pt]
 3&\tfrac12&\tfrac12
 \end{pmatrix},\quad \vect p_0=(1,0,1).
\end{equation}`;

const reference = "See \\eqref{eq:x}.\n\n\\begin{equation}\\label{eq:x}x=1\\end{equation}";
const referenced = "\\begin{equation}\\label{eq:x}x=1\\end{equation}";

it.each([
  {
    name: "a labelled matrix after prose",
    existing: "",
    formats: ["text/plain"],
    text: "pdate is something\n\n" + updateEquation,
    pasted: "Apdate is something\n\n" + updateEquation + "\n\nB",
  },
  {
    name: "a labelled matrix whose label is taken",
    existing: updateEquation + "\n\nSee \\ref{eq:update}.\n\n",
    formats: ["text/plain", "application/x-latex"],
    text: updateEquation,
    pasted: "A\n\n" + updateEquation.replace("eq:update", "eq:update-copy") + "\n\nB",
  },
  {
    name: "a spaced reference with its display",
    existing: referenced + "\n\n",
    formats: ["application/x-latex"],
    text: " " + reference + "\n\nAfter ",
    pasted: "A " + reference.replaceAll("eq:x", "eq:x-copy") + "\n\nAfter B",
  },
  {
    name: "an unspaced plain reference with its display",
    existing: referenced + "\n\n",
    formats: ["text/plain"],
    text: reference,
    pasted: "A" + reference.replaceAll("eq:x", "eq:x-copy") + "B",
  },
])("pastes $name between two letters", async ({ existing, formats, text, pasted }) => {
  const source =
    "\\documentclass{article}\n\\usepackage{amsmath,bm}\n\\newcommand{\\vect}[1]{\\bm{#1}}\n\\begin{document}\n" +
    existing +
    "AB\n\\end{document}";
  await withDocument(source, async (editor, container, read) => {
    editor.view.focus();
    editor.commands.setTextSelection(editor.state.doc.content.size - 2);
    const data = new DataTransfer();
    for (const format of formats) data.setData(format, text);
    editor.view.dom.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    );
    await expect.poll(read).toBe(source.replace("AB\n", () => pasted + "\n"));
    const displays = container.querySelectorAll<HTMLElement>(".tiptap > .node-latexDisplayMath");
    expect(displays).toHaveLength(existing ? 2 : 1);
    const display = displays[displays.length - 1]!;
    await expect.poll(() => display.getBoundingClientRect().height).toBeGreaterThan(20);
    expect(display.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      display.previousElementSibling!.getBoundingClientRect().bottom - 1,
    );
    expect(display.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      display.nextElementSibling!.getBoundingClientRect().top + 1,
    );
    editor.commands.undo();
    await expect.poll(read).toBe(source);
  });
});

it("keeps macro grid cells aligned while editing prose and inline math in their original row", async () => {
  const source = String.raw`\documentclass{article}
\usepackage{tabularx,xcolor}
\newcommand{\record}[2]{\textbf{#1}&#2\\}
\newenvironment{records}{\begingroup\tabularx{\linewidth}{p{35mm}X}\rowcolor{black}\color{white}\bfseries Key&\color{white}\bfseries Value\\}{\endtabularx\endgroup}
\begin{document}
\begin{records}
\record{First}{One $y$}
\record{Second}{Two $z$}
\end{records}
\end{document}`;
  await withDocument(source, async (editor, container, read) => {
    const cells = container.querySelectorAll<HTMLElement>(
      '[data-macro-role="grid"] [data-layout="macroField"]',
    );
    expect(cells).toHaveLength(4);
    await expect.poll(() => container.querySelector(".scient-latex-page-sheet")).toBeTruthy();
    expect(cells[0]!.getBoundingClientRect().top).toBeCloseTo(
      cells[1]!.getBoundingClientRect().top,
      0,
    );
    expect(cells[2]!.getBoundingClientRect().top).toBeGreaterThan(
      cells[0]!.getBoundingClientRect().top,
    );
    await typeAfter(editor, "Second", "x");
    await expect.poll(read).toBe(source.replace("Second", "Secondx"));
    const formula = cells[3]!.querySelector<HTMLElement>(".node-latexInlineMath")!;
    await userEvent.click(formula);
    await expect.poll(() => formula.querySelector("math-field:focus-within")).toBeTruthy();
    await userEvent.keyboard("{End}a");
    await expect.poll(read).toBe(source.replace("Second", "Secondx").replace("$z$", "$za$"));
  });
});
