import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, commands } from "vitest/browser";

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));
// Holds back the rendering of chosen formulas, as a busy math worker delivers it late.
const previews = vi.hoisted(() => ({
  hold: (_source: string): boolean => false,
  held: [] as (() => void)[],
  release() {
    this.hold = () => false;
    for (const complete of this.held.splice(0)) complete();
  },
}));
vi.mock("./mathReadingPreview", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./mathReadingPreview")>();
  return {
    ...actual,
    mathReadingPreview: (...args: Parameters<typeof actual.mathReadingPreview>) => {
      const [source, display, macros, colors, complete, priority] = args;
      const deliver: typeof complete = (...result) => {
        if (previews.hold(source)) previews.held.push(() => complete(...result));
        else complete(...result);
      };
      return actual.mathReadingPreview(source, display, macros, colors, deliver, priority);
    },
  };
});

import { mountVisual, article } from "./latexVisualBrowser.testkit";
import "./scient-latex.css";
import { latexPagedKey, pagedLayoutSettled, visualPageAt } from "./latexPagedGeometry";
import { holdLatexReadingFonts } from "./latexVisualTestOwner";
import { mathReadingPreviewReady } from "./mathReadingPreview";

// oxlint-disable-next-line t3code/no-frame-waits-in-browser-tests -- these tests measure each painted frame; no event says that nothing moved.
const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

/**
 * The layout the next frame paints. A frame starts before the editor's own work in it, so a read
 * there can see a move that is put back before paint. The newest resize observer reports last.
 */
async function painted() {
  await frame();
  await new Promise<void>((resolve) => {
    const last = new ResizeObserver(() => {
      last.disconnect();
      resolve();
    });
    last.observe(document.documentElement);
  });
}

/** Paragraphs of varied length, each followed by a display: lengthening one changes its page's glue. */
function glue() {
  const words = "The estimate holds for every bounded interval of the real line ";
  return article(
    Array.from(
      { length: 40 },
      (_, k) =>
        `${words.repeat(2 + (k % 5))}end${k}.\n\\begin{equation}\nf_{${k}}(x)=e^{-x^2}\n\\end{equation}`,
    ).join("\n\n"),
  );
}

/** One line's worth of letters at a paragraph's end: it wraps, and its page sets glue again. */
const LINE = "abcdefghij".repeat(7);

async function mount(options?: Parameters<typeof mountVisual>[2], wait = settled) {
  const visual = await mountVisual("browser-reading-anchor", glue(), options);
  visual.container.style.cssText += ";display:flex;flex-direction:column";
  await wait(visual.editor);
  const scroll = visual.editor.view.dom.closest<HTMLElement>(".scient-latex-visual-scroll")!;
  return Object.assign(visual, { scroll });
}

/**
 * Until pagination has nothing pending two frames after the last change. A scroll reveals
 * blocks in the next rendering update, so a check right after it can precede their pass.
 */
async function laidOut(editor: Editor) {
  await expect
    .poll(
      async () => {
        await frame();
        await frame();
        return pagedLayoutSettled(editor.view);
      },
      { timeout: 15000, interval: 0 },
    )
    .toBe(true);
}

/**
 * Until every formula is drawn as well, and laid out. Pagination settles without waiting
 * for formulas the math worker has not drawn yet. One that lands after the caret is placed,
 * between the top of the reading area and the caret, moves the caret's line before any key:
 * until typing, the line at the top is the one held still.
 */
async function settled(editor: Editor) {
  await expect
    .poll(
      () =>
        [...editor.view.dom.querySelectorAll(".scient-latex-math-preview")].every(
          mathReadingPreviewReady,
        ),
      { timeout: 15000, interval: 0 },
    )
    .toBe(true);
  await laidOut(editor);
}

/** One `beforeinput` and one edit, as an input method or paste commits text. */
const insert = (text: string) => cdp().send("Input.insertText", { text });

async function type(text: string) {
  await cdp().send("Input.dispatchKeyEvent", { type: "keyDown", key: text, text });
  await cdp().send("Input.dispatchKeyEvent", { type: "keyUp", key: text });
}

/** The start and end of paragraph `k`'s text. */
function paragraph(editor: Editor, k: number) {
  let start = -1,
    end = -1;
  editor.state.doc.forEach((node, at) => {
    const index = node.textContent.indexOf(`end${k}.`);
    if (start < 0 && index >= 0) {
      start = at + 1;
      end = at + 1 + index + `end${k}.`.length;
    }
  });
  return { start, end };
}

/**
 * Puts the caret at the end of paragraph `k`, whose first line is `offset` px down the reading
 * area, once layout and the reading anchor have settled there. Blocks far from the reader have
 * estimated heights until revealed, so the first scroll can land the paragraph elsewhere.
 */
