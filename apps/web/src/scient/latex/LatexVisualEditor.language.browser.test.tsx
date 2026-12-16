import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

import { mountVisual } from "./latexVisualBrowser.testkit";
import "./scient-latex.css";

const mount = (source: string) => mountVisual("browser-language", source);

const HEBREW =
  "\\usepackage{polyglossia}\n\\setdefaultlanguage{hebrew}\n\\setotherlanguage{english}\n";

const doc = (body: string, preamble = "", documentClass = "article") =>
  `\\documentclass{${documentClass}}\n${preamble}\\begin{document}\n${body}\n\\end{document}\n`;

describe("the bibliography heading is the language package's own name", () => {
  it.each([
    ["article", "", "References"],
    ["book", "", "Bibliography"],
    ["report", "", "Bibliography"],
    ["article", HEBREW, "מקורות"],
    ["book", HEBREW, "ביבליוגרפיה"],
    ["report", HEBREW, "ביבליוגרפיה"],
  ])("%s %j", async (documentClass, preamble, heading) => {
    const source = doc(
      "Text \\cite{a}.\n\n\\begin{thebibliography}{9}\n\\bibitem{a} A. Author. Title. 2020.\n\\end{thebibliography}",
      preamble,
      documentClass,
    );
    await using visual = await mount(source);
    const { container } = visual;
    await vi.waitFor(() =>
      expect(container.querySelector(".scient-latex-bibliography-preview h2")?.textContent).toBe(
        heading,
      ),
    );
    expect(visual.source).toBe(source);
  });
});

describe("a right-to-left document language sets the page's direction", () => {
  it.each(["arabic", "persian", "urdu"])(
    "Polyglossia %s, after an English first line",
    async (language) => {
      const source = doc(
        "English abstract.\n\nنص الفقرة.\n\n\\begin{enumerate}\n\\item بند.\n\\end{enumerate}",
        `\\usepackage{polyglossia}\n\\setdefaultlanguage{${language}}\n\\setotherlanguage{english}\n`,
      );
      await using visual = await mount(source);
      const { container } = visual;
      const item = await vi.waitFor(() => {
        const found = container.querySelector<HTMLElement>(".scient-latex-visual-document li");
        expect(found).not.toBeNull();
        return found!;
      });
      const paragraphs = [
        ...container.querySelectorAll<HTMLElement>(".scient-latex-visual-document > p"),
      ];
      expect(paragraphs.length).toBeGreaterThan(1);
      for (const element of [...paragraphs, item])
        expect(getComputedStyle(element).direction, element.textContent ?? "").toBe("rtl");
      expect(visual.source).toBe(source);
    },
  );
});

describe("nested list labels are the ones the PDF prints", () => {
  const nested =
    "\\begin{enumerate}\n\\item One.\n\\begin{enumerate}\n\\item Two.\n\\end{enumerate}\n\\end{enumerate}";
  it.each([
    ["", "counter(list-item, lower-alpha)"],
    [HEBREW, "counter(list-item, hebrew)"],
    [
      "\\usepackage{enumitem}\n\\setlist[enumerate,2]{label={\\arabic*)}}\n",
      'counter(list-item) ") "',
    ],
  ])("%j", async (preamble, marker) => {
    const source = doc(nested, preamble);
    await using visual = await mount(source);
    const { container } = visual;
    const inner = await vi.waitFor(() => {
      const found = container.querySelector<HTMLElement>(
        ".scient-latex-visual-document ol ol > li",
      );
      expect(found).not.toBeNull();
      return found!;
    });
    expect(getComputedStyle(inner, "::marker").content).toContain(marker);
    expect(visual.source).toBe(source);
  });
});
