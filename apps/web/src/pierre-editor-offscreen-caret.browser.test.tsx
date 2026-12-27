// Scient's Pierre patch: an editor whose caret is on a row the virtualizer has not rendered (the
// view was scrolled away from it) still takes focus, keeps the caret and the scroll where they
// are, and edits at the caret. Keys the browser would move its own caret with reveal the editor's
// caret instead of starting from wherever the browser put its caret.
import {
  getResolvedOrResolveTheme,
  parseDiffFromFile,
  queueRender,
  registerCustomTheme,
} from "@pierre/diffs";
import { EditProvider, File, FileDiff, Virtualizer } from "@pierre/diffs/react";
import { Editor, type EditorFactory } from "@pierre/diffs/edit";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";

import { render, stubGlobal } from "../test/render";

type FileEditor = Editor<"file", undefined, undefined>;

const LINES = 2_000;
const SOURCE = Array.from({ length: LINES }, (_, line) => `line${line} text`).join("\n") + "\n";
// "line0 text": the caret sits after "line" on the first line.
const CARET = { line: 0, character: 4 };

type Pointer = { readonly pointerType: "mouse" | "touch" | "pen"; readonly pointerId: number };
const MOUSE: Pointer = { pointerType: "mouse", pointerId: 1 };
const TOUCH: Pointer = { pointerType: "touch", pointerId: 7 };
const PEN: Pointer = { pointerType: "pen", pointerId: 9 };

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

/** Keeps selectionchange from the editor until released, when the latest one arrives. */
function holdSelectionChanges() {
  const hold = new AbortController();
  window.addEventListener("selectionchange", (event) => event.stopImmediatePropagation(), {
    capture: true,
    signal: hold.signal,
  });
  return {
    release() {
      hold.abort();
      document.dispatchEvent(new Event("selectionchange"));
    },
    [Symbol.dispose]: () => hold.abort(),
  };
}

/**
 * Lets a test stop animation frames, including ones already requested, and run them later. Released
 * at the end too: Pierre's render queue is shared, and a frame that never runs would stop it for
 * every later test.
 */
async function holdableFrames() {
  const requestFrame = window.requestAnimationFrame.bind(window);
  let held: FrameRequestCallback[] | null = null;
  const stub = stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
    requestFrame((time) => {
      if (held === null) callback(time);
      else held.push(callback);
    }),
  );
  // Frames requested before the stub run here.
  await pierreRenderPasses();
  const release = () => {
    const callbacks = held ?? [];
    held = null;
    for (const callback of callbacks) callback(Number(document.timeline.currentTime ?? 0));
  };
  return {
    hold: () => {
      held = [];
    },
    release,
    [Symbol.dispose]() {
      release();
      stub[Symbol.dispose]();
    },
  };
}