async function writeAt(
  visual: Awaited<ReturnType<typeof mount>>,
  k: number,
  offset: number,
  wait = settled,
) {
  const { view } = visual.editor;
  const { start, end } = paragraph(visual.editor, k);
  const area = () => visual.scroll.getBoundingClientRect().top + visual.scroll.clientTop;
  await expect
    .poll(
      async () => {
        const delta = view.coordsAtPos(start).top - area() - offset;
        if (Math.abs(delta) < 1) return true;
        visual.scroll.scrollTop += delta;
        await wait(visual.editor);
        return false;
      },
      { timeout: 15000, interval: 0 },
    )
    .toBe(true);
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end)));
  view.focus();
  await wait(visual.editor);
  const lines = latexPagedKey.getState(view.state)!.geometry;
  const page = lines.find((line) => line.from >= start)!.page;
  const top = (position: number) => view.coordsAtPos(position).top - area();
  // The line at the top of the reading area, and the last line of an earlier page in view.
  const reading = view.posAtCoords({ left: 600, top: area() + 6 })!.pos;
  const earlier = lines.findLast((line) => line.page < page && top(line.from) >= 0)?.from ?? null;
  /** How far `line` moved relative to the written line since now: the glue between them. */
  const between = (line: number) => {
    const before = top(start) - top(line);
    return () => top(start) - top(line) - before;
  };
  return { start, page, top, reading, earlier, between };
}

/** The largest distance of each line from where it started, over every frame until `stop`. */
function track(lines: Record<string, () => number>, next: () => Promise<unknown> = frame) {
  const origin = Object.fromEntries(Object.entries(lines).map(([name, read]) => [name, read()]));
  const worst = Object.fromEntries(Object.keys(lines).map((name) => [name, 0]));
  const sample = () => {
    for (const [name, read] of Object.entries(lines))
      worst[name] = Math.max(worst[name]!, Math.abs(read() - origin[name]!));
  };
  const run = { on: true };
  const sampling = (async () => {
    while (run.on) {
      sample();
      await next();
    }
  })();
  return {
    async stop() {
      run.on = false;
      await sampling;
      sample();
      return worst;
    },
  };
}

/**
 * `track` from the instant the next key arrives, when the written line starts being held. A layout
 * pass still due before it holds the top line instead, and may move the written one by a fraction.
 */
function trackFromKey(editor: Editor, lines: Record<string, () => number>) {
  const moved = Promise.withResolvers<ReturnType<typeof track>>();
  editor.view.dom.addEventListener("beforeinput", () => moved.resolve(track(lines)), {
    capture: true,
    once: true,
  });
  return { stop: async () => (await moved.promise).stop() };
}

/** Until a wheel's scroll has ended. */
async function scrollEnded(scroll: HTMLElement) {
  let last = -1;
  await expect
    .poll(() => {
      const same = scroll.scrollTop === last;
      last = scroll.scrollTop;
      return same;
    })
    .toBe(true);
}

