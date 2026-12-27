import { flushSync } from "react-dom";
// oxlint-disable-next-line t3code/require-disposable-render -- the editor mounts each formula as its own root in one synchronous update; render() awaits each mount.
import { createRoot, type Root } from "react-dom/client";
import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { I18nProvider } from "~/i18n/I18nProvider";
import { render } from "../../../test/render";
import "../../index.css";

import {
  getScientKatexRuntimePromise,
  renderCachedScientMath,
  ScientDisplayMath,
  ScientInlineMath,
} from "./ScientMath";

// A root cannot wrap, so this stays one wide box.
const WIDE =
  "\\sqrt{x_1 + x_2 + x_3 + x_4 + x_5 + x_6 + x_7 + x_8 + x_9 + x_{10} + x_{11} + x_{12}}";
const INLINE_WIDE = "\\sqrt{a_1 + a_2 + a_3 + a_4 + a_5 + a_6 + a_7 + a_8 + a_9 + a_{10} + a_{11}}";

// oxlint-disable-next-line t3code/no-frame-waits-in-browser-tests -- checks that nothing more is measured after a delivery; there is no event to wait for.
const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
async function settleFrames(count = 3) {
  for (let frame = 0; frame < count; frame += 1) await nextFrame();
}

interface LayoutProbe extends Disposable {
  /** Overflow measurements: one `scrollWidth` read of a math surface each. */
  readonly measures: number;
  /** Synchronous runs that read a math surface's geometry. */
  readonly batches: number;
  /** Geometry reads after a DOM write in the same synchronous run. */
  readonly readsAfterWrites: number;
  reset(): void;
}

/**
 * Count operations that can force layout. Only the browser knows which reads
 * actually required a fresh layout. A resize delivery should finish its reads
 * before React commits any resulting writes.
 */
function layoutProbe(): LayoutProbe {
  let measures = 0;
  let batches = 0;
  let readsAfterWrites = 0;
  let runOpen = false;
  let readInRun = false;
  let dirty = false;
  const enterRun = () => {
    if (runOpen) return;
    runOpen = true;
    queueMicrotask(() => {
      runOpen = false;
      readInRun = false;
      dirty = false;
    });
  };
  const onWrite = () => {
    enterRun();
    dirty = true;
  };
  const onRead = (element: unknown, measure: boolean) => {
    if (!(element instanceof Element) || !element.hasAttribute("data-markdown-math")) return;
    enterRun();
    if (!readInRun) {
      readInRun = true;
      batches += 1;
    }
    if (dirty) readsAfterWrites += 1;
    dirty = false;
    if (measure) measures += 1;
  };
  const restores: Array<() => void> = [];
  const patch = (
    target: object,
    name: string,
    wrap: (d: PropertyDescriptor) => PropertyDescriptor,
  ) => {
    const descriptor = Object.getOwnPropertyDescriptor(target, name)!;
    Object.defineProperty(target, name, wrap(descriptor));
    restores.push(() => Object.defineProperty(target, name, descriptor));
  };
  for (const name of ["scrollWidth", "clientWidth"]) {
    patch(Element.prototype, name, (descriptor) => ({
      ...descriptor,
      get(this: Element) {
        onRead(this, name === "scrollWidth");
        return descriptor.get!.call(this);
      },
    }));
  }
  for (const [target, name] of [
    [Element.prototype, "setAttribute"],
    [Element.prototype, "removeAttribute"],
    [Node.prototype, "appendChild"],
    [Node.prototype, "insertBefore"],
    [Node.prototype, "removeChild"],
  ] as const) {
    patch(target, name, (descriptor) => ({
      ...descriptor,
      value(this: unknown, ...args: unknown[]) {
        onWrite();
        return (descriptor.value as (...a: unknown[]) => unknown).apply(this, args);
      },
    }));
  }
  for (const [target, name] of [
    [Element.prototype, "innerHTML"],
    [Node.prototype, "textContent"],
    [CharacterData.prototype, "data"],
    [Node.prototype, "nodeValue"],
  ] as const) {
    patch(target, name, (descriptor) => ({
      ...descriptor,
      set(this: unknown, value: unknown) {
        onWrite();
        descriptor.set!.call(this, value);
      },
    }));
  }
  return {
    get measures() {
      return measures;
    },
    get batches() {
      return batches;
    },
    get readsAfterWrites() {
      return readsAfterWrites;
    },
    reset() {
      measures = 0;
      batches = 0;
      readsAfterWrites = 0;
    },
    [Symbol.dispose]() {
      for (const restore of restores.reverse()) restore();
    },
  };
}

/**
 * Loads every face the page declares, KaTeX's included, so no font finishes loading mid-test:
 * each load re-measures every rendered formula, by design.
 */
