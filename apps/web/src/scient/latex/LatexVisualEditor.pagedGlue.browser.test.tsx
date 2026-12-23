// The workspace's display:contents wrapper must pass its flex constraint
// through to the scroll pane, just as in the file panel.
import "../../index.css";
import type { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import type { ReactNode } from "react";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

import { mountVisual, article as doc } from "./latexVisualBrowser.testkit";
import "./scient-latex.css";
import { PDF_FIT_WIDTH_PADDING } from "../pdf/pdfReaderModel";
import { latexPagedKey, pagedLayoutSettled, pageScale } from "./latexPagedGeometry";
import { mathReadingPreviewReady } from "./mathReadingPreview";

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
  Object.assign(container.style, { display: "flex", flexDirection: "column" });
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
  Object.assign(container.style, { display: "flex", flexDirection: "column", height: "600px" });
  await settled(editor, container);
  const view = editor.view;
  const scroll = view.dom.closest<HTMLElement>(".scient-latex-visual-scroll")!;
  expect(scroll.scrollHeight).toBeGreaterThan(scroll.clientHeight);
  expect(scroll.getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight);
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

it("reserves a page footnote after a passive macro in the same line", async () => {
  const text = doc(
    String.raw`Call the stations \station{A}, \station{B} and \station{C}. Start at
\station{A} and let $X_t$ denote the location after $t$ steps.\footnote{One step includes a stay.}
For the row vector $p_t=(a_t,b_t,c_t)$, the update is
\begin{equation} p_{t+1}=p_t P \end{equation}`,
    String.raw`\usepackage{xcolor}
\definecolor{ink}{HTML}{18405A}
\newcommand{\station}[1]{\textsf{\textcolor{ink}{#1}}}
`,
  );
  await using visual = await mount(text, 540);
  const { editor, container } = visual;
  await settled(editor, container);
  const row = container.querySelector<HTMLElement>(".scient-latex-footnote")!;
  const display = container.querySelector<HTMLElement>(".node-latexDisplayMath")!;
  const sheet = container.querySelector<HTMLElement>(".scient-latex-page-sheet")!;
  expect(row.closest("[data-paged-footnote-band]")).toBeTruthy();
  expect(row.getBoundingClientRect().top).toBeGreaterThan(display.getBoundingClientRect().bottom);
  expect(row.getBoundingClientRect().bottom).toBeLessThan(sheet.getBoundingClientRect().bottom);
  expect(visual.source).toBe(text);
});

function liveLayout() {
  const previous = localStorage.getItem("scient.live");
  localStorage.setItem("scient.live", "on");
  onTestFinished(() => {
    if (previous === null) localStorage.removeItem("scient.live");
    else localStorage.setItem("scient.live", previous);
  });
}

async function stableLayout(editor: Editor) {
  await expect
    .poll(() => pagedLayoutSettled(editor.view) && !!latexPagedKey.getState(editor.state)?.plan, {
      timeout: 20000,
    })
    .toBe(true);
}
function readPage(editor: Editor) {
  const screen = latexPagedKey.getState(editor.state)!;
  const root = editor.view.dom,
    rect = root.getBoundingClientRect();
  const boxes = [
    ...root.querySelectorAll(
      "p,.scient-latex-equation-numbers,[data-latex-equation-row],.scient-latex-pagination-gap",
    ),
  ].map((el) => {
    const r = el.getBoundingClientRect();
    return [r.x - rect.x, r.y - rect.y, r.width, r.height, Math.max(0, r.right - rect.right)];
  });
  return {
    pages: screen.plan!.pages,
    labels: screen.plan!.labels,
    numbers: [...root.querySelectorAll("[data-latex-equation-row]")].map((n) => n.textContent),
    lines: screen.geometry.map((g) => [g.from, g.to, g.column, g.page]),
    boxes: [
      ...boxes,
      ...screen.geometry.map((g) => [g.top]),
      ...screen.plan!.placements.map((p) => [p.top, p.height, p.gap ?? 0]),
    ],
  };
}
async function compareFresh(editor: Editor, settle = stableLayout) {
  await settle(editor);
  const before = readPage(editor);
  const selection = editor.state.selection;
  const prior = latexPagedKey.getState(editor.state)!.plan;
  editor.view.dom.dispatchEvent(new Event("scient-latex-layout-config"));
  await settle(editor);
  expect(latexPagedKey.getState(editor.state)!.plan).not.toBe(prior);
  const after = readPage(editor);
  expect({ ...after, boxes: null }).toEqual({ ...before, boxes: null });
  expect(after.boxes.length).toBe(before.boxes.length);
  for (const [i, box] of before.boxes.entries())
    for (const [j, x] of box.entries())
      expect(Math.abs(x - after.boxes[i]![j]!), "box " + i + " component " + j).toBeLessThan(0.6);
  expect(editor.state.selection.eq(selection)).toBe(true);
}

it("refreshes equal-height line cuts and hits after a growing denominator and undo", async () => {
  liveLayout();
  const body = String.raw`Lead paragraph.

A series of fractions needs a short explanation. The first value is $\frac{1}{2}$ followed by these words in the sentence.

Twin $\frac{1}{2}$ here.

Following paragraph.`;
  // Fit zoom scales a fixed sheet. Leave room for the word on the first
  // line with a short denominator and make the long fraction wrap.
  const text = doc(body, "\\usepackage[textwidth=5.25in]{geometry}\n");
  await using visual = await mount(text, 620);
  const { editor, container } = visual;
  const root = editor.view.dom;
  await expect.poll(() => root.querySelectorAll(".scient-latex-math-preview").length).toBe(2);
  const ready = () =>
    [...root.querySelectorAll(".scient-latex-math-preview")].every((el) =>
      mathReadingPreviewReady(el),
    );
  await expect.poll(ready).toBe(true);
  await document.fonts.ready;
  await stableLayout(editor);
  const read = () => {
    const p = root.querySelectorAll("p")[1]!,
      box = p.getBoundingClientRect();
    const n = [...p.childNodes].find(
      (n) => n.nodeType === Node.TEXT_NODE && n.textContent?.includes("followed"),
    )!;
    const i = n.textContent!.indexOf("followed");
    const range = document.createRange();
    range.setStart(n, i);
    // Sample the first glyph, not the union of a word's line fragments.
    range.setEnd(n, i + 1);
    const b = range.getBoundingClientRect();
    expect(b.width).toBeGreaterThan(0);
    const hit = editor.view.posAtCoords({ left: b.left + b.width / 2, top: b.top + b.height / 2 });
    expect(hit).toBeTruthy();
    expect(Math.abs(hit!.pos - editor.view.posAtDOM(n, i))).toBeLessThanOrEqual(1);
    return { height: box.height, word: b.y - box.y, lines: readPage(editor).lines };
  };
  const initial = read();
  const change = async (digits: string) => {
    let pos = -1;
    editor.state.doc.descendants((node, p) => {
      if (pos < 0 && node.type.name === "latexInlineMath") pos = p;
    });
    const tr = closeHistory(editor.state.tr);
    editor.view.dispatch(
      tr.setNodeMarkup(pos, undefined, {
        ...tr.doc.nodeAt(pos)!.attrs,
        tex: "\\frac{1}{" + digits + "}",
      }),
    );
    await vi.waitFor(() => expect(visual.source).toBe(text.replace("{2}", "{" + digits + "}")));
    await expect
      .poll(
        () =>
          ready() &&
          root
            .querySelector(".scient-latex-math-preview")
            ?.shadowRoot?.querySelector("[data-math-preview-content]")
            ?.textContent?.includes(digits),
      )
      .toBe(true);
    await stableLayout(editor);
  };
  await change("3");
  await compareFresh(editor);
  await change("278456789123456789123456789");
  const after = read();
  expect(Math.abs(after.height - initial.height)).toBeLessThan(0.6);
  expect(after.word - initial.word).toBeGreaterThan(8);
  expect(after.lines).not.toEqual(initial.lines);
  await compareFresh(editor);
  expect(editor.commands.undo()).toBe(true);
  await vi.waitFor(() => expect(visual.source).toBe(text.replace("{2}", "{3}")));
  await expect.poll(ready).toBe(true);
  await stableLayout(editor);
  expect(read().lines).toEqual(initial.lines);
  await compareFresh(editor);
  expect(editor.commands.redo()).toBe(true);
  await vi.waitFor(() =>
    expect(visual.source).toBe(text.replace("{2}", "{278456789123456789123456789}")),
  );
  await expect.poll(ready).toBe(true);
  await stableLayout(editor);
  expect(read().lines).toEqual(after.lines);
  await compareFresh(editor);
  container.style.width = "375px";
  await vi.waitFor(() => expect(root.getBoundingClientRect().width).toBeLessThan(370));
  await compareFresh(editor);
});

it("matches full reflow through spill, split, join and late invalidation", async () => {
  const text = doc(
    Array.from({ length: 80 }, (_, i) =>
      i === 60
        ? "\\begin{equation}x=2\\end{equation}"
        : "Head " + i + " reads a sentence on this page.",
    ).join("\n\n"),
  );
  await using visual = await mount(text);
  const { editor } = visual;
  await document.fonts.ready;
  await stableLayout(editor);
  const root = editor.view.dom;
  editor.view.dispatch(editor.state.tr.insertText("z", 3, 3));
  await vi.waitFor(() => expect(visual.source).toBe(text.replace("Head", "Hezad")));
  await stableLayout(editor);
  await compareFresh(editor);
  const state = latexPagedKey.getState(editor.state)!;
  const i = state.geometry.findIndex((g) => g.page === 1);
  expect(i).toBeGreaterThan(2);
  const at = state.geometry[i - 2]!.from + 3,
    extra = " wider words".repeat(43);
  const before = readPage(editor);
  const edit = async (from: number, to: number, insert: string) => {
    editor.view.dispatch(editor.state.tr.insertText(insert, from, to));
    await stableLayout(editor);
    await compareFresh(editor);
  };
  await edit(at, at, extra);
  expect(readPage(editor).lines[i - 1]![0]).not.toBe(before.lines[i - 1]![0]);
  await edit(at, at + extra.length, "");
  expect(readPage(editor).lines).toEqual(before.lines);
  editor.view.dispatch(editor.state.tr.split(at));
  await compareFresh(editor);
  editor.view.dispatch(editor.state.tr.join(at + 1));
  await compareFresh(editor);
  expect(readPage(editor).lines).toEqual(before.lines);
  const preview = root.querySelector(".scient-latex-math-preview")!;
  for (const pending of [true, false])
    preview.dispatchEvent(
      new CustomEvent("scient-latex-math-preview", { bubbles: true, detail: { pending } }),
    );
  document.fonts.dispatchEvent(new Event("loadingdone"));
  await compareFresh(editor);
  expect(root.querySelector("[data-latex-equation-row]")?.textContent).toBe("(1)");
});

it("converts deep page coordinates without rounding the sheet width", () => {
  const box = document.createElement("div");
  document.body.append(box);
  try {
    box.style.cssText = "box-sizing:border-box;width:654.875px;transform:scale(.7528125)";
    box.dataset.stableOpening = "";
    const zoom = pageScale(box, box.getBoundingClientRect().width);
    expect(Math.abs(26112 * zoom - 26112 * 0.7528125)).toBeLessThan(0.03);
    delete box.dataset.stableOpening;
    expect(pageScale(box, 655)).toBe(1);
  } finally {
    box.remove();
  }
});

it("applies optical tracking to 12pt Computer Modern prose without tracking math", async () => {
  liveLayout();
  const text = doc("This line contains $a+b$ and more text.").replace(
    "{article}",
    "[12pt]{article}",
  );
  await using visual = await mount(text);
  const { editor } = visual;
  const paragraph = editor.view.dom.querySelector("p")!;
  expect(parseFloat(getComputedStyle(paragraph).letterSpacing)).toBeCloseTo(-0.164, 2);
  expect(
    getComputedStyle(paragraph.querySelector(".scient-latex-math-preview")!).letterSpacing,
  ).toBe("normal");
  // Compare ink to ink, not a provisional preview to the loaded math font.
  await expect
    .poll(() =>
      paragraph
        .querySelector(".scient-latex-math-preview")
        ?.shadowRoot?.querySelector("[data-math-preview-ready]"),
    )
    .toBeTruthy();
  await document.fonts.ready;
  await compareFresh(editor);
  expect(visual.source).toBe(text);
});

it("fits intrinsic tag widths, stacked rows and prose anchors without changing source", async () => {
  liveLayout();
  const key = "anchor-with-a-long-nonprinting-name";
  const tag = "Extended-tag-123456789";
  const huge = "W".repeat(48);
  const text = doc(
    "\\label{" +
      key +
      "} Read this.\n\n" +
      "\\begin{equation}" +
      "a+".repeat(24) +
      "b\\tag{" +
      tag +
      "}\\end{equation}\n\n" +
      "\\begin{align}x&=1\\tag{2a}\\\\y&=2\\tag{" +
      tag +
      "}\\end{align}\n\n" +
      "\\begin{equation}x\\tag{" +
      huge +
      "}\\end{equation}\n\nNext.",
    "\\usepackage{amsmath}\n",
  );
  await using visual = await mount(text, 308);
  const { editor, container } = visual;
  const root = editor.view.dom;
  const label = root.querySelector<HTMLElement>("[data-prose-label] button")!;
  expect(label.getAttribute("aria-description")).toBe(key);
  expect(label.offsetWidth).toBeLessThan(28);
  const displays = [...root.querySelectorAll<HTMLElement>("[data-equation-numbered]")];
  expect(displays).toHaveLength(3);
  await expect
    .poll(
      () =>
        displays.every((n) =>
          n
            .querySelector(".scient-latex-math-preview")
            ?.shadowRoot?.querySelector("[data-math-preview-ready]"),
        ),
      { timeout: 15000 },
    )
    .toBe(true);
  await document.fonts.ready;
  const pane = root.closest<HTMLElement>(".scient-latex-visual-scroll")!;
  const paper = root.closest<HTMLElement>(".scient-latex-visual-paper")!;
  for (const width of [308, 1190, 350]) {
    container.style.width = width + "px";
    await expect
      .poll(() =>
        Math.abs(paper.getBoundingClientRect().width - (pane.clientWidth - PDF_FIT_WIDTH_PADDING)),
      )
      .toBeLessThan(0.6);
    await expect.poll(() => pagedLayoutSettled(editor.view), { timeout: 8000 }).toBe(true);
    for (const [i, display] of displays.entries()) {
      const formula = display.querySelector(".scient-latex-mathfield")!.getBoundingClientRect();
      const bounds = display.getBoundingClientRect();
      const rows = [...display.querySelectorAll<HTMLElement>("[data-latex-equation-row]")];
      expect(rows.map((n) => n.textContent)).toEqual(
        i === 1 ? ["(2a)", "(" + tag + ")"] : ["(" + (i === 2 ? huge : tag) + ")"],
      );
      let bottom = bounds.top - 1;
      for (const row of rows) {
        const r = row.getBoundingClientRect();
        expect(r.top).toBeGreaterThanOrEqual(bottom - 1);
        expect(r.bottom).toBeLessThanOrEqual(bounds.bottom + 1);
        expect(r.right).toBeLessThanOrEqual(bounds.right + 1);
        expect(r.left).toBeGreaterThanOrEqual(bounds.left - 1);
        expect(r.left > formula.right || r.top > formula.bottom).toBe(true);
        bottom = r.bottom;
      }
    }
  }
  expect(visual.source).toBe(text);
});

it("keeps an overlong display reachable inside the number lane through resize", async () => {
  liveLayout();
  const body = "Read $a$.\\begin{equation}" + "a+".repeat(22) + "b\\end{equation}\n\nNext.";
  const text = doc(body, "\\usepackage[textwidth=3in]{geometry}\n");
  await using visual = await mount(text, 308);
  const { editor, container } = visual;
  const root = editor.view.dom;
  // A settled provisional layout can still contain raw TeX. Wait for both
  // preview callbacks and the resulting font and resize work before sampling.
  async function waitForInk() {
    await expect
      .poll(
        () =>
          [...root.querySelectorAll(".scient-latex-math-preview")].filter((preview) =>
            preview.shadowRoot?.querySelector("[data-math-preview-ready]"),
          ).length,
        { timeout: 15000 },
      )
      .toBe(2);
    await document.fonts.ready;
    let previous = "";
    await expect
      .poll(
        () => {
          const screen = latexPagedKey.getState(editor.state);
          if (!screen?.plan || !pagedLayoutSettled(editor.view)) {
            previous = "";
            return false;
          }
          const current = JSON.stringify([screen.revision, readPage(editor)]);
          const stable = current === previous;
          previous = current;
          return stable;
        },
        { interval: 100, timeout: 8000 },
      )
      .toBe(true);
  }
  await waitForInk();
  const viewport = root.querySelector<HTMLElement>(
    ".node-latexDisplayMath .scient-latex-mathfield",
  )!;
  const number = root.querySelector<HTMLElement>("[data-latex-equation-row]")!;
  expect(number.textContent).toBe("(1)");
  expect(viewport.getBoundingClientRect().right).toBeLessThan(number.getBoundingClientRect().left);
  viewport.scrollLeft = viewport.scrollWidth;
  expect(viewport.scrollLeft).toBeGreaterThan(0);
  const ink = viewport.querySelector(".scient-latex-math-preview")!;
  expect(ink.getBoundingClientRect().right).toBeLessThanOrEqual(
    viewport.getBoundingClientRect().right + 1,
  );
  expect(ink.getBoundingClientRect().bottom).toBeLessThan(viewport.getBoundingClientRect().bottom);
  await compareFresh(editor, waitForInk);
  // Fit zoom changes the screen width without reflowing the manuscript.
  const lineWidth = viewport.clientWidth;
  container.style.width = "1190px";
  const pane = root.closest<HTMLElement>(".scient-latex-visual-scroll")!;
  const paper = root.closest<HTMLElement>(".scient-latex-visual-paper")!;
  await expect
    .poll(() =>
      Math.abs(paper.getBoundingClientRect().width - (pane.clientWidth - PDF_FIT_WIDTH_PADDING)),
    )
    .toBeLessThan(0.6);
  const sheets = container.querySelector<HTMLElement>(".scient-latex-page-sheets")!;
  await expect.poll(() => sheets.dataset.width).toBe(String(root.offsetWidth));
  expect(viewport.clientWidth).toBe(lineWidth);
  expect(viewport.scrollWidth).toBeGreaterThan(lineWidth);
  expect(viewport.getBoundingClientRect().right).toBeLessThan(number.getBoundingClientRect().left);
  expect(ink.getBoundingClientRect().right).toBeLessThanOrEqual(
    viewport.getBoundingClientRect().right + 1,
  );
  await compareFresh(editor, waitForInk);
  expect(visual.source).toBe(text);

  // Only a wider text area should remove the need to pan the same formula.
  const wider = doc(body, "\\usepackage[textwidth=7in]{geometry}\n");
  visual.replaceSource(wider);
  await expect
    .poll(
      () =>
        root.querySelector<HTMLElement>(".node-latexDisplayMath .scient-latex-mathfield")
          ?.clientWidth,
    )
    .toBeGreaterThan(lineWidth);
  await waitForInk();
  const expanded = root.querySelector<HTMLElement>(
    ".node-latexDisplayMath .scient-latex-mathfield",
  )!;
  expect(expanded.scrollWidth - expanded.clientWidth).toBeLessThanOrEqual(1);
  expect(visual.source).toBe(wider);
});
