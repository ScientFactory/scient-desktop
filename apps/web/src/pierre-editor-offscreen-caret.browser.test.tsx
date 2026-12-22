// Scient's Pierre patch: an editor whose caret is on a row the virtualizer has not rendered (the
// view was scrolled away from it) still takes focus, keeps the caret and the scroll where they
// are, and edits at the caret. Keys the browser would move its own caret with reveal the editor's
// caret instead of starting from wherever the browser put its caret.
import { queueRender } from "@pierre/diffs";
import { EditProvider, File, Virtualizer } from "@pierre/diffs/react";
import { Editor, type EditorFactory } from "@pierre/diffs/edit";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";

import { render, stubGlobal } from "../test/render";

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
    /** A real mouse click on a shown row, right of its text: the browser puts its caret at the row's end. */
    async clickRowEnd(line: number, options: { shift?: boolean } = {}) {
      const row = content().querySelector<HTMLElement>(`[data-line="${line + 1}"]`);
      expect(row, `row ${line} is shown`).not.toBeNull();
      if (options.shift) await userEvent.keyboard("{Shift>}");
      await userEvent.click(page.elementLocator(row!), { position: { x: 300, y: 6 } });
      if (options.shift) await userEvent.keyboard("{/Shift}");
    },
    /** A mouse press or release on a shown row, dispatched without the browser moving its selection. */
    press(type: "pointerdown" | "pointerup", line: number) {
      const row = content().querySelector<HTMLElement>(`[data-line="${line + 1}"]`)!;
      row.dispatchEvent(
        new PointerEvent(type, {
          pointerType: "mouse",
          pointerId: 1,
          button: 0,
          buttons: type === "pointerdown" ? 1 : 0,
          bubbles: true,
          composed: true,
          cancelable: true,
        }),
      );
    },
    /** Selects in the browser, as the browser does for a press: the end of `line`'s text. */
    selectRowEnd(line: number) {
      const row = content().querySelector<HTMLElement>(`[data-line="${line + 1}"]`)!;
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      let text = walker.nextNode();
      while (text !== null && !text.textContent?.startsWith(`line${line} `))
        text = walker.nextNode();
      expect(text, `row ${line} has its text`).not.toBeNull();
      const end = text!.textContent!.length;
      document.getSelection()!.setBaseAndExtent(text!, end, text!, end);
    },
    /** Scrolls the viewport and waits until `line` is shown and the caret's first row is not. */
    async scrollTo(fraction: number, line: number) {
      // Let the caret reveal that follows an edit finish first, as it does before an author scrolls.
      await pierreRenderPasses();
      viewport.scrollTop = Math.round((viewport.scrollHeight - viewport.clientHeight) * fraction);
      await expect.poll(() => rowShown(line)).toBe(true);
      await pierreRenderPasses();
    },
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

