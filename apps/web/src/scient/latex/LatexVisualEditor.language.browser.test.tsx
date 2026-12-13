import { render as _fixtureRender } from "../../../test/render";
import type { Editor } from "@tiptap/core";
import { useState, type ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vitest/browser";

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

import { LatexVisualEditor } from "./LatexVisualEditor";
import { useLatexVisualTestOwner } from "./latexVisualTestOwner";
import { clearVisualDraft } from "./visualDrafts";
import "./scient-latex.css";

const draftKey = "browser-language";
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
    await using stack = new AsyncDisposableStack();
    const source = doc(
      "Text \\cite{a}.\n\n\\begin{thebibliography}{9}\n\\bibitem{a} A. Author. Title. 2020.\n\\end{thebibliography}",
      preamble,
      documentClass,
    );
    const { container } = await mount(stack, source);
    await vi.waitFor(() =>
      expect(container.querySelector(".scient-latex-bibliography-preview h2")?.textContent).toBe(
        heading,
      ),
    );
    expect(latest).toBe(source);
  });
});

describe("a right-to-left document language sets the page's direction", () => {
  it.each(["arabic", "persian", "urdu"])(
    "Polyglossia %s, after an English first line",
    async (language) => {
      await using stack = new AsyncDisposableStack();
      const source = doc(
        "English abstract.\n\nنص الفقرة.\n\n\\begin{enumerate}\n\\item بند.\n\\end{enumerate}",
        `\\usepackage{polyglossia}\n\\setdefaultlanguage{${language}}\n\\setotherlanguage{english}\n`,
      );
      const { container } = await mount(stack, source);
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
      expect(latest).toBe(source);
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
    await using stack = new AsyncDisposableStack();
    const source = doc(nested, preamble);
    const { container } = await mount(stack, source);
    const inner = await vi.waitFor(() => {
      const found = container.querySelector<HTMLElement>(
        ".scient-latex-visual-document ol ol > li",
      );
      expect(found).not.toBeNull();
      return found!;
    });
    expect(getComputedStyle(inner, "::marker").content).toContain(marker);
    expect(latest).toBe(source);
  });
});