async function loadEveryFont() {
  await getScientKatexRuntimePromise();
  await Promise.all([...document.fonts].map((face) => face.load().catch(() => undefined)));
  await document.fonts.ready;
  // `loadingdone` is a task of its own; let it pass.
  await settleFrames();
  expect(
    [...document.fonts].filter((face) => face.status !== "loaded" && face.status !== "error"),
  ).toEqual([]);
}

const fontsLoaded = (fonts: FontFaceSet = document.fonts) =>
  fonts.dispatchEvent(new Event("loadingdone"));

const scrollable = (surface: Element | null | undefined) =>
  surface?.getAttribute("tabindex") === "0";

it("measures every formula of separate roots in one delivery, after layout", async () => {
  await loadEveryFont();
  const runtime = await getScientKatexRuntimePromise();
  // The Markdown editor mounts each formula as its own React root.
  const formulas = Array.from({ length: 32 }, (_, index) => {
    const display = index % 4 === 3;
    const wide = index % 3 === 0;
    const tex = wide ? (display ? WIDE : INLINE_WIDE) : `x_{${index}}^2 + y`;
    // The editor validated these, so the rendered HTML is already cached, as when reopening.
    renderCachedScientMath(runtime, tex, display);
    return { display, tex, wide };
  });
  const article = document.createElement("article");
  article.style.width = "320px";
  document.body.append(article);
  const roots: Root[] = [];
  try {
    const hosts = formulas.map(({ display }, index) => {
      if (index % 8 === 0) {
        const heading = document.createElement("h2");
        heading.textContent = index % 16 === 0 ? "Section one" : "פרק שני";
        article.append(heading);
      }
      const paragraph = document.createElement(display ? "div" : "p");
      paragraph.dir = "auto";
      paragraph.append(index % 2 === 0 ? "The energy of the state is " : "האנרגיה של המצב היא ");
      const host = document.createElement("span");
      paragraph.append(host, " as stated.");
      article.append(paragraph);
      return host;
    });
    using probe = layoutProbe();
    for (const [index, host] of hosts.entries()) {
      const { display, tex } = formulas[index]!;
      const root = createRoot(host);
      roots.push(root);
      flushSync(() =>
        root.render(
          <I18nProvider>
            {display ? <ScientDisplayMath tex={tex} /> : <ScientInlineMath tex={tex} />}
          </I18nProvider>,
        ),
      );
    }
    const surfaces = [...article.querySelectorAll("[data-markdown-math]")];
    expect(surfaces).toHaveLength(formulas.length);
    // Committing reads no geometry.
    expect(probe.measures).toBe(0);

    await expect.poll(() => probe.measures).toBe(formulas.length);
    await settleFrames();
    // One measure per formula, all in one run, none after a write.
    expect(probe.measures).toBe(formulas.length);
    expect(probe.batches).toBe(1);
    expect(probe.readsAfterWrites).toBe(0);
    for (const [index, surface] of surfaces.entries()) {
      expect(scrollable(surface), formulas[index]!.tex).toBe(formulas[index]!.wide);
      const name = formulas[index]!.display ? "Scroll display equation" : "Scroll inline equation";
      expect(surface.getAttribute("aria-label")).toBe(formulas[index]!.wide ? name : null);
      expect(surface.getAttribute("role")).toBe(formulas[index]!.wide ? "group" : null);
    }

    // A font load reads every rendered formula in one run, before updating any of them.
    probe.reset();
    fontsLoaded();
    expect(probe.measures).toBe(formulas.length);
    expect(probe.batches).toBe(1);
    expect(probe.readsAfterWrites).toBe(0);

    // A wider column is measured the same way.
    probe.reset();
    article.style.width = "2000px";
    await expect.poll(() => surfaces.filter(scrollable)).toHaveLength(0);
    await settleFrames();
    expect(probe.measures).toBeGreaterThan(0);
    expect(probe.measures).toBeLessThanOrEqual(formulas.length);
    expect(probe.batches).toBe(1);
    expect(probe.readsAfterWrites).toBe(0);
  } finally {
    for (const root of roots) root.unmount();
    article.remove();
  }
});

