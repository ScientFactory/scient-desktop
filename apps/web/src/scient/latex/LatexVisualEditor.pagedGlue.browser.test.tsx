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
import { pagedLayoutSettled } from "./latexPagedGeometry";

const draftKey = "browser-paged-glue";
const ARABIC =
  "\\usepackage{fontspec}\n\\usepackage{polyglossia}\n\\setdefaultlanguage{arabic}\n\\setotherlanguage{english}\n";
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

const doc = (body: string, preamble = "") =>
  `\\documentclass{article}\n${preamble}\\begin{document}\n${body}\n\\end{document}\n`;

/** Paragraphs of rising length, each followed by an equation, so some need TeX's interword shrink. */
function source(words: string, filler: string, preamble = "") {
  const paragraphs: string[] = [];
  for (let k = 0; k < 16; k++)
    paragraphs.push(
      `${words}${filler.repeat(k)} $\\mu$ $\\sigma^2$.\n\\begin{equation}\nf(x)=e^{-x^2}\n\\end{equation}`,
    );
  return doc(paragraphs.join("\n\n"), preamble);
}

/** Every equation that starts above the end of the paragraph before it. */
function overlaps(container: HTMLElement) {
  const found: string[] = [];
  for (const paragraph of container.querySelectorAll<HTMLElement>(
    ".scient-latex-visual-document > p",
  )) {
    const next = paragraph.nextElementSibling;
    if (!next?.matches(".node-latexDisplayMath")) continue;
    const above = paragraph.getBoundingClientRect().bottom - next.getBoundingClientRect().top;
    if (above > 2) found.push(`${paragraph.textContent?.length}: ${above.toFixed(1)}px`);
  }
  return found;
}

async function settled(editor: Editor, container: HTMLElement) {
  await expect.poll(() => pagedLayoutSettled(editor.view), { timeout: 15000 }).toBe(true);
  return overlaps(container);
}

describe("an equation after a paragraph that interword shrink shortens", () => {
  it.each([
    ["Latin", 1200, "word ".repeat(10), "m", ""],
    ["Arabic", 1200, `${"المتغير له توزيع طبيعي بمتوسط ".repeat(2)}وتباين معلوم `, "م", ARABIC],
    ["Arabic", 520, `${"المتغير له توزيع طبيعي بمتوسط ".repeat(2)}وتباين معلوم `, "م", ARABIC],
  ])(
    "%s at %i px starts below it, cold, remounted and after an edit",
    async (_case, width, words, filler, preamble) => {
      const text = source(words, filler, preamble);
      {
        await using stack = new AsyncDisposableStack();
        const { editor, container } = await mount(stack, text, width);
        expect(await settled(editor, container)).toEqual([]);
        expect(container.querySelector("p[data-paged-glue]")).not.toBeNull();
      }
      await using stack = new AsyncDisposableStack();
      const { editor, container } = await mount(stack, text, width);
      expect(await settled(editor, container)).toEqual([]);
      editor.view.dispatch(editor.state.tr.insertText("x", 1));
      await vi.waitFor(() => expect(latest).not.toBe(text));
      expect(await settled(editor, container)).toEqual([]);
    },
  );
});
