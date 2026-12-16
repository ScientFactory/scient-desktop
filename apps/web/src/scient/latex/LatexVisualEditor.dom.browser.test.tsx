import "../../index.css";
import "./scient-latex.css";
import { fakeTimers, render as _fixtureRender, type Screen, act } from "../../../test/render";
import { waitForTestReceipt } from "../../../test/receipt";
import type { Editor, NodeViewRenderer, NodeViewRendererProps } from "@tiptap/core";
import type { LatexMathFieldHandle } from "./LatexMathField";
import { useImperativeHandle, useState, type ReactNode, type Ref } from "react";

import { describe, expect, it, vi, type TestContext } from "vite-plus/test";

// Test the actual ProseMirror transaction/save boundary. MathLive's native
// shadow-DOM keyboard is checked in the running desktop, not simulated here.
vi.mock("./LatexMathField", () => ({
  LatexMathField: ({ value, ref }: { value: string; ref: Ref<LatexMathFieldHandle> }) => {
    useImperativeHandle(ref, () => ({
      flush: () => true,
      getSource: () => value,
      focus: () => {},
      isEmpty: () => value.length === 0,
      clearSelection: () => {},
      cancelPointerSelection: () => {},
      insert: () => {},
      toggleTextFormat: () => false,
      textFormatActive: () => false,
      command: () => false,
    }));
    return <span>{value}</span>;
  },
}));
// These source-transaction cases use the interactive adapter above. Passive
// math preparation and activation are exercised by the real browser cases.
vi.mock("./mathReadingNodeView", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./mathReadingNodeView")>()),
  mathReadingNodeView: (props: NodeViewRendererProps, interactive: NodeViewRenderer) =>
    interactive(props),
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));
const projections = vi.hoisted(() => ({ observe: null as ((source: string) => void) | null }));
vi.mock("./latexVisualDocument", async (importOriginal) => {
  const model = await importOriginal<typeof import("./latexVisualDocument")>();
  return {
    ...model,
    projectLatexVisualDocument: (...args: Parameters<typeof model.projectLatexVisualDocument>) => {
      projections.observe?.(args[0]);
      return model.projectLatexVisualDocument(...args);
    },
  };
});
import { LatexVisualEditor } from "./LatexVisualEditor";
import {
  createLatexVisualTestOwner,
  useLatexVisualTestOwner,
  stubLatexReadingFonts,
} from "./latexVisualTestOwner";
import { waitForLatexVisualTestReadiness } from "./latexVisualTestReadiness";
import { ReaderBarHostContext } from "../writing/readerBarHost";
import { clearVisualDraft, readPersistedVisualDraft } from "./visualDrafts";
import { clearTypingDraft } from "./visualTyping";
import { readStoredRecovery } from "./visualRecovery";
import { projectLatexVisualDocument } from "./latexVisualDocument";
import { reloadKeyboardPreferences } from "../keyboard/preferences";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";

import { readBrowserClientSettings } from "../../clientPersistenceStorage";
import {
  __resetClientSettingsPersistenceForTests,
  ensureClientSettingsHydrated,
  updateClientSettings,
} from "../../hooks/useSettings";

/** The formatting row's saved choice: a client setting, the desktop app's settings file. */
const savedRowChoice = () => readBrowserClientSettings()?.formattingRowVisible ?? null;

const advance = async (ms = 320) => await act(() => vi.advanceTimersByTimeAsync(ms));
const settleTyping = async (published: () => Promise<void>) => {
  await advance();
  await published();
};

const readerHosted = vi.fn();