/** Mounts a virtualized editable file the way the file panel does, for one test. */
async function mount(component: "file" | "diff" = "file") {
  let attached!: (editor: FileEditor) => void;
  const editorReady = new Promise<FileEditor>((resolve) => {
    attached = resolve;
  });
  let renders = 0;
  const shared = (theme?: string) => ({
    edit: true as const,
    editorOptions: {
      onAttach: (editor: unknown) => attached(editor as FileEditor),
      onRender: () => (renders += 1),
    },
    options: { disableFileHeader: true, ...(theme && { theme }) },
  });
  const ui = (contents: string, theme?: string) => (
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
            {component === "file" ? (
              <File<undefined> file={{ name: "source.md", contents }} {...shared(theme)} />
            ) : (
              <FileDiff<undefined>
                fileDiff={parseDiffFromFile(
                  { name: "source.md", contents: "" },
                  { name: "source.md", contents },
                )}
                {...shared(theme)}
              />
            )}
          </Virtualizer>
        </EditProvider>
      </div>
    </>
  );
  const screen = await render(ui(SOURCE), { router: false, locale: false });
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
  const rowText = (line: number) => {
    const row = content().querySelector<HTMLElement>(`[data-line="${line + 1}"]`)!;
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    let text = walker.nextNode();
    while (text !== null && !text.textContent?.startsWith(`line${line} `)) text = walker.nextNode();
    expect(text, `row ${line} has its text`).not.toBeNull();
    return text!;
  };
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
    /**
     * A press, release or cancel on a shown row, dispatched without the browser moving its
     * selection. A mouse unless `pointer` says otherwise.
     */
    press(
      type: "pointerdown" | "pointerup" | "pointercancel",
      line: number,
      pointer: Pointer = MOUSE,
    ) {
      const row = content().querySelector<HTMLElement>(`[data-line="${line + 1}"]`)!;
      row.dispatchEvent(
        new PointerEvent(type, {
          ...pointer,
          button: 0,
          buttons: type === "pointerdown" ? 1 : 0,
          bubbles: true,
          composed: true,
          cancelable: true,
        }),
      );
    },
    /** Another pointer lifted outside the editor. */
    releaseElsewhere(pointer: Pointer) {
      toolbar.dispatchEvent(
        new PointerEvent("pointerup", {
          ...pointer,
          bubbles: true,
          composed: true,
          cancelable: true,
        }),
      );
    },
    /** The middle one of the rows the editor has rendered. */
    middleRow() {
      const lines = [...content().querySelectorAll<HTMLElement>("[data-line]")].map(
        (row) => Number(row.dataset.line) - 1,
      );
      expect(lines.length, "rows are rendered").toBeGreaterThan(0);
      return lines[Math.floor(lines.length / 2)]!;
    },
    /** Selects in the browser, as the browser does for a press: the end of `line`'s text. */
    selectRowEnd(line: number) {
      const text = rowText(line);
      const end = text.textContent!.length;
      document.getSelection()!.setBaseAndExtent(text, end, text, end);
    },
    /** Selects in the browser, as a native key does: characters `start` to `end` of `line`. */
    selectInRow(line: number, start: number, end: number) {
      const text = rowText(line);
      document.getSelection()!.setBaseAndExtent(text, start, text, end);
    },
    /** A key the editor leaves to the browser, dispatched without the browser acting on it. */
    nativeKey(init: KeyboardEventInit) {
      const event = new KeyboardEvent("keydown", {
        ...init,
        bubbles: true,
        composed: true,
        cancelable: true,
      });
      content().dispatchEvent(event);
      expect(event.defaultPrevented, `the editor leaves ${init.key} to the browser`).toBe(false);
    },
    /** A key the editor handles itself, dispatched without the browser acting on it. */
    editorKey(init: KeyboardEventInit) {
      const event = new KeyboardEvent("keydown", {
        ...init,
        bubbles: true,
        composed: true,
        cancelable: true,
      });
      content().dispatchEvent(event);
      expect(event.defaultPrevented, `the editor takes ${init.key}`).toBe(true);
    },
    /** The click a tap ends with, after the browser has put its caret where the tap was. */
    tapClick(line: number, pointer: Pointer) {
      const row = content().querySelector<HTMLElement>(`[data-line="${line + 1}"]`)!;
      row.dispatchEvent(
        new PointerEvent("click", { ...pointer, bubbles: true, composed: true, cancelable: true }),
      );
    },
    /** The beforeinput of a typed character, before any selectionchange queued so far is read. */
    typeNow(data: string) {
      content().dispatchEvent(
        new InputEvent("beforeinput", {
          inputType: "insertText",
          data,
          bubbles: true,
          composed: true,
          cancelable: true,
        }),
      );
    },
    /** Scrolls the viewport and waits until `line` is shown and the caret's first row is not. */
    async scrollTo(fraction: number, line: number) {
      // Let the caret reveal that follows an edit finish first, as it does before an author scrolls.
      await pierreRenderPasses();
      viewport.scrollTop = Math.round((viewport.scrollHeight - viewport.clientHeight) * fraction);
      await expect.poll(() => rowShown(line)).toBe(true);
      await pierreRenderPasses();
    },
    /** How often the component has handed the editor a render. */
    renders: () => renders,
    /** The component receives other contents for the same file. */
    replaceContents: (contents: string) => screen.rerender(ui(contents)),
    /** The component takes a theme whose highlighter still has to load. */
    changeTheme: (theme: string) => screen.rerender(ui(SOURCE, theme)),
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

// A touch or pen press that ends without placing a selection (a touch the browser turns into a
// scroll, a pen lifted without moving) must not leave the offscreen caret unprotected.
describe("Pierre editor after a touch or pen press", () => {
  const ROW_END = { line: 0, character: "line0 text".length };

  it("keeps protecting the caret after a touch the browser turns into a scroll", async () => {
    await using view = await mount();
    await view.clickRowEnd(0);
    await pierreRenderPasses();
    expect(view.caret()).toMatchObject({ start: ROW_END, end: ROW_END });
    view.press("pointerdown", 2, TOUCH);
    view.press("pointercancel", 2, TOUCH);
    await view.scrollTo(1, LINES - 10);
    expect(view.rowShown(0)).toBe(false);
    expect(view.caret()).toMatchObject({ start: ROW_END, end: ROW_END });
    // Page Down from an offscreen caret reveals that exact caret instead of moving the browser's.
    await userEvent.keyboard("{PageDown}");
    expect(view.caret()).toMatchObject({ start: ROW_END, end: ROW_END });
    await expect.poll(() => view.rowShown(0)).toBe(true);
    await userEvent.keyboard("T");
    expect(view.lineText(0)).toBe("line0 textT");
  });

  it("keeps an offscreen caret protected when a touch on the content is cancelled", async () => {
    await using view = await mount();
    await activateWithOffscreenCaret(view);
    view.press("pointerdown", LINES - 5, TOUCH);
    view.press("pointercancel", LINES - 5, TOUCH);
    await userEvent.keyboard("{PageDown}");
    expect(view.caret()).toMatchObject({ start: CARET, end: CARET });
    await expect.poll(() => view.rowShown(0)).toBe(true);
    expect(view.editor.getText()).toBe(SOURCE);
  });

  it("places the caret a tap selects after the touch is lifted", async () => {
    await using view = await mount();
    await activateWithOffscreenCaret(view);
    view.press("pointerdown", LINES - 5, TOUCH);
    // Rows change while the finger is down; the offscreen caret stays the editor's caret.
    await view.scrollTo(0.95, 1_900);
    expect(view.caret()).toMatchObject({ start: CARET, end: CARET });
    // The finger lifts on a row shown now (the virtualizer settles its estimated heights).
    const tapped = view.middleRow();
    view.press("pointerup", tapped, TOUCH);
    // The tap's selection arrives after the release.
    view.selectRowEnd(tapped);
    await expect
      .poll(() => view.caret())
      .toMatchObject({
        start: { line: tapped, character: `line${tapped} text`.length },
      });
    await userEvent.keyboard("P");
    expect(view.lineText(tapped)).toBe(`line${tapped} textP`);
    expect(view.lineText(0)).toBe("line0 text");
  });

  it("ends a pen press when the pen is lifted without selecting", async () => {
    await using view = await mount();
    await view.clickRowEnd(0);
    await pierreRenderPasses();
    view.press("pointerdown", 2, PEN);
    view.press("pointerup", 2, PEN);
    await view.scrollTo(1, LINES - 10);
    expect(view.caret()).toMatchObject({ start: ROW_END, end: ROW_END });
    await userEvent.keyboard("{PageDown}");
    expect(view.caret()).toMatchObject({ start: ROW_END, end: ROW_END });
    await expect.poll(() => view.rowShown(0)).toBe(true);
  });

  it("protects a caret scrolled out while a pen is held", async () => {
    await using view = await mount();
    await view.clickRowEnd(0);
    await pierreRenderPasses();
    view.press("pointerdown", 2, PEN);
    await view.scrollTo(1, LINES - 10);
    expect(view.rowShown(0)).toBe(false);
    view.press("pointerup", LINES - 10, PEN);
    await pierreRenderPasses();
    await userEvent.keyboard("{PageDown}");
    expect(view.caret()).toMatchObject({ start: ROW_END, end: ROW_END });
    await expect.poll(() => view.rowShown(0)).toBe(true);
    await userEvent.keyboard("T");
    expect(view.lineText(0)).toBe("line0 textT");
  });

  it("keeps a mouse press waiting for its selection when another pointer is lifted", async () => {
    await using view = await mount();
    await view.clickRowEnd(0);
    await view.scrollTo(1, LINES - 10);
    view.press("pointerdown", LINES - 10);
    view.releaseElsewhere(TOUCH);
    await pierreRenderPasses(1);
    view.press("pointerup", LINES - 10);
    view.selectRowEnd(LINES - 10);
    await expect
      .poll(() => view.caret())
      .toMatchObject({
        start: { line: LINES - 10, character: `line${LINES - 10} text`.length },
      });
    await userEvent.keyboard("K");
    expect(view.lineText(LINES - 10)).toBe(`line${LINES - 10} textK`);
    expect(view.lineText(0)).toBe("line0 text");
  });
});

// A mouse press or native navigation can move the selection before selectionchange fires.
// Dispatch the gesture, the browser selection and the edit in one task to force that order.
describe("Pierre editor typing right after the browser moved its selection", () => {
  async function placeCaret(view: Mounted, selections: { line: number; character: number }[]) {
    view.editor.setViewState({
      selections: selections.map((position) => ({
        start: position,
        end: position,
        direction: 0 as const,
      })),
    });
    view.editor.focus({ preventScroll: true });
    await pierreRenderPasses();
    expect(view.contentFocused()).toBe(true);
  }

  it("replaces the word Option+Shift+Right selected", async () => {
    await using view = await mount();
    await placeCaret(view, [{ line: 3, character: 6 }]);
    view.nativeKey({ key: "ArrowRight", altKey: true, shiftKey: true });
    view.selectInRow(3, 6, 10);
    view.typeNow("X");
    expect(view.lineText(3)).toBe("line3 X");
    expect(view.caret()).toMatchObject({
      start: { line: 3, character: 7 },
      end: { line: 3, character: 7 },
    });
    // The late selectionchange does not take the edit back, and typing goes on from it.
    await pierreRenderPasses();
    await userEvent.keyboard("Y");
    expect(view.lineText(3)).toBe("line3 XY");
  });

  it("types where a mouse press put the browser's caret", async () => {
    await using view = await mount();
    await placeCaret(view, [CARET]);
    view.press("pointerdown", 5);
    view.selectRowEnd(5);
    view.press("pointerup", 5);
    view.typeNow("S");
    expect(view.lineText(5)).toBe("line5 textS");
    expect(view.lineText(0)).toBe("line0 text");
    await pierreRenderPasses();
    await userEvent.keyboard("T");
    expect(view.lineText(5)).toBe("line5 textST");
  });

  // Both put the editor's own selection back in the browser.
  it.each([
    [
      "rows render",
      async (view: Mounted) => {
        const firstRow = () =>
          view.content().querySelector<HTMLElement>("[data-line]")?.dataset.line;
        const first = firstRow();
        await expect
          .poll(() => {
            view.viewport.scrollTop += 40;
            return firstRow();
          })
          .not.toBe(first);
      },
    ],
    [
      "the editor is resized",
      async (view: Mounted) => {
        const width = view.content().clientWidth;
        view.viewport.parentElement!.style.width = "500px";
        await expect.poll(() => view.content().clientWidth).toBeLessThan(width);
      },
    ],
  ])(
    "types where a mouse press put the browser's caret when %s before it is read",
    async (_, redraw) => {
      await using view = await mount();
      await view.scrollTo(0.5, 1_000);
      await placeCaret(view, [{ line: 1_000, character: 4 }]);
      // Under load the press's selectionchange can arrive only after the next render.
      using hold = holdSelectionChanges();
      view.press("pointerdown", 1_002);
      view.selectRowEnd(1_002);
      view.press("pointerup", 1_002);
      await redraw(view);
      await pierreRenderPasses();
      expect(view.rowShown(1_000) && view.rowShown(1_002)).toBe(true);
      hold.release();
      await userEvent.keyboard("U");
      expect(view.lineText(1_000)).toBe("line1000 text");
      expect(view.lineText(1_002)).toBe("line1002 textU");
    },
  );

  // The press placed the caret in the text the change starts from.
  it.each([
    [
      "an outside edit",
      "file",
      (view: Mounted) =>
        view.editor.prepareExternalEdits(SOURCE, [{ start: 0, end: 0, text: "one\ntwo\n" }])!(),
    ],
    [
      "applied edits",
      "file",
      (view: Mounted) =>
        view.editor.applyEdits([
          {
            range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
            newText: "one\ntwo\n",
          },
        ]),
    ],
    ["a replaced file", "file", (view: Mounted) => view.replaceContents("new source")],
    ["a replaced diff", "diff", (view: Mounted) => view.replaceContents("new source")],
  ] as const)(
    "keeps the caret a mouse press placed through %s before it is read",
    async (_, component, change) => {
      await using view = await mount(component);
      await placeCaret(view, [{ line: 3, character: 4 }]);
      using hold = holdSelectionChanges();
      view.press("pointerdown", 5);
      view.selectInRow(5, 3, 3);
      view.press("pointerup", 5);
      await change(view);
      await pierreRenderPasses();
      hold.release();
      await userEvent.keyboard("V");
      const text = view.editor.getText();
      expect(text.split("\n").find((line) => line.includes("V"))).toBe(
        text.startsWith("new") ? "new sourceV" : "linVe5 text",
      );
    },
  );

  // The rows still show the text from before the change, so a caret read from them would be wrong.
  it.each(["an outside edit", "a search replacement"])(
    "keeps the caret %s moved when the press was in the rows from before it",
    async (change) => {
      await using view = await mount();
      await placeCaret(view, [{ line: 5, character: 0 }]);
      using hold = holdSelectionChanges();
      const start = SOURCE.indexOf("line5 ");
      view.press("pointerdown", 5);
      view.selectInRow(5, 3, 3);
      if (change === "an outside edit") {
        view.editor.prepareExternalEdits(SOURCE, [{ start, end: start + 4, text: "" }])!();
        view.press("pointerup", 5);
      } else {
        view.press("pointerup", 5);
        view.editor.replaceSearchMatches([[start, start + 4]], {
          text: "line",
          replaceText: "",
          caseSensitive: true,
          wholeWord: false,
          regex: false,
        });
      }
      await pierreRenderPasses();
      hold.release();
      await userEvent.keyboard("W");
      expect(view.lineText(5)).toBe("W5 text");
    },
  );

  it("keeps the caret an outside edit moved when the press comes before its redraw", async () => {
    await using view = await mount();
    await placeCaret(view, [{ line: 3, character: 4 }]);
    using hold = holdSelectionChanges();
    view.editor.prepareExternalEdits(SOURCE, [
      { start: 0, end: SOURCE.length, text: "new source" },
    ])!();
    view.press("pointerdown", 5);
    view.selectInRow(5, 3, 3);
    view.press("pointerup", 5);
    await pierreRenderPasses();
    hold.release();
    await userEvent.keyboard("W");
    expect(view.editor.getText()).toBe("new sourceW");
  });

  it.each(["file", "diff"] as const)(
    "keeps the caret an outside edit moved when a highlighter loads before the %s's redraw",
    async (component) => {
      const theme = `held-theme-${component}`;
      const load = Promise.withResolvers<void>();
      registerCustomTheme(theme, async () => {
        await load.promise;
        return { ...(await getResolvedOrResolveTheme("pierre-light")), name: theme };
      });
      await using view = await mount(component);
      await placeCaret(view, [{ line: 3, character: 4 }]);
      using selection = holdSelectionChanges();
      using frames = await holdableFrames();
      await view.changeTheme(theme);
      await pierreRenderPasses();
      frames.hold();
      view.editor.prepareExternalEdits(SOURCE, [
        { start: 0, end: SOURCE.length, text: "new source" },
      ])!();
      // The component hands the loaded highlighter to the editor; its rows are still the old ones.
      const renders = view.renders();
      load.resolve();
      await vi.waitFor(() => expect(view.renders()).toBeGreaterThan(renders));
      expect(view.rowShown(5)).toBe(true);
      view.press("pointerdown", 5);
      view.selectInRow(5, 3, 3);
      view.press("pointerup", 5);
      frames.release();
      await pierreRenderPasses();
      selection.release();
      await userEvent.keyboard("W");
      expect(view.editor.getText()).toBe("new sourceW");
    },
  );

  it("edits from the editor's own selection after a key the editor moved it with", async () => {
    await using view = await mount();
    await placeCaret(view, [{ line: 3, character: 6 }]);
    view.nativeKey({ key: "ArrowRight", altKey: true, shiftKey: true });
    view.selectInRow(3, 6, 10);
    await expect.poll(() => view.caret()).toMatchObject({ end: { line: 3, character: 10 } });
    await pierreRenderPasses();
    // Shift+Left is the editor's own; it does not write the browser's selection.
    await userEvent.keyboard("{Shift>}{ArrowLeft}{/Shift}");
    expect(view.caret()).toMatchObject({
      start: { line: 3, character: 6 },
      end: { line: 3, character: 9 },
    });
    await userEvent.keyboard("Z");
    expect(view.lineText(3)).toBe("line3 Zt");
  });

  it("keeps every caret when the browser moves its single selection", async () => {
    await using view = await mount();
    await placeCaret(view, [CARET, { line: 2, character: 4 }]);
    view.nativeKey({ key: "ArrowRight", altKey: true });
    view.selectInRow(2, 10, 10);
    view.typeNow("M");
    expect(view.lineText(0)).toBe("lineM0 text");
    expect(view.lineText(2)).toBe("lineM2 text");
  });

  it("moves with the editor's arrow keys from where a mouse press put the browser's caret", async () => {
    await using view = await mount();
    await placeCaret(view, [CARET]);
    view.press("pointerdown", 5);
    view.selectRowEnd(5);
    view.press("pointerup", 5);
    view.editorKey({ key: "ArrowLeft" });
    view.typeNow("K");
    expect(view.lineText(5)).toBe("line5 texKt");
    expect(view.lineText(0)).toBe("line0 text");
  });

  it("extends with Shift+Left the selection Option+Shift+Right made", async () => {
    await using view = await mount();
    await placeCaret(view, [{ line: 3, character: 6 }]);
    view.nativeKey({ key: "ArrowRight", altKey: true, shiftKey: true });
    view.selectInRow(3, 6, 10);
    view.editorKey({ key: "ArrowLeft", shiftKey: true });
    expect(view.caret()).toMatchObject({
      start: { line: 3, character: 6 },
      end: { line: 3, character: 9 },
    });
    view.typeNow("Z");
    expect(view.lineText(3)).toBe("line3 Zt");
  });

  it("indents with Tab where a mouse press put the browser's caret", async () => {
    await using view = await mount();
    await placeCaret(view, [CARET]);
    view.press("pointerdown", 5);
    view.selectRowEnd(5);
    view.press("pointerup", 5);
    view.editorKey({ key: "Tab" });
    expect(view.lineText(0)).toBe("line0 text");
    expect(view.lineText(5)).not.toBe("line5 text");
    expect(view.caret()?.start.line).toBe(5);
  });

  it("commits a composition where a mouse press put the browser's caret", async () => {
    await using view = await mount();
    await placeCaret(view, [CARET]);
    view.press("pointerdown", 5);
    view.selectRowEnd(5);
    view.press("pointerup", 5);
    const compose = (type: "compositionstart" | "compositionend", data: string) =>
      view
        .content()
        .dispatchEvent(new CompositionEvent(type, { data, bubbles: true, composed: true }));
    compose("compositionstart", "");
    compose("compositionend", "漢");
    expect(view.lineText(5)).toBe("line5 text漢");
    expect(view.lineText(0)).toBe("line0 text");
  });

  it("moves every caret with the editor's arrow keys when the browser moves its single selection", async () => {
    await using view = await mount();
    await placeCaret(view, [CARET, { line: 2, character: 4 }]);
    view.nativeKey({ key: "ArrowRight", altKey: true });
    view.selectInRow(2, 10, 10);
    view.editorKey({ key: "ArrowRight" });
    expect(view.editor.getViewState().selections).toMatchObject([
      { start: { line: 0, character: 5 }, end: { line: 0, character: 5 } },
      { start: { line: 2, character: 5 }, end: { line: 2, character: 5 } },
    ]);
  });
});

// A tap places the browser's caret with the compatibility mousedown that comes with its click,
// which can be after the editor has protected its offscreen caret again following the release.
// The click on the tapped row, with the browser's caret in that row, is the tap's own evidence.
describe("Pierre editor after a tap that the click confirms", () => {
  it("types where a late tap put the browser's caret", async () => {
    await using view = await mount();
    await activateWithOffscreenCaret(view);
    view.press("pointerdown", LINES - 5, TOUCH);
    view.press("pointerup", LINES - 5, TOUCH);
    // The release's render passes go by without a selection: the offscreen caret is protected.
    await pierreRenderPasses();
    view.selectRowEnd(LINES - 5);
    view.tapClick(LINES - 5, TOUCH);
    view.typeNow("Q");
    expect(view.lineText(LINES - 5)).toBe(`line${LINES - 5} textQ`);
    expect(view.lineText(0)).toBe("line0 text");
  });

  it("keeps the offscreen caret when the browser's caret is not in the tapped row", async () => {
    await using view = await mount();
    await activateWithOffscreenCaret(view);
    view.press("pointerdown", LINES - 5, TOUCH);
    view.press("pointerup", LINES - 5, TOUCH);
    await pierreRenderPasses();
    view.selectRowEnd(LINES - 8);
    view.tapClick(LINES - 5, TOUCH);
    view.typeNow("Q");
    expect(view.lineText(0)).toBe("lineQ0 text");
    expect(view.lineText(LINES - 8)).toBe(`line${LINES - 8} text`);
  });
});
