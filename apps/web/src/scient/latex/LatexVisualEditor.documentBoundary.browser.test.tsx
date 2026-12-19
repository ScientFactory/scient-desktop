import type { Editor } from "@tiptap/core";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp } from "vitest/browser";

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

import { isMacPlatform } from "~/lib/utils";
import "../../index.css";
import "./scient-latex.css";
import { pagedLayoutSettled } from "./latexPagedGeometry";
import { mathReadingPreviewReady } from "./mathReadingPreview";
import { article, caretAfter, mountVisual } from "./latexVisualBrowser.testkit";
import { holdLatexReadingFonts, stubLatexReadingFonts } from "./latexVisualTestOwner";

/** Inline formulas render after the text: the page grows under a reader who has already moved. */
const paragraph = (k: number) =>
  `Paragraph ${k} ${Array.from({ length: 60 }, (_, i) => (i % 13 === 5 ? `$x_{${k}}^{${i}}$` : `word${(k + i) % 50}`)).join(" ")} ends ${k}.`;
const equation = (k: number) => `\\begin{equation}\nx_{${k}} = \\frac{1}{${k}}\n\\end{equation}`;
/** Starts with the title block, which has no caret position; ends with an equation unless `closing`. */
const paper = (sections: number, closing = "") =>
  article(
    `\\maketitle\n\n${Array.from({ length: sections }, (_, s) =>
      [`\\section{Part ${s}}`, paragraph(s * 3), paragraph(s * 3 + 1), equation(s)].join("\n\n"),
    ).join("\n\n")}${closing && `\n\n${closing}`}`,
    "\\title{Boundary}\n\\author{A. Author}\n",
  );

/** The platform's own chord, as Chromium receives it; on a Mac the browser also names the command. */
async function boundaryKey(side: "start" | "end", shift = false) {
  const mac = isMacPlatform(navigator.platform);
  const modifiers = (mac ? 4 : 2) | (shift ? 8 : 0);
  const [key, keyCode] = mac
    ? side === "start"
      ? ["ArrowUp", 38]
      : ["ArrowDown", 40]
    : side === "start"
      ? ["Home", 36]
      : ["End", 35];
  const command = `moveTo${side === "start" ? "Beginning" : "End"}OfDocument${shift ? "AndModifySelection" : ""}`;
  const base = { key, code: key, windowsVirtualKeyCode: keyCode, modifiers };
  await cdp().send("Input.dispatchKeyEvent", {
    type: "rawKeyDown",
    ...base,
    ...(mac ? { commands: [command] } : {}),
  });
  await cdp().send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
}

const scrollerOf = (editor: Editor) =>
  editor.view.dom.closest<HTMLElement>(".scient-latex-visual-scroll")!;
/** How far the caret is outside the reading area, 0 when it is inside. */
function caretOutside(editor: Editor) {
  const box = scrollerOf(editor).getBoundingClientRect();
  const caret = editor.view.coordsAtPos(editor.state.selection.head);
  return Math.max(0, box.top - caret.top, caret.bottom - box.bottom);
}
/** The caret is in view; a failure names the side it left by and the scroll it had. */
function expectCaretInView(editor: Editor, held?: number) {
  const scroll = scrollerOf(editor);
  const box = scroll.getBoundingClientRect();
  const caret = editor.view.coordsAtPos(editor.state.selection.head);
  const side = caret.top < box.top ? "above" : "below";
  const where = `caret ${caret.top}-${caret.bottom} ${side} area ${box.top}-${box.bottom}, scrollTop ${scroll.scrollTop} of ${scroll.scrollHeight - scroll.clientHeight}${held === undefined ? "" : `, line held at ${held}`}`;
  expect(caretOutside(editor), where).toBe(0);
}
/**
 * At the next key, before the editor handles it, ends the scroll range halfway down the last line,
 * as a last block still measured by estimate does during layout: the key's scroll stops short.
 */
