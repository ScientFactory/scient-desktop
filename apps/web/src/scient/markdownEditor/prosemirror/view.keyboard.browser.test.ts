import { mSource } from "gt-react";
import "../../../index.css";

import { TextSelection } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { describe, expect, it, vi } from "vite-plus/test";

import { markdownQuote } from "~/scient/annotations/quoteFormat";
import type { LibraryCitationCandidate } from "~/scient/sources/libraryCitations";

import { nativeShortcut } from "../../../../test/nativeShortcut";
import { act } from "../../../../test/render";
import {
  DEFAULT_KEYBOARD_PREFERENCES,
  reloadKeyboardPreferences,
  saveKeyboardPreferences,
} from "../../keyboard/preferences";

import type { ScientMarkdownCitationOpenRequest } from "./citationOpenRequest";
import { ScientMarkdownEditorView } from "./view";

/** Shows a change of `from` to `to` made outside, as an agent's edit is. */
async function changeOutside(controller: ScientMarkdownEditorView, from: string, to: string) {
  const { draftSource: previousSource, editVersion } = controller.session.session;
  const start = previousSource.indexOf(from);
  const patches = [{ start, end: start + from.length, replacement: to }];
  const prepared = controller.session.prepareSourceUpdate({
    previousSource,
    source: previousSource.replace(from, to),
    patches,
    editVersion: editVersion + 1,
  });
  if (prepared.kind !== "ready") throw new Error(prepared.kind);
  await act(() => expect(controller.applyPreparedSourceUpdate(prepared, { patches })).toBe(true));
}

describe("Markdown editor keyboard preferences", () => {
  async function _cleanupFixture0(_fixture: _Fixture) {
    _fixture.controller?.destroy();
    _fixture.controller = undefined;
    _clearOwnedDOM(_fixture);
    localStorage.clear();
    reloadKeyboardPreferences();
  }

  it("applies rebind, disable, reset, and multi-stroke changes to a mounted editor without losing history", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    localStorage.clear();
    reloadKeyboardPreferences();
    _fixture.controller = new ScientMarkdownEditorView({
      messages: () => mSource,
      source: "Text\n",
      revision: "keyboard-fixture",
      mode: "write",
      ariaLabel: "Keyboard fixture",
    });
    const host = document.createElement("div");
    document.body.append(_ownDOM(_fixture, host));
    const view = _fixture.controller.mount(host);
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 5)));
    const press = (key: string, ctrlKey = true, native = true) => {
      const input = { key, ctrlKey, bubbles: true, cancelable: true };
      const event = new KeyboardEvent("keydown", native ? nativeShortcut(input) : input);
      view.dom.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const pressBinding = (key: string) => press(key, true, false);
    const bind = (keys: readonly string[] | undefined) =>
      saveKeyboardPreferences({
        ...DEFAULT_KEYBOARD_PREFERENCES,
        overrides: keys ? { "markdown.bold": keys } : {},
      });

    bind(["ctrl+q"]);
    expect(press("b")).toBe(false);
    expect(pressBinding("q")).toBe(true);
    expect(_fixture.controller.session.session.draftSource).toBe("**Text**\n");
    bind([]);
    expect(pressBinding("q")).toBe(false);
    expect(press("b")).toBe(false);
    expect(press("z")).toBe(true);
    expect(_fixture.controller.session.session.draftSource).toBe("Text\n");

    bind(["ctrl+q b"]);
    expect(pressBinding("q")).toBe(true);
    expect(_fixture.controller.session.session.draftSource).toBe("Text\n");
    expect(press("b", false)).toBe(true);
    expect(_fixture.controller.session.session.draftSource).toBe("**Text**\n");
    bind(undefined);
    expect(pressBinding("q")).toBe(false);
    expect(press("z")).toBe(true);
    expect(_fixture.controller.session.session.draftSource).toBe("Text\n");
    expect(press("b")).toBe(true);
    expect(_fixture.controller.session.session.draftSource).toBe("**Text**\n");
  });

  function _createFixture() {
    const stack = new AsyncDisposableStack();
    const cleanup = new AsyncDisposableStack();
    return {
      _ownedDOM: [] as Node[],

      controller: undefined! as ScientMarkdownEditorView | undefined,
      stack,
      cleanup,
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

  function _ownDOM<T extends Node>(_fixture: _Fixture, node: T): T {
    _fixture._ownedDOM.push(node);
    _fixture.stack.defer(() => {
      node.parentNode?.removeChild(node);
    });
    return node;
  }
  function _clearOwnedDOM(_fixture: _Fixture) {
    for (const node of _fixture._ownedDOM.splice(0)) node.parentNode?.removeChild(node);
  }
});

