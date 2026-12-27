import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

import { mountVisual, caretAfter, article as doc } from "./latexVisualBrowser.testkit";
import "./scient-latex.css";

const mount = (source: string) => mountVisual("browser-links", source);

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

it("draws a heading's formula in the Contents list and in the outline", async () => {
  // Longer than the part a document opens with: the list is drawn before its heading is there.
  const text = "Some text. ".repeat(1000);
  const body = `\\tableofcontents\n\n${text}\n\nMore.\n\n\\section{Rate $\\alpha$ of 5\\%}\n\nText.`;
  await using visual = await mount(doc(body));
  await userEvent.click(page.getByRole("button", { name: "Show Document sidebar" }));
  for (const place of [".scient-latex-toc-title", "[data-document-outline] button"]) {
    const title = () => {
      const shown = visual.container.querySelector(place);
      const formula = shown?.querySelector(".scient-latex-math-preview")?.shadowRoot;
      return [
        shown?.textContent,
        formula?.querySelector("[data-math-preview-content]")?.textContent?.includes("α"),
      ];
    };
    await expect.poll(title, { message: place }).toEqual(["Rate  of 5%", true]);
  }
});

describe("a link over formatted text keeps the formatting", () => {
  it.each([
    ["\\textbf{https://example.org}", "\\href{https://example.org}{\\textbf{https://example.org}}"],
    ["https://example.org", "\\url{https://example.org}"],
  ])("%s linked to its own address is written as %s", async (label, written) => {
    const preamble = "\\usepackage{hyperref}\n";
    await using visual = await mount(doc(`See ${label} now.`, preamble));
    const { editor } = visual;
    select(editor, "https://example.org");
    await link("https://example.org");
    await vi.waitFor(() => expect(visual.source).toBe(doc(`See ${written} now.`, preamble)));
  });
});

describe("an address typed in Insert › Link", () => {
  it.each(["notes.html", "../pub.pdf#figure"])("%s is written as typed", async (address) => {
    const preamble = "\\usepackage{hyperref}\n";
    await using visual = await mount(doc("Visit now.", preamble));
    const { editor } = visual;
    caretAfter(editor, "Visit ");
    await link(address, "Notes");
    const written = address.replace("#", "\\#");
    await vi.waitFor(() =>
      expect(visual.source).toBe(doc(`Visit \\href{${written}}{Notes}now.`, preamble)),
    );
  });

  it("is written as typed, its fragment escaped", async () => {
    const preamble = "\\usepackage{hyperref}\n";
    await using visual = await mount(doc("Visit now.", preamble));
    const { editor } = visual;
    caretAfter(editor, "Visit ");
    await link("../pub.pdf#figure", "Notes");
    await vi.waitFor(() =>
      expect(visual.source).toBe(doc("Visit \\href{../pub.pdf\\#figure}{Notes}now.", preamble)),
    );
  });
});

describe("an address with a fragment or a percent escape", () => {
  it("is written as \\url where url is loaded, with no package added", async () => {
    const address = "https://example.org/a%20b";
    const preamble = "\\usepackage{url}\n";
    await using visual = await mount(doc("Visit now.", preamble));
    const { editor } = visual;
    caretAfter(editor, "Visit ");
    await link(address);
    await vi.waitFor(() =>
      expect(visual.source).toBe(doc(`Visit \\url{${address}}now.`, preamble)),
    );
  });

  it.each([
    ["in bold text", "Visit \\textbf{the site} now.", "the "],
    ["in a heading", "\\section{Visit the site}\n\nNow.", "Visit "],
  ])("is not written as \\url %s, where TeX would read it as a comment", async (_, body, at) => {
    const preamble = "\\usepackage{hyperref}\n";
    await using visual = await mount(doc(body, preamble));
    const { editor } = visual;
    caretAfter(editor, at);
    await link("https://example.org/a%20b");
    await vi.waitFor(() => expect(visual.source).toContain("\\href{https://example.org/a\\%20b}"));
    expect(visual.source).not.toContain("\\url");
  });
});

describe("hyperref frames references, citations and addresses as in the PDF", () => {
  const body =
    "\\section{Intro}\\label{sec:intro}\n\nSee \\ref{sec:intro}, \\ref{missing}, \\cite{knuth} and \\href{https://example.org}{the site}.\n\n\\begin{thebibliography}{9}\n\\bibitem{knuth} D. Knuth. The TeXbook.\n\\end{thebibliography}";
  // One option that draws a wide frame and one that draws none.
  it.each([
    ["[pdfborder={0 0 4}]", "rgb(255, 0, 0)", "rgb(0, 255, 0)", "rgb(0, 255, 255)", "4px"],
    ["[colorlinks]", null, null, null, null],
  ])("with hyperref%s", async (options, linkFrame, citationFrame, urlFrame, width) => {
    await using visual = await mount(doc(body, `\\usepackage${options}{hyperref}\n`));
    const { container } = visual;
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
    const url = container.querySelector<HTMLElement>('[data-link="url"] > button')!;
    expect(url.textContent).toBe("the site");
    const frame = (element: HTMLElement) => {
      const style = getComputedStyle(element);
      return style.outlineStyle === "solid" && style.outlineColor !== "rgba(0, 0, 0, 0)"
        ? style.outlineColor
        : null;
    };
    expect(frame(reference)).toBe(linkFrame);
    expect(frame(citation)).toBe(citationFrame);
    expect(frame(url)).toBe(urlFrame);
    if (width)
      expect([reference, citation, url].map((e) => getComputedStyle(e).outlineWidth)).toEqual([
        width,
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
