import type { Editor } from "@tiptap/core";
import type { ReactNode } from "react";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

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

it("keeps paragraphs in place while the reader scrolls between layout slices", async () => {
  const prose = "A paragraph long enough to wrap over several lines of the page. ".repeat(10);
  const body = Array.from({ length: 6 }, (_, index) => prose + index).join("\n\n");
  await using visual = await mountVisual("browser-paged-scroll", doc(body), { height: 600 });
  const { editor, container } = visual;
  container.style.cssText += ";display:flex;flex-direction:column";
  await settled(editor, container);
  const { dom } = editor.view;
  const pane = dom.closest<HTMLElement>(".scient-latex-visual-scroll")!;
  const tops = () => {
    const root = dom.getBoundingClientRect().top;
    return Array.from(
      dom.querySelectorAll(":scope > p"),
      (p) => p.getBoundingClientRect().top - root,
    );
  };
  const before = tops();
  expect(before).toHaveLength(6);
  expect(pane.scrollHeight - pane.clientHeight).toBeGreaterThan(80);
  // Exhaust the layout budget on every check so a scroll separates successive slices.
  const now = performance.now.bind(performance);
  let skew = 0;
  let moves = 0;
  {
    using _clock = vi.spyOn(performance, "now").mockImplementation(() => now() + (skew += 7));
    dom.dispatchEvent(new Event("scient-latex-layout-config"));
    while (!pagedLayoutSettled(editor.view) && moves < 300) {
      // oxlint-disable-next-line t3code/no-frame-waits-in-browser-tests -- scroll on each layout slice until the editor reports completion.
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      pane.scrollTop =
        pane.scrollTop + 40 > pane.scrollHeight - pane.clientHeight ? 0 : pane.scrollTop + 40;
      moves++;
    }
  }
  expect(moves).toBeGreaterThan(1);
  await settled(editor, container);
  const after = tops();
  expect(after).toHaveLength(before.length);
  after.forEach((top, i) => expect(Math.abs(top - before[i]!)).toBeLessThan(1));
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

it("reveals blocks at their reserved size without paging again, but follows one that grew", async () => {
  // Prose only: a display's preview can still arrive after its paging pass has read it.
  const body = Array.from({ length: 90 }, (_, i) =>
    i % 15 === 0
      ? `\\section{Part ${i}}`
      : `${"Words about a bounded interval. ".repeat(10 + (i % 7) * 3)}${i}`,
  );
  // Whether each block is skipped, from its first state on, and what each scroll revealed.
  const skipped = new Map<EventTarget, boolean>();
  let revealed: EventTarget[] = [];
  let reveals = 0;
  const changed = (event: Event) => {
    const now = (event as Event & { skipped: boolean }).skipped;
    skipped.set(event.target!, now);
    if (now) return;
    revealed.push(event.target!);
    reveals++;
  };
  document.addEventListener("contentvisibilityautostatechange", changed, { capture: true });
  onTestFinished(() =>
    document.removeEventListener("contentvisibilityautostatechange", changed, { capture: true }),
  );
  await using visual = await mount(doc(body.join("\n\n")));
  const { editor, container } = visual;
  container.style.cssText += ";display:flex;flex-direction:column";
  await settled(editor, container);
  const view = editor.view;
  const scroll = view.dom.closest<HTMLElement>(".scient-latex-visual-scroll")!;
  const blocks: HTMLElement[] = [];
  view.state.doc.forEach((_node, offset) => blocks.push(view.nodeDOM(offset) as HTMLElement));
  const reserved = blocks.filter((block) => block.style.containIntrinsicBlockSize);
  expect(reserved.length).toBeGreaterThan(40);
  // ProseMirror rewrites a block's style text when its decorations change.
  const heights = () => reserved.map((block) => block.getBoundingClientRect().height);
  const before = heights();
  const observer = (view as unknown as { domObserver: { stop(): void; start(): void } })
    .domObserver;
  observer.stop();
  for (const block of reserved) {
    const size = block.style.containIntrinsicBlockSize;
    block.style.containIntrinsicBlockSize = size;
  }
  observer.start();
  expect(heights()).toEqual(before);
  /** How far each block's top is from the top its page geometry places it at. */
  const misplaced = () => {
    const state = latexPagedKey.getState(editor.state)!;
    const scale = view.dom.getBoundingClientRect().width / view.dom.offsetWidth;
    const root = view.dom.getBoundingClientRect().top;
    const found: string[] = [];
    view.state.doc.forEach((node, offset, index) => {
      const part = state.geometry.find(
        (part) => part.from >= offset && part.from < offset + node.nodeSize,
      )!;
      const top = (blocks[index]!.getBoundingClientRect().top - root) / scale;
      // Positions read back from layout drift by fractions of a pixel (see republishing).
      if (Math.abs(top - part.top) >= 1) found.push(`${index}: ${(top - part.top).toFixed(2)}`);
    });
    return found;
  };
  let passes = 0;
  view.dom.addEventListener("scient-latex-layout", () => passes++);
  // A block split by a page break reserves its planned span, which can round one
  // 1/64 px unit away from its truncated spacers: its first reveal may page again.
  const split = blocks.filter((block) => block.querySelector(".scient-latex-pagination-gap"));
  expect(split.length).toBeLessThan(blocks.length / 4);
  /** Scroll positions whose reveals paged again without revealing a split block. */
  const repaged: string[] = [];
  /** Scrolls to a position, waits until the blocks in view are revealed and paged. */
  const scrollTo = async (top: number) => {
    revealed = [];
    const before = passes;
    scroll.scrollTop = top;
    const { top: from, bottom: to } = scroll.getBoundingClientRect();
    await vi.waitFor(() => {
      for (const block of blocks) {
        const box = block.getBoundingClientRect();
        if (box.bottom > from && box.top < to) expect(skipped.get(block)).not.toBe(true);
      }
    });
    await settled(editor, container);
    if (passes > before && !revealed.some((block) => split.includes(block as HTMLElement)))
      repaged.push(`${top}: ${revealed.map((block) => blocks.indexOf(block as HTMLElement))}`);
  };
  const scrollThrough = async () => {
    for (let top = 0; top < scroll.scrollHeight; top += 400) await scrollTo(top);
    for (let top = scroll.scrollHeight; top >= 0; top -= 400) await scrollTo(top);
  };
  await scrollThrough();
  expect(reveals).toBeGreaterThan(reserved.length);
  expect(repaged).toEqual([]);
  expect(misplaced()).toEqual([]);
  passes = 0;
  await scrollThrough();
  expect(passes).toBe(0);

  // Wider letters wrap to more lines once it renders; skipped, it keeps its size.
  const grown = blocks[61]!;
  const height = grown.getBoundingClientRect().height;
  grown.animate([{ letterSpacing: "3px" }], { fill: "forwards" });
  expect(grown.getBoundingClientRect().height).toBe(height);
  grown.scrollIntoView({ block: "center" });
  await vi.waitFor(() => expect(skipped.get(grown)).toBe(false));
  // Its new size can be reported frames after the reveal, once paging has settled.
  await expect.poll(() => passes, { timeout: 5000 }).toBeGreaterThan(0);
  await settled(editor, container);
  expect(grown.getBoundingClientRect().height).toBeGreaterThan(height + 10);
  expect(misplaced()).toEqual([]);

  // Still shown, it grows again without an edit, as when a late image or a page gap arrives.
  passes = 0;
  const shown = grown.getBoundingClientRect().height;
  grown.animate([{ letterSpacing: "6px" }], { fill: "forwards" });
  expect(grown.getBoundingClientRect().height).toBeGreaterThan(shown + 10);
  await expect.poll(() => passes, { timeout: 5000 }).toBeGreaterThan(0);
  await settled(editor, container);
  expect(misplaced()).toEqual([]);

  // Revealed at its reserved size, a block can still change frames later, as when
  // Chromium reports its render late or a font arrives: the pages still follow it.
  const quiet = blocks[80]!;
  expect(skipped.get(quiet)).toBe(true);
  quiet.scrollIntoView({ block: "center" });
  await vi.waitFor(() => expect(skipped.get(quiet)).toBe(false));
  await settled(editor, container);
  // An edit to another block meanwhile pages that block, not this one.
  let inside = -1;
  view.state.doc.forEach((_node, offset, index) => {
    if (index === 83) inside = offset + 1;
  });
  view.dispatch(view.state.tr.insertText("x", inside));
  await settled(editor, container);
  // The document timeline advances once per rendered frame: several have rendered.
  const times = new Set<number>();
  await vi.waitFor(() => {
    times.add(Number(document.timeline.currentTime));
    expect(times.size).toBeGreaterThan(3);
  });
  passes = 0;
  const quietHeight = quiet.getBoundingClientRect().height;
  quiet.animate([{ letterSpacing: "3px" }], { fill: "forwards" });
  expect(quiet.getBoundingClientRect().height).toBeGreaterThan(quietHeight + 10);
  await expect.poll(() => passes, { timeout: 5000 }).toBeGreaterThan(0);
  await settled(editor, container);
  expect(misplaced()).toEqual([]);
});