describe("Library citations in the Markdown editor", () => {
  const library: ReadonlyArray<LibraryCitationCandidate> = [
    { sourceId: "a", citationKey: "lovelace1843notes", label: "Lovelace 1843", title: "Notes" },
    { sourceId: "b", citationKey: "turing1950computing", label: "Turing 1950", title: "Computing" },
  ];

  function mount(
    source: string,
    onOpenCitation?: (request: ScientMarkdownCitationOpenRequest) => boolean,
    mode: "write" | "read" = "write",
  ) {
    const host = document.createElement("div");
    document.body.append(host);
    const controller = new ScientMarkdownEditorView({
      messages: () => mSource,
      source,
      revision: "r0",
      mode,
      ariaLabel: "Markdown document",
      ...(onOpenCitation ? { onOpenCitation } : {}),
    });
    const view = controller.mount(host);
    controller.setLibraryCitations(library);
    return {
      controller,
      view,
      async [Symbol.asyncDispose]() {
        await act(() => controller.destroy());
        host.remove();
      },
    };
  }

  function keyDown(view: ReturnType<typeof mount>["view"], key: string): boolean {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    return view.someProp("handleKeyDown", (handler) => handler(view, event)) ?? false;
  }

  /**
   * Clicks the first citation through ProseMirror's click handler, called directly: a click
   * placed by coordinates depends on what else a CI shard has left on the page.
   */
  async function clickCitation(view: EditorView): Promise<boolean> {
    let citationPosition = -1;
    view.state.doc.descendants((node, position) => {
      if (citationPosition < 0 && node.type.name === "citation") citationPosition = position;
    });
    const citation = view.state.doc.nodeAt(citationPosition);
    if (!citation) throw new Error("Expected a citation node.");
    const click = new MouseEvent("click", { bubbles: true, button: 0, clientX: 12, clientY: 34 });
    let handled = false;
    await act(() => {
      handled =
        view.someProp("handleClickOn", (handler) =>
          handler(view, citationPosition, citation, citationPosition, click, true),
        ) ?? false;
    });
    return handled;
  }

  it("offers Library sources after [@ and inserts the chosen key", async () => {
    await using editor = mount("See\n");
    const { controller, view } = editor;
    await act(() => {
      view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));
      view.dispatch(view.state.tr.insertText(" [@"));
    });
    await act(() => expect(keyDown(view, "ArrowDown")).toBe(true));
    expect(controller.getSnapshot()).toMatchObject({
      citationActiveIndex: 1,
      citationItems: [{ sourceId: "a" }, { sourceId: "b" }],
    });
    // Typing on starts again at the best match.
    await act(() => view.dispatch(view.state.tr.insertText("t")));
    expect(controller.getSnapshot()).toMatchObject({
      citationActiveIndex: 0,
      citationItems: [expect.anything(), expect.anything()],
    });
    await act(() => view.dispatch(view.state.tr.insertText("ur")));
    expect(controller.getSnapshot().citationItems.map((item) => item.citationKey)).toEqual([
      "turing1950computing",
    ]);

    await act(() => expect(keyDown(view, "Enter")).toBe(true));
    expect(controller.session.session.draftSource).toBe("See [@turing1950computing]\n");
    expect(controller.getSnapshot().citationItems).toEqual([]);
  });

  // The menu once stayed closed at that position for good.
  it("keeps a dismissed citation menu closed only while its text is being typed", async () => {
    await using editor = mount("See\n");
    const { controller, view } = editor;
    const offered = () => controller.getSnapshot().citationItems.length;
    await act(() => {
      view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));
      view.dispatch(view.state.tr.insertText(" [@t"));
    });
    expect(offered()).toBeGreaterThan(0);
    await act(() => expect(keyDown(view, "Escape")).toBe(true));
    await act(() => view.dispatch(view.state.tr.insertText("u")));
    expect(offered()).toBe(0);
    expect(keyDown(view, "ArrowDown")).toBe(false);

    const { from } = view.state.selection;
    await act(() => view.dispatch(view.state.tr.delete(from - 4, from)));
    await act(() => view.dispatch(view.state.tr.insertText("[@t")));
    expect(offered()).toBeGreaterThan(0);

    // Text added earlier in the document moves a dismissed one along.
    await act(() => expect(keyDown(view, "Escape")).toBe(true));
    await act(() => view.dispatch(view.state.tr.insertText("Do ", 1)));
    expect(offered()).toBe(0);
    await changeOutside(controller, "", "Before.\n\n");
    expect(offered()).toBe(0);

    // Another menu's text put in its place opens that menu.
    await changeOutside(controller, controller.session.session.draftSource.trim(), "/he");
    await act(() => view.dispatch(view.state.tr.insertText("ad")));
    expect(controller.getSnapshot().slashQuery).toBe("head");
  });

  it("opens the source of a clicked citation while reading", async () => {
    const onOpenCitation = vi.fn(() => true);
    await using editor = mount("See [@lovelace1843notes; @other].\n", onOpenCitation, "read");
    expect(await clickCitation(editor.view)).toBe(true);
    expect(onOpenCitation).toHaveBeenCalledWith({
      source: "@lovelace1843notes; @other",
      quote: null,
      at: { x: 12, y: 34 },
    });
  });

  it("gives the quoted passage only for a citation that closes a block quote", async () => {
    const closing = vi.fn(() => true);
    await using quoted = mount(
      "> The engine might act upon other things besides number. [@lovelace1843notes, p. 4]\n",
      closing,
      "read",
    );
    await clickCitation(quoted.view);
    expect(closing).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "@lovelace1843notes, p. 4",
        quote: "The engine might act upon other things besides number.",
      }),
    );

    const inside = vi.fn(() => true);
    await using midway = mount(
      "> As [@lovelace1843notes] wrote, the engine weaves patterns.\n",
      inside,
      "read",
    );
    await clickCitation(midway.view);
    expect(inside).toHaveBeenCalledWith(expect.objectContaining({ quote: null }));
  });
});