it("is a keyboard stop only while the equation overflows", async () => {
  const equation = (tex: string, width = 180) => (
    <div style={{ width }}>
      <button>Before equation</button>
      <ScientDisplayMath tex={tex} />
      <button>After equation</button>
    </div>
  );
  await using screen = await render(equation("x"));
  await expect.element(screen.getByRole("button", { name: "After equation" })).toBeInTheDocument();
  await screen.getByRole("button", { name: "Before equation" }).click();
  await userEvent.keyboard("{Tab}");
  await expect.element(screen.getByRole("button", { name: "After equation" })).toHaveFocus();
  await expect.element(screen.getByLabelText("Scroll display equation")).not.toBeInTheDocument();

  // Replacement HTML is measured anew.
  await screen.rerender(equation(WIDE));
  const scroller = screen.getByLabelText("Scroll display equation");
  await expect.element(scroller).toHaveAttribute("tabindex", "0");
  await screen.getByRole("button", { name: "Before equation" }).click();
  await userEvent.keyboard("{Tab}");
  await expect.element(scroller).toHaveFocus();
  // The arrows scroll the formula itself.
  const scrollerElement = scroller.element() as HTMLElement;
  expect(scrollerElement.scrollLeft).toBe(0);
  await userEvent.keyboard("{ArrowRight}{ArrowRight}");
  await expect.poll(() => scrollerElement.scrollLeft).toBeGreaterThan(0);
  await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
  await expect.poll(() => scrollerElement.scrollLeft).toBe(0);

  await screen.rerender(equation(WIDE, 2000));
  await expect.element(screen.getByLabelText("Scroll display equation")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Before equation" }).click();
  await userEvent.keyboard("{Tab}");
  await expect.element(screen.getByRole("button", { name: "After equation" })).toHaveFocus();
});

it("measures a formula mounted hidden or without width once it is laid out", async () => {
  const hidden = document.createElement("div");
  hidden.style.display = "none";
  hidden.style.width = "180px";
  const zero = document.createElement("div");
  zero.style.width = "0";
  using probe = layoutProbe();
  await using hiddenScreen = await render(<ScientDisplayMath tex={WIDE} />, { container: hidden });
  await using zeroScreen = await render(<ScientInlineMath tex={INLINE_WIDE} />, {
    container: zero,
  });
  const hiddenSurface = hiddenScreen.container.querySelector("[data-markdown-math]");
  const zeroSurface = zeroScreen.container.querySelector("[data-markdown-math]");
  await settleFrames();
  expect(scrollable(hiddenSurface)).toBe(false);
  // Nothing of it shows, yet it is wider than its box.
  expect(scrollable(zeroSurface)).toBe(true);

  hidden.style.display = "";
  zero.style.width = "2000px";
  await expect.poll(() => scrollable(hiddenSurface)).toBe(true);
  await expect.poll(() => scrollable(zeroSurface)).toBe(false);
  expect(hiddenSurface?.getAttribute("aria-label")).toBe("Scroll display equation");
  expect(probe.readsAfterWrites).toBe(0);
});

it("measures again after fonts load, even when no observed box changes size", async () => {
  const style = document.createElement("style");
  // A horizontal scrollbar would resize the box; this test needs a width change that does not.
  style.textContent = ".font-probe .scient-math-display { scrollbar-width: none; }";
  document.head.append(style);
  const container = document.createElement("div");
  container.className = "font-probe";
  container.style.width = "600px";
  try {
    // KaTeX cannot typeset it, so the source shows as one unbreakable line.
    const tex = `\\unsupported${"x".repeat(30)}`;
    await using screen = await render(<ScientDisplayMath tex={tex} />, { container });
    const surface = screen.container.querySelector("[data-markdown-math]");
    await expect.poll(() => surface?.tagName).toBe("CODE");
    await settleFrames();
    expect(scrollable(surface)).toBe(false);

    using probe = layoutProbe();
    // Like a wider face replacing its fallback: the line grows, the block keeps its size.
    container.style.letterSpacing = "8px";
    await settleFrames();
    expect(probe.measures).toBe(0);
    expect(scrollable(surface)).toBe(false);

    fontsLoaded();
    expect(scrollable(surface)).toBe(true);
    expect(probe.measures).toBe(1);
    expect(probe.readsAfterWrites).toBe(0);
  } finally {
    style.remove();
  }
});

it("scrolls a formula inside editable text without moving the caret", async () => {
  const container = document.createElement("div");
  container.style.width = "180px";
  await using screen = await render(
    <div contentEditable suppressContentEditableWarning>
      <p>
        Before{" "}
        <span contentEditable={false}>
          <ScientInlineMath tex={INLINE_WIDE} />
        </span>{" "}
        after
      </p>
    </div>,
    { container },
  );
  const surface = screen.container.querySelector<HTMLElement>("[data-markdown-math]")!;
  await expect.poll(() => scrollable(surface)).toBe(true);
  const after = screen.container.querySelector("p")!.lastChild!;
  document.getSelection()!.collapse(after, 2);
  surface.focus();
  const caret = () => {
    const selection = document.getSelection()!;
    return [
      selection.anchorNode,
      selection.anchorOffset,
      selection.focusNode,
      selection.focusOffset,
    ];
  };
  const before = caret();

  await userEvent.keyboard("{ArrowRight}{ArrowRight}{ArrowRight}");
  await expect.poll(() => surface.scrollLeft).toBeGreaterThan(0);
  expect(document.activeElement).toBe(surface);
  expect(caret()).toEqual(before);
});
