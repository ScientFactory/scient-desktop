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
  const tex = (body: string) =>
    `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;
  async function _setupFixture0(_fixture: _Fixture) {
    _fixture.restoreFonts = stubLatexReadingFonts();
    writes.mockReset();
    confirmed = null;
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
  // Find and replace is in the writing row's Document menu, or in More when the row is narrow.
  async function openFindAndReplace(_fixture: _Fixture, _headerSlot: HTMLElement) {
    const row = _fixture.container.querySelector('[role="toolbar"][aria-label="Writing tools"]')!;
    await act(() =>
      (
        row.querySelector<HTMLButtonElement>('button[aria-label="Document"]') ??
        row.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')!
      ).click(),
    );
    const item = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (element) => element.textContent?.trim() === "Find and replace",
    )!;
    expect(item).toBeDefined();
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
            const outcome = owner.edit(request, current === request.edit.source);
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
    expect(current).toContain("Hello world\n\n\\par");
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