function shortenScrollRangeAtKey(editor: Editor) {
  const scroll = scrollerOf(editor);
  const frame = scroll.querySelector<HTMLElement>(".scient-latex-page-zoom-frame")!;
  const shorten = () => {
    const end = editor.view.coordsAtPos(textEdge(editor, "end"));
    const bottom = (end.top + end.bottom) / 2;
    frame.style.maxHeight = `${bottom - frame.getBoundingClientRect().top}px`;
    frame.style.overflowY = "clip";
    // The frame's clip margin would add its own 20px to the range.
    frame.style.overflowClipMargin = "0px";
    scroll.style.paddingBottom = "0";
  };
  scroll.addEventListener("keydown", shorten, { capture: true, once: true });
  const release = () => {
    scroll.removeEventListener("keydown", shorten, { capture: true });
    frame.style.maxHeight = "";
    frame.style.overflowY = "";
    frame.style.overflowClipMargin = "";
    scroll.style.paddingBottom = "";
  };
  return { release, [Symbol.dispose]: release };
}
function textEdge(editor: Editor, side: "start" | "end") {
  let at = -1;
  editor.state.doc.descendants((node, position) => {
    if (!node.isTextblock) return true;
    if (side === "end" || at < 0) at = position + 1 + (side === "end" ? node.content.size : 0);
    return false;
  });
  return at;
}

describe("document start and end keys", () => {
  it("reach the first and last text past a title and a closing equation", async () => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using visual = await mountVisual("browser-document-boundary", paper(3), {
      readiness: "typing",
    });
    const { editor } = visual;
    await expect.poll(() => pagedLayoutSettled(editor.view), { timeout: 15000 }).toBe(true);
    const middle = textEdge(editor, "start") + 1;
    caretAfter(editor, "Paragraph 4 word4");
    const clicked = editor.state.selection.head;
    expect(clicked).toBeGreaterThan(middle);

    await boundaryKey("start");
    await expect.poll(() => editor.state.selection.head).toBe(textEdge(editor, "start"));
    expect(scrollerOf(editor).scrollTop).toBe(0);

    await boundaryKey("end");
    await expect.poll(() => editor.state.selection.head).toBe(textEdge(editor, "end"));
    expectCaretInView(editor);

    caretAfter(editor, "Paragraph 4 word4");
    await boundaryKey("start", true);
    await expect
      .poll(() => [editor.state.selection.anchor, editor.state.selection.head])
      .toEqual([clicked, textEdge(editor, "start")]);
  });

  it("keeps the end in view through the layout that follows opening", async () => {
    // No page is laid out until the fonts are released: the key lands before all of it.
    using fonts = holdLatexReadingFonts();
    await using visual = await mountVisual(
      "browser-document-boundary-open",
      paper(40, paragraph(999)),
      {
        readiness: "typing",
      },
    );
    const { editor } = visual;
    // The key's scroll cannot show the last line whole.
    using range = shortenScrollRangeAtKey(editor);
    // The key anchors the caret's line (latexReadingAnchor) once it has moved and scrolled.
    let cutOff = 0;
    let atAnchor = "";
    let held: number | undefined;
    const anchored = (event: Event) => {
      cutOff = caretOutside(editor);
      held = (event as CustomEvent<{ top: number }>).detail.top;
      const scroll = scrollerOf(editor);
      const caret = editor.view.coordsAtPos(editor.state.selection.head);
      const box = scroll.getBoundingClientRect();
      atAnchor = `caret ${caret.top}-${caret.bottom}, area ${box.top}-${box.bottom}, scrollTop ${scroll.scrollTop} of ${scroll.scrollHeight - scroll.clientHeight}`;
    };
    editor.view.dom.addEventListener("scient-latex-reading-line", anchored, { once: true });
    using _anchored = {
      [Symbol.dispose]: () =>
        editor.view.dom.removeEventListener("scient-latex-reading-line", anchored),
    };
    editor.view.focus();
    await boundaryKey("end");
    expect(editor.state.selection.head).toBe(textEdge(editor, "end"));
    expect(pagedLayoutSettled(editor.view)).toBe(false);
    expect(cutOff, atAnchor).toBeGreaterThan(0);
    range.release();
    fonts.release();
    // Settled pages and drawn formulas: nothing is left to move the caret's line.
    await expect
      .poll(
        () =>
          pagedLayoutSettled(editor.view) &&
          [...editor.view.dom.querySelectorAll(".scient-latex-math-preview")].every(
            mathReadingPreviewReady,
          ),
        { timeout: 30000 },
      )
      .toBe(true);
    expectCaretInView(editor, held);
    expect(editor.state.selection.head).toBe(textEdge(editor, "end"));
  });
});
