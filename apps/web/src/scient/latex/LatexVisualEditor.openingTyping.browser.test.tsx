import "../../index.css";
import "./scient-latex.css";
import { useState } from "react";
import type { Editor } from "@tiptap/core";
import type { EditorView } from "@tiptap/pm/view";
import { describe, expect, it, vi, type TestContext } from "vite-plus/test";
import { page } from "vitest/browser";

import { act, render } from "../../../test/render";
import { LatexVisualEditor } from "./LatexVisualEditor";
import { batch, click, typing } from "./latexCdpInput.testkit";
import {
  readMountedLatexVisualTestEditor,
  stubLatexReadingFonts,
  useLatexVisualTestOwner,
} from "./latexVisualTestOwner";
import { rememberLatexReadingPosition } from "./latexReadingPosition";
import { waitForLatexVisualTestReadiness } from "./latexVisualTestReadiness";
import { clearVisualDraft } from "./visualDrafts";
import { clearTypingDraft } from "./visualTyping";

vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

const KEY = "opening-typing";
const REOPENED = "opening-typing-reopened";

/** A state wait bounded by the test's own budget: a slow machine takes longer, never wrongly. */
const within = (context: TestContext) => ({ timeout: context.task.timeout });

/** Mounts Visual on `source` and returns once its first blocks show. */
async function mountVisual(source: string, context: TestContext, key = KEY) {
  await page.viewport(1000, 800);
  const shown = { source };
  function Harness() {
    const [value, setValue] = useState(source);
    const owner = useLatexVisualTestOwner(value);
    return (
      <LatexVisualEditor
        draftKey={key}
        fileRevision="r1"
        source={value}
        sourceSnapshot={owner.snapshot}
        disabled={false}
        onEditingChange={() => {}}
        onOpenSource={() => {}}
        onEdit={(request) => {
          const outcome = owner.edit(request);
          if (outcome.accepted) {
            shown.source = outcome.snapshot.source;
            setValue(outcome.snapshot.source);
          }
          return outcome;
        }}
      />
    );
  }
  const container = document.createElement("div");
  container.style.cssText = "display:flex;flex-direction:column;width:1000px;height:800px";
  document.body.append(container);
  const screen = await render(<Harness />, { container, router: false });
  let editor: Editor | null = null;
  await expect
    .poll(() => {
      editor = readMountedLatexVisualTestEditor(screen.container);
      return editor?.view.dom.querySelector(":scope > p") ?? null;
    }, within(context))
    .not.toBeNull();
  return {
    editor: editor!,
    shown,
    container: screen.container,
    [Symbol.asyncDispose]: async () => {
      await screen[Symbol.asyncDispose]();
      clearVisualDraft(key);
      clearTypingDraft(key);
    },
  };
}

// Inline math makes each slice cost more, so loading lasts several frames.
const LINES = String.raw`\documentclass{article}
\title{Lines}
\begin{document}
\maketitle
${Array.from(
  { length: 1200 },
  (_, line) =>
    `Line${String(line).padStart(4, "0")} alpha beta gamma. $x_{1}$ ${"text ".repeat(15)}end.`,
).join("\n\n")}
\end{document}
`;

/** Whether the document was still loading when the first key or press reached the page. */
function loadingAtFirstInput(view: EditorView) {
  const seen: boolean[] = [];
  const record = () => {
    if (seen.length === 0) seen.push(view.dom.hasAttribute("data-latex-loading"));
  };
  for (const type of ["keydown", "mousedown"]) window.addEventListener(type, record, true);
  return {
    get loading() {
      return seen[0];
    },
    [Symbol.dispose]: () => {
      for (const type of ["keydown", "mousedown"]) window.removeEventListener(type, record, true);
    },
  };
}

/** A long document, still loading. */
async function mountLoading(context: TestContext) {
  const mounted = await mountVisual(LINES, context);
  expect(mounted.editor.view.dom.hasAttribute("data-latex-loading")).toBe(true);
  return mounted;
}

/**
 * Reopens a long document where it was read, 60 % down, and scrolls to the top
 * of the loaded slice while the blocks above it are still missing.
 */