// Paragraphs and offsets are chosen in this fixture so that each edit changes glue on the
// written line's page; the glue checks fail if a layout change stops it from doing so.
describe("the line being written", () => {
  it("stays still while a formula above it on its page is drawn late", async () => {
    // The formula between the top of the reading area and the written paragraph is drawn
    // only after the key: the line being written is held from then on.
    previews.hold = (source) => source.includes("f_{21}");
    using _release = { [Symbol.dispose]: () => previews.release() };
    await using visual = await mount(undefined, laidOut);
    const at = await writeAt(visual, 22, 400, laidOut);
    // Every other formula is drawn, and that one is waiting: however fast the worker is.
    const pending = () =>
      [...visual.editor.view.dom.querySelectorAll(".scient-latex-math-preview")].filter(
        (preview) => !mathReadingPreviewReady(preview),
      ).length;
    await expect
      .poll(() => previews.held.length > 0 && pending() <= previews.held.length, {
        timeout: 15000,
      })
      .toBe(true);
    await laidOut(visual.editor);
    const glue = at.between(at.reading);
    const moved = trackFromKey(visual.editor, { writing: () => at.top(at.start) });
    // One letter, which does not wrap: only the formula changes the glue above.
    await insert("q");
    previews.release();
    await settled(visual.editor);
    expect((await moved.stop()).writing).toBeLessThanOrEqual(0.51);
    // Drawing the formula moved the text above the written line.
    expect(Math.abs(glue())).toBeGreaterThan(2);
  });

  it("stays still when the first page plan moves it to another page", async () => {
    using fonts = holdLatexReadingFonts();
    const unplanned = async (editor: Editor) =>
      expect(latexPagedKey.getState(editor.state)?.plan ?? null).toBeNull();
    await using visual = await mount(undefined, unplanned);
    const { view } = visual.editor;
    const { end } = paragraph(visual.editor, 22);
    const area = visual.scroll.getBoundingClientRect().top;
    visual.scroll.scrollTop += view.coordsAtPos(end).top - area - 400;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end)));
    view.focus();
    await frame();
    const caret = () => view.coordsAtPos(view.state.selection.head).top;
    // Held from the instant the key arrives: a formula drawn before it may still move the line.
    const moved = new Promise<ReturnType<typeof track>>((resolve) => {
      const start = () => resolve(track({ writing: caret }, painted));
      view.dom.addEventListener("beforeinput", start, { capture: true, once: true });
    });
    await type("q");
    fonts.release();
    await settled(visual.editor);
    // Holding rounds the scroll by up to 0.5 px each time; a lost hold moves by many lines.
    expect((await (await moved).stop()).writing).toBeLessThan(3);
    expect(visualPageAt(view.state, end)).toBeGreaterThan(1);
  });

  it("leaves an earlier page in view still", async () => {
    // Tall enough to show the end of one page and a paragraph near the top of the next.
    await using visual = await mount({ height: 1300, viewport: [1400, 1400] });
    const { view } = visual.editor;
    const k = 10;
    const { start } = paragraph(visual.editor, k);
    const { geometry, plan } = latexPagedKey.getState(view.state)!;
    const first = geometry.find((line) => line.from >= start)!;
    const zoom = view.dom.getBoundingClientRect().width / view.dom.offsetWidth;
    // The written page's sheet starts 480 px down the reading area, below the end of the page before.
    const at = await writeAt(visual, k, 480 + (first.top - plan!.sheets![first.page]!.top) * zoom);
    expect(at.earlier).not.toBeNull();
    const glue = at.between(at.earlier!);
    const moved = track({ earlier: () => at.top(at.earlier!) });
    await insert(LINE);
    await settled(visual.editor);
    expect((await moved.stop()).earlier).toBeLessThanOrEqual(0.51);
    // The written line moved within its page; that did not carry the page before.
    expect(Math.abs(glue())).toBeGreaterThan(2);
  });

  it("keeps a wheel turned just before typing, then holds the line again", async () => {
    await using visual = await mount();
    const at = await writeAt(visual, 22, 400);
    await type("q");
    await settled(visual.editor);
    const start = at.top(at.start);
    // No frame between the wheel and the next key.
    await commands.wheelOver(".scient-latex-visual-scroll", 120);
    await type("r");
    await scrollEnded(visual.scroll);
    await settled(visual.editor);
    expect(start - at.top(at.start)).toBeGreaterThan(100);
    const glue = at.between(at.reading);
    const moved = trackFromKey(visual.editor, { writing: () => at.top(at.start) });
    await insert(LINE);
    await settled(visual.editor);
    expect((await moved.stop()).writing).toBeLessThanOrEqual(0.51);
    expect(Math.abs(glue())).toBeGreaterThan(2);
  });

  it("reads no layout for a key after the first on the line's page, typed or composed", async () => {
    await using visual = await mount();
    const at = await writeAt(visual, 15, 400);
    let inside = false;
    let reads = 0;
    const perKey: number[] = [];
    const rect = Element.prototype.getBoundingClientRect;
    const rects = Range.prototype.getClientRects;
    const rangeRect = Range.prototype.getBoundingClientRect;
    const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth")!;
    const count = <T, A extends unknown[], R>(read: (this: T, ...args: A) => R) =>
      function (this: T, ...args: A) {
        if (inside) reads++;
        return read.apply(this, args);
      };
    Element.prototype.getBoundingClientRect = count(rect);
    Range.prototype.getClientRects = count(rects);
    Range.prototype.getBoundingClientRect = count(rangeRect);
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
      configurable: true,
      get: count(width.get!),
    });
    const enter = () => {
      inside = true;
      reads = 0;
    };
    const leave = () => {
      inside = false;
      perKey.push(reads);
    };
    window.addEventListener("beforeinput", enter, true);
    window.addEventListener("beforeinput", leave);
    using _restore = {
      [Symbol.dispose]() {
        window.removeEventListener("beforeinput", enter, true);
        window.removeEventListener("beforeinput", leave);
        Element.prototype.getBoundingClientRect = rect;
        Range.prototype.getClientRects = rects;
        Range.prototype.getBoundingClientRect = rangeRect;
        Object.defineProperty(HTMLElement.prototype, "offsetWidth", width);
      },
    };
    const glue = at.between(at.reading);
    const moved = trackFromKey(visual.editor, { writing: () => at.top(at.start) });
    // A key, then a composition whose commit wraps and changes the page's glue, then both again.
    await type("a");
    await commands.composeText(["k", "ka"], LINE);
    await settled(visual.editor);
    await type("b");
    await commands.composeText(["k", "漢"], "漢");
    await settled(visual.editor);
    // Each key and composition step fires one; the commit replaces the composed text.
    expect(perKey.length).toBeGreaterThanOrEqual(6);
    // The first key finds the written line; the others reuse it.
    expect(perKey.slice(1)).toEqual(perKey.slice(1).map(() => 0));
    expect((await moved.stop()).writing).toBeLessThanOrEqual(0.51);
    expect(Math.abs(glue())).toBeGreaterThan(2);
  });
});
