import "../../index.css";
import "./scient-latex.css";
import { useState } from "react";
import type { Editor } from "@tiptap/core";
import type { EditorView } from "@tiptap/pm/view";
import { describe, expect, it, vi, type TestContext } from "vite-plus/test";
import { page } from "vitest/browser";

import { act, render } from "../../../test/render";
import { createLatexEditorSourceSnapshot } from "./latexSourceEditPlan";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";
import { processVisualDocument } from "./visualProcessing";
import { LatexVisualEditor } from "./LatexVisualEditor";
import { batch, click, typing } from "./latexCdpInput.testkit";
import {
  readMountedLatexVisualTestEditor,
  stubLatexReadingFonts,
  useLatexVisualTestOwner,
} from "./latexVisualTestOwner";
import { rememberLatexReadingPosition } from "./latexReadingPosition";
import { waitForLatexVisualTestReadiness } from "./latexVisualTestReadiness";
import type { MarkdownPersistenceLease } from "../markdownEditor/persistence/markdownPersistenceRegistry";
import { SourceSessionHistory } from "./sourceSessionHistory";
import { clearVisualDraft } from "./visualDrafts";
import { clearTypingDraft } from "./visualTyping";

vi.mock(import("./latexVisualDocument"), async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, applyLatexVisualDocumentChange: vi.fn(real.applyLatexVisualDocumentChange) };
});
vi.mock(import("./visualProcessing"), { spy: true });
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));

// Hold only the loader's first scheduled slice while the browser delivers
// native input. Otherwise a busy runner can finish loading before the CDP
// press arrives. The input handler must still complete the whole document.
const opening = vi.hoisted(() => ({ hold: false }));
vi.mock(import("./latexProgressiveLoading"), async (importOriginal) => {
  const real = await importOriginal();
  return {
    ...real,
    loadLatexVisualDocument(...args: Parameters<typeof real.loadLatexVisualDocument>) {
      if (!opening.hold) return real.loadLatexVisualDocument(...args);
      using _frame = vi.spyOn(window, "requestAnimationFrame").mockReturnValueOnce(0);
      return real.loadLatexVisualDocument(...args);
    },
  };
});

const KEY = "opening-typing";
const REOPENED = "opening-typing-reopened";

/** A state wait bounded by the test's own budget: a slow machine takes longer, never wrongly. */
const within = (context: TestContext) => ({ timeout: context.task.timeout });

/** The Source pane beside Visual: its accepted edits and the history both share. */
function sourcePane(source: string) {
  const file = { documentId: "paper", path: "paper.tex" };
  let state = { draftSource: source, editVersion: 1 };
  const lease = {
    documentId: file.documentId,
    target: { relativePath: file.path },
    getSnapshot: () => state,
    getPendingInput: () => null,
  } as unknown as MarkdownPersistenceLease;
  const history = new SourceSessionHistory(lease);
  const write = (text: string) => {
    state = { draftSource: text, editVersion: state.editVersion + 1 };
  };
  return {
    history,
    write,
    owner() {
      const now = { ...file, editVersion: state.editVersion };
      return { ...now, files: [{ ...now, contents: state.draftSource }] };
    },
    type(text: string) {
      const previous = state;
      write(text);
      history.accepted(lease, previous as ReturnType<typeof lease.getSnapshot>, text);
    },
  };
}

