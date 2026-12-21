// Scient's Pierre patch: an editor whose caret is on a row the virtualizer has not rendered (the
// view was scrolled away from it) still takes focus, keeps the caret and the scroll where they
// are, and edits at the caret. Keys the browser would move its own caret with reveal the editor's
// caret instead of starting from wherever the browser put its caret.
import { queueRender } from "@pierre/diffs";
import { EditProvider, File, Virtualizer } from "@pierre/diffs/react";
import { Editor, type EditorFactory } from "@pierre/diffs/edit";
import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vitest/browser";

import { render } from "../test/render";

type FileEditor = Editor<"file", undefined, undefined>;

const LINES = 2_000;
const SOURCE = Array.from({ length: LINES }, (_, line) => `line${line} text`).join("\n") + "\n";
// "line0 text": the caret sits after "line" on the first line.
const CARET = { line: 0, character: 4 };

const createEditor: EditorFactory<undefined, undefined> = (type, options, editStateKey) =>
  new Editor(type, options, editStateKey);

/**
 * Resolves once Pierre's own render queue has run `count` more passes. The editor's queued focus
 * requests, row renders and focus restores all run in that queue, so work queued before this call
 * has run (or been cancelled) by the time it resolves. Used to check nothing changes afterwards.
 */
async function pierreRenderPasses(count = 3) {
  for (let i = 0; i < count; i++) {
    await new Promise<void>((resolve) => queueRender(() => resolve()));
  }
}

/** Mounts a virtualized editable file the way the file panel does, for one test. */
async function mount() {
  let attached!: (editor: FileEditor) => void;
  const editorReady = new Promise<FileEditor>((resolve) => {
    attached = resolve;
  });
  const screen = await render(
    <>
      <button type="button">Toolbar</button>
      <div
        data-testid="offscreen-caret-host"
        style={{ display: "flex", flexDirection: "column", width: 640, height: 320 }}
      >
        <EditProvider createEditor={createEditor}>
          <Virtualizer
            style={{ flex: 1, minHeight: 0, overflow: "auto" }}
            config={{ overscrollSize: 200, intersectionObserverMargin: 200 }}
          >
            <File<undefined>
              file={{ name: "source.md", contents: SOURCE }}
              edit
              editorOptions={{ onAttach: (editor) => attached(editor as FileEditor) }}
              options={{ disableFileHeader: true }}
            />
          </Virtualizer>
        </EditProvider>
      </div>
    </>,
    { router: false, locale: false },
  );
  const editor = await editorReady;
  const toolbar = screen.container.querySelector("button")!;
  const host = screen.container.querySelector<HTMLElement>('[data-testid="offscreen-caret-host"]')!;
  // The Virtualizer's own root is the scrolling viewport.
  const viewport = host.firstElementChild as HTMLElement;
  const shadowRoot = () => host.querySelector("diffs-container")!.shadowRoot!;
  const content = () =>
    shadowRoot().querySelector<HTMLElement>('[data-content][contenteditable="true"]')!;
  const rowShown = (line: number) =>
    shadowRoot().querySelector(`[data-line="${line + 1}"]`) !== null;
  const contentFocused = () => shadowRoot().activeElement === content();
  await expect.poll(() => content() !== null && rowShown(0)).toBe(true);
  return {
    editor,
    toolbar,
    viewport,
    content,
    rowShown,
    contentFocused,
    caret: () => editor.getViewState().selections?.at(-1),
    lineText: (line: number) => editor.getText().split("\n")[line],
    [Symbol.asyncDispose]: () => screen[Symbol.asyncDispose](),
  };
}

type Mounted = Awaited<ReturnType<typeof mount>>;

/**
 * Leaves the caret on the first line, moves focus to a toolbar and scrolls to the end, so the
 * caret's row is no longer rendered. Then activates the editor as the Markdown Source view does.
 */
async function activateWithOffscreenCaret(view: Mounted) {
  view.editor.setViewState({
    selections: [{ start: CARET, end: CARET, direction: 0 }],
  });
  view.content().focus();
  view.toolbar.focus();
  view.viewport.scrollTop = view.viewport.scrollHeight;
  await expect.poll(() => view.rowShown(0)).toBe(false);
  await expect.poll(() => view.rowShown(LINES - 1)).toBe(true);
  const scrollTop = view.viewport.scrollTop;
  // Activate twice, the way switching views back and forth does; the second is what regressed.
  for (let i = 0; i < 2; i++) {
    view.toolbar.focus();
    view.editor.setViewState({
      selections: [{ start: CARET, end: CARET, direction: 0 }],
      view: { scrollLeft: 0, scrollTop },
    });
    view.editor.focus({ preventScroll: true });
    expect(view.contentFocused()).toBe(true);
    await pierreRenderPasses();
    expect(view.contentFocused()).toBe(true);
  }
  expect(view.viewport.scrollTop).toBe(scrollTop);
  expect(view.rowShown(0)).toBe(false);
  expect(view.caret()).toMatchObject({ start: CARET, end: CARET });
  return scrollTop;
}