describe("quoting a PDF passage in the Markdown editor", () => {
  function mount(source: string, mode: "write" | "read" = "write") {
    const host = document.createElement("div");
    document.body.append(host);
    const controller = new ScientMarkdownEditorView({
      messages: () => mSource,
      source,
      revision: "r0",
      mode,
      ariaLabel: "Markdown document",
    });
    const view = controller.mount(host);
    return {
      controller,
      view,
      async [Symbol.asyncDispose]() {
        await act(() => controller.destroy());
        host.remove();
      },
    };
  }

  const passage = {
    quote: "Deep sleep doubled\nrecall.",
    pages: [4],
    citationKey: "smith2024sleep",
    fileName: "sleep.pdf",
  };

  it("adds a block quote with its Library citation after the paragraph being written", async () => {
    await using editor = mount("First paragraph.\n\nSecond paragraph.\n");
    const { controller, view } = editor;
    await act(() => {
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)));
      expect(controller.insertQuotation(markdownQuote(passage))).toBe(true);
    });
    expect(controller.session.session.draftSource).toBe(
      "First paragraph.\n\n> Deep sleep doubled recall. [@smith2024sleep, p. 4]\n\nSecond paragraph.\n",
    );
  });

  it("writes the file and page as text without a key, and refuses a read-only document", async () => {
    await using editor = mount("Notes.\n");
    await act(() => {
      expect(
        editor.controller.insertQuotation(markdownQuote({ ...passage, citationKey: null })),
      ).toBe(true);
    });
    expect(editor.controller.session.session.draftSource).toBe(
      "Notes.\n\n> Deep sleep doubled recall. (sleep.pdf, p. 4)\n",
    );
    await using reader = mount("Notes.\n", "read");
    expect(reader.controller.insertQuotation(markdownQuote(passage))).toBe(false);
  });
});

it("closes the slash menu with Escape, and runs a chosen command in one undo step", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(() => host.remove());
  const controller = new ScientMarkdownEditorView({
    messages: () => mSource,
    source: "",
    revision: "r0",
    mode: "write",
    ariaLabel: "Markdown document",
  });
  cleanup.defer(() => act(() => controller.destroy()));
  const view = controller.mount(host);
  const type = (text: string) => act(() => view.dispatch(view.state.tr.insertText(text)));
  const press = (key: string) =>
    act(() => {
      view.dom.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      );
    });
  const source = () => controller.session.session.draftSource;

  await type("/head");
  expect(controller.getSnapshot().slashQuery).toBe("head");
  await press("Escape");
  await type("ing");
  expect(controller.getSnapshot().slashQuery).toBeNull();
  await changeOutside(controller, "", "Before.\n\n");
  expect(controller.getSnapshot().slashQuery).toBeNull();
  await press("Enter");
  expect(source()).toContain("/heading");

  await type("/head");
  await press("ArrowDown");
  await press("Enter");
  // The query and the command are one undo step.
  await act(() => expect(controller.execute("undo")).toBe(true));
  expect(source()).toBe("Before.\n\n/heading\n\n/head");
  await act(() => expect(controller.execute("redo")).toBe(true));
  await type("Title");
  expect(source()).toBe("Before.\n\n/heading\n\n## Title");
});