describe("writing editor source transactions", () => {
  let current: string;
  let confirmed: string | null;
  /** The owner refuses an edit whose result this matches, as a conflicting file would. */
  let refuseResult: ((source: string) => boolean) | null = null;

  const writes = vi.fn();
  const writeReceipts = new Map<() => void, (source: string) => boolean>();
  const nextWriteReceipt = (
    _fixture: _Fixture,
    matches: (source: string) => boolean = () => true,
  ) => {
    const { promise, resolve } = Promise.withResolvers<void>();
    const dispose = () => {
      writeReceipts.delete(resolve);
    };
    writeReceipts.set(resolve, matches);
    _fixture.cleanup.defer(dispose);
    // Arm immediately, but only start the rejecting cancellation race when awaited.
    return () => waitForTestReceipt(_fixture.context.signal, promise, dispose);
  };
  const publishWriteReceipt = (source: string) => {
    for (const [resolve, matches] of writeReceipts) {
      if (!matches(source)) continue;
      writeReceipts.delete(resolve);
      resolve();
    }
  };
  const flushReferences = vi.fn<() => Promise<boolean>>();
  let documentClass = "article";
  /** `documentClass` is a class name, or `[options]{name}`. */
  const tex = (body: string) =>
    `\\documentclass${documentClass.startsWith("[") ? documentClass : `{${documentClass}}`}\n\\begin{document}\n${body}\n\\end{document}\n`;
  async function _setupFixture0(_fixture: _Fixture) {
    _fixture.restoreFonts = stubLatexReadingFonts();
    writes.mockReset();
    confirmed = null;
    refuseResult = null;
    documentClass = "article";
    flushReferences.mockReset().mockResolvedValue(false);
    clearVisualDraft("synthetic-editor-test");
    clearTypingDraft("synthetic-editor-test");
    localStorage.clear();
    __resetClientSettingsPersistenceForTests();
    // Most cases drive the writing row's menus; the row case below starts from the default.
    await updateClientSettings({ formattingRowVisible: true });
    reloadKeyboardPreferences();
    _fixture.container = document.createElement("div");
    // The application bounds this surface; auto height feeds pagination back into its observer.
    _fixture.container.style.cssText =
      "display:flex;flex-direction:column;height:800px;min-height:0;overflow:hidden";
    document.body.append(_fixture.container);
    _fixture.root0 = _fixture.stack.use(
      await _fixtureRender(null, { container: _fixture.container, router: false }),
    );
  }
  async function renderMountedEditor(_fixture: _Fixture, ui: ReactNode) {
    _fixture.clock?.[Symbol.dispose]();
    _fixture.clock = undefined;
    await _fixture.root0.rerender(ui);
    await waitForLatexVisualTestReadiness(
      _fixture.container,
      _fixture.context,
      "source transactions",
    );
    _fixture.clock = _fixture.stack.use(fakeTimers());
  }
  async function _cleanupFixture1(_fixture: _Fixture) {
    // References keeps forms across remounts; discard this fixture's retained form.
    const cancel = [..._fixture.container.querySelectorAll<HTMLButtonElement>("form button")].find(
      (button) => button.textContent === "Cancel",
    );
    if (cancel) await act(() => cancel.click());
    await act(async () => await _fixture.root0.unmount());
    _fixture.container.remove();
    clearVisualDraft("synthetic-editor-test");
    clearTypingDraft("synthetic-editor-test");
    _fixture.restoreFonts();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
  // Find & Replace is in the writing row's Document menu, named and keyed as in Markdown.
  async function openFindAndReplace(_fixture: _Fixture, _headerSlot: HTMLElement) {
    const row = _fixture.container.querySelector('[role="toolbar"][aria-label="Writing tools"]')!;
    await act(() =>
      (
        row.querySelector<HTMLButtonElement>('button[aria-label="Document"]') ??
        row.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')!
      ).click(),
    );
    const item = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (element) => element.textContent?.trim().startsWith("Find & Replace"),
    )!;
    expect(item).toBeDefined();
    expect(item.getAttribute("aria-keyshortcuts")).toMatch(/F$/u);
    await act(() => item.click());
  }
  function editor(_fixture: _Fixture): Editor {
    return (_fixture.container.querySelector(".ProseMirror") as HTMLElement & { editor: Editor })
      .editor;
  }
  async function setField(
    field: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
    value: string,
  ) {
    expect(field).not.toBeNull();
    await act(() => {
      field.focus();
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(
        field,
        value,
      );
      field.dispatchEvent(
        new Event(field instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }),
      );
    });
    await advance();
    await act(() => field.blur());
    await advance();
  }
  /** `headerSlot` hosts the reader controls the way the LaTeX surface's header does. */
  async function mount(
    _fixture: _Fixture,
    body = "Hello",
    preamble = "",
    headerSlot: HTMLElement | null = null,
    registerFinishEditing?: (finish: (() => boolean) | null) => void,
  ) {
    current = tex(body).replace("\\begin{document}", preamble + "\\begin{document}");
    function Harness() {
      const [source, setSource] = useState(current);
      const owner = useLatexVisualTestOwner(source);
      const editorElement = (
        <LatexVisualEditor
          draftKey="synthetic-editor-test"
          fileRevision="r1"
          source={source}
          sourceSnapshot={owner.snapshot}
          disabled={false}
          onEditingChange={() => {}}
          onOpenSource={() => {}}
          {...(registerFinishEditing ? { registerFinishEditing } : {})}
          flushReferenceEdits={flushReferences}
          confirmedReferenceSource={() => confirmed}
          onEdit={(request) => {
            const outcome = owner.edit(
              request,
              current === request.edit.source &&
                !refuseResult?.(
                  applyDocumentSourcePatches(request.edit.source, request.edit.patches),
                ),
            );
            if (!outcome.accepted) return outcome;
            writes(request.edit.source, outcome.snapshot.source);
            current = outcome.snapshot.source;
            setSource(current);
            publishWriteReceipt(current);
            return outcome;
          }}
        />
      );
      return headerSlot ? (
        <ReaderBarHostContext value={{ slot: headerSlot, onHosted: readerHosted }}>
          {editorElement}
        </ReaderBarHostContext>
      ) : (
        editorElement
      );
    }
    await renderMountedEditor(_fixture, <Harness />);
  }

  /** Types like the keyboard: each character offers itself to the editor's text input handlers. */
  async function typeAtCaret(_fixture: _Fixture, text: string) {
    for (const character of text)
      await act(() => {
        const view = editor(_fixture).view;
        const { from, to } = view.state.selection;
        const insert = () => view.state.tr.insertText(character, from, to);
        if (
          !view.someProp("handleTextInput", (handler) => handler(view, from, to, character, insert))
        )
          view.dispatch(insert());
      });
  }
  function textPosition(_fixture: _Fixture, text: string) {
    let found = -1;
    editor(_fixture).state.doc.descendants((node, position) => {
      if (found < 0 && node.isText && node.text?.includes(text))
        found = position + node.text.indexOf(text);
    });
    expect(found).toBeGreaterThan(0);
    return found;
  }
  /** Opens a writing-row menu, follows submenu rows by their exact labels, returns the last. */
  async function openMenu(_fixture: _Fixture, button: string, path: readonly string[]) {
    const trigger = _fixture.container.querySelector<HTMLButtonElement>(
      `button[aria-label="${button}"]`,
    )!;
    // A menu left open for inspection closes on its trigger first.
    if (trigger.getAttribute("aria-expanded") === "true") await act(() => trigger.click());
    await act(() => trigger.click());
    let row: HTMLElement | null = null;
    for (const label of path) {
      if (row) {
        const submenu = row;
        await act(() => submenu.click());
      }
      row = await vi.waitFor(() => {
        // A row's label without its shortcut, which is hidden from assistive technology.
        const rowLabel = (element: HTMLElement) => {
          const copy = element.cloneNode(true) as HTMLElement;
          for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
          return copy.textContent?.trim();
        };
        const item = [...document.body.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find(
          (element) => rowLabel(element) === label,
        );
        expect(item).toBeDefined();
        return item!;
      });
    }
    if (!row) throw new Error("A menu path needs at least one row.");
    return row;
  }
  async function chooseMenu(_fixture: _Fixture, button: string, path: readonly string[]) {
    const row = await openMenu(_fixture, button, path);
    await act(() => row.click());
    await advance();
  }
  async function pressBackspace(_fixture: _Fixture) {
    await act(() =>
      editor(_fixture).view.dom.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true }),
      ),
    );
    await advance();
  }

  it.for([
    ["# ", ["Text", "Paragraph style", "Section"]],
    ["## ", ["Text", "Paragraph style", "Subsection"]],
    ["- ", ["List: None", "Bullet list"]],
    ["* ", ["List: None", "Bullet list"]],
    ["1. ", ["List: None", "Numbered list"]],
    ["> ", ["Text", "Paragraph style", "Quote"]],
  ] as const)(
    "turns %j at a paragraph start into the block its menu item makes, with the same source",
    async ([prefix, [button, ...path]], testContext) => {
      await using _fixture = _createFixture(testContext);
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
      await _setupFixture0(_fixture);

      await mount(_fixture, "Alpha words.");
      await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "words")));
      await chooseMenu(_fixture, button, path);
      const byMenu = current;
      expect(byMenu).not.toBe(tex("Alpha words."));

      await mount(_fixture, "Alpha words.");
      await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "Alpha")));
      await typeAtCaret(_fixture, prefix);
      await advance();
      expect(current).toBe(byMenu);
      const { $from } = editor(_fixture).state.selection;
      expect($from.parent.textContent).toBe("Alpha words.");
      expect($from.node(1).type.name).toBe(
        prefix.startsWith("#")
          ? "heading"
          : prefix === "> "
            ? "blockquote"
            : prefix === "1. "
              ? "orderedList"
              : "bulletList",
      );
    },
  );

  it("deletes the first of two repeated words where the editor deleted it", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await mount(_fixture, "A test test  note.");
    const published = nextWriteReceipt(_fixture, (source) => !source.includes("test test"));
    const from = textPosition(_fixture, "test");
    await act(() => editor(_fixture).commands.setTextSelection({ from, to: from + 5 }));
    await act(() => {
      const view = editor(_fixture).view;
      view.dispatch(view.state.tr.deleteSelection());
    });
    await settleTyping(published);
    expect(current).toBe(tex("A test  note."));
  });

  /** Where `text` starts in the `index`th text node containing it. */
  function nthTextPosition(_fixture: _Fixture, text: string, index: number) {
    const found: number[] = [];
    editor(_fixture).state.doc.descendants((node, position) => {
      for (let at = node.isText ? (node.text ?? "").indexOf(text) : -1; at >= 0;) {
        found.push(position + at);
        at = node.text!.indexOf(text, at + 1);
      }
    });
    expect(found.length).toBeGreaterThan(index);
    return found[index]!;
  }
  async function deleteRange(_fixture: _Fixture, from: number, to: number) {
    await act(() => editor(_fixture).commands.setTextSelection({ from, to }));
    await act(() => {
      const view = editor(_fixture).view;
      view.dispatch(view.state.tr.deleteSelection());
    });
  }

  // Re-check R1: Undo and Redo are edits like any other; the next deletion starts afresh.
  it.for(["undo", "redo"] as const)(
    "deletes the first repeated word where the editor deleted it after %s",
    async (history, testContext) => {
      await using _fixture = _createFixture(testContext);
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
      await _setupFixture0(_fixture);

      await mount(_fixture, "A test test  note.\n\nOther.");
      await act(() =>
        editor(_fixture).commands.setTextSelection(textPosition(_fixture, "Other") + 5),
      );
      const typed = nextWriteReceipt(_fixture, (source) => source.includes("Other!"));
      await typeAtCaret(_fixture, "!");
      await settleTyping(typed);
      const undone = nextWriteReceipt(_fixture, (source) => !source.includes("Other!"));
      await act(() => editor(_fixture).commands.undo());
      await settleTyping(undone);
      if (history === "redo") {
        const redone = nextWriteReceipt(_fixture, (source) => source.includes("Other!"));
        await act(() => editor(_fixture).commands.redo());
        await settleTyping(redone);
      }
      const other = history === "redo" ? "Other!." : "Other.";
      const published = nextWriteReceipt(_fixture, (source) => !source.includes("test test"));
      const from = textPosition(_fixture, "test");
      await deleteRange(_fixture, from, from + 5);
      await settleTyping(published);
      expect(current).toBe(tex(`A test  note.\n\n${other}`));
    },
  );

  // Re-check R2: a refused publication keeps its ranges; the retry offers the same bytes.
  it("retries a refused deletion of a repeated word with the same bytes", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    let finish: (() => boolean) | null = null;
    await mount(_fixture, "A test test  note.\n\nOther.", "", null, (value) => {
      finish = value;
    });
    const offered: string[] = [];
    const refused = Promise.withResolvers<void>();
    refuseResult = (source) => {
      offered.push(source);
      refused.resolve();
      return offered.length === 1;
    };
    const from = textPosition(_fixture, "test");
    await deleteRange(_fixture, from, from + 5);
    await advance();
    await waitForTestReceipt(_fixture.context.signal, refused.promise);
    expect(current).toBe(tex("A test test  note.\n\nOther."));
    // Finishing retries it, with the same bytes.
    await act(() => finish!());
    await advance();
    expect(offered).toEqual([tex("A test  note.\n\nOther."), tex("A test  note.\n\nOther.")]);
    expect(current).toBe(tex("A test  note.\n\nOther."));
  });

  // Re-check R3: each edit of one transaction keeps its own place.
  it.for([
    ["Other", "A test test  note.\n\nOther.", "A test  note.\n\nOther!."],
    ["note", "A test test  note.\n\nOther.", "A test  note!.\n\nOther."],
    // Re-check R23: the edits keep the formatting around them.
    ["note", "\\textbf{A test test  note.}", "\\textbf{A test  note!.}"],
    ["note", "\\emph{A test test  note.}\n\nOther.", "\\emph{A test  note!.}\n\nOther."],
  ] as const)(
    "deletes the first repeated word and types after %s in one transaction",
    async ([word, body, expected], testContext) => {
      await using _fixture = _createFixture(testContext);
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
      await _setupFixture0(_fixture);

      await mount(_fixture, body);
      const published = nextWriteReceipt(_fixture, (source) => !source.includes("test test"));
      const from = textPosition(_fixture, "test");
      const after = textPosition(_fixture, word) + word.length;
      await act(() => {
        const view = editor(_fixture).view;
        view.dispatch(view.state.tr.insertText("!", after).delete(from, from + 5));
      });
      await settleTyping(published);
      expect(current).toBe(tex(expected));
    },
  );

  // Re-check R24: edits queued while composition blocks publication keep their own ranges.
  it.for([
    ["Other", 0, "A test test  note.\n\nOther.", "A test  note.\n\nOther!."],
    ["note", 1, "A test test  note.\n\nA test test  note.", "A test  note.\n\nA test test  note!."],
    ["Other", 0, "\\textbf{A test test  note.}\n\nOther.", "\\textbf{A test  note.}\n\nOther!."],
  ] as const)(
    "deletes a repeated word and types after %s in separate edits during composition",
    async ([word, index, body, expected], testContext) => {
      await using _fixture = _createFixture(testContext);
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
      await _setupFixture0(_fixture);

      await mount(_fixture, body);
      const view = editor(_fixture).view;
      const published = nextWriteReceipt(_fixture, (source) => source === tex(expected));
      view.dom.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      expect(view.composing).toBe(true);
      const from = textPosition(_fixture, "test");
      await act(() => view.dispatch(view.state.tr.delete(from, from + 5)));
      const after = nthTextPosition(_fixture, word, index) + word.length;
      await act(() => view.dispatch(view.state.tr.insertText("!", after)));
      view.dom.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
      await settleTyping(published);
      expect(current).toBe(tex(expected));
    },
  );

  it("deletes a different repeated word in each of two equal paragraphs", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await mount(_fixture, "A test test  note.\n\nA test test  note.");
    const published = nextWriteReceipt(_fixture, (source) => !source.includes("test test"));
    const second = nthTextPosition(_fixture, "test", 1);
    const third = nthTextPosition(_fixture, "test", 2);
    await act(() => {
      const view = editor(_fixture).view;
      view.dispatch(view.state.tr.delete(third, third + 5).delete(second, second + 5));
    });
    await settleTyping(published);
    expect(current).toBe(tex("A test note.\n\nA test  note."));
  });

  /** One native input in a text field: it replaces `from`–`to` with `text`, caret after it. */
  async function fieldInput(
    field: HTMLTextAreaElement,
    from: number,
    to: number,
    text: string,
    inputType = text ? "insertText" : "deleteContentBackward",
  ) {
    await act(() => {
      field.focus();
      field.setSelectionRange(from, to);
      field.dispatchEvent(
        new InputEvent("beforeinput", {
          inputType,
          bubbles: true,
          cancelable: true,
        }),
      );
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
        field,
        field.value.slice(0, from) + text + field.value.slice(to),
      );
      field.setSelectionRange(from + text.length, from + text.length);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  // Re-check BD5, R6, R13: the code field says which line it deleted, across several inputs.
  it.for([
    ["q\nx\r\nx\nz", [[2, 4, ""]], "q\nx\nz"],
    ["q\nx\r\nx\nz", [[4, 6, ""]], "q\nx\r\nz"],
    [
      "q\nx\r\nx\nz",
      [
        [2, 4, ""],
        [5, 5, "!"],
      ],
      "q\nx\nz!",
    ],
    ["q\nx\r\nz", [[2, 4, ""]], "q\nz"],
    // Re-check R15 as written: Undo brings back the runs its text had, and so does Redo.
    [
      "q\nx\r\nx\nz",
      [
        [2, 4, ""],
        [5, 5, "!"],
        [5, 6, "", "historyUndo"],
        [5, 5, "?"],
      ],
      "q\nx\nz?",
    ],
    [
      "q\nx\r\nx\nz",
      [
        [2, 4, ""],
        [5, 5, "!"],
        [5, 6, "", "historyUndo"],
        [5, 5, "!", "historyRedo"],
        [6, 6, "?"],
      ],
      "q\nx\nz!?",
    ],
    [
      "q\nx\r\nx\nz",
      [
        [4, 6, ""],
        [2, 4, ""],
        [2, 2, "x\n", "historyUndo"],
        [5, 5, "?"],
      ],
      "q\nx\r\nz?",
    ],
  ] as const)(
    "saves code %j after the field's inputs %j",
    async ([body, inputs, saved], testContext) => {
      await using _fixture = _createFixture(testContext);
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
      await _setupFixture0(_fixture);

      const listing = (code: string) => `\\begin{minted}{python}\n${code}\n\\end{minted}`;
      await mount(_fixture, listing(body), "\\usepackage{minted}\n");
      const field = _fixture.container.querySelector<HTMLTextAreaElement>(
        "textarea[aria-label='Code listing']",
      )!;
      expect(field).not.toBeNull();
      const published = nextWriteReceipt(_fixture, (source) => !source.includes(body));
      for (const [from, to, text, inputType] of inputs)
        await fieldInput(field, from, to, text, inputType);
      await settleTyping(published);
      expect(current).toBe(
        tex(listing(saved)).replace("\\begin{document}", "\\usepackage{minted}\n\\begin{document}"),
      );
    },
  );

  // Round 4 rule: an Undo to a text the field never had has lost its runs, and an
  // ambiguous line ending is refused rather than picked.
  it("refuses code whose runs an Undo lost when a line ending is ambiguous", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const listing = (code: string) => `\\begin{minted}{python}\n${code}\n\\end{minted}`;
    await mount(_fixture, listing("q\nx\r\nx\nz"), "\\usepackage{minted}\n");
    const before = current;
    const field = _fixture.container.querySelector<HTMLTextAreaElement>(
      "textarea[aria-label='Code listing']",
    )!;
    await fieldInput(field, 7, 7, "?");
    await fieldInput(field, 2, 4, "", "historyUndo");
    for (let index = 0; index < 4; index++) await advance();
    expect(current).toBe(before);
  });

  it("maps # to the first level the menu offers for the document class", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    documentClass = "report";
    await mount(_fixture, "Alpha.\n\nBeta.");
    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "Alpha")));
    await typeAtCaret(_fixture, "# ");
    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "Beta")));
    await typeAtCaret(_fixture, "## ");
    await advance();
    expect(current).toBe(tex("\\chapter{Alpha.}\n\n\\section{Beta.}"));
  });

  it("gives the typed prefix back on Backspace or Undo right after a conversion", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await mount(_fixture, "Alpha.\n\nBeta.");
    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "Alpha")));
    await typeAtCaret(_fixture, "# ");
    await advance();
    expect(current).toBe(tex("\\section{Alpha.}\n\nBeta."));
    await pressBackspace(_fixture);
    expect(current).toBe(tex("\\# Alpha.\n\nBeta."));
    expect(editor(_fixture).state.selection.$from.parent.type.name).toBe("paragraph");
    expect(editor(_fixture).state.selection.$from.parent.textContent).toBe("# Alpha.");

    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "Beta")));
    await typeAtCaret(_fixture, "- ");
    await advance();
    expect(current).toContain("\\item Beta.");
    await act(() => editor(_fixture).commands.undo());
    await advance();
    expect(current).toBe(tex("\\# Alpha.\n\n- Beta."));
    expect(editor(_fixture).state.selection.$from.parent.textContent).toBe("- Beta.");
    // Once the conversion is undone, Backspace no longer undoes: the earlier typing stays.
    await pressBackspace(_fixture);
    await act(() => editor(_fixture).commands.undo());
    await advance();
    expect(current).toBe(tex("\\# Alpha.\n\nBeta."));
  });

  it("leaves prefixes literal in nested paragraphs, past the first three levels, and when the owner refuses", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await mount(
      _fixture,
      "\\begin{quote}\nQuoted.\n\\end{quote}\n\n\\begin{itemize}\n  \\item Listed.\n\\end{itemize}\n\nDeep.\n\nTwo.\n\nRefused.",
    );
    const typed = current
      .replace("Quoted.", "\\# Quoted.")
      .replace("Listed.", "> Listed.")
      .replace("Deep.", "\\#\\#\\#\\# Deep.")
      .replace("Two.", "2. Two.");
    const published = nextWriteReceipt(_fixture, (source) => source === typed);
    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "Quoted")));
    await typeAtCaret(_fixture, "# ");
    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "Listed")));
    await typeAtCaret(_fixture, "> ");
    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "Deep")));
    await typeAtCaret(_fixture, "#### ");
    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "Two")));
    await typeAtCaret(_fixture, "2. ");
    await settleTyping(published);
    expect(current).toBe(typed);

    refuseResult = (source) => source.includes("\\section");
    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "Refused")));
    await typeAtCaret(_fixture, "# ");
    await advance();
    expect(current).toBe(typed.replace("Refused.", "\\# Refused."));
    expect(editor(_fixture).state.selection.$from.parent.type.name).toBe("paragraph");
    // The refusal is not shown: the writer only typed text.
    expect(_fixture.container.textContent).not.toContain("source owner changed");
  });

  it("keeps every untouched byte when a typed prefix converts a paragraph", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await mount(
      _fixture,
      "Alpha~beta -- x  y.\n\nWords \\textit{kept}.\n\nGamma % hidden\nDelta.\n\nOne\r\nTwo.\n\nPlus.",
    );
    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "Alpha")));
    await typeAtCaret(_fixture, "# ");
    await advance();
    expect(editor(_fixture).state.selection.$from.parent.type.name).toBe("heading");
    expect(editor(_fixture).state.selection.$from.parentOffset).toBe(0);
    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "Words")));
    await typeAtCaret(_fixture, "- ");
    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "Gamma")));
    await typeAtCaret(_fixture, "> ");
    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "One")));
    await typeAtCaret(_fixture, "## ");
    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "Plus")));
    await typeAtCaret(_fixture, "+ ");
    await advance();
    expect(current).toBe(
      tex(
        "\\section{Alpha~beta -- x  y.}\n\n" +
          "\\begin{itemize}\r\n\\item Words \\textit{kept}.\r\n\\end{itemize}\n\n" +
          "\\begin{quote}\r\nGamma % hidden\nDelta.\r\n\\end{quote}\n\n" +
          "\\subsection{One\r\nTwo.}\n\n" +
          "\\begin{itemize}\r\n\\item Plus.\r\n\\end{itemize}",
      ),
    );
  });

  it("writes the same exact bytes from the Text and List menus", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await mount(_fixture, "Alpha~beta -- x  y.\n\nWords \\textit{kept}.\n\nGamma  -- z.");
    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "beta")));
    await chooseMenu(_fixture, "Text", ["Paragraph style", "Section"]);
    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "kept")));
    await chooseMenu(_fixture, "List: None", ["Numbered list"]);
    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "Gamma")));
    await chooseMenu(_fixture, "Text", ["Paragraph style", "Quote"]);
    expect(current).toBe(
      tex(
        "\\section{Alpha~beta -- x  y.}\n\n" +
          "\\begin{enumerate}\n\\item Words \\textit{kept}.\n\\end{enumerate}\n\n" +
          "\\begin{quote}\nGamma  -- z.\n\\end{quote}",
      ),
    );
  });

  it("returns a heading or quote to Paragraph by removing only its wrapper", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    // The review's probes: spacing, dashes, commands and the comment's line stay as written.
    const labelled =
      "\\section[Short]{Gamma}\\label{sec:g}\n\nSee \\ref{sec:g}.\n\n\\section{Delta}\\label{s}\n\nSee \\ref{s}.";
    await mount(
      _fixture,
      `\\section{A -- B  C \\textit{kept}}\n\n\\begin{quote}\nAlpha % note\nBeta\n\\end{quote}\n\n${labelled}`,
    );
    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "kept")));
    await chooseMenu(_fixture, "Text", ["Paragraph style", "Paragraph"]);
    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "Beta")));
    await chooseMenu(_fixture, "Text", ["Paragraph style", "Paragraph"]);
    expect(current).toBe(tex(`A -- B  C \\textit{kept}\n\nAlpha % note\nBeta\n\n${labelled}`));
    // The reference would lose its label: the choice is disabled and nothing changes.
    for (const title of ["Gamma", "Delta"]) {
      await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, title)));
      const paragraph = await openMenu(_fixture, "Text", ["Paragraph style", "Paragraph"]);
      expect(paragraph.getAttribute("aria-disabled")).toBe("true");
      await act(() => paragraph.click());
      await advance();
      expect(current).toBe(tex(`A -- B  C \\textit{kept}\n\nAlpha % note\nBeta\n\n${labelled}`));
    }
  });

  it("returns a list to paragraphs by removing only its wrapper, never its markers", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    // The review's probes: each item keeps its own spacing and its comment's line.
    const marked = "\\begin{itemize}\n\\item[Proof] Gamma\n\\end{itemize}";
    await mount(
      _fixture,
      `\\begin{itemize}\n\\item A  B % c\n\\item A B\n\\end{itemize}\n\nNext.\n\n${marked}`,
    );
    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "A B") + 1));
    await chooseMenu(_fixture, "List: Bullet", ["No list"]);
    expect(current).toBe(tex(`A  B % c\n\nA B\n\nNext.\n\n${marked}`));
    // Proof would be lost: the choice is disabled and nothing changes.
    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "Gamma")));
    const none = await openMenu(_fixture, "List: Bullet", ["No list"]);
    expect(none.getAttribute("aria-disabled")).toBe("true");
    await act(() => none.click());
    await advance();
    expect(current).toBe(tex(`A  B % c\n\nA B\n\nNext.\n\n${marked}`));
  });

  it("lifts a middle numbered item with No list and adds the package the next number needs", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    // The review's probe: without enumitem, No list was disabled on selected Alpha.
    await mount(
      _fixture,
      "Intro.\n\n\\begin{enumerate}\n\\item A\n\\item Alpha\n\\item C\n\\end{enumerate}",
    );
    const alpha = textPosition(_fixture, "Alpha");
    await act(() => editor(_fixture).commands.setTextSelection({ from: alpha, to: alpha + 5 }));
    await chooseMenu(_fixture, "List: Numbered", ["No list"]);
    expect(current).toBe(
      tex(
        "Intro.\n\n\\begin{enumerate}\n\\item A\n\\end{enumerate}\n\nAlpha\n\n\\begin{enumerate}[start=3]\n\\item C\n\\end{enumerate}",
      ).replace("\\begin{document}", "\\usepackage{enumitem}\n\\begin{document}"),
    );
  });

  it("keeps a referenced item's number: its list cannot become bullets or plain paragraphs", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    // The review's probe: bullets and lifting wrote the label without its number.
    const body = "\\begin{enumerate}\n\\item Alpha\\label{s}\n\\end{enumerate}\n\nSee \\ref{s}.";
    await mount(_fixture, body);
    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "Alpha")));
    for (const choice of ["Bullet list", "No list"]) {
      const row = await openMenu(_fixture, "List: Numbered", [choice]);
      expect(row.getAttribute("aria-disabled"), choice).toBe("true");
    }
    expect(current).toBe(tex(body));
  });

  it("allows list changes that keep every referenced number, and no others", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    // The review's probe: a label on A blocked Bullet list and No list for Alpha alone.
    const body =
      "\\begin{enumerate}\n\\item A\\label{a}\n\\item Alpha\n\\item C\n\\end{enumerate}\n\nSee \\ref{a}.";
    await mount(_fixture, body, "\\usepackage{enumitem}\n");
    const alpha = textPosition(_fixture, "Alpha");
    await act(() => editor(_fixture).commands.setTextSelection({ from: alpha, to: alpha + 5 }));
    for (const choice of ["Bullet list", "No list"]) {
      const row = await openMenu(_fixture, "List: Numbered", [choice]);
      expect(row.getAttribute("aria-disabled"), choice).not.toBe("true");
    }
    // The whole list, with A in it, would lose A's number.
    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "A") + 1));
    const bullets = await openMenu(_fixture, "List: Numbered", ["Bullet list"]);
    expect(bullets.getAttribute("aria-disabled")).toBe("true");
    await chooseMenu(_fixture, "List: Numbered", ["No list"]);
    expect(current).toBe(
      tex(body).replace("\\begin{document}", "\\usepackage{enumitem}\n\\begin{document}"),
    );
  });

  it("keeps a referenced heading numbered", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    // The review's probe: switching numbering off wrote \section* with the label kept.
    const body = "\\section{Alpha}\\label{s}\n\nSee \\ref{s}.";
    await mount(_fixture, body);
    await act(() =>
      editor(_fixture).commands.setTextSelection(textPosition(_fixture, "Alpha") + 1),
    );
    const numbered = await openMenu(_fixture, "Text", ["Paragraph style", "Numbered headings"]);
    expect(numbered.getAttribute("aria-disabled")).toBe("true");
    await act(() => numbered.click());
    await advance();
    expect(current).toBe(tex(body));
  });

  it("disables a paragraph style it cannot write exactly, and leaves that prefix literal", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    // A heading's closing brace would be commented out.
    await mount(_fixture, "Alpha. % tail\n\nBeta.");
    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "Alpha")));
    const section = await openMenu(_fixture, "Text", ["Paragraph style", "Section"]);
    expect(section.getAttribute("aria-disabled")).toBe("true");
    const quote = await openMenu(_fixture, "Text", ["Paragraph style", "Quote"]);
    expect(quote.getAttribute("aria-disabled")).not.toBe("true");
    await act(() => section.click());
    await advance();
    expect(current).toBe(tex("Alpha. % tail\n\nBeta."));

    await typeAtCaret(_fixture, "# ");
    await advance();
    expect(current).toBe(tex("\\# Alpha. % tail\n\nBeta."));
    expect(editor(_fixture).state.selection.$from.parent.type.name).toBe("paragraph");
    expect(_fixture.container.textContent).not.toContain("unavailable in Visual");
  });

  it("leaves a prefix literal when its characters are code, spacing or other digits", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await mount(_fixture, "\\texttt{-}Alpha.\n\n~-Beta.\n\nGamma.\n\nDelta.");
    // Literal typing: the space after code joins the code, as any typed character would.
    const typed = tex("\\texttt{- }Alpha.\n\n~- Beta.\n\n01. Gamma.\n\n\\texttt{- }Delta.");
    const published = nextWriteReceipt(_fixture, (source) => source === typed);
    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "Alpha")));
    await typeAtCaret(_fixture, " ");
    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "Beta")));
    await typeAtCaret(_fixture, " ");
    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "Gamma")));
    await typeAtCaret(_fixture, "01. ");
    // A prefix typed as code stays code.
    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "Delta")));
    await act(() => editor(_fixture).commands.setMark("code"));
    await typeAtCaret(_fixture, "- ");
    await settleTyping(published);
    expect(current).toBe(typed);
    for (const text of ["Alpha", "Beta", "Gamma", "Delta"]) {
      await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, text)));
      expect(editor(_fixture).state.selection.$from.node(1).type.name).toBe("paragraph");
    }
  });

  it("enables the toolbar Undo once text is typed", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await mount(_fixture, "Alpha.");
    const undo = () =>
      _fixture.container.querySelector<HTMLButtonElement>('button[aria-label="Undo"]')!;
    expect(undo().disabled).toBe(true);
    const published = nextWriteReceipt(_fixture, (source) => source === tex("New Alpha."));
    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "Alpha")));
    await typeAtCaret(_fixture, "New ");
    // Enabled while the typing is still being written to the source, and after.
    expect(undo().disabled).toBe(false);
    await settleTyping(published);
    expect(current).toBe(tex("New Alpha."));
    expect(undo().disabled).toBe(false);
    await act(() => undo().click());
    await advance();
    expect(current).toBe(tex("Alpha."));
    expect(undo().disabled).toBe(true);
  });

  it("aligns the current paragraph from the Text menu, shows it, and a second choice removes it", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const body = "Alpha \\emph{kept} 50\\% words.\n\nBeta.";
    await mount(_fixture, body);
    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "Alpha")));
    await chooseMenu(_fixture, "Text", ["Alignment", "Left-aligned text"]);
    const left = tex(
      "\\begin{flushleft}\nAlpha \\emph{kept} 50\\% words.\n\\end{flushleft}\n\nBeta.",
    );
    expect(current).toBe(left);
    // The caret stays in the aligned paragraph.
    expect(editor(_fixture).state.selection.$from.node(1).attrs.environment).toBe("flushleft");
    expect(editor(_fixture).state.selection.$from.parent.textContent).toContain("Alpha");

    const leftRow = await openMenu(_fixture, "Text", ["Alignment", "Left-aligned text"]);
    expect(leftRow.getAttribute("aria-checked")).toBe("true");
    const rightRow = await openMenu(_fixture, "Text", ["Alignment", "Right-aligned text"]);
    expect(rightRow.getAttribute("aria-checked")).toBe("false");
    await act(() => rightRow.click());
    await advance();
    expect(current).toBe(left.replaceAll("flushleft", "flushright"));

    await chooseMenu(_fixture, "Text", ["Alignment", "Right-aligned text"]);
    expect(current).toBe(tex(body));
    expect(editor(_fixture).state.selection.$from.parent.textContent).toContain("Alpha");
    await act(() => editor(_fixture).commands.undo());
    await advance();
    expect(current).toBe(left.replaceAll("flushleft", "flushright"));
  });

  it("makes the selected paragraphs a long quotation, and Paragraph removes it", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const body = "Alpha words.\n\nBeta words.\n\nGamma.";
    await mount(_fixture, body);
    await act(() =>
      editor(_fixture).commands.setTextSelection({
        from: textPosition(_fixture, "words"),
        to: textPosition(_fixture, "Beta") + 2,
      }),
    );
    await chooseMenu(_fixture, "Text", ["Paragraph style", "Long quotation"]);
    expect(current).toBe(
      tex("\\begin{quotation}\nAlpha words.\n\nBeta words.\n\\end{quotation}\n\nGamma."),
    );
    const row = await openMenu(_fixture, "Text", ["Paragraph style", "Long quotation"]);
    expect(row.getAttribute("aria-checked")).toBe("true");
    const paragraph = await openMenu(_fixture, "Text", ["Paragraph style", "Paragraph"]);
    await act(() => paragraph.click());
    await advance();
    expect(current).toBe(tex(body));
  });

  /** Selects the top-level block whose node type is `type`, as a click on a preview does. */
  async function selectBlock(_fixture: _Fixture, type: string) {
    let found = -1;
    editor(_fixture).state.doc.forEach((node, position) => {
      if (found < 0 && node.type.name === type) found = position;
    });
    expect(found).toBeGreaterThanOrEqual(0);
    await act(() => editor(_fixture).commands.setNodeSelection(found));
  }
  const disabled = (row: HTMLElement) => row.getAttribute("aria-disabled") === "true";

  it("aligns rich text and offers Long quotation only where Visual can show it", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const body = "Alpha $x$ and \\textbf{bold} words.\n\nPlain words.";
    await mount(_fixture, body);
    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "Alpha")));
    expect(disabled(await openMenu(_fixture, "Text", ["Paragraph style", "Long quotation"]))).toBe(
      true,
    );
    await chooseMenu(_fixture, "Text", ["Alignment", "Left-aligned text"]);
    expect(current).toBe(
      tex(
        "\\begin{flushleft}\nAlpha $x$ and \\textbf{bold} words.\n\\end{flushleft}\n\nPlain words.",
      ),
    );
    const left = await openMenu(_fixture, "Text", ["Alignment", "Left-aligned text"]);
    expect(left.getAttribute("aria-checked")).toBe("true");
    expect(disabled(left)).toBe(false);
    await act(() => left.click());
    await advance();
    expect(current).toBe(tex(body));

    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "Plain")));
    await chooseMenu(_fixture, "Text", ["Paragraph style", "Long quotation"]);
    expect(current).toBe(
      tex(
        "Alpha $x$ and \\textbf{bold} words.\n\n\\begin{quotation}\nPlain words.\n\\end{quotation}",
      ),
    );
    const quotation = await openMenu(_fixture, "Text", ["Paragraph style", "Long quotation"]);
    expect(quotation.getAttribute("aria-checked")).toBe("true");
    await act(() => quotation.click());
    await advance();
    expect(current).toBe(tex(body));
  });

  it("removes a long quotation without joining paragraphs or hiding text behind a comment", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await mount(_fixture, "Before.\n\\begin{quotation}\nAlpha.\n\\end{quotation}\nNext.");
    await selectBlock(_fixture, "latexRichPreview");
    await chooseMenu(_fixture, "Text", ["Paragraph style", "Paragraph"]);
    expect(current).toBe(tex("Before.\n\nAlpha.\n\nNext."));
    expect(editor(_fixture).state.doc.childCount).toBe(3);

    const commented = "\\begin{quotation}\nAlpha. % tail\n\\end{quotation} Same line.";
    await mount(_fixture, commented);
    await selectBlock(_fixture, "latexRichPreview");
    expect(disabled(await openMenu(_fixture, "Text", ["Paragraph style", "Paragraph"]))).toBe(true);
    const quotation = await openMenu(_fixture, "Text", ["Paragraph style", "Long quotation"]);
    expect(quotation.getAttribute("aria-checked")).toBe("true");
    expect(disabled(quotation)).toBe(true);
    await act(() => quotation.click());
    await advance();
    expect(current).toBe(tex(commented));
  });

  it("leaves a generated loop and the wrapper around a nested heading or list alone", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const loop = "\\n=0\\loop\\advance\\n by 1 Paragraph \\the\\n.\\par\\ifnum\\n<2\\repeat";
    await mount(_fixture, `Before.\n\n${loop}\n\nAfter.`, "\\newcount\\n\n");
    await act(() =>
      editor(_fixture).commands.setTextSelection(textPosition(_fixture, "Paragraph")),
    );
    expect(disabled(await openMenu(_fixture, "Text", ["Alignment", "Right-aligned text"]))).toBe(
      true,
    );
    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "After")));
    await chooseMenu(_fixture, "Text", ["Alignment", "Right-aligned text"]);
    expect(current).toContain(
      `Before.\n\n${loop}\n\n\\begin{flushright}\nAfter.\n\\end{flushright}`,
    );

    const nested =
      "\\begin{flushleft}\nAlpha.\n\\section{Beta.}\n\\begin{itemize}\n\\item Gamma.\n\\end{itemize}\n\\end{flushleft}";
    await mount(_fixture, nested);
    for (const text of ["Beta", "Gamma"]) {
      await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, text)));
      const left = await openMenu(_fixture, "Text", ["Alignment", "Left-aligned text"]);
      expect(left.getAttribute("aria-checked")).toBe("false");
      expect(disabled(left)).toBe(true);
    }
    // Paragraph in the nested heading does not remove the alignment around it.
    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "Beta")));
    await chooseMenu(_fixture, "Text", ["Paragraph style", "Paragraph"]);
    expect(current).toContain("\\begin{flushleft}\nAlpha.\n");
    expect(current).toContain("\\end{flushleft}");
    // In the wrapper's own paragraph, the choice is the wrapper's.
    await act(() => editor(_fixture).commands.setTextSelection(textPosition(_fixture, "Alpha")));
    const left = await openMenu(_fixture, "Text", ["Alignment", "Left-aligned text"]);
    expect(left.getAttribute("aria-checked")).toBe("true");
    expect(disabled(left)).toBe(false);
  });

  it("formats a mixed selection only when it ends before the next block's text", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    for (const [body, first] of [
      ["Alpha.\n\n\\begin{itemize}\n\\item Beta.\n\\item Gamma.\n\\end{itemize}", "Beta"],
      ["Alpha.\n\n\\begin{flushleft}\nBeta.\n\nGamma.\n\\end{flushleft}", "Beta"],
    ] as const) {
      await mount(_fixture, body);
      // Ending at the start of the second nested paragraph reaches into the block.
      await act(() =>
        editor(_fixture).commands.setTextSelection({
          from: textPosition(_fixture, "Alpha"),
          to: textPosition(_fixture, "Gamma"),
        }),
      );
      expect(disabled(await openMenu(_fixture, "Text", ["Alignment", "Right-aligned text"]))).toBe(
        true,
      );
      // Ending at the block's first text position does not.
      await act(() =>
        editor(_fixture).commands.setTextSelection({
          from: textPosition(_fixture, "Alpha"),
          to: textPosition(_fixture, first),
        }),
      );
      await chooseMenu(_fixture, "Text", ["Alignment", "Right-aligned text"]);
      expect(current).toBe(
        tex(body.replace("Alpha.", "\\begin{flushright}\nAlpha.\n\\end{flushright}")),
      );
    }
  });

  it("writes underline, keeps an existing superscript, and clears them", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await mount(_fixture, "Hello \\underline{world} x\\textsuperscript{2}");
    const style = async (label: string) => {
      // The Formatting submenu stays open after a style: open it only the first time.
      if (!document.body.querySelector('[role="menuitemcheckbox"]')) {
        await act(() =>
          _fixture.container.querySelector<HTMLButtonElement>('button[aria-label="Text"]')!.click(),
        );
        await act(() =>
          [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')]
            .find((item) => item.textContent === "Formatting")!
            .click(),
        );
      }
      const row = await vi.waitFor(() => {
        const item = [...document.body.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find(
          (element) => element.textContent?.trim().startsWith(label),
        );
        expect(item).toBeDefined();
        return item!;
      });
      await act(() => row.click());
      await advance();
    };
    // An existing \\underline counts as underlined: Underline removes it instead of adding \\uline.
    await act(() => editor(_fixture).commands.setTextSelection({ from: 7, to: 12 }));
    await style("Underline");
    expect(current).toContain("Hello world x\\textsuperscript{2}");
    expect(current).not.toContain("ulem");
    await act(() => editor(_fixture).commands.setTextSelection({ from: 1, to: 6 }));
    await style("Underline");
    expect(current).toContain("\\uline{Hello}");
    expect(current).toContain("\\usepackage[normalem]{ulem}");
    // Superscript is no longer in the menu, but an existing one is read and kept.
    expect(current).toContain("x\\textsuperscript{2}");
    await act(() => editor(_fixture).commands.setTextSelection({ from: 1, to: 15 }));
    await style("Clear formatting");
    expect(current).toContain("Hello world x2");
    expect(current).not.toContain("\\uline");
    expect(current).not.toContain("textsuperscript");
  });

  it("stops replacing when the document changes under it, and never touches the new text", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const headerSlot = document.createElement("div");
    document.body.append(headerSlot);
    try {
      await mount(_fixture, ["cat cat.", "", "Last cat."].join("\n"), "", headerSlot);
      await openFindAndReplace(_fixture, headerSlot);
      const bar = _fixture.container.querySelector(".scient-markdown-find-bar")!;
      await setField(bar.querySelector<HTMLInputElement>("input[aria-label='Find text']")!, "cat");
      expect(bar.textContent).toContain("1 of 3");
      await act(() => bar.querySelector<HTMLButtonElement>("[aria-label='Show replace']")!.click());
      await setField(
        bar.querySelector<HTMLInputElement>("input[aria-label='Replacement text']")!,
        "dog",
      );
      const published = nextWriteReceipt(
        _fixture,
        (source) => source.includes("cat cat cat.") && source.includes("Last dog."),
      );
      await act(() => {
        bar.querySelector<HTMLButtonElement>("[aria-label='Replace all matches']")!.click();
        // The last paragraph is done; the others wait for a paint. The writer
        // types the searched word at the very start before that paint.
        editor(_fixture).commands.insertContentAt(1, "cat ");
      });
      await settleTyping(published);
      expect(current).toContain("Last dog.");
      // The positions found earlier still hold the word "cat", but they are no
      // longer the words that were matched: nothing in this paragraph changes.
      expect(current).toContain("cat cat cat.");
      expect(current).not.toContain("dog dog");
      expect(_fixture.container.textContent).not.toContain("could not");
    } finally {
      headerSlot.remove();
    }
  });

  // regression: Find counted a match across a LaTeX piece that Replace then skipped.
  it("never finds a match across a locked piece", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const headerSlot = document.createElement("div");
    document.body.append(headerSlot);
    try {
      await mount(_fixture, "Alpha \\mbox{check} beta.\n\nAlso a b.", "", headerSlot);
      await openFindAndReplace(_fixture, headerSlot);
      const bar = _fixture.container.querySelector(".scient-markdown-find-bar")!;
      const find = bar.querySelector<HTMLInputElement>("input[aria-label='Find text']")!;
      await setField(find, "a \uFFFC b");
      expect(bar.textContent).toContain("No results");
      expect(_fixture.container.querySelector("[data-scient-markdown-search-match]")).toBeNull();
      await setField(find, "a b");
      expect(bar.textContent).toContain("1 of 1");
    } finally {
      headerSlot.remove();
    }
  });

  it("draws a REVTeX title block where it is declared and writes one author line narrowly", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    // Keywords are drawn whatever the printing switches, here without showkeys.
    documentClass = "revtex4-2";

    const body =
      "\\title{Gap}\n\\author{Ann}\n\\affiliation{Lab % room 2\n}\n\\author{Bo}\n\\keywords{spin, gap}\n\\maketitle\nBody.";
    await mount(_fixture, body);
    const block = _fixture.container.querySelector(".scient-latex-title-preview")!;
    const fields = [...block.querySelectorAll<HTMLTextAreaElement>("textarea")];
    expect(
      fields.map((field) => [field.getAttribute("aria-label"), field.value, field.disabled]),
    ).toEqual([
      ["Document title", "Gap", false],
      ["Document author", "Ann", false],
      // The comment is a locked piece; the text before it keeps its space, and after it is an
      // empty field.
      ["Document affiliation", "Lab ", false],
      ["Document affiliation", "", false],
      ["Document author", "Bo", false],
    ]);
    // REVTeX prints no date unless one is declared.
    expect(block.querySelector("textarea[aria-label='Document date']")).toBeNull();
    // The keyword list is drawn where it stands, after the title block.
    const keywords = _fixture.container.querySelector<HTMLTextAreaElement>(
      ".scient-latex-keywords textarea",
    )!;
    expect(keywords.value).toBe("spin, gap");
    expect(_fixture.container.querySelector("[data-latex-raw]")).toBeNull();
    await setField(fields[4]!, "Bo Chen");
    expect(current).toBe(tex(body.replace("{Bo}", "{Bo Chen}")));
    await setField(keywords, "spin, gap, magnon");
    expect(current).toBe(tex(body.replace("{Bo}", "{Bo Chen}").replace("gap}", "gap, magnon}")));
  });

  it("saves a second edit in Elsevier's frontmatter against the first one's bytes", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    documentClass = "elsarticle";
    const body = "\\begin{frontmatter}\n\\title{T}\n\\author{Ann}\n\\end{frontmatter}\nBody.";
    await mount(_fixture, body);
    const field = (label: string) =>
      _fixture.container.querySelector<HTMLTextAreaElement>(
        `.scient-latex-title-preview textarea[aria-label='Document ${label}']`,
      )!;
    await setField(field("author"), "AnnX");
    expect(current).toBe(tex(body.replace("{Ann}", "{AnnX}")));
    await setField(field("author"), "AnnXX");
    expect(current).toBe(tex(body.replace("{Ann}", "{AnnXX}")));
    await setField(field("title"), "Title");
    expect(current).toBe(tex(body.replace("{Ann}", "{AnnXX}").replace("{T}", "{Title}")));
  });

  it("saves typing after a field's edge space once, in its own bytes", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    const body = "\\title{T}\n\\author{Ann }\n\\maketitle\nBody.";
    await mount(_fixture, body);
    const author = () =>
      _fixture.container.querySelector<HTMLTextAreaElement>(
        "textarea[aria-label='Document author']",
      )!;
    expect(author().value).toBe("Ann ");
    await setField(author(), "Ann X");
    expect(current).toBe(tex(body.replace("{Ann }", "{Ann X}")));
    await setField(author(), "Ann XY");
    expect(current).toBe(tex(body.replace("{Ann }", "{Ann XY}")));
  });

  it("saves typing at either edge of a spaced or multi-line affiliation", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    documentClass = "revtex4-2";
    const body =
      "\\title{T}\n\\author{Ann}\n\\affiliation{ Lab }\n\\author{Bo}\n\\affiliation{%\n First institution\\\\\n Second line}\n\\maketitle\nBody.";
    await mount(_fixture, body);
    const field = (index: number) =>
      _fixture.container.querySelectorAll<HTMLTextAreaElement>(
        "textarea[aria-label='Document affiliation']",
      )[index]!;
    const spaced = field(0).value;
    await setField(field(0), `${spaced}X`);
    let expected = body.replace("{ Lab }", `{${spaced}X}`);
    expect(current).toBe(tex(expected));
    await setField(field(0), `Y${spaced}X`);
    expected = body.replace("{ Lab }", `{Y${spaced}X}`);
    expect(current).toBe(tex(expected));
    // The second affiliation's lines are fields of their own, around its comment and break.
    expect([1, 2, 3].map((index) => field(index).value)).toEqual([
      "",
      "First institution",
      "Second line",
    ]);
    await setField(field(3), "Second lineX");
    expected = expected.replace("Second line}", "Second lineX}");
    expect(current).toBe(tex(expected));
    await setField(field(2), "ZFirst institution");
    expect(current).toBe(tex(expected.replace(" First", " ZFirst")));
  });

  it("shows a REVTeX switch as source and still saves the author beside it", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    documentClass = "revtex4-2";
    const body = "\\title{T}\n\\author{Ann}\n\\noaffiliation\n\\maketitle\nBody.";
    await mount(_fixture, body);
    const block = _fixture.container.querySelector(".scient-latex-title-preview")!;
    expect(
      [...block.querySelectorAll("textarea")].map((field) => field.getAttribute("aria-label")),
    ).toEqual(["Document title", "Document author"]);
    expect(
      [...block.querySelectorAll(".scient-latex-field-source")].map((piece) => piece.textContent),
    ).toEqual(["\\noaffiliation"]);
    const author = block.querySelector<HTMLTextAreaElement>(
      "textarea[aria-label='Document author']",
    )!;
    await setField(author, "AnnX");
    expect(current).toBe(tex(body.replace("{Ann}", "{AnnX}")));
    await setField(author, "AnnXY");
    expect(current).toBe(tex(body.replace("{Ann}", "{AnnXY}")));
  });

  it("never takes typing into an Elsevier value declared before the document", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    documentClass = "elsarticle";
    const body = "\\begin{frontmatter}\n\\title{T}\n\\end{frontmatter}\nBody.";
    const preamble = "\\author{Ann}\n";
    await mount(_fixture, body, preamble);
    const block = _fixture.container.querySelector(".scient-latex-title-preview")!;
    // The preamble author is drawn where it prints, as source no field writes to.
    expect(block.textContent).toContain("Ann");
    expect(
      [...block.querySelectorAll<HTMLTextAreaElement>("textarea:not(:disabled)")].map(
        (field) => field.value,
      ),
    ).toEqual(["T"]);
    const title = block.querySelector<HTMLTextAreaElement>(
      "textarea[aria-label='Document title']",
    )!;
    await setField(title, "TX");
    const saved = (next: string) =>
      tex(next).replace("\\begin{document}", `${preamble}\\begin{document}`);
    expect(current).toBe(saved(body.replace("{T}", "{TX}")));
    await setField(title, "TXY");
    expect(current).toBe(saved(body.replace("{T}", "{TXY}")));
  });

  it("clears a date, and Undo shows it again for good", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    const preamble = "\\title{T}\n\\author{Ann}\n\\date{May}\n";
    await mount(_fixture, "\\maketitle\nBody.", preamble);
    const original = current;
    const date = () =>
      _fixture.container.querySelector<HTMLTextAreaElement>(
        ".scient-latex-title-preview textarea[aria-label='Document date']",
      )!;
    const line = () => date().closest<HTMLElement>(".scient-latex-field-pieces")!;
    await setField(date(), "");
    expect(current).toBe(original.replace("{May}", "{}"));
    // An empty date prints nothing; its field stays, out of sight.
    expect(line().hidden).toBe(true);
    await act(() => editor(_fixture).commands.undo());
    await advance();
    expect(current).toBe(original);
    expect(date().value).toBe("May");
    expect(line().hidden).toBe(false);
    // Leaving the restored field writes nothing.
    const saved = writes.mock.calls.length;
    await act(() => date().focus());
    await advance();
    await act(() => date().blur());
    await advance();
    expect(writes.mock.calls.length).toBe(saved);
    expect(current).toBe(original);
  });

  it("clears and fills a lone author in its own declaration, and undoes both", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    const preamble = "\\title{T}\n\\author{Ann}\n";
    await mount(_fixture, "\\maketitle\nBody.", preamble);
    const original = current;
    const author = () =>
      _fixture.container.querySelector<HTMLTextAreaElement>(
        ".scient-latex-title-preview textarea[aria-label='Document author']",
      )!;
    await setField(author(), "");
    expect(current).toBe(original.replace("{Ann}", "{}"));
    expect(author().value).toBe("");
    await setField(author(), "Bob");
    expect(current).toBe(original.replace("{Ann}", "{Bob}"));
    await act(() => editor(_fixture).commands.undo());
    await advance();
    expect(current).toBe(original.replace("{Ann}", "{}"));
    expect(author().value).toBe("");
    await act(() => editor(_fixture).commands.undo());
    await advance();
    expect(current).toBe(original);
    expect(author().value).toBe("Ann");
    const saved = writes.mock.calls.length;
    await act(() => author().focus());
    await act(() => author().blur());
    await advance();
    expect(writes.mock.calls.length).toBe(saved);
  });

  it("adds a missing author, which then is an entry, and Undo takes it away", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    const preamble = "\\title{T}\n";
    await mount(_fixture, "\\maketitle\nBody.", preamble);
    const original = current;
    const block = _fixture.container.querySelector<HTMLElement>(".scient-latex-title-preview")!;
    await act(() =>
      block.dispatchEvent(new CustomEvent("scient-latex-edit-title", { detail: "author" })),
    );
    await advance();
    const added = block.querySelector<HTMLTextAreaElement>(
      "textarea[aria-label='Document author']",
    )!;
    expect(added.closest("[data-front-matter]")).toBeNull();
    await setField(added, "Ann");
    expect(current).toBe(original.replace("\\title{T}\n", "\\title{T}\n\\author{Ann}\n"));
    const entry = block.querySelector<HTMLTextAreaElement>(
      "[data-front-matter='author'] textarea[aria-label='Document author']",
    )!;
    expect(entry.value).toBe("Ann");
    expect(block.querySelectorAll("textarea[aria-label='Document author']")).toHaveLength(1);
    await act(() => editor(_fixture).commands.undo());
    await advance();
    expect(current).toBe(original);
    expect(block.querySelector("textarea[aria-label='Document author']")).toBeNull();
  });

  // Round 7, decision 1: a field's edit is its input's changes, placed where each stands.
  it("deletes the selected spelling and keeps both edits of one input where they stand", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    const preamble = '\\title{A M\\"uller\nStudy}\n\\author{M\u00fcller, M\\"uller}\n';
    await mount(_fixture, "\\maketitle\nBody.", preamble);
    const original = current;
    const field = (name: string) =>
      _fixture.container.querySelector<HTMLTextAreaElement>(
        `.scient-latex-title-preview textarea[aria-label='Document ${name}']`,
      )!;
    await fieldInput(field("author"), 0, 8, "");
    await advance();
    expect(current).toBe(original.replace("{M\u00fcller, M", "{M"));
    const title = field("title");
    await fieldInput(title, 0, 0, "X");
    await fieldInput(title, title.value.length, title.value.length, "Y");
    await advance();
    expect(current).toBe(
      original
        .replace("{M\u00fcller, M", "{M")
        .replace("{A M", "{XA M")
        .replace("Study}", "StudyY}"),
    );
  });

  it("types on after a space it saved, without writing the space again", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    await mount(_fixture, "\\maketitle\nBody.", "\\title{T}\n\\author{Ann\\\\Bob}\n");
    const original = current;
    const author = () =>
      _fixture.container.querySelector<HTMLTextAreaElement>(
        ".scient-latex-title-preview textarea[aria-label='Document author']",
      )!;
    await fieldInput(author(), 3, 3, " ");
    await advance();
    expect(current).toBe(original.replace("{Ann", "{Ann "));
    expect(author().value).toBe("Ann ");
    for (const [at, letter] of [
      [4, "L"],
      [5, "e"],
      [6, "e"],
    ] as const)
      await fieldInput(author(), at, at, letter);
    await advance();
    expect(current).toBe(original.replace("{Ann", "{Ann Lee"));
    expect(author().value).toBe("Ann Lee");
    expect(author().hasAttribute("data-local-draft")).toBe(false);
  });

  // Round 7, decision 2: text typed after a bare command saves.
  it("saves a place after \\today and a word after a logo", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    let finish: (() => boolean) | null = null;
    await mount(
      _fixture,
      "\\maketitle\nBody.",
      "\\title{A \\LaTeX}\n\\author{Ann}\n\\date{\\today}\n",
      null,
      (value) => {
        finish = value;
      },
    );
    const original = current;
    const last = (name: string) =>
      [
        ..._fixture.container.querySelectorAll<HTMLTextAreaElement>(
          `.scient-latex-title-preview textarea[aria-label='Document ${name}']`,
        ),
      ].at(-1)!;
    await act(() => last("date").focus());
    await fieldInput(last("date"), 0, 0, ", Paris");
    await advance();
    expect(current).toBe(original.replace("{\\today}", "{\\today, Paris}"));
    await fieldInput(last("title"), 0, 0, " Guide");
    await advance();
    expect(current).toBe(
      original.replace("{\\today}", "{\\today, Paris}").replace("\\LaTeX}", "\\LaTeX{} Guide}"),
    );
    expect(finish!()).toBe(true);
  });

  const shiftEnter = (field: HTMLTextAreaElement, at: number) =>
    act(() => {
      field.focus();
      field.setSelectionRange(at, at);
      field.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });

  it("keeps the accent and source line end through paste and Shift+Enter", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    await mount(_fixture, "\\maketitle\nBody.", '\\title{M\\"uller\nStudy}\n');
    const original = current;
    const title = _fixture.container.querySelector<HTMLTextAreaElement>(
      "textarea[aria-label='Document title']",
    )!;
    await act(() => {
      title.focus();
      title.setSelectionRange(title.value.length, title.value.length);
      const data = new DataTransfer();
      data.setData("text/plain", " X\r\nY");
      title.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
    });
    await advance();
    const pasted = original.replace("Study}", "Study X Y}");
    expect(current).toBe(pasted);
    await shiftEnter(title, 6);
    await advance();
    expect(current).toBe(pasted.replace("uller", "uller\\\\"));
  });

  it("removes only the space typed before an existing line end and break", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    await mount(_fixture, "\\maketitle\nBody.", "\\author{Ann\n\\\\Bob}\n");
    const original = current;
    const author = () =>
      _fixture.container.querySelector<HTMLTextAreaElement>(
        "textarea[aria-label='Document author']",
      )!;
    await fieldInput(author(), 3, 3, " ");
    await advance();
    expect(current).toBe(original.replace("{Ann", "{Ann "));
    expect(author().value).toBe("Ann ");
    await fieldInput(author(), 3, 4, "");
    await advance();
    expect(current).toBe(original);
    expect(author().value).toBe("Ann");
    await fieldInput(author(), 3, 3, " ");
    await advance();
    await fieldInput(author(), 4, 4, "Lee");
    await advance();
    expect(current).toBe(original.replace("{Ann", "{Ann Lee"));
  });

  it.for(["undo", "refusal"] as const)(
    "removes a saved space after %s before typing on",
    async (action, testContext) => {
      await using _fixture = _createFixture(testContext);
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
      await _setupFixture0(_fixture);
      await mount(_fixture, "\\maketitle\nBody.", "\\author{Ann\\\\Bob}\n");
      const original = current;
      const author = () =>
        _fixture.container.querySelector<HTMLTextAreaElement>(
          "textarea[aria-label='Document author']",
        )!;
      if (action === "refusal") refuseResult = () => true;
      await fieldInput(author(), 3, 3, " ");
      await advance();
      refuseResult = null;
      if (action === "undo") {
        expect(current).toBe(original.replace("{Ann", "{Ann "));
        await act(() => editor(_fixture).commands.undo());
        await advance();
      }
      expect(current).toBe(original);
      expect(author().value).toBe("Ann");
      await fieldInput(author(), 3, 3, " Lee");
      await advance();
      expect(current).toBe(original.replace("{Ann", "{Ann Lee"));
    },
  );

  it("edits a keyword gap between comments and refills the middle keyword", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    documentClass = "elsarticle";
    await mount(
      _fixture,
      "\\begin{frontmatter}\n\\title{T}\n\\begin{keyword}\n%% a\n\n%% b\nECG \\sep test \\sep Study\n\\end{keyword}\n\\end{frontmatter}\nBody.",
    );
    const original = current;
    const fields = () => [
      ..._fixture.container.querySelectorAll<HTMLTextAreaElement>(
        ".scient-latex-keywords textarea",
      ),
    ];
    expect(fields().map((field) => field.value)).toEqual(["", " ", "ECG", "test", "Study"]);
    await fieldInput(fields()[1]!, 0, 1, "");
    await advance();
    expect(current).toBe(original.replace("\n\n%% b", "\n%% b"));
    await fieldInput(fields()[1]!, 0, 0, " ");
    await advance();
    expect(current).toBe(original.replace("\n\n%% b", "\n %% b"));
    await fieldInput(fields()[1]!, 1, 1, "Method");
    await advance();
    const changed = original.replace("\n\n%% b", "\n Method%% b");
    expect(current).toBe(changed);
    await fieldInput(fields()[3]!, 0, 4, "");
    await advance();
    expect(current).toBe(changed.replace("test ", " "));
    await fieldInput(fields()[3]!, 0, 0, "test");
    await advance();
    expect(current).toBe(changed);
  });

  it("splits only an accepted keyed affiliation and continues in its second run", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    documentClass = "elsarticle";
    let finish: (() => boolean) | null = null;
    await mount(
      _fixture,
      "\\begin{frontmatter}\n\\title{T}\n\\affiliation{city={New York},country={USA}}\n\\end{frontmatter}\nBody.",
      "",
      null,
      (value) => {
        finish = value;
      },
    );
    const original = current;
    const fields = () => [
      ..._fixture.container.querySelectorAll<HTMLTextAreaElement>(
        "textarea[aria-label='Document affiliation']",
      ),
    ];
    refuseResult = () => true;
    await shiftEnter(fields()[0]!, 3);
    await advance();
    expect(current).toBe(original);
    expect(fields().map((field) => field.value)).toEqual(["New York", "USA"]);
    refuseResult = null;
    await shiftEnter(fields()[0]!, 3);
    await advance();
    expect(current).toBe(original.replace("New York", "New\\\\ York"));
    expect(fields().map((field) => field.value)).toEqual(["New", "York", "USA"]);
    expect(document.activeElement).toBe(fields()[1]);
    await act(() => editor(_fixture).commands.undo());
    await advance();
    expect(current).toBe(original);
    expect(fields().map((field) => field.value)).toEqual(["New York", "USA"]);
    await act(() => editor(_fixture).commands.redo());
    await advance();
    expect(current).toBe(original.replace("New York", "New\\\\ York"));
    expect(fields().map((field) => field.value)).toEqual(["New", "York", "USA"]);
    await fieldInput(fields()[1]!, 0, 0, "X");
    await advance();
    expect(current).toBe(original.replace("New York", "New\\\\ XYork"));
    expect(finish!()).toBe(true);
  });

  // Round 7, decision 4: Shift+Enter in a title or byline writes a line break; a pasted line
  // end is a space; elsewhere Shift+Enter does nothing.
  it("writes Shift+Enter in a title as a break and types on in the line after it", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    let finish: (() => boolean) | null = null;
    await mount(
      _fixture,
      "\\maketitle\nBody.",
      "\\title{Long title}\n\\author{Ann}\n\\date{May}\n",
      null,
      (value) => {
        finish = value;
      },
    );
    const original = current;
    const fields = (name: string) => [
      ..._fixture.container.querySelectorAll<HTMLTextAreaElement>(
        `.scient-latex-title-preview textarea[aria-label='Document ${name}']`,
      ),
    ];
    await shiftEnter(fields("title")[0]!, 4);
    await advance();
    expect(current).toBe(original.replace("{Long title}", "{Long\\\\ title}"));
    expect(fields("title").map((field) => field.value)).toEqual(["Long", "title"]);
    expect(document.activeElement).toBe(fields("title")[1]);
    await fieldInput(fields("title")[1]!, 0, 0, "X");
    await advance();
    expect(current).toBe(original.replace("{Long title}", "{Long\\\\ Xtitle}"));
    // A date takes no break.
    await shiftEnter(fields("date")[0]!, 1);
    await advance();
    expect(fields("date")[0]!.value).toBe("May");
    // Pasted lines are one line.
    const author = fields("author")[0]!;
    await act(() => {
      author.focus();
      author.setSelectionRange(3, 3);
      const data = new DataTransfer();
      data.setData("text/plain", " and\nBo\r\nLee");
      author.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
    });
    await advance();
    expect(current).toBe(
      original.replace("{Long title}", "{Long\\\\ Xtitle}").replace("{Ann}", "{Ann and Bo Lee}"),
    );
    expect(finish!()).toBe(true);
  });

  // Round 7, decision 3: a refused edit does not stay on screen as a draft.
  it("keeps \\maketitle's star as source, and the paragraph after it never joins it", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    documentClass = "scrartcl";
    await mount(_fixture, "\\maketitle*\nBody.", "\\title{T}\n");
    const original = current;
    const paragraphs = () => {
      const texts: string[] = [];
      editor(_fixture).state.doc.descendants((node) => {
        if (node.type.name === "paragraph") texts.push(node.textContent);
      });
      return texts;
    };
    expect(paragraphs()).toEqual(["Body."]);
    // The reader deletes what starts the paragraph, then types a star and an option there.
    let published = nextWriteReceipt(_fixture, (source) => source !== original);
    await act(() => {
      const view = editor(_fixture).view;
      const at = textPosition(_fixture, "Body.");
      view.dispatch(view.state.tr.delete(at, at + 1));
    });
    await settleTyping(published);
    expect(current).toBe(original.replace("*\nBody.", "*\nody."));
    published = nextWriteReceipt(_fixture, (source) => source.includes("[4]"));
    await act(() => {
      const view = editor(_fixture).view;
      view.dispatch(view.state.tr.insertText("[4]", textPosition(_fixture, "ody.")));
    });
    await settleTyping(published);
    expect(current).toBe(original.replace("*\nBody.", "*\n{}[4]ody."));
    expect(current).not.toMatch(/\\maketitle[A-Za-z@]/u);
    expect(paragraphs()).toEqual(["[4]ody."]);
  });

  it("edits a slide title whose short form carries a comment", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    documentClass = "beamer";
    await mount(
      _fixture,
      "\\maketitle\nBody.",
      "\\title[Short% note\n]{Long Title}\n\\author{Ann}\n",
    );
    const original = current;
    const field = _fixture.container.querySelector<HTMLTextAreaElement>(
      ".scient-latex-title-preview [data-front-matter='title'] textarea[aria-label='Document title']",
    )!;
    expect(field.value).toBe("Long Title");
    await fieldInput(field, field.value.length, field.value.length, "X");
    await advance();
    expect(current).toBe(original.replace("{Long Title}", "{Long TitleX}"));
  });

  it("draws a grouped title as written, with no field that adds another", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    await mount(_fixture, "\\maketitle\nBody.", "{\\title{Long Title}}\n\\author{Ann}\n");
    const original = current;
    const block = _fixture.container.querySelector<HTMLElement>(".scient-latex-title-preview")!;
    expect(block.querySelector("[data-front-matter='title']")?.textContent).toContain(
      "\\title{Long Title}",
    );
    await act(() =>
      block.dispatchEvent(new CustomEvent("scient-latex-edit-title", { detail: "title" })),
    );
    await advance();
    expect(block.querySelector("textarea[aria-label='Document title']")).toBeNull();
    expect(current).toBe(original);
  });

  it("shows the source again when a title field's edit is refused", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    let finish: (() => boolean) | null = null;
    await mount(_fixture, "\\maketitle\nBody.", "\\title{Plain}\n", null, (value) => {
      finish = value;
    });
    const original = current;
    refuseResult = () => true;
    const title = _fixture.container.querySelector<HTMLTextAreaElement>(
      ".scient-latex-title-preview textarea[aria-label='Document title']",
    )!;
    await fieldInput(title, 5, 5, "X");
    await advance();
    await advance();
    expect(current).toBe(original);
    expect(title.value).toBe("Plain");
    expect(title.hasAttribute("data-local-draft")).toBe(false);
    expect(finish!()).toBe(true);
  });

  it("edits the LNCS names beside their institute marks", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    documentClass = "llncs";
    const body =
      "\\title{T}\n\\author{Ann\\inst{1} \\and Bo\\inst{2}}\n\\institute{Lab}\n\\maketitle\nBody.";
    await mount(_fixture, body);
    // The fields that hold a name; the empty ones beside the marks keep their places.
    const names = () =>
      [
        ...(_fixture.container.querySelectorAll<HTMLTextAreaElement>(
          "textarea[aria-label='Document author']",
        ) ?? []),
      ].filter((field) => field.value);
    expect(names().map((field) => field.value)).toEqual(["Ann", "Bo"]);
    await setField(names()[0]!, "AnnX");
    expect(current).toBe(tex(body.replace("{Ann", "{AnnX")));
    await setField(names()[1]!, "BoY");
    expect(current).toBe(tex(body.replace("{Ann", "{AnnX").replace("Bo\\", "BoY\\")));
  });

  it("saves typing in a quote inside a list item and keeps its line breaks", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    const body =
      "\\begin{itemize}\n\\item Romagny\n\\begin{quote}\nfirst line\nsecond line\n\\end{quote}\n\\item Next\n\\end{itemize}";
    await mount(_fixture, body);
    for (const [at, typed, saved] of [
      ["second", "X", "secXond"],
      ["secXond", "Y", "secXYond"],
    ] as const) {
      const before = textPosition(_fixture, at) + at.indexOf("ond");
      await act(() => editor(_fixture).commands.setTextSelection(before));
      const published = nextWriteReceipt(_fixture, (source) => source.includes(saved));
      await typeAtCaret(_fixture, typed);
      await settleTyping(published);
      await act(() => editor(_fixture).commands.blur());
      await advance();
      expect(_fixture.container.querySelector("blockquote")?.textContent).toContain(saved);
      expect(current).toBe(tex(body.replace("second", saved)));
    }
  });

  it("draws enumitem marks, label fonts and a list's own counter setting", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await mount(
      _fixture,
      "\\begin{itemize}[label=--]\n\\item red\n\\end{itemize}\n\n\\begin{enumerate}[label=\\textbf{A\\arabic*}]\n\\setcounter{enumi}{6}\n\\item seventh\n\\end{enumerate}",
      "\\usepackage{enumitem}\n",
    );
    expect(_fixture.container.querySelector("[data-latex-raw]")).toBeNull();
    const bullet = _fixture.container.querySelector<HTMLElement>("ul[data-latex-list-marker]")!;
    expect(bullet.style.getPropertyValue("--scient-latex-list-marker")).toBe('"–"');
    const numbered = _fixture.container.querySelector<HTMLElement>("ol")!;
    expect(numbered.dataset.latexListFont).toBe("textbf");
    expect(numbered.style.getPropertyValue("--scient-latex-list-prefix")).toBe('"A"');
    // The counter line is a small piece; the item after it shows one past the value it set.
    expect(numbered.querySelector<HTMLElement>("li")!.style.getPropertyValue("counter-set")).toBe(
      "list-item 7",
    );
  });

  it("draws a letter as the letter class prints it and writes its opening narrowly", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    documentClass = "letter";

    const body =
      "\\begin{letter}{Research Office\\\\Internal mail}\n\\opening{Dear colleagues,}\nFor your records.\n\\closing{With thanks,}\n\\encl{Form}\n\\end{letter}";
    const preamble = "\\signature{Yara}\n\\address{12 College Road}\n\\date{4 May}\n";
    await mount(_fixture, body, preamble);
    expect(_fixture.container.querySelector("[data-latex-raw]")).toBeNull();
    expect(_fixture.container.querySelector(".scient-latex-letter-sender")?.textContent).toBe(
      "12 College Road4 May",
    );
    expect(_fixture.container.querySelector(".scient-latex-letter-recipient")?.textContent).toBe(
      "Research Office\nInternal mail",
    );
    expect(_fixture.container.querySelector(".scient-latex-letter-signature")?.textContent).toBe(
      "Yara",
    );
    expect(_fixture.container.querySelector('[data-letter-line="encl"]')?.textContent).toContain(
      "encl:",
    );
    const opening = _fixture.container.querySelector<HTMLTextAreaElement>(
      '[data-letter-line="opening"] textarea',
    )!;
    await setField(opening, "Dear all,");
    expect(current).toBe(
      tex(body.replace("Dear colleagues,", "Dear all,")).replace(
        "\\begin{document}",
        preamble + "\\begin{document}",
      ),
    );
  });

  it("types in a reference list entry and writes only the typed text", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const body =
      "\\begin{thebibliography}{9}\n%% numbered\n\\bibitem{a}\n  A. Author,\n  \\textit{Title}.\n\\bibitem{b} B.,% note\n Other.\n\\end{thebibliography}";
    await mount(_fixture, body);
    expect(_fixture.container.querySelector("[data-latex-raw]")).toBeNull();
    // The entry with a comment in its text is drawn and locked.
    expect(_fixture.container.querySelector('[data-table-cell="bibitem-1"]')).toBeNull();
    const field = _fixture.container.querySelector<HTMLElement>('[data-table-cell="bibitem-0"]') as
      | (HTMLElement & { editor?: Editor })
      | null;
    expect(field?.getAttribute("aria-label")).toBe("a");
    await act(() => field!.editor!.commands.focus("end"));
    await act(() => field!.editor!.commands.insertContent(" 2024."));
    await advance();
    expect(current).toBe(tex(body.replace("\\textit{Title}.", "\\textit{Title}. 2024.")));
  });

  it("keeps Backspace typed in the title inside the title, whatever the document selects", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await mount(_fixture, "\\maketitle\nFirst.\n\nSecond.", "\\title{Title}\n");
    const title = _fixture.container.querySelector<HTMLTextAreaElement>(
      "textarea[aria-label='Document title']",
    )!;
    // The document's own selection is the whole title block, as after a click on it.
    const titlePosition = editor(_fixture).view.posAtDOM(
      title.closest(".scient-latex-title-preview")!,
      0,
    );
    await act(() => editor(_fixture).commands.setNodeSelection(Math.max(0, titlePosition - 1)));
    await act(async () => title.focus());
    const backspace = new KeyboardEvent("keydown", {
      key: "Backspace",
      bubbles: true,
      cancelable: true,
    });
    await act(async () => {
      title.dispatchEvent(backspace);
    });
    // The field keeps the key; the document editor neither deletes nor blocks it.
    expect(backspace.defaultPrevented).toBe(false);
    expect(current).toContain("\\maketitle");
    expect(current).toContain("\\title{Title}");
    expect(current).toContain("First.");
    expect(current).toContain("Second.");
  });
  it("keeps an accepted raw edit recoverable when Cancel and Escape cannot checkpoint it", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const raw = "\\custom{Original}";
    const draft = "\\custom{Retained}";
    const finish: { current: (() => boolean) | null } = { current: null };
    await mount(_fixture, raw, "", null, (callback) => {
      finish.current = callback;
    });
    await act(() =>
      _fixture.container.querySelector<HTMLElement>(".scient-latex-visual-raw pre")!.click(),
    );
    const field = () =>
      _fixture.container.querySelector<HTMLTextAreaElement>(
        "textarea[aria-label='Block LaTeX source']",
      );
    await setField(field()!, draft);
    expect(readStoredRecovery("synthetic-editor-test")?.text).toContain(draft);
    const quota = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new DOMException("Synthetic quota failure", "QuotaExceededError");
    });
    const button = (name: string) =>
      [..._fixture.container.querySelectorAll<HTMLButtonElement>("button")].find(
        (item) => item.textContent === name,
      )!;
    await act(() => button("Apply LaTeX").click());
    await advance();
    expect(current).toBe(tex(draft));
    expect(writes).toHaveBeenCalledOnce();
    expect(readPersistedVisualDraft("synthetic-editor-test")).toBeNull();
    await act(() => button("Cancel").click());
    expect(field()?.value).toBe(draft);
    expect(readStoredRecovery("synthetic-editor-test")?.text).toContain(draft);
    await act(() =>
      field()!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
    expect(field()?.value).toBe(draft);
    expect(finish.current?.()).toBe(false);
    quota.mockRestore();
    await act(() => button("Cancel").click());
    expect(field()).toBeNull();
    expect(readPersistedVisualDraft("synthetic-editor-test")?.source).toBe(tex(draft));
    expect(readStoredRecovery("synthetic-editor-test")).toBeNull();
    expect(writes).toHaveBeenCalledOnce();
    expect(finish.current?.()).toBe(true);
  });
  it("keeps distinct native undo events when two nonadjacent typing edits coalesce", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await mount(_fixture, "First words.\n\nSecond words.");
    const original = current;
    let first = -1;
    let second = -1;
    editor(_fixture).state.doc.descendants((node, position) => {
      if (node.isText && node.text === "First words.") first = position;
      if (node.isText && node.text === "Second words.") second = position;
    });
    expect(first).toBeGreaterThan(0);
    expect(second).toBeGreaterThan(first);
    const expected = original
      .replace("First words.", "A First words.")
      .replace("Second words.", "B Second words.");
    const published = nextWriteReceipt(_fixture, (source) => source === expected);
    await act(() => {
      editor(_fixture).commands.setTextSelection(first);
      editor(_fixture).commands.insertContent("A ");
      editor(_fixture).commands.setTextSelection(second + 2);
      editor(_fixture).commands.insertContent("B ");
    });
    await settleTyping(published);
    expect(current).toBe(
      original
        .replace("First words.", "A First words.")
        .replace("Second words.", "B Second words."),
    );
    await act(() => editor(_fixture).commands.undo());
    await advance();
    expect(current).toBe(original.replace("First words.", "A First words."));
    await act(() => editor(_fixture).commands.undo());
    await advance();
    expect(current).toBe(original);
  });

  it("splits the correct native list item immediately after typing shifts its range", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await mount(
      _fixture,
      "\\begin{itemize}\r\n  \\item First words\r\n\r\n  \\item Second words\r\n\\end{itemize}",
    );
    const original = current;
    let first = -1;
    let second = -1;
    editor(_fixture).state.doc.descendants((node, position) => {
      if (node.isText && node.text === "First words") first = position;
      if (node.isText && node.text === "Second words") second = position + "Second".length;
    });
    await act(() => {
      editor(_fixture).commands.setTextSelection(first);
      editor(_fixture).commands.insertContent("A long ");
      editor(_fixture).commands.setTextSelection(second + "A long ".length);
      expect(editor(_fixture).commands.splitListItem("listItem")).toBe(true);
    });
    await advance();
    const split = current;
    const nativeList = projectLatexVisualDocument(split).content.content![0]!;
    expect(
      nativeList.content!.map((item) =>
        item.content![0]!.content!.map((node) => node.text ?? "").join(""),
      ),
    ).toEqual(["A long First words", "Second", "words"]);
    await act(() => editor(_fixture).commands.undo());
    await advance();
    expect(current).toBe(original.replace("First words", "A long First words"));
    await act(() => editor(_fixture).commands.undo());
    await advance();
    expect(current).toBe(original);
    await act(() => editor(_fixture).commands.redo());
    await advance();
    await act(() => editor(_fixture).commands.redo());
    await advance();
    expect(current).toBe(split);
  });

  it("does not join a page break to prose on deletion or the next edit", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    await mount(_fixture, "\\newpage.Body.");
    const from = textPosition(_fixture, ".Body.");
    const original = current;
    const first = nextWriteReceipt(_fixture, (source) => source !== original);
    await deleteRange(_fixture, from, from + 1);
    await settleTyping(first);
    expect(current).toBe(tex("\\newpage{}Body."));
    const end = textPosition(_fixture, "Body.") + 4;
    const second = nextWriteReceipt(_fixture, (source) => source.includes(" text"));
    await act(() => editor(_fixture).commands.setTextSelection(end));
    await typeAtCaret(_fixture, " text");
    await settleTyping(second);
    expect(current).toBe(tex("\\newpage{}Body text."));
  });

  it("starts with the writing row hidden, remembers the toggle, and runs Insert from / at any width", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    // No saved client settings, as after a fresh install.
    localStorage.clear();
    __resetClientSettingsPersistenceForTests();
    await ensureClientSettingsHydrated();

    await mount(_fixture);
    const row = _fixture.container.querySelector<HTMLElement>(
      '[role="toolbar"][aria-label="Writing tools"]',
    )!;
    const toggle = (label: string) =>
      row.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
    expect(row.querySelector('button[aria-label="Text"]')).toBeNull();

    await act(() => toggle("Show formatting tools")!.click());
    expect(row.querySelector('button[aria-label="Text"]')).not.toBeNull();
    await vi.waitFor(() => expect(savedRowChoice()).toBe(true));

    await act(() => toggle("Hide formatting tools")!.click());
    expect(row.querySelector('button[aria-label="Text"]')).toBeNull();
    await vi.waitFor(() => expect(savedRowChoice()).toBe(false));

    const menu = () => document.body.querySelector('[role="menu"][data-latex-insert-menu]');
    // "/" in a new empty paragraph after "Hello" opens Insert, wherever its button is.
    const slash = async () => {
      await act(async () => {
        editor(_fixture).commands.setTextSelection(6);
        editor(_fixture).commands.splitBlock();
      });
      const event = new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true });
      await act(() => editor(_fixture).view.dom.dispatchEvent(event));
      expect(event.defaultPrevented).toBe(true);
      await vi.waitFor(() => expect(menu()).not.toBeNull());
    };
    const closed = async () => {
      await advance();
      await vi.waitFor(() => expect(menu()).toBeNull());
      expect(toggle("Show formatting tools")).not.toBeNull();
      expect(savedRowChoice()).toBe(false);
    };
    let pageBreaks = 0;
    for (const width of [800, 400]) {
      _fixture.container.style.width = `${width}px`;
      await advance();

      await slash();
      await act(() =>
        menu()!.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        ),
      );
      await closed();

      await slash();
      const item = [...menu()!.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((element) =>
        element.textContent?.includes("Page break"),
      )!;
      await act(() => item.click());
      await closed();
      pageBreaks += 1;
      expect(current.split("\\newpage").length - 1).toBe(pageBreaks);

      // The explicit toggle still shows and hides the row afterwards.
      await act(() => toggle("Show formatting tools")!.click());
      expect(toggle("Hide formatting tools")).not.toBeNull();
      await act(() => toggle("Hide formatting tools")!.click());
      expect(toggle("Show formatting tools")).not.toBeNull();
      await vi.waitFor(() => expect(savedRowChoice()).toBe(false));
    }

    // A refused storage write still shows and hides the row for this session.
    const refused = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Storage is full", "QuotaExceededError");
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await act(() => toggle("Show formatting tools")!.click());
    expect(row.querySelector('button[aria-label="Text"]')).not.toBeNull();
    await act(() => toggle("Hide formatting tools")!.click());
    expect(row.querySelector('button[aria-label="Text"]')).toBeNull();
    refused.mockRestore();
  });

  it("does not write on mount; spaces, Enter and undo save real source", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await mount(_fixture);
    expect(writes).not.toHaveBeenCalled();
    let published = nextWriteReceipt(_fixture, (source) => source === tex("Hello world"));
    await act(async () => {
      editor(_fixture).commands.setTextSelection(6);
      editor(_fixture).commands.insertContent(" world");
    });
    await settleTyping(published);
    expect(current).toBe(tex("Hello world"));
    await act(async () => {
      editor(_fixture).commands.splitBlock();
    });
    await advance();
    // The new paragraph is written once it has text.
    expect(current).toBe(tex("Hello world"));
    expect(editor(_fixture).state.doc.childCount).toBe(2);
    published = nextWriteReceipt(_fixture, (source) => source.includes("Hello world\n\nNext"));
    await act(async () => {
      editor(_fixture).commands.insertContent("Next");
    });
    await settleTyping(published);
    expect(current).toContain("Hello world\n\nNext");
    await act(async () => {
      editor(_fixture).commands.undo();
    });
    await advance();
    expect(current).not.toContain("Next");
    await act(async () => {
      editor(_fixture).commands.redo();
    });
    await advance();
    expect(current).toContain("Next");
  });
  it("keeps a table caption's short title and label when its text is deleted", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    // The review's probe: the reference would lose its label.
    const table = (caption: string) =>
      `\\begin{table}\n\\caption[Short]{${caption}}\\label{t}\n\\begin{tabular}{l}a\\\\\\end{tabular}\n\\end{table}\n\nSee \\ref{t}.`;
    await mount(_fixture, table("A"));
    await selectBlock(_fixture, "latexRichPreview");
    await setField(
      _fixture.container.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="Table caption"]',
      )!,
      "",
    );
    expect(current).toBe(tex(table("")));
  });
  it("retains rapid edits in different table cells", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await mount(_fixture, "\\begin{tabular}{ll}\nOne & Two\\\\\n\\end{tabular}");
    const fields = [..._fixture.container.querySelectorAll<HTMLElement>("[data-table-cell]")].map(
      (field) => (field as HTMLElement & { editor: Editor }).editor,
    );
    await act(() => {
      fields[0]!.chain().selectAll().insertContent("First").run();
      fields[1]!.chain().selectAll().insertContent("Second").run();
    });
    await advance();
    expect(current).toContain("First & Second");
  });
  it("rejects a destructive transaction spanning protected source", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await mount(_fixture, "Hello\n\n\\custom{keep}");
    const before = current;
    const beforeDocument = editor(_fixture).state.doc;
    await act(async () => {
      editor(_fixture).commands.selectAll();
      editor(_fixture).commands.deleteSelection();
    });
    expect(current).toBe(before);
    expect(editor(_fixture).state.doc).toBe(beforeDocument);
    expect(_fixture.container.textContent).toContain("This edit is unavailable in Visual");
  });

  it("projects each physical undo target once and checks the accepted setup on replay", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const original = tex("First paragraph.\n\n% preserve\nSecond paragraph.");
    const owner = createLatexVisualTestOwner(original);
    let setupSuffix = "";
    const physical = { documentId: "body", path: "body.tex" };
    const admissions: string[] = [];
    function Harness() {
      const [snapshot, setSnapshot] = useState(owner.snapshot);
      return (
        <LatexVisualEditor
          draftKey="synthetic-editor-test"
          fileRevision="r1"
          source={snapshot.source}
          sourceSnapshot={snapshot}
          disabled={false}
          onEditingChange={() => {}}
          onOpenSource={() => {}}
          onEdit={({ snapshot, edit }) => {
            const target = edit.physical?.[0];
            if (admissions.length) expect(target).toMatchObject(physical);
            const result = owner.edit({ snapshot, edit: target ?? edit });
            if (!result.accepted) return result;
            const next = { ...result.snapshot, setupSource: result.snapshot.source + setupSuffix };
            admissions.push(next.source);
            setSnapshot(next);
            return {
              accepted: true,
              snapshot: next,
              inverseEdit: {
                source: next.source,
                patches: [],
                physical: [{ ...physical, ...result.inverseEdit }],
              },
            };
          }}
        />
      );
    }
    await renderMountedEditor(_fixture, <Harness />);
    await act(() => {
      editor(_fixture).commands.setTextSelection(6);
      editor(_fixture).commands.splitBlock();
    });
    const split = owner.snapshot.source;
    expect(split).not.toBe(original);
    const parsed: string[] = [];
    projections.observe = (source) => {
      if (source === original || source === split) parsed.push(source);
    };
    _fixture.cleanup.defer(() => {
      projections.observe = null;
    });
    for (let i = 0; i < 2; i++) {
      await act(() => editor(_fixture).commands.undo());
      await act(() => editor(_fixture).commands.redo());
    }
    expect(parsed).toEqual([original, split]);
    setupSuffix = "\n% changed project setup";
    await act(() => editor(_fixture).commands.undo());
    expect(parsed).toEqual([original, split, original]);
    expect(admissions).toEqual([split, original, split, original, split, original]);
  });

  it("discards obsolete undo history when external source is adopted", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const renderEditor = (source: string) => {
      const owner = createLatexVisualTestOwner(source);
      return (
        <LatexVisualEditor
          draftKey="synthetic-editor-test"
          fileRevision="external-test"
          source={source}
          sourceSnapshot={owner.snapshot}
          disabled={false}
          onEdit={(request) => {
            const outcome = owner.edit(request);
            if (outcome.accepted) {
              writes(request.edit.source, outcome.snapshot.source);
              publishWriteReceipt(outcome.snapshot.source);
            }
            return outcome;
          }}
          onEditingChange={() => {}}
          onOpenSource={() => {}}
        />
      );
    };
    await renderMountedEditor(_fixture, renderEditor(tex("Hello")));
    const published = nextWriteReceipt(_fixture, (source) => source === tex("Old Hello"));
    await act(async () => {
      editor(_fixture).commands.insertContent("Old ");
    });
    await settleTyping(published);
    expect(editor(_fixture).can().undo()).toBe(true);
    const external = tex("External replacement");
    await renderMountedEditor(_fixture, renderEditor(external));
    expect(editor(_fixture).getText()).toBe("External replacement");
    expect(editor(_fixture).can().undo()).toBe(false);
  });

  it("keeps the body caret after an external source change so typing cannot replace the title", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const titled = (body: string) =>
      `\\documentclass{article}\n\\title{Keep this title}\n\\begin{document}\n\\maketitle\n\n${body}\n\\end{document}\n`;
    const renderEditor = (source: string) => {
      const owner = createLatexVisualTestOwner(source);
      return (
        <LatexVisualEditor
          draftKey="synthetic-title-selection-test"
          fileRevision="external-title-test"
          source={source}
          sourceSnapshot={owner.snapshot}
          disabled={false}
          onEdit={(request) => {
            const outcome = owner.edit(request);
            if (outcome.accepted) {
              writes(request.edit.source, outcome.snapshot.source);
              publishWriteReceipt(outcome.snapshot.source);
            }
            return outcome;
          }}
          onEditingChange={() => {}}
          onOpenSource={() => {}}
        />
      );
    };
    await renderMountedEditor(_fixture, renderEditor(titled("First paragraph")));
    let bodyPosition = -1;
    editor(_fixture).state.doc.descendants((node, position) => {
      if (node.isText && node.text?.includes("First paragraph")) bodyPosition = position + 5;
    });
    expect(bodyPosition).toBeGreaterThan(0);
    await act(async () => editor(_fixture).commands.setTextSelection(bodyPosition));

    const external = titled("Changed paragraph");
    await renderMountedEditor(_fixture, renderEditor(external));
    expect(editor(_fixture).getText()).toContain("Changed paragraph");
    expect(editor(_fixture).state.selection.empty).toBe(true);
    expect(editor(_fixture).state.selection.$from.parent.type.name).toBe("paragraph");
    const published = nextWriteReceipt(
      _fixture,
      (source) => source === titled("ChangedX paragraph"),
    );
    await act(async () => editor(_fixture).commands.insertContent("X"));
    await settleTyping(published);
    expect(writes).toHaveBeenCalledWith(external, expect.stringContaining("\\maketitle"));
    expect(writes.mock.lastCall?.[1]).toContain("\\title{Keep this title}");
    expect(writes.mock.lastCall?.[1]).toContain("ChangedX paragraph");
  });

  /** Runs a Rows & columns menu item with the cell at `row`, `column` focused. */
  async function tableMenu(
    _fixture: _Fixture,
    row: number,
    column: number,
    submenu: "Rows" | "Columns",
    label: string,
  ) {
    const field = _fixture.container.querySelector<HTMLElement>(
      `[data-table-cell="${row}-${column}"]`,
    ) as (HTMLElement & { editor?: Editor }) | null;
    expect(field?.editor).toBeDefined();
    await act(() => field!.editor!.commands.focus("end"));
    await advance();
    const menu = await vi.waitFor(() => {
      const button = document.body.querySelector<HTMLButtonElement>(
        'button[aria-label="Rows & columns"]',
      );
      expect(button).not.toBeNull();
      return button!;
    });
    await act(() => menu.click());
    const item = async (text: string) =>
      await vi.waitFor(() => {
        const found = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
          (element) => element.textContent?.trim() === text,
        );
        expect(found).toBeDefined();
        return found!;
      });
    const sub = await item(submenu);
    await act(() => sub.click());
    const action = await item(label);
    await act(() => action.click());
    await advance();
  }
  const failure = "This change could not be applied";

  it("refuses a column insert it cannot patch and leaves the table as written", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    const table = "\\begin{tabular}{*{2}{c}}\n  A  &  B\\\\[3pt]\n  C  &  D\\\\\n\\end{tabular}";
    await mount(_fixture, table);
    const before = current;
    await tableMenu(_fixture, 0, 0, "Columns", "Insert right");
    expect(current).toBe(before);
    expect(writes).not.toHaveBeenCalled();
  });

  it("inserts a column before the first one in place", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    const table = "\\begin{tabular}{@{}l r@{}}\n  A  &  B\\\\[3pt]\n  C  &  D\\\\\n\\end{tabular}";
    await mount(_fixture, table);
    const before = current;
    await tableMenu(_fixture, 0, 0, "Columns", "Insert left");
    expect(current).toBe(
      before
        .replace("{@{}l r@{}}", "{@{}ll r@{}}")
        .replace("  A  &", "  & A  &")
        .replace("  C  &", "  & C  &"),
    );
    expect(writes).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).not.toContain(failure);
  });

  it.for([
    ["Rows", "Insert below", (source: string) => source.replace("A&B\\\\C", "A&B\\\\\n & \\\\C")],
    ["Rows", "Delete row", (source: string) => source.replace("A&B\\\\C&D", "C&D")],
    ["Columns", "Delete column", (source: string) => source.replace("{ll}A&B\\\\C&D", "{l}B\\\\D")],
  ] as const)(
    "applies %s › %s once without a failure notice",
    async ([submenu, label, expected], testContext) => {
      await using _fixture = _createFixture(testContext);
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
      await _setupFixture0(_fixture);
      await mount(_fixture, "\\begin{tabular}{ll}A&B\\\\C&D\\\\\\end{tabular}");
      const before = current;
      await tableMenu(_fixture, 0, 0, submenu, label);
      expect(current).toBe(expected(before));
      expect(writes).toHaveBeenCalledTimes(1);
      expect(document.body.textContent).not.toContain(failure);
    },
  );

  it("adds a row in place when Tab leaves the last cell of a ruled table", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    await mount(
      _fixture,
      "\\begin{tabular}{ll}\n\\hline\nA&B\\\\\nC&D\\\\\n\\hline\n\\end{tabular}",
    );
    const before = current;
    const field = _fixture.container.querySelector<HTMLElement>('[data-table-cell="1-1"]') as
      | (HTMLElement & { editor?: Editor })
      | null;
    await act(() => field!.editor!.commands.focus("end"));
    await act(() =>
      field!.editor!.view.dom.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }),
      ),
    );
    await advance();
    expect(current).toBe(before.replace("C&D\\\\\n", "C&D\\\\\n & \\\\\n"));
    expect(writes).toHaveBeenCalledTimes(1);
  });

  it("shows a threeparttable note marker in a locked cell as a superscript", async (testContext) => {
    await using _fixture = _createFixture(testContext);
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);
    await mount(
      _fixture,
      "\\begin{table}\\begin{threeparttable}\\begin{tabular}{ll}A\\tnote{a} & B\\\\C&D\\\\\\end{tabular}\\begin{tablenotes}\\item[a] Nice\\end{tablenotes}\\end{threeparttable}\\end{table}",
      "\\usepackage{threeparttable}\n",
    );
    const before = current;
    const cell = await vi.waitFor(() => {
      const found = [..._fixture.container.querySelectorAll<HTMLElement>("td")].find((element) =>
        element.textContent?.startsWith("A"),
      );
      expect(found).toBeDefined();
      return found!;
    });
    expect(cell.textContent).toBe("Aa");
    expect(cell.querySelector('[data-latex-text-style="superscript"]')?.textContent).toBe("a");
    expect(current).toBe(before);
    expect(writes).not.toHaveBeenCalled();
  });
});

function _createFixture(context: TestContext) {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    context,
    restoreFonts: () => {},

    container: undefined! as HTMLDivElement,
    stack,
    cleanup,
    clock: undefined as Disposable | undefined,
    root0: undefined! as Screen,
    async [Symbol.asyncDispose]() {
      try {
        await cleanup.disposeAsync();
      } finally {
        await stack.disposeAsync();
      }
    },
  };
}
type _Fixture = ReturnType<typeof _createFixture>;
