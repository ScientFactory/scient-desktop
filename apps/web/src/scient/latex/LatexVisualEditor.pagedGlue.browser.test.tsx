import type { Editor } from "@tiptap/core";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

import { mountVisual, article as doc } from "./latexVisualBrowser.testkit";
import "./scient-latex.css";
import { latexPagedKey, pagedLayoutSettled } from "./latexPagedGeometry";

const mount = (source: string, width = 1200) =>
  mountVisual("browser-paged-glue", source, { width });
const ARABIC =
  "\\usepackage{fontspec}\n\\usepackage{polyglossia}\n\\setdefaultlanguage{arabic}\n\\setotherlanguage{english}\n";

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
        await using visual = await mount(text, width);
        const { editor, container } = visual;
        expect(await settled(editor, container)).toEqual([]);
        expect(container.querySelector("p[data-paged-glue]")).not.toBeNull();
      }
      await using visual = await mount(text, width);
      const { editor, container } = visual;
      expect(await settled(editor, container)).toEqual([]);
      editor.view.dispatch(editor.state.tr.insertText("x", 1));
      await vi.waitFor(() => expect(visual.source).not.toBe(text));
      expect(await settled(editor, container)).toEqual([]);
    },
  );
});

it("keeps a display's measured height even near the end of a long paper", async () => {
  await using visual = await mount(doc("\\[x=1\\]"));
  const { editor, container } = visual;
  const display = container.querySelector<HTMLElement>(".node-latexDisplayMath")!;
  display.style.minHeight = "64.3125px";
  container.style.transform = "translateY(431000px) scale(0.775)";
  editor.view.dom.dispatchEvent(new Event("scient-latex-layout-config"));
  await settled(editor, container);
  const formula = latexPagedKey.getState(editor.state)?.plan?.units.find((unit) => unit.depth);
  expect(formula?.height).toBeCloseTo(64.3125, 3);
});

it("restores offscreen blocks after batching and places the same lines as individual reads", async () => {
  const prose = "A long paragraph about the measure of the interval. ".repeat(16);
  const body = Array.from({ length: 24 }, (_, i) => (i === 3 ? "\\section{Methods}" : prose + i));
  await using visual = await mount(doc(body.join("\n\n")));
  const { editor, container } = visual;
  await settled(editor, container);
  const blocks = [...editor.view.dom.querySelectorAll<HTMLElement>(":scope > p,:scope > h1")];
  expect(blocks.length).toBeGreaterThan(16);
  expect(blocks.every((block) => !block.style.contentVisibility)).toBe(true);
  const geometry = () =>
    latexPagedKey
      .getState(editor.state)!
      .geometry.map(({ from, to, page, column }) => [from, to, page, column]);
  const batched = geometry();
  expect(batched.at(-1)![2]).toBeGreaterThan(0);
  for (const block of blocks) block.style.contentVisibility = "visible";
  editor.view.dom.dispatchEvent(new Event("scient-latex-layout-config"));
  await settled(editor, container);
  expect(geometry()).toEqual(batched);
});
