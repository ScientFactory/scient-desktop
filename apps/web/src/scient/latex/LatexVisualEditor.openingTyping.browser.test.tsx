import "../../index.css";
import "./scient-latex.css";
import { useState } from "react";
import type { Editor } from "@tiptap/core";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vitest/browser";

import { act, render } from "../../../test/render";
import { LatexVisualEditor } from "./LatexVisualEditor";
import {
  readMountedLatexVisualTestEditor,
  stubLatexReadingFonts,
  useLatexVisualTestOwner,
} from "./latexVisualTestOwner";
import { rememberLatexReadingPosition } from "./latexReadingPosition";
import { latexBenchmarkDocument } from "./visualBenchmark/latexBenchmarkDocument";
import { clearVisualDraft } from "./visualDrafts";
import { clearTypingDraft } from "./visualTyping";

vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

const KEY = "opening-typing";
const REOPENED = "opening-typing-reopened";

/** Mounts Visual on `source` and returns once its first blocks show. */
async function mountVisual(source: string, key = KEY) {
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
    })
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

/** A long document, still loading. */
async function mountLoading() {
  const mounted = await mountVisual(latexBenchmarkDocument({ pages: 120 }));
  expect(mounted.editor.view.dom.hasAttribute("data-latex-loading")).toBe(true);
  return mounted;
}

const LINES = String.raw`\documentclass{article}
\begin{document}
${Array.from(
  { length: 1200 },
  (_, line) => `Line${String(line).padStart(4, "0")} alpha beta gamma. ${"text ".repeat(15)}end.`,
).join("\n\n")}
\end{document}
`;

/**
 * Reopens a long document where it was read, 60 % down, and scrolls to the top
 * of the loaded slice while the blocks above it are still missing.
 */
async function reopenMidway() {
  {
    await using first = await mountVisual(LINES, REOPENED);
    const view = first.editor.view;
    await expect.poll(() => view.dom.hasAttribute("data-latex-loading")).toBe(false);
    const scroll = view.dom.closest<HTMLElement>(".scient-latex-visual-scroll")!;
    await act(() => {
      scroll.scrollTop = scroll.scrollHeight * 0.6;
      rememberLatexReadingPosition(REOPENED, view);
    });
  }
  const mounted = await mountVisual(LINES, REOPENED);
  const view = mounted.editor.view;
  const first = view.dom.querySelector<HTMLElement>(":scope > p")!;
  expect(view.dom.hasAttribute("data-latex-loading")).toBe(true);
  expect(first.textContent).not.toMatch(/^Line0000/);
  view.dom.closest<HTMLElement>(".scient-latex-visual-scroll")!.scrollTop = 0;
  // The first word after the line's name, where the person points.
  const text = first.firstChild!;
  const range = document.createRange();
  range.setStart(text, "Line0000 ".length);
  range.setEnd(text, "Line0000 a".length);
  return { ...mounted, line: first.textContent!.slice(0, 8), point: range.getBoundingClientRect() };
}

// A long document shows its first pages at once and loads the rest a slice per
// frame. Before, keys typed meanwhile were dropped, and a nested field entered
// meanwhile lost focus, so the chat's type-to-focus could take the next keys.
describe("typing while a long document loads", () => {
  it("keeps keys typed into the shown pages", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mountLoading();
    const view = mounted.editor.view;
    const paragraph = view.dom.querySelector<HTMLElement>(":scope > p")!;
    const words = paragraph.textContent!.trim().split(/\s+/).slice(0, 3).join(" ");
    await userEvent.click(paragraph, { position: { x: 2, y: 4 } });
    await userEvent.keyboard("Typed early ");

    await expect.poll(() => mounted.shown.source).toContain(`Typed early ${words}`);
    expect(view.dom.hasAttribute("data-latex-loading")).toBe(false);
    expect(mounted.editor.state.doc.childCount).toBeGreaterThan(1000);
  });

  it("drops text where the pointer is, though blocks load above it", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await reopenMidway();
    const data = new DataTransfer();
    data.setData("text/plain", "XYZ");
    const drop = new DragEvent("drop", {
      bubbles: true,
      cancelable: true,
      clientX: mounted.point.left + 1,
      clientY: mounted.point.top + mounted.point.height / 2,
      dataTransfer: data,
    });
    const target = document.elementFromPoint(drop.clientX, drop.clientY)!;
    await act(() => target.dispatchEvent(drop));

    expect(mounted.editor.view.dom.hasAttribute("data-latex-loading")).toBe(false);
    await expect.poll(() => mounted.shown.source).toContain(`${mounted.line} XYZalpha`);
    expect(mounted.shown.source.match(/XYZ/g)).toHaveLength(1);
  });

  it("types where a click placed the caret, though blocks load above it", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await reopenMidway();
    const view = mounted.editor.view;
    // The click's own hit test: a real click waits for layout to settle, which loading moves.
    await act(() => {
      const hit = view.posAtCoords({ left: mounted.point.left + 1, top: mounted.point.top + 2 })!;
      mounted.editor.commands.setTextSelection(hit.pos);
      view.focus();
    });
    await userEvent.keyboard("Q");

    await expect.poll(() => mounted.shown.source).toContain(`${mounted.line} Qalpha`);
    expect(mounted.shown.source.match(/Qalpha/g)).toHaveLength(1);
  });

  it("keeps focus and keys in a nested field entered meanwhile", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mountLoading();
    const field = () =>
      mounted.container.querySelector<HTMLTextAreaElement>("textarea[aria-label='Document title']");
    // The field mounts a frame after the editor on a slow machine.
    await expect.poll(field).not.toBeNull();
    const title = field()!;
    expect(mounted.editor.view.dom.hasAttribute("data-latex-loading")).toBe(true);
    // As Tab does; a click waits for the layout to settle, which loading moves.
    await act(() => title.focus());
    expect(document.activeElement).toBe(title);
    await userEvent.keyboard(" revised");
    await userEvent.click(mounted.editor.view.dom.querySelector<HTMLElement>(":scope > p")!);
    await expect.poll(() => mounted.shown.source).toMatch(/\\title\{[^}]* revised/);
  });
});