describe("Pierre editor with its caret on an unrendered row", () => {
  it("takes focus at once and keeps the caret and the scroll", async () => {
    await using view = await mount();
    const scrollTop = await activateWithOffscreenCaret(view);
    await pierreRenderPasses(6);
    expect(view.contentFocused()).toBe(true);
    expect(view.viewport.scrollTop).toBe(scrollTop);
    expect(view.caret()).toMatchObject({ start: CARET, end: CARET });
  });

  it("types, deletes and breaks the line at the caret", async () => {
    await using view = await mount();
    await activateWithOffscreenCaret(view);
    await userEvent.keyboard("X");
    expect(view.lineText(0)).toBe("lineX0 text");
    await userEvent.keyboard("{Backspace}{Backspace}");
    expect(view.lineText(0)).toBe("lin0 text");
    await userEvent.keyboard("{Enter}");
    expect(view.lineText(0)).toBe("lin");
    expect(view.lineText(1)).toBe("0 text");
    expect(view.editor.getText().split("\n")).toHaveLength(LINES + 2);
    // Each edit reveals the caret.
    await expect.poll(() => view.rowShown(1)).toBe(true);
  });

  it("pastes at the caret", async () => {
    await using view = await mount();
    await activateWithOffscreenCaret(view);
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "PASTED");
    view.content().dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData,
        bubbles: true,
        composed: true,
        cancelable: true,
      }),
    );
    expect(view.lineText(0)).toBe("linePASTED0 text");
  });

  it("moves and extends the selection from the caret", async () => {
    await using view = await mount();
    await activateWithOffscreenCaret(view);
    await userEvent.keyboard("{ArrowRight}");
    expect(view.caret()).toMatchObject({ start: { line: 0, character: 5 } });
    await userEvent.keyboard("{Shift>}{ArrowRight}{ArrowDown}{/Shift}");
    expect(view.caret()).toMatchObject({
      start: { line: 0, character: 5 },
      end: { line: 1, character: 6 },
    });
    await expect.poll(() => view.rowShown(1)).toBe(true);
    expect(view.editor.getText()).toBe(SOURCE);
  });

  it("keeps the caret on Escape", async () => {
    await using view = await mount();
    await activateWithOffscreenCaret(view);
    await userEvent.keyboard("{Escape}");
    expect(view.caret()).toMatchObject({ start: CARET, end: CARET });
    expect(view.contentFocused()).toBe(true);
    expect(view.editor.getText()).toBe(SOURCE);
  });

  it("reveals the caret for a key the browser would move its own caret with", async () => {
    await using view = await mount();
    await activateWithOffscreenCaret(view);
    await userEvent.keyboard("{PageDown}");
    // Not moved from wherever the browser put its caret: still the editor's caret, now shown.
    expect(view.caret()).toMatchObject({ start: CARET, end: CARET });
    await expect.poll(() => view.rowShown(0)).toBe(true);
    expect(view.contentFocused()).toBe(true);
    // Once shown, the browser's caret is the editor's, and native selection sync resumes.
    await expect
      .poll(() => {
        const selection = view.content().getRootNode() as ShadowRoot & {
          getSelection?: () => Selection | null;
        };
        return selection.getSelection?.()?.focusNode?.textContent?.startsWith("line0") ?? false;
      })
      .toBe(true);
    await userEvent.keyboard("{Shift>}{PageDown}{/Shift}");
    await expect.poll(() => view.caret()?.end.line ?? 0).toBeGreaterThan(0);
    expect(view.caret()?.start).toEqual(CARET);
    expect(view.editor.getText()).toBe(SOURCE);
  });

  it("does not take focus back after the author moves it elsewhere", async () => {
    await using view = await mount();
    const scrollTop = await activateWithOffscreenCaret(view);
    view.toolbar.focus();
    // A render that replaces rows (scrolling) must not restore focus the author moved away.
    view.viewport.scrollTop = scrollTop - 400;
    await pierreRenderPasses(6);
    expect(document.activeElement).toBe(view.toolbar);
    expect(view.contentFocused()).toBe(false);
  });

  it("does not take focus back after a caret reveal settles", async () => {
    await using view = await mount();
    await activateWithOffscreenCaret(view);
    await userEvent.keyboard("{PageDown}");
    view.toolbar.focus();
    await expect.poll(() => view.rowShown(0)).toBe(true);
    await pierreRenderPasses(6);
    expect(document.activeElement).toBe(view.toolbar);
  });

  it("leaves focus moved away before a pending focus of a shown caret lands", async () => {
    await using view = await mount();
    view.editor.setViewState({ selections: [{ start: CARET, end: CARET, direction: 0 }] });
    view.toolbar.focus();
    view.editor.focus({ preventScroll: true });
    view.toolbar.focus();
    await pierreRenderPasses(6);
    expect(document.activeElement).toBe(view.toolbar);
  });

  it("still places the browser's caret at a shown caret", async () => {
    await using view = await mount();
    view.editor.setViewState({ selections: [{ start: CARET, end: CARET, direction: 0 }] });
    view.toolbar.focus();
    view.editor.focus({ preventScroll: true });
    await expect.poll(() => view.contentFocused()).toBe(true);
    await userEvent.keyboard("Y");
    expect(view.lineText(0)).toBe("lineY0 text");
  });
});
