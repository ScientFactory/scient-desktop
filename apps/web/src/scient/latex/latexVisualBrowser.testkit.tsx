import type { Editor } from "@tiptap/core";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { createRef, useImperativeHandle, useState } from "react";
import { expect, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";
import { render } from "../../../test/render";
import { ReaderBarHostContext } from "../writing/readerBarHost";
import { LatexVisualEditor } from "./LatexVisualEditor";
import { readMountedLatexVisualTestEditor, useLatexVisualTestOwner } from "./latexVisualTestOwner";
import { clearVisualDraft } from "./visualDrafts";
import { clearTypingDraft } from "./visualTyping";

/**
 * For waits whose condition usually holds within a frame of the act: Visual's focus, saves and
 * loading. The default 50 ms between checks was most of the time of a file with many mounts.
 */
export const SOON = { interval: 5 } as const;

type VisualOptions = {
  width?: number;
  height?: number;
  viewport?: [number, number];
  disabled?: boolean;
  projectIncomplete?: boolean;
  captureFinish?: boolean;
  onOpenSourceAt?: (offset: number) => void;
  renderEmptyFirst?: boolean;
  readiness?: "waitFor" | "typing";
  /** The reader controls stand in a header, as in the app, and the footer states the caret's place. */
  hosted?: boolean;
};

/** A single file per mount. Read source on the fixture at assertion time to see later writes. */
export async function mountVisual(draftKey: string, initial: string, options: VisualOptions = {}) {
  let source = initial;
  let edits = 0;
  let finishEditing: (() => boolean) | null = null;
  const update = createRef<(text: string) => void>();
  const recordSource = (next: string, accepted = false) => {
    if (accepted) edits++;
    source = next;
  };
  const registerFinishEditing = (finish: typeof finishEditing) => {
    finishEditing = finish;
  };
  const host = options.hosted ? { slot: document.createElement("div"), onHosted: () => {} } : null;
  function Harness() {
    const [text, setText] = useState(initial);
    const owner = useLatexVisualTestOwner(text);
    const replaceSource = (next: string, accepted = false) => {
      recordSource(next, accepted);
      setText(next);
    };
    useImperativeHandle(update, () => replaceSource);
    const visual = (
      <LatexVisualEditor
        stableOpening
        draftKey={draftKey}
        fileRevision="r1"
        source={text}
        sourceSnapshot={owner.snapshot}
        disabled={options.disabled ?? false}
        {...(options.projectIncomplete !== undefined && {
          projectIncomplete: options.projectIncomplete,
        })}
        {...(options.captureFinish && { registerFinishEditing })}
        onEditingChange={() => {}}
        onOpenSource={() => {}}
        {...(options.onOpenSourceAt && { onOpenSourceAt: options.onOpenSourceAt })}
        onEdit={(request) => {
          const result = owner.edit(request);
          if (result.accepted) replaceSource(result.snapshot.source, true);
          return result;
        }}
      />
    );
    return host ? <ReaderBarHostContext value={host}>{visual}</ReaderBarHostContext> : visual;
  }

  await using stack = new AsyncDisposableStack();
  const container = document.createElement("div");
  container.style.cssText = "display:flex;flex-direction:column";
  const typing = options.readiness === "typing";
  if (typing) {
    container.style.width = "1000px";
    container.style.height = "800px";
    stack.defer(() => clearTypingDraft(draftKey));
  } else {
    clearVisualDraft(draftKey);
    const [width, height] = options.viewport ?? [1400, 900];
    if (window.innerWidth !== width || window.innerHeight !== height)
      await page.viewport(width, height);
    container.style.width = `${options.width ?? 1200}px`;
    container.style.height = `${options.height ?? 900}px`;
  }
  stack.defer(() => clearVisualDraft(draftKey));
  // Visual is embedded directly in the sized host, outside the app router.
  const screen = stack.use(
    await render(options.renderEmptyFirst ? null : <Harness />, { container, router: false }),
  );
  if (options.renderEmptyFirst) await screen.rerender(<Harness />);

  const editor = await waitForEditor(container, options.readiness);
  const cleanup = stack.move();
  return {
    editor,
    container,
    get source() {
      return source;
    },
    get edits() {
      return edits;
    },
    get finishEditing() {
      return finishEditing;
    },
    replaceSource: update.current!,
    [Symbol.asyncDispose]: () => cleanup.disposeAsync(),
  };
}

export type MountedVisual = Awaited<ReturnType<typeof mountVisual>>;

async function waitForEditor(container: HTMLElement, readiness: VisualOptions["readiness"]) {
  if (readiness === "typing") {
    let mounted: Editor | null = null;
    await expect
      .poll(() => {
        mounted = readMountedLatexVisualTestEditor(container);
        return (
          !!mounted &&
          !mounted.view.dom.closest("[data-latex-staging]") &&
          mounted.view.dom.dataset.latexLoading === undefined
        );
      }, SOON)
      .toBe(true);
    return mounted!;
  }
  const read = () =>
    container.querySelector<HTMLElement & { editor?: Editor }>(".scient-latex-visual-document")
      ?.editor;
  let editor: Editor;
  if (readiness === "waitFor") {
    editor = await vi.waitFor(() => {
      const found = read();
      expect(found).toBeTruthy();
      return found!;
    }, SOON);
  } else {
    await expect.poll(read, SOON).toBeTruthy();
    editor = read()!;
  }
  // Tiptap creates the editor one timer after it mounts, and Visual then places the first caret.
  await expect
    .poll(
      () =>
        editor.isInitialized &&
        !editor.view.dom.closest("[data-latex-staging]") &&
        !editor.view.dom.hasAttribute("data-latex-loading"),
      {
        ...SOON,
        timeout: 15000,
      },
    )
    .toBe(true);
  return editor;
}

/** The position just after the first `text` in the document, or before it with `before`. */
export function position(editor: Editor, text: string, before = false): number {
  let target = -1;
  editor.state.doc.descendants((node, at) => {
    if (target >= 0 || !node.isText) return target < 0;
    const index = node.text!.indexOf(text);
    if (index >= 0) target = at + index + (before ? 0 : text.length);
    return false;
  });
  expect(target, text).toBeGreaterThan(0);
  return target;
}
/** A trusted key's down and up events, as Chromium receives them from the keyboard. */
export const key = (name: string, code: string, keyCode: number, text?: string) => [
  {
    type: "keyDown" as const,
    key: name,
    code,
    windowsVirtualKeyCode: keyCode,
    ...(text ? { text } : {}),
  },
  { type: "keyUp" as const, key: name, code, windowsVirtualKeyCode: keyCode },
];

/**
 * Types `keys` as a quick typist would. Undo history starts a new step after a 500 ms pause, and a
 * loaded runner can deliver one word's keys further apart than that. Every transaction made while
 * typing carries the first key's time, so the steps follow the editor's own boundaries; the view's
 * input handling still reads the real clock.
 */
export async function typeQuickly(keys: string) {
  const create = Object.getOwnPropertyDescriptor(EditorState.prototype, "tr")!.get!;
  let time: number | undefined;
  using _time = vi.spyOn(EditorState.prototype, "tr", "get").mockImplementation(function (
    this: EditorState,
  ) {
    const transaction: Transaction = create.call(this);
    time ??= transaction.time;
    return transaction.setTime(time);
  });
  await userEvent.keyboard(keys);
}

export function caretAfter(editor: Editor, text: string) {
  const target = position(editor, text);
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, target)),
  );
  editor.view.focus();
}

export const article = (body: string, preamble = "") =>
  `\\documentclass{article}\n${preamble}\\begin{document}\n${body}\n\\end{document}\n`;