/** Mounts Visual on `source` and returns once its first blocks show. */
async function mountVisual(
  source: string,
  context: TestContext,
  key = KEY,
  hold = true,
  pane?: ReturnType<typeof sourcePane>,
) {
  opening.hold = hold;
  await page.viewport(1000, 800);
  const shown = { source, show: (_source: string) => {} };
  function Harness() {
    const [value, setValue] = useState(source);
    const owner = useLatexVisualTestOwner(value);
    shown.show = setValue;
    return (
      <LatexVisualEditor
        draftKey={key}
        fileRevision="r1"
        source={value}
        sourceSnapshot={owner.snapshot}
        disabled={false}
        onEditingChange={() => {}}
        onOpenSource={() => {}}
        {...(pane && {
          sourceOwner: pane.owner(),
          sourceSession: pane.history,
          liveHistory: pane.history.registerHistory,
          readLiveProject: () => ({ editorSnapshot: owner.snapshot }) as never,
        })}
        onEdit={(request) => {
          // An edit from the shared history names the file it changes.
          const patches = request.edit.physical?.[0]?.patches ?? request.edit.patches;
          const { source } = request.edit;
          const outcome = owner.edit({ ...request, edit: { source, patches } });
          if (outcome.accepted) {
            pane?.write(outcome.snapshot.source);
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

// Inline math makes each slice cost more, so loading lasts several frames: past the
// opening budget, the rest of these lines loads in slices.
const LINE_COUNT = 200;
const LINES = String.raw`\documentclass{article}
\title{Lines}
\begin{document}
\maketitle
${Array.from(
  { length: LINE_COUNT },
  (_, line) =>
    `Line${String(line).padStart(4, "0")} alpha beta gamma. $x_{1}$ ${"text ".repeat(15)}end.`,
).join("\n\n")}
\end{document}
`;

const INPUTS = ["mousedown", "keydown", "drop"] as const;

/** Whether the document was still loading when the first event of each kind reached the page. */
function loadingAtInput(view: EditorView) {
  const loading: Partial<Record<(typeof INPUTS)[number], boolean>> = {};
  const hit: Partial<Record<"mousedown" | "drop", string>> = {};
  const record = (event: Event) => {
    const type = event.type as (typeof INPUTS)[number];
    if (type !== "keydown" && event.target instanceof Element)
      hit[type] ??= event.target.closest("p")?.textContent?.slice(0, 8) ?? "";
    loading[type] ??= view.dom.hasAttribute("data-latex-loading");
  };
  for (const type of INPUTS) window.addEventListener(type, record, true);
  return {
    loading,
    hit,
    [Symbol.dispose]: () => {
      for (const type of INPUTS) window.removeEventListener(type, record, true);
    },
  };
}

/** A long document, still loading. */
async function mountLoading(context: TestContext, pane?: ReturnType<typeof sourcePane>) {
  const mounted = await mountVisual(LINES, context, KEY, true, pane);
  expect(mounted.editor.view.dom.hasAttribute("data-latex-loading")).toBe(true);
  return mounted;
}

/**
 * Reopens a long document where it was read, 60 % down, and scrolls to the top
 * of the loaded slice while the blocks above it are still missing. `drawn` waits
 * for the browser to draw the pointed line and those above it, as a person does:
 * until then their heights are estimates, and the line moves from under the point.
 */
async function reopenMidway(context: TestContext, { drawn = false } = {}) {
  {
    // Loaded, not laid out: the remembered block is what matters, not its formulas' previews.
    await using first = await mountVisual(LINES, context, REOPENED, false);
    const view = first.editor.view;
    await expect
      .poll(() => view.dom.hasAttribute("data-latex-loading"), within(context))
      .toBe(false);
    const scroll = view.dom.closest<HTMLElement>(".scient-latex-visual-scroll")!;
    await act(() => {
      scroll.scrollTop = scroll.scrollHeight * 0.6;
      rememberLatexReadingPosition(REOPENED, view);
    });
  }
  const mounted = await mountVisual(LINES, context, REOPENED);
  const view = mounted.editor.view;
  const first = view.dom.querySelectorAll<HTMLElement>(":scope > p")[3]!;
  expect(view.dom.hasAttribute("data-latex-loading")).toBe(true);
  expect(view.dom.querySelector(":scope > p")!.textContent).not.toMatch(/^Line0000/);
  // The reader scrolls up, which ends the reopened position's restore.
  view.dom.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -800 }));
  view.dom.closest<HTMLElement>(".scient-latex-visual-scroll")!.scrollTop = 0;
  if (drawn)
    await expect
      .poll(
        () =>
          [...view.dom.querySelectorAll(":scope > p")]
            .slice(0, 4)
            .every((line) =>
              line.firstElementChild!.checkVisibility({ contentVisibilityAuto: true }),
            ),
        within(context),
      )
      .toBe(true);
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
  it("keeps an opening parse through owner changes but restarts for new declarations", async (context) => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    const source = "A paragraph. ".repeat(1000);
    const cancel = vi.fn();
    const process = vi.mocked(processVisualDocument);
    process.mockImplementation(() => cancel);
    const show = (setup: string) => (
      <LatexVisualEditor
        draftKey="loading-book"
        fileRevision="r1"
        source={source}
        sourceSnapshot={createLatexEditorSourceSnapshot(source, null, setup)}
        disabled={false}
        onEditingChange={() => {}}
        onOpenSource={() => {}}
        onEdit={() => ({ accepted: false, reason: "unavailable" })}
      />
    );
    try {
      await using screen = await render(show(""), { router: false });
      expect(process).toHaveBeenCalledOnce();
      await screen.rerender(show(""));
      expect(cancel).not.toHaveBeenCalled();
      const declarations = "\\usepackage{amsmath}";
      await screen.rerender(show(declarations));
      expect(cancel).toHaveBeenCalledOnce();
      expect(process).toHaveBeenCalledTimes(2);
      await screen.rerender(show(declarations));
      const deliver = process.mock.calls[1]![1];
      await act(() =>
        deliver({
          kind: "project",
          projection: projectLatexVisualDocument(source, 0, declarations),
        }),
      );
      await expect
        .poll(
          () => readMountedLatexVisualTestEditor(screen.container)?.state.doc.textContent,
          within(context),
        )
        .toBe(source.trim());
    } finally {
      process.mockReset();
    }
  });

  it("checks heading numbering once the document is whole and again only when the plan changes", async (context) => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    const source = LINES.replace(
      "\\maketitle",
      "\\section{Alpha}\\label{s}\n\nSee \\ref{s}.\n\n\\section{Beta}",
    );
    const planner = vi.mocked(applyLatexVisualDocumentChange);
    planner.mockClear();
    await using mounted = await mountVisual(source, context, "opening-heading", false);
    const { editor } = mounted;
    const { view } = editor;
    await expect
      .poll(() => view.dom.hasAttribute("data-latex-loading"), within(context))
      .toBe(false);
    expect(view.state.selection.$from.parent.textContent).toBe("Alpha");
    const checks = () =>
      planner.mock.calls.flatMap(([, , doc], i) =>
        doc.content?.some((node) => node.type === "heading" && node.attrs?.unnumbered)
          ? [{ blocks: doc.content.length, allowed: planner.mock.results[i]!.value !== null }]
          : [],
      );
    const blocks = view.state.doc.childCount;
    await expect.poll(checks).toEqual([{ blocks, allowed: false }]);
    await act(() => {
      editor.commands.setTextSelection(2);
      view.dispatch(view.state.tr.setMeta("toolbar", true));
    });
    expect(checks()).toEqual([{ blocks, allowed: false }]);
    let beta = 0;
    view.state.doc.forEach((node, offset) => {
      if (node.textContent === "Beta") beta = offset + 1;
    });
    await act(() => editor.commands.setTextSelection(beta));
    expect(checks()).toEqual([
      { blocks, allowed: false },
      { blocks, allowed: true },
    ]);
    await act(() => view.dispatch(view.state.tr.insertText("New ")));
    expect(view.state.selection.$from.parent.textContent).toBe("New Beta");
    expect(checks().length).toBeGreaterThan(2);
    expect(checks().at(-1)).toEqual({ blocks, allowed: true });
  });

  it("keeps keys typed into the shown pages", async (context) => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await mountLoading(context);
    const view = mounted.editor.view;
    using input = loadingAtInput(view);
    const box = view.dom.querySelector<HTMLElement>(":scope > p")!.getBoundingClientRect();
    await batch([...click(box.left + 2, box.top + 4), ...typing("Typed early ")]);

    await expect.poll(() => mounted.shown.source).toContain("Typed early Line0000 alpha");
    // The press and the first key both meet the loading document; the key ends loading.
    expect(input.loading).toEqual({ mousedown: true, keydown: true });
    expect(view.dom.hasAttribute("data-latex-loading")).toBe(false);
    // Every line, and the title.
    expect(mounted.editor.state.doc.childCount).toBe(LINE_COUNT + 1);
  });

  it("undoes and redoes a character typed in Source", async (context) => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    const pane = sourcePane(LINES);
    await using mounted = await mountLoading(context, pane);
    const typed = LINES.replace("Line0000 alpha", "Line0000 qalpha");
    await act(() => {
      pane.type(typed);
      mounted.shown.show(typed);
    });
    const { editor, shown } = mounted;
    expect(editor.state.doc.childCount).toBe(LINE_COUNT + 1);
    expect(editor.state.doc.textContent).toContain("Line0000 qalpha");

    await act(() => expect(pane.history.replay(false)).toBe(true));
    expect(shown.source).toBe(LINES);
    expect(editor.state.doc.textContent).toContain("Line0000 alpha");
    await act(() => expect(pane.history.replay(true)).toBe(true));
    expect(shown.source).toBe(typed);
    expect(editor.state.doc.childCount).toBe(LINE_COUNT + 1);
  });

  /** Drops `XYZ` at the pointed word of a reopened, still loading document. */
  async function dropMidway(mounted: Awaited<ReturnType<typeof reopenMidway>>) {
    using input = loadingAtInput(mounted.editor.view);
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
    expect(input.loading).toEqual({ drop: true });
    expect(input.hit.drop).toBe(mounted.line);
    expect(mounted.editor.view.dom.hasAttribute("data-latex-loading")).toBe(false);
    await expect.poll(() => mounted.shown.source).toContain(`${mounted.line} XYZalpha`);
    expect(mounted.shown.source.match(/XYZ/g)).toHaveLength(1);
  }

  it("drops text at the pointed line and keeps it in place, though blocks load above it", async (context) => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await reopenMidway(context);
    await dropMidway(mounted);
    expect(Math.abs((await settledTop(mounted, context)) - mounted.top)).toBeLessThan(2);
  });

  it("places the caret where a click points in a line the browser has not drawn yet", async (context) => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await reopenMidway(context, { drawn: true });
    // The browser skips blocks it has yet to draw. Hold these in that state.
    const undrawn = document.createElement("style");
    undrawn.textContent =
      ".scient-latex-visual-document > p:not([data-latex-measure]) { content-visibility: hidden; }";
    document.head.append(undrawn);
    using _undrawn = { [Symbol.dispose]: () => undrawn.remove() };
    const line = document.elementFromPoint(mounted.point.x, mounted.point.y)!;
    expect(line.textContent).toMatch(new RegExp(`^${mounted.line}`));
    await batch(click(mounted.point.x, mounted.point.y));
    const caret = document.getSelection()!;
    expect(line.contains(caret.anchorNode)).toBe(true);
    expect(caret.anchorOffset).toBe("Line0000 ".length);
  });

  it("types where a click placed the caret, though blocks load above it", async (context) => {
    using _fonts = { [Symbol.dispose]: stubLatexReadingFonts() };
    await using mounted = await reopenMidway(context, { drawn: true });
    using input = loadingAtInput(mounted.editor.view);
    await batch([...click(mounted.point.x, mounted.point.y), ...typing("XYZ")]);

    await expect.poll(() => mounted.shown.source).toContain(`${mounted.line} XYZalpha`);
    // The press and the first key both meet the loading document; the key ends loading.
    expect(input.loading).toEqual({ mousedown: true, keydown: true });
    expect(input.hit.mousedown).toBe(mounted.line);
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