async function reopenMidway(context: TestContext) {
  {
    await using first = await mountVisual(LINES, context, REOPENED);
    const view = first.editor.view;
    await waitForLatexVisualTestReadiness(first.container, context, "first opening");
    const scroll = view.dom.closest<HTMLElement>(".scient-latex-visual-scroll")!;
    await act(() => {
      scroll.scrollTop = scroll.scrollHeight * 0.6;
      rememberLatexReadingPosition(REOPENED, view);
    });
  }
  const mounted = await mountVisual(LINES, context, REOPENED);
  const view = mounted.editor.view;
  const first = view.dom.querySelector<HTMLElement>(":scope > p")!;
  expect(view.dom.hasAttribute("data-latex-loading")).toBe(true);
  expect(first.textContent).not.toMatch(/^Line0000/);
  // The reader scrolls up, which ends the reopened position's restore.
  view.dom.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -800 }));
  view.dom.closest<HTMLElement>(".scient-latex-visual-scroll")!.scrollTop = 0;
  // The first word after the line's name, where the person points.
  const range = document.createRange();
  range.setStart(first.firstChild!, "Line0000 ".length);
  range.setEnd(first.firstChild!, "Line0000 a".length);
  const box = range.getBoundingClientRect();
  const point = { x: box.left + 1, y: box.top + box.height / 2 };
  expect(document.elementFromPoint(point.x, point.y)).toBe(first);
  const top = first.getBoundingClientRect().top;
  return { ...mounted, line: first.textContent!.slice(0, 8), point, top };
}

/** Where the paragraph that starts with `text` is drawn, once loading and layout settle. */
async function settledTop(mounted: Awaited<ReturnType<typeof reopenMidway>>, context: TestContext) {
  await waitForLatexVisualTestReadiness(mounted.container, context, "after the input");
  const paragraph = [...mounted.editor.view.dom.querySelectorAll(":scope > p")].find((element) =>
    element.textContent!.startsWith(mounted.line),
  )!;
  return paragraph.getBoundingClientRect().top;
}

// A long document shows its first pages at once and loads the rest a slice per
// frame. Before, keys typed meanwhile were dropped, and a nested field entered
// meanwhile lost focus, so the chat's type-to-focus could take the next keys.
describe("typing while a long document loads", () => {
  it("keeps keys typed into the shown pages", async (context) => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mountLoading(context);
    const view = mounted.editor.view;
    using input = loadingAtFirstInput(view);
    const box = view.dom.querySelector<HTMLElement>(":scope > p")!.getBoundingClientRect();
    await batch([...click(box.left + 2, box.top + 4), ...typing("Typed early ")]);

    await expect.poll(() => mounted.shown.source).toContain("Typed early Line0000 alpha");
    expect(input.loading).toBe(true);
    expect(view.dom.hasAttribute("data-latex-loading")).toBe(false);
    expect(mounted.editor.state.doc.childCount).toBeGreaterThan(1000);
  });

  it("drops text where the pointer is, though blocks load above it", async (context) => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await reopenMidway(context);
    const data = new DataTransfer();
    data.setData("text/plain", "XYZ");
    const drop = new DragEvent("drop", {
      bubbles: true,
      cancelable: true,
      clientX: mounted.point.x,
      clientY: mounted.point.y,
      dataTransfer: data,
    });
    const target = document.elementFromPoint(drop.clientX, drop.clientY)!;
    await act(() => target.dispatchEvent(drop));

    expect(mounted.editor.view.dom.hasAttribute("data-latex-loading")).toBe(false);
    await expect.poll(() => mounted.shown.source).toContain(`${mounted.line} XYZalpha`);
    expect(mounted.shown.source.match(/XYZ/g)).toHaveLength(1);
    // The line stays under the pointer through the layout that follows.
    expect(Math.abs((await settledTop(mounted, context)) - mounted.top)).toBeLessThan(2);
  });

  it("types where the caret is placed, though blocks load above it", async (context) => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await reopenMidway(context);
    const view = mounted.editor.view;
    await act(() => {
      const hit = view.posAtCoords({ left: mounted.point.x, top: mounted.point.y })!;
      mounted.editor.commands.setTextSelection(hit.pos);
      view.focus();
    });
    await batch(typing("XYZ"));

    await expect.poll(() => mounted.shown.source).toContain(`${mounted.line} XYZalpha`);
    expect(mounted.shown.source.match(/XYZ/g)).toHaveLength(1);
    expect(Math.abs((await settledTop(mounted, context)) - mounted.top)).toBeLessThan(2);
  });

  it("keeps focus and keys in a nested field entered meanwhile", async (context) => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mountLoading(context);
    const title = mounted.container.querySelector<HTMLTextAreaElement>(
      "textarea[aria-label='Document title']",
    )!;
    // As Tab does; a click waits for the layout to settle, which loading moves.
    await act(() => {
      title.focus();
      title.setSelectionRange(title.value.length, title.value.length);
    });
    expect(document.activeElement).toBe(title);
    await batch(typing(" revised"));
    expect(title.value).toBe("Lines revised");
    expect(document.activeElement).toBe(title);
    const box = mounted.editor.view.dom.querySelector(":scope > p")!.getBoundingClientRect();
    await batch(click(box.left + 2, box.top + 4));
    await expect.poll(() => mounted.shown.source).toContain(String.raw`\title{Lines revised}`);
  });
});
