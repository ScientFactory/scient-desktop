import { render as _fixtureRender } from "../../../test/render";
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { useState, type ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

import { LatexVisualEditor } from "./LatexVisualEditor";
import { useLatexVisualTestOwner } from "./latexVisualTestOwner";
import { clearVisualDraft } from "./visualDrafts";
import "./scient-latex.css";

const draftKey = "browser-links";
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

/** Selects the first occurrence of `text` in the document text. */
function select(editor: Editor, text: string) {
  caretAfter(editor, text);
  const to = editor.state.selection.from;
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, to - text.length, to)),
  );
  editor.view.focus();
}

async function link(destination: string, text?: string) {
  await userEvent.keyboard("{ControlOrMeta>}k{/ControlOrMeta}");
  const field = page.getByRole("textbox", { name: "Link destination" });
  await expect.element(field).toBeVisible();
  if (text !== undefined) await page.getByRole("textbox", { name: "Link text" }).fill(text);
  await field.fill(destination);
  await userEvent.keyboard("{Enter}");
}

describe("a link over formatted text keeps the formatting", () => {
  it.each([
    ["\\textbf{https://example.org}", "\\href{https://example.org}{\\textbf{https://example.org}}"],
    ["\\emph{https://example.org}", "\\href{https://example.org}{\\emph{https://example.org}}"],
    ["https://example.org", "\\url{https://example.org}"],
  ])("%s linked to its own address is written as %s", async (label, written) => {
    await using stack = new AsyncDisposableStack();
    const preamble = "\\usepackage{hyperref}\n";
    const { editor } = await mount(stack, doc(`See ${label} now.`, preamble));
    select(editor, "https://example.org");
    await link("https://example.org");
    await vi.waitFor(() => expect(latest).toBe(doc(`See ${written} now.`, preamble)));
  });
});

describe("an address typed in Insert › Link", () => {
  it.each(["notes.html", "../pub.pdf#figure"])("%s is written as typed", async (address) => {
    await using stack = new AsyncDisposableStack();
    const preamble = "\\usepackage{hyperref}\n";
    const { editor } = await mount(stack, doc("Visit now.", preamble));
    caretAfter(editor, "Visit ");
    await link(address, "Notes");
    const written = address.replace("#", "\\#");
    await vi.waitFor(() =>
      expect(latest).toBe(doc(`Visit \\href{${written}}{Notes}now.`, preamble)),
    );
  });
});

describe("an address with a fragment or a percent escape", () => {
  it.each(["https://example.org/a#page", "https://example.org/a%20b"])(
    "%s is written as \\url where url is loaded, with no package added",
    async (address) => {
      await using stack = new AsyncDisposableStack();
      const preamble = "\\usepackage{url}\n";
      const { editor } = await mount(stack, doc("Visit now.", preamble));
      caretAfter(editor, "Visit ");
      await link(address);
      await vi.waitFor(() => expect(latest).toBe(doc(`Visit \\url{${address}}now.`, preamble)));
    },
  );

  it.each([
    ["in bold text", "Visit \\textbf{the site} now.", "the "],
    ["in a heading", "\\section{Visit the site}\n\nNow.", "Visit "],
  ])("is not written as \\url %s, where TeX would read it as a comment", async (_, body, at) => {
    await using stack = new AsyncDisposableStack();
    const preamble = "\\usepackage{hyperref}\n";
    const { editor } = await mount(stack, doc(body, preamble));
    caretAfter(editor, at);
    await link("https://example.org/a%20b");
    await vi.waitFor(() => expect(latest).toContain("\\href{https://example.org/a\\%20b}"));
    expect(latest).not.toContain("\\url");
  });
});

describe("hyperref frames references and citations as in the PDF", () => {
  const body =
    "\\section{Intro}\\label{sec:intro}\n\nSee \\ref{sec:intro}, \\ref{missing} and \\cite{knuth}.\n\n\\begin{thebibliography}{9}\n\\bibitem{knuth} D. Knuth. The TeXbook.\n\\end{thebibliography}";
  it.each([
    ["", "rgb(255, 0, 0)", "rgb(0, 255, 0)", "1px"],
    ["[pdfborder={0 0 4}]", "rgb(255, 0, 0)", "rgb(0, 255, 0)", "4px"],
    ["[draft]", null, null, null],
    ["[colorlinks]", null, null, null],
    ["[pdfborder = {0 0 0}]", null, null, null],
  ])("with hyperref%s", async (options, linkFrame, citationFrame, width) => {
    await using stack = new AsyncDisposableStack();
    const { container } = await mount(stack, doc(body, `\\usepackage${options}{hyperref}\n`));
    const reference = await vi.waitFor(() => {
      const found = container.querySelector<HTMLElement>(
        ".scient-latex-equation-reference[data-resolved]",
      );
      expect(found?.textContent).toBe("1");
      return found!;
    });
    const citation = container.querySelector<HTMLElement>(
      ".scient-latex-citation button[data-citation-target]",
    )!;
    expect(citation.textContent).toBe("1");
    const frame = (element: HTMLElement) => {
      const style = getComputedStyle(element);
      return style.outlineStyle === "solid" && style.outlineColor !== "rgba(0, 0, 0, 0)"
        ? style.outlineColor
        : null;
    };
    expect(frame(reference)).toBe(linkFrame);
    expect(frame(citation)).toBe(citationFrame);
    if (width)
      expect([reference, citation].map((e) => getComputedStyle(e).outlineWidth)).toEqual([
        width,
        width,
      ]);
    // An unresolved reference is no link in the PDF.
    const missing = [
      ...container.querySelectorAll<HTMLElement>(".scient-latex-visual-command *"),
    ].filter((element) => element.textContent === "[missing]");
    expect(missing.length).toBeGreaterThan(0);
    for (const element of missing) expect(frame(element)).toBe(null);
  });
});