// After scrolling, a click could move the browser's caret while typing still landed
// at the editor's earlier caret.
describe("Pierre editor after the author scrolls it", () => {
  it("types at each place the author clicks after scrolling", async () => {
    await using view = await mount();
    await view.clickRowEnd(0);
    await userEvent.keyboard("A");
    expect(view.lineText(0)).toBe("line0 textA");
    await view.scrollTo(1, LINES - 10);
    expect(view.rowShown(0)).toBe(false);
    await view.clickRowEnd(LINES - 10);
    await userEvent.keyboard("B");
    expect(view.lineText(LINES - 10)).toBe(`line${LINES - 10} textB`);
    await view.scrollTo(0.5, 1_000);
    expect(view.rowShown(LINES - 10)).toBe(false);
    await view.clickRowEnd(1_000);
    await userEvent.keyboard("C");
    expect(view.lineText(1_000)).toBe("line1000 textC");
    expect(view.lineText(0)).toBe("line0 textA");
    expect(view.lineText(LINES - 10)).toBe(`line${LINES - 10} textB`);
  });

  it("types where the author clicks after the editor was activated with an offscreen caret", async () => {
    await using view = await mount();
    await activateWithOffscreenCaret(view);
    await view.clickRowEnd(LINES - 5);
    await userEvent.keyboard("D");
    expect(view.lineText(LINES - 5)).toBe(`line${LINES - 5} textD`);
    expect(view.lineText(0)).toBe("line0 text");
  });

  it("replaces a selection the author makes after scrolling", async () => {
    await using view = await mount();
    await view.clickRowEnd(0);
    await view.scrollTo(1, LINES - 10);
    await view.clickRowEnd(LINES - 10);
    await view.clickRowEnd(LINES - 8, { shift: true });
    await expect
      .poll(() => view.caret())
      .toMatchObject({
        start: { line: LINES - 10, character: `line${LINES - 10} text`.length },
        end: { line: LINES - 8, character: `line${LINES - 8} text`.length },
      });
    await userEvent.keyboard("S");
    expect(view.lineText(LINES - 10)).toBe(`line${LINES - 10} textS`);
    expect(view.lineText(LINES - 9)).toBe(`line${LINES - 7} text`);
    expect(view.lineText(0)).toBe("line0 text");
  });

  it("keeps the caret when the author clicks where it already is and then scrolls", async () => {
    await using view = await mount();
    await view.clickRowEnd(0);
    await expect.poll(() => view.caret()).toMatchObject({ start: { line: 0, character: 10 } });
    // The second click leaves the browser's selection as it is, so no selectionchange follows it.
    await view.clickRowEnd(0);
    await view.scrollTo(1, LINES - 10);
    await view.scrollTo(0.5, 1_000);
    expect(view.caret()).toMatchObject({
      start: { line: 0, character: 10 },
      end: { line: 0, character: 10 },
    });
    await userEvent.keyboard("F");
    expect(view.lineText(0)).toBe("line0 textF");
  });

  it("moves with an arrow key from where the author clicked after scrolling", async () => {
    await using view = await mount();
    await view.clickRowEnd(0);
    await view.scrollTo(1, LINES - 10);
    await view.clickRowEnd(LINES - 10);
    await userEvent.keyboard("{ArrowUp}E");
    expect(view.lineText(LINES - 11)).toBe(`line${LINES - 11} textE`);
    expect(view.lineText(0)).toBe("line0 text");
  });

  it("waits for each press's own selection when two presses share a frame", async () => {
    await using view = await mount();
    await view.clickRowEnd(0);
    await view.scrollTo(1, LINES - 10);
    // The first press ends without its selectionchange; its release queues a cleanup for the next
    // frame. A second press starts in the same frame, and that cleanup must leave it waiting.
    view.press("pointerdown", LINES - 12);
    view.press("pointerup", LINES - 12);
    view.press("pointerdown", LINES - 10);
    await pierreRenderPasses(1);
    view.press("pointerup", LINES - 10);
    // The second press's selection arrives after its release, as it does for a quick click.
    view.selectRowEnd(LINES - 10);
    await expect
      .poll(() => view.caret())
      .toMatchObject({
        start: { line: LINES - 10, character: `line${LINES - 10} text`.length },
      });
    await userEvent.keyboard("G");
    expect(view.lineText(LINES - 10)).toBe(`line${LINES - 10} textG`);
    expect(view.lineText(0)).toBe("line0 text");
  });

  it("reads the selection a key makes while a focus request is still pending", async () => {
    await using view = await mount();
    await view.clickRowEnd(0);
    await pierreRenderPasses();
    // Hold Pierre's frames so the focus request below cannot finish before the key arrives.
    const held: FrameRequestCallback[] = [];
    {
      using _frames = stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
        held.push(callback);
        return held.length;
      });
      view.editor.focus({ preventScroll: true });
      await userEvent.keyboard("{Shift>}{PageDown}{/Shift}");
    }
    // Run the held frames as a frame would, with the frame's time.
    for (const callback of held.splice(0)) callback(Number(document.timeline.currentTime ?? 0));
    await expect.poll(() => view.caret()?.end.line ?? 0).toBeGreaterThan(0);
    expect(view.caret()?.start).toEqual({ line: 0, character: 10 });
    expect(view.editor.getText()).toBe(SOURCE);
  });

  it("keeps a keyboard selection when the echo of the editor's own caret write arrives late", async () => {
    await using view = await mount();
    await view.clickRowEnd(0);
    await pierreRenderPasses();
    const held: FrameRequestCallback[] = [];
    {
      using _frames = stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
        held.push(callback);
        return held.length;
      });
      // The editor writes its caret to the browser and waits a frame to finish focusing.
      view.editor.focus({ preventScroll: true });
      await userEvent.keyboard("{Shift>}{ArrowDown}{/Shift}");
    }
    for (const callback of held.splice(0)) callback(Number(document.timeline.currentTime ?? 0));
    await pierreRenderPasses();
    const extended = { start: { line: 0, character: 10 }, end: { line: 1, character: 10 } };
    expect(view.caret()).toMatchObject(extended);
    // Under load the selectionchange for that write can arrive only now; the browser's selection
    // is still the caret the editor wrote, which the author has since extended.
    document.dispatchEvent(new Event("selectionchange"));
    await pierreRenderPasses();
    expect(view.caret()).toMatchObject(extended);
    await userEvent.keyboard("H");
    expect(view.lineText(0)).toBe("line0 textH");
    expect(view.lineText(1)).toBe("line2 text");
  });
});
