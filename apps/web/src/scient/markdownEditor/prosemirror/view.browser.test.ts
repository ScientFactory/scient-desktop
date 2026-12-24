import { mSource } from "gt-react";
import { act, fakeTimers } from "../../../../test/render";

import { describe, expect, it, vi } from "vite-plus/test";
import "../../../index.css";
import { NodeSelection, TextSelection } from "prosemirror-state";

import type { ScientMarkdownFootnoteContextMenuAction } from "../footnoteContextMenu";
import type { ScientMarkdownLinkContextMenuAction } from "../linkContextMenu";
import { scientMarkdownTransactionOriginKey } from "./session";
import { ScientMarkdownEditorView, type ScientMarkdownEditorViewOptions } from "./view";

describe("ScientMarkdownEditorView", () => {
  it("keeps a refused field edit, selection, and Undo across a view remount", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const onUserSourceChange = vi.fn();
    const onWritebackRefusal = vi.fn();
    const source = "# Result [@smith]\n\nTail\n";
    const first = new ScientMarkdownEditorView({
      messages: () => mSource,
      source,
      revision: "r0",
      ariaLabel: "Document",
      mode: "write",
      onUserSourceChange,
      onWritebackRefusal,
    });
    const host = document.createElement("div");
    document.body.append(_ownDOM(_fixture, host));
    _fixture.mounted.push(first);
    const view = first.mount(host);
    let citationPosition = -1;
    view.state.doc.descendants((node, position) => {
      if (node.type.name === "citation") citationPosition = position;
    });
    expect(citationPosition).toBeGreaterThan(0);
    await act(() =>
      view.dispatch(view.state.tr.setNodeAttribute(citationPosition, "source", "@smith\n@jones")),
    );
    const pending = first.session.pendingWriteback;
    expect(pending).not.toBeNull();
    expect(onUserSourceChange).not.toHaveBeenCalled();
    expect(first.session.session.draftSource).toBe(source);
    const retainedState = first.session.state;
    first.destroy();
    const second = new ScientMarkdownEditorView({
      messages: () => mSource,
      source,
      revision: "r0",
      ariaLabel: "Document",
      mode: "write",
      onUserSourceChange,
      onWritebackRefusal,
    });
    second.restorePendingWriteback(pending!, first.session.session);
    _fixture.mounted.push(second);
    const nextHost = document.createElement("div");
    document.body.append(_ownDOM(_fixture, nextHost));
    second.mount(nextHost);
    // The held document, under the new editor's own plugins.
    expect(second.session.state.doc).toBe(retainedState.doc);
    expect(second.session.state.selection.eq(retainedState.selection)).toBe(true);
    expect(second.session.state.doc.nodeAt(citationPosition)?.attrs.source).toBe("@smith\n@jones");
    await act(() => expect(second.executeKeyboardCommand("markdown.undo")).toBe(true));
    expect(second.session.pendingWriteback).toBeNull();
    expect(second.session.state.doc.nodeAt(citationPosition)?.attrs.source).toBe("@smith");
    expect(second.session.session.draftSource).toBe(source);
    expect(onWritebackRefusal).toHaveBeenLastCalledWith(null);
  });
  async function _cleanupFixture0(_fixture: _Fixture) {
    await act(() => _fixture.mounted.splice(0).forEach((controller) => controller.destroy()));
    _clearOwnedDOM(_fixture);
    document.documentElement.classList.remove("dark");
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }

  function mountEditor(_fixture: _Fixture) {
    const onUserSourceChange = vi.fn();
    const controller = new ScientMarkdownEditorView({
      messages: () => mSource,
      source: "# Heading\n\n- one\n  - nested\n",
      revision: "sha256:before",
      ariaLabel: "Markdown document",
      onUserSourceChange,
    });
    const host = document.createElement("div");
    document.body.append(_ownDOM(_fixture, host));
    _fixture.mounted.push(controller);
    return { controller, host, onUserSourceChange, view: controller.mount(host) };
  }

  it("keeps the selection across read mode and respects focus owned by another control", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
    const { controller, view, onUserSourceChange } = mountEditor(_fixture);
    controller.setMode("write");
    view.focus();
    const selection = TextSelection.create(view.state.doc, 2, 5);
    view.dispatch(view.state.tr.setSelection(selection));
    controller.setMode("read");
    expect(view.hasFocus()).toBe(false);
    controller.setMode("write");
    expect(view.hasFocus()).toBe(true);
    expect(view.state.selection.eq(selection)).toBe(true);

    const button = document.createElement("button");
    document.body.append(_ownDOM(_fixture, button));
    button.focus();
    controller.setMode("read");
    controller.setMode("write", { focus: false });
    expect(document.activeElement).toBe(button);
    expect(view.state.selection.eq(selection)).toBe(true);
    expect(onUserSourceChange).not.toHaveBeenCalled();
  });

  it("creates a link to a filename with spaces that remains a link on reopen", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { controller, view } = mountEditor(_fixture);
    controller.setMode("write");
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 8)));
    expect(controller.setLink("Other notes.md")).toBe(true);
    const reopened = new ScientMarkdownEditorView({
      messages: () => mSource,
      source: controller.session.session.draftSource,
      revision: "r1",
      ariaLabel: "Reopened",
    });
    _fixture.mounted.push(reopened);
    expect(reopened.session.state.doc.firstChild?.firstChild?.marks[0]?.attrs.href).toBe(
      "Other%20notes.md",
    );
  });

  it("inserts an uploaded image only after the server returns its portable path", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    let resolveUpload: (value: { readonly src: string; readonly alt: string }) => void = () =>
      undefined;
    const uploadPromise = new Promise<{ readonly src: string; readonly alt: string }>((resolve) => {
      resolveUpload = resolve;
    });
    const onUserSourceChange = vi.fn();
    const onImageUploadFailure = vi.fn();
    const controller = new ScientMarkdownEditorView({
      messages: () => mSource,
      source: "Before image.\n",
      revision: "sha256:before",
      mode: "write",
      ariaLabel: "Markdown document",
      onUserSourceChange,
      uploadImage: () => uploadPromise,
      onImageUploadFailure,
    });
    const host = document.createElement("div");
    document.body.append(_ownDOM(_fixture, host));
    _fixture.mounted.push(controller);
    const view = controller.mount(host);

    expect(controller.uploadImageFile(new File(["image"], "plot.png", { type: "image/png" }))).toBe(
      true,
    );
    expect(view.dom.querySelector("[data-scient-markdown-image-upload]")).not.toBeNull();
    expect(onUserSourceChange).not.toHaveBeenCalled();

    resolveUpload({ src: "assets/plot.png", alt: "Plot" });
    await vi.waitFor(() => {
      expect(view.dom.querySelector("img[src='assets/plot.png']")).not.toBeNull();
    });
    expect(view.dom.querySelector("[data-scient-markdown-image-upload]")).toBeNull();
    expect(controller.session.session.draftSource).toContain("![Plot](assets/plot.png)");
    expect(onUserSourceChange).toHaveBeenCalledTimes(1);
    expect(onImageUploadFailure).not.toHaveBeenCalled();
  });

  it("does not insert a pending upload into an adopted replacement document", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    let resolveUpload!: (value: { readonly src: string; readonly alt: string }) => void;
    const uploadPromise = new Promise<{ readonly src: string; readonly alt: string }>((resolve) => {
      resolveUpload = resolve;
    });
    const onUserSourceChange = vi.fn();
    const controller = new ScientMarkdownEditorView({
      messages: () => mSource,
      source: "Original document.\n",
      revision: "r0",
      mode: "write",
      ariaLabel: "Pending image upload",
      uploadImage: () => uploadPromise,
      onUserSourceChange,
    });
    const host = document.createElement("div");
    document.body.append(_ownDOM(_fixture, host));
    _fixture.mounted.push(controller);
    const view = controller.mount(host);
    controller.uploadImageFile(new File(["image"], "plot.png", { type: "image/png" }));
    const source = "Replacement document.\n";
    controller.synchronizePersistence({
      ...controller.session.session,
      baselineSource: source,
      baselineRevision: "r1",
      draftSource: source,
    });

    resolveUpload({ src: "assets/plot.png", alt: "Plot" });
    await uploadPromise;
    expect(view.dom.querySelector("[data-scient-markdown-image-upload]")).toBeNull();
    expect(view.dom.querySelector("[data-scient-markdown-image]")).toBeNull();
    expect(controller.session.session.draftSource).toBe(source);
    expect(onUserSourceChange).not.toHaveBeenCalled();
  });

  it("moves, duplicates, deletes, and undoes source-faithful top-level blocks", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const onUserSourceChange = vi.fn();
    const controller = new ScientMarkdownEditorView({
      messages: () => mSource,
      source: "# One\n\n__two__\n\n-   three\n",
      revision: "sha256:before",
      mode: "write",
      ariaLabel: "Markdown document",
      onUserSourceChange,
    });
    const host = document.createElement("div");
    document.body.append(_ownDOM(_fixture, host));
    _fixture.mounted.push(controller);
    const view = controller.mount(host);
    const secondBlockPosition = view.state.doc.child(0).nodeSize + 1;
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, secondBlockPosition)),
    );

    expect(controller.getSnapshot()).toMatchObject({
      canDeleteBlock: true,
      canDuplicateBlock: true,
      canMoveBlockDown: true,
      canMoveBlockUp: true,
    });
    expect(controller.executeBlock("move-up")).toBe(true);
    expect(controller.session.session.draftSource).toBe("__two__\n\n# One\n\n-   three\n");

    expect(controller.executeBlock("duplicate")).toBe(true);
    expect(controller.session.session.draftSource).toBe(
      "__two__\n\n__two__\n\n# One\n\n-   three\n",
    );

    expect(controller.executeBlock("delete")).toBe(true);
    expect(controller.session.session.draftSource).toBe("__two__\n\n# One\n\n-   three\n");
    expect(controller.execute("undo")).toBe(true);
    expect(controller.session.session.draftSource).toBe(
      "__two__\n\n__two__\n\n# One\n\n-   three\n",
    );
    expect(onUserSourceChange).toHaveBeenCalledTimes(4);
  });
});

/** One mounted editor, with the positions and draft the tests below read. */
function openEditor(source: string, options: Partial<ScientMarkdownEditorViewOptions> = {}) {
  const host = document.createElement("div");
  document.body.append(host);
  const controller = new ScientMarkdownEditorView({
    messages: () => mSource,
    source,
    revision: "r0",
    mode: "write",
    ariaLabel: "Markdown document",
    ...options,
  });
  const view = controller.mount(host);
  /** The position just before the first `text` in the document. */
  const find = (text: string): number => {
    let found = -1;
    view.state.doc.descendants((node, position) => {
      const index = node.isText ? node.text!.indexOf(text) : -1;
      if (found < 0 && index >= 0) found = position + index;
    });
    if (found < 0) throw new Error(`No "${text}" in the document.`);
    return found;
  };
  return {
    controller,
    view,
    find,
    draft: () => controller.session.session.draftSource,
    select: (from: number, to = from) =>
      act(() =>
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to))),
      ),
    element: <T extends HTMLElement = HTMLElement>(selector: string): T => {
      const element = view.dom.querySelector<T>(selector);
      if (!element) throw new Error(`No ${selector} in the editor.`);
      return element;
    },
    async [Symbol.asyncDispose]() {
      await act(() => controller.destroy());
      host.remove();
    },
  };
}

function rightClick(target: HTMLElement): MouseEvent {
  const event = new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
    clientX: 24,
    clientY: 31,
  });
  target.dispatchEvent(event);
  return event;
}

describe("following and editing links", () => {
  const LINK = "Read [the guide](guide.md) first.\n";
  const press = (anchor: HTMLElement, init: MouseEventInit = {}) => {
    const at = { bubbles: true, cancelable: true, button: 0, clientX: 10, clientY: 10 };
    anchor.dispatchEvent(new MouseEvent("mousedown", { ...at, detail: 1, ...init }));
    return (up: MouseEventInit = {}) => {
      const end = { ...at, detail: 1, ...init, ...up };
      document.dispatchEvent(new MouseEvent("mousemove", end));
      document.dispatchEvent(new MouseEvent("mouseup", end));
      anchor.dispatchEvent(new MouseEvent("click", end));
    };
  };

  it("opens a clicked link at once while reading, and after the double-click delay while writing", async () => {
    using _timers = fakeTimers();
    const onOpenLink = vi.fn();
    await using reader = openEditor(LINK, { mode: "read", onOpenLink });
    press(reader.element("a[href]"))();
    expect(onOpenLink).toHaveBeenCalledExactlyOnceWith("guide.md", expect.any(HTMLElement));

    onOpenLink.mockClear();
    await using writer = openEditor(LINK, { onOpenLink });
    press(writer.element("a[href]"))();
    expect(onOpenLink).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(onOpenLink).toHaveBeenCalledExactlyOnceWith("guide.md", expect.any(HTMLElement));
  });

  it.each([
    [
      "a double click",
      (anchor: HTMLElement) => {
        press(anchor)();
        press(anchor)({ detail: 2 });
      },
    ],
    [
      "a drag that selects its text",
      (anchor: HTMLElement) => {
        press(anchor)({ clientX: 40 });
      },
    ],
    [
      "typing right after the click",
      (anchor: HTMLElement, { view }: ReturnType<typeof openEditor>) => {
        press(anchor)();
        view.dispatch(view.state.tr.insertText("x", 1));
      },
    ],
    [
      "switching away right after the click",
      (anchor: HTMLElement, { controller }: ReturnType<typeof openEditor>) => {
        press(anchor)();
        controller.setActive(false);
      },
    ],
  ])("does not open a link on %s", async (_name, gesture) => {
    using _timers = fakeTimers();
    const onOpenLink = vi.fn();
    await using editor = openEditor(LINK, { onOpenLink });
    await act(() => gesture(editor.element("a[href]"), editor));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(onOpenLink).not.toHaveBeenCalled();
  });

  it("goes to the heading a link names, telling repeated headings apart", async () => {
    const onOpenLink = vi.fn();
    const onLocalHeadingOpened = vi.fn();
    await using editor = openEditor("[Later](#notes-1)\n\n# Notes\n\nOne.\n\n# Notes\n\nTwo.\n", {
      mode: "read",
      onOpenLink,
      onLocalHeadingOpened,
    });
    await act(() => press(editor.element("a[href]"))());
    const { $from } = editor.view.state.selection;
    expect($from.parent.type.name).toBe("heading");
    expect($from.index(0)).toBe(3);
    expect(onLocalHeadingOpened).toHaveBeenCalledOnce();
    expect(onOpenLink).not.toHaveBeenCalled();
  });

  it("changes or removes the whole link its caret is in, and refuses an unsafe address", async () => {
    await using editor = openEditor(LINK);
    await editor.select(editor.find("guide") + 1);
    expect(editor.controller.setLink("javascript:alert(1)")).toBe(false);
    expect(editor.draft()).toBe(LINK);
    await act(() => expect(editor.controller.setLink("manual.md")).toBe(true));
    expect(editor.draft()).toBe("Read [the guide](manual.md) first.\n");
    await act(() => expect(editor.controller.removeLink()).toBe(true));
    expect(editor.draft()).toBe("Read the guide first.\n");
  });

  it("keeps the spaces around a selection outside the wiki link made from it", async () => {
    await using editor = openEditor("See the protocol now.\n");
    const from = editor.find(" protocol ");
    await editor.select(from, from + " protocol ".length);
    expect(editor.controller.getSnapshot().canSetWikiLink).toBe(true);
    await act(() => expect(editor.controller.setWikiLink("Methods/Protocol")).toBe(true));
    expect(editor.draft()).toBe("See the [[Methods/Protocol|protocol]] now.\n");
  });
});

describe("context menus in the editor", () => {
  it.each([
    {
      kind: "link",
      source: "Read [guide](guide.md) and [other](other.md).\n",
      selector: "a[href='guide.md']",
      target: "guide.md",
      removed: "Read guide and [other](other.md).\n",
    },
    {
      kind: "wiki-link",
      source: "Read [[Guide]] and [[Other]].\n",
      selector: "[data-scient-markdown-wiki-link]",
      target: "Guide",
      removed: "Read Guide and [[Other]].\n",
    },
  ] as const)(
    "runs the chosen action on the right-clicked $kind, never on another the caret moved to",
    async ({ kind, source, selector, target, removed }) => {
      let answer = Promise.withResolvers<ScientMarkdownLinkContextMenuAction | null>();
      const showLinkContextMenu = vi.fn(() => answer.promise);
      const onCopyLink = vi.fn();
      const onOpenLink = vi.fn();
      const onOpenWikiLink = vi.fn();
      const [onOpen, onOpenOther] =
        kind === "link" ? [onOpenLink, onOpenWikiLink] : [onOpenWikiLink, onOpenLink];
      await using editor = openEditor(source, {
        showLinkContextMenu,
        onCopyLink,
        onOpenLink,
        onOpenWikiLink,
        resolveLinkFullPath: (_kind, name) => `/project/${name}`,
      });
      const choose = async (action: ScientMarkdownLinkContextMenuAction, before = () => {}) => {
        answer = Promise.withResolvers();
        expect(rightClick(editor.element(selector)).defaultPrevented).toBe(true);
        before();
        await act(async () => {
          answer.resolve(action);
          await answer.promise;
        });
      };

      await choose("open");
      expect(showLinkContextMenu).toHaveBeenCalledExactlyOnceWith({
        kind,
        target,
        fullPath: `/project/${target}`,
        editable: true,
        canOpen: true,
        canCopy: true,
        position: { x: 24, y: 31 },
      });
      expect(onOpen).toHaveBeenCalledExactlyOnceWith(target, expect.any(HTMLElement));
      expect(onOpenOther).not.toHaveBeenCalled();
      await choose("copy-full-path");
      expect(onCopyLink).toHaveBeenLastCalledWith(
        { format: "full-path", value: `/project/${target}` },
        expect.any(HTMLElement),
      );

      const { controller } = editor;
      const request = () =>
        kind === "link"
          ? controller.getSnapshot().linkEditRequest
          : controller.getSnapshot().wikiLinkEditRequest;
      await choose("edit");
      expect(request()).toBeGreaterThan(0);
      await act(() =>
        kind === "link"
          ? controller.acknowledgeLinkEditRequest(request())
          : controller.acknowledgeWikiLinkEditRequest(request()),
      );
      expect(request()).toBe(0);

      // The writer moved to the other link while the menu was open: that one must stay.
      await choose("remove", () => {
        const { view } = editor;
        const [, other] = view.dom.querySelectorAll("a[href], [data-scient-markdown-wiki-link]");
        const from = view.posAtDOM(other!, 0);
        view.dispatch(
          view.state.tr.setSelection(TextSelection.create(view.state.doc, from, from + 1)),
        );
      });
      expect(editor.draft()).toBe(source);
      await choose("remove");
      expect(editor.draft()).toBe(removed);
    },
  );

  it("removes a footnote reference, or the footnote with its text, as one undo step each", async () => {
    const source = "First[^a] and second[^b].\n\n[^a]: Alpha.\n\n[^b]: Beta.\n";
    let answer = Promise.withResolvers<ScientMarkdownFootnoteContextMenuAction | null>();
    await using editor = openEditor(source, { showFootnoteContextMenu: () => answer.promise });
    const marker = '[data-scient-markdown-reference="footnote_reference"]';
    const choose = async (
      action: ScientMarkdownFootnoteContextMenuAction,
      before: () => unknown = () => {},
    ) => {
      answer = Promise.withResolvers();
      expect(rightClick(editor.element(marker)).defaultPrevented).toBe(true);
      await before();
      await act(async () => {
        answer.resolve(action);
        await answer.promise;
      });
    };

    await choose("delete-footnote");
    expect(editor.draft()).toBe("First and second[^b].\n\n[^b]: Beta.\n");
    // The remaining footnote is the first one now.
    expect(editor.element(marker).textContent).toContain("1");
    await act(() => expect(editor.controller.execute("undo")).toBe(true));
    expect(editor.draft()).toBe(source);

    await choose("remove-reference");
    expect(editor.draft()).toBe("First and second[^b].\n\n[^a]: Alpha.\n\n[^b]: Beta.\n");
    await act(() => expect(editor.controller.execute("undo")).toBe(true));

    await choose("go-to-footnote");
    expect(document.activeElement?.closest(".scient-markdown-footnote-definition")).not.toBeNull();

    // An edit put the other reference at its place while the menu was open: that one must stay.
    await choose("remove-reference", () => {
      const { view } = editor;
      const [first, second] = [...view.dom.querySelectorAll(marker)].map((reference) =>
        view.posAtDOM(reference, 0),
      );
      return act(() => view.dispatch(view.state.tr.delete(first!, second!)));
    });
    expect(editor.draft()).toBe("First[^b].\n\n[^a]: Alpha.\n\n[^b]: Beta.\n");
  });
});

describe("linked results in the editor", () => {
  const VALUE = "scient-result:r0123456789ab/values.json#/n";
  const TABLE = "scient-result:r0123456789ab/table1.csv";
  const table = {
    kind: "table",
    href: TABLE,
    caption: "Table 1",
    rows: [
      ["Arm", "N"],
      ["Drug", "12"],
    ],
  } as const;
  const TABLE_SOURCE = `| Arm | N |\n| --- | ---: |\n| Drug | 12 |\n\nTable: [Table 1](${TABLE})`;

  it("replaces the selection it was asked for, or nothing once the document changed", async () => {
    await using editor = openEditor("We enrolled MANY people.\n");
    const from = editor.find("MANY");
    await editor.select(from, from + 4);
    const at = editor.controller.insertionPoint();
    await editor.select(1);
    const value = { kind: "value", href: VALUE, text: "1204" } as const;
    await act(() => expect(editor.controller.insertResult(value, at)).toBe(true));
    expect(editor.draft()).toBe(`We enrolled [1204](${VALUE}) people.\n`);
    await act(() => expect(editor.controller.execute("undo")).toBe(true));

    await act(() => editor.view.dispatch(editor.view.state.tr.insertText("Today ", 1)));
    await editor.select(editor.find("MANY"), editor.find(" people"));
    await act(() => expect(editor.controller.insertResult(value, at)).toBe(true));
    expect(editor.draft()).toBe(`Today We enrolled MANY[1204](${VALUE}) people.\n`);
  });

  it("puts a table after the paragraph being written, or in place of an empty one", async () => {
    await using editor = openEditor("Before.\n\nAfter.\n");
    await editor.select(3);
    await act(() => expect(editor.controller.insertResult(table)).toBe(true));
    expect(editor.draft()).toBe(`Before.\n\n${TABLE_SOURCE}\n\nAfter.\n`);

    await using empty = openEditor("");
    await act(() => expect(empty.controller.insertResult(table)).toBe(true));
    expect(empty.draft().trim()).toBe(TABLE_SOURCE);
    expect(empty.view.state.doc.childCount).toBe(2);
  });

  it("opens the clicked result's card, never the link itself, from a value and from a figure", async () => {
    const onOpenResult = vi.fn();
    const onOpenLink = vi.fn();
    const figure = "scient-result:r0123456789ab/km.png";
    await using editor = openEditor(
      `We enrolled [1204](${VALUE}).\n\n[![Survival](km.png)](${figure})\n`,
      { mode: "read", onOpenLink, onOpenResult },
    );
    const position = editor.controller.resultReferences()[0]!.position;
    const node = editor.view.state.doc.nodeAt(position)!;
    editor.view.someProp("handleClickOn", (handler) =>
      handler(editor.view, position, node, position, new MouseEvent("click", { button: 0 }), true),
    );
    expect(onOpenResult).toHaveBeenLastCalledWith(VALUE, expect.any(HTMLElement), position);
    await act(() =>
      editor
        .element(`a[href='${figure}']`)
        .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })),
    );
    expect(onOpenResult).toHaveBeenLastCalledWith(figure, expect.any(HTMLElement));
    expect(onOpenLink).not.toHaveBeenCalled();
  });
});

describe("the editor around its fields and host", () => {
  it("makes every kind of field follow the mode, including fields added while reading", async () => {
    await using editor = openEditor(
      [
        "See [[Wiki]] and a note[^a].",
        "- [ ] Task",
        "```ts\nconst value = 1;\n```",
        "<aside>\n\nRaw\n\n</aside>",
        '![Plot](plot.png "Caption")',
        "[^a]: Alpha.",
        "[guide]: guide.md",
      ].join("\n\n") + "\n",
      { mode: "read" },
    );
    const { controller, view } = editor;
    const fields = () => ({
      code: [...view.dom.querySelectorAll(".cm-content")].map((field) =>
        field.getAttribute("contenteditable"),
      ),
      text: [...view.dom.querySelectorAll("textarea")].map((field) => !field.readOnly),
      tasks: [...view.dom.querySelectorAll<HTMLInputElement>("input[type='checkbox']")].map(
        (field) => !field.disabled,
      ),
      wiki: [...view.dom.querySelectorAll<HTMLElement>("[data-scient-markdown-wiki-link]")].map(
        (link) => link.tabIndex,
      ),
    });
    const reading = fields();
    expect(reading.code).toContain("false");
    expect(reading.code).not.toContain("true");
    expect(reading.text).toContain(false);
    expect(reading.text).not.toContain(true);
    expect(reading.tasks).toEqual([false]);
    expect(reading.wiki).toEqual([0]);

    // An outside change adds another of each while the document is only being read.
    await act(() =>
      controller.applyTransaction(
        view.state.tr
          .insert(view.state.doc.content.size, view.state.doc.content)
          .setMeta(scientMarkdownTransactionOriginKey, "external"),
        "external",
      ),
    );
    const added = fields();
    expect(added.code).toHaveLength(reading.code.length * 2);
    expect(added.code).not.toContain("true");
    expect(added.text).toHaveLength(reading.text.length * 2);
    expect(added.text).not.toContain(true);
    expect(added.tasks).toEqual([false, false]);

    await act(() => controller.setMode("write", { focus: false }));
    const writing = fields();
    expect(writing.code).not.toContain("false");
    expect(writing.text).not.toContain(false);
    expect(writing.tasks).toEqual([true, true]);
    expect(writing.wiki).toEqual([-1, -1]);
  });

  it("tells the formatting controls what the caret is in", async () => {
    await using editor = openEditor(
      [
        "## Methods",
        "- [ ] a **bold** task",
        "1. numbered",
        "| Left | Right |\n| --- | ---: |\n| one | two |",
        "See [[Notes|my notes]].",
      ].join("\n\n") + "\n",
    );
    const { controller } = editor;
    const at = async (text: string) => {
      await editor.select(editor.find(text) + 1);
      return controller.getSnapshot();
    };
    expect(await at("Methods")).toMatchObject({
      blockType: "heading",
      headingLevel: 2,
      listKind: null,
      inTable: false,
      outlineActiveIndex: 0,
      canUndo: false,
    });
    expect(await at("bold")).toMatchObject({ activeMarks: ["strong"], listKind: "task" });
    expect(await at("numbered")).toMatchObject({ activeMarks: [], listKind: "ordered" });
    expect(await at("two")).toMatchObject({ inTable: true, tableAlignment: "right" });

    const wiki = editor.view.posAtDOM(editor.element("[data-scient-markdown-wiki-link]"), 0);
    await editor.select(wiki, wiki + 1);
    expect(controller.getSnapshot().selectedWikiLinkTarget).toBe("Notes");
    await act(() => editor.view.dispatch(editor.view.state.tr.insertText("x", 1)));
    expect(controller.getSnapshot().canUndo).toBe(true);
  });

  it("uploads a pasted image at the caret and a dropped one where it was dropped", async () => {
    const uploads: string[] = [];
    await using editor = openEditor("First words.\n\nSecond words.\n", {
      uploadImage: async (file) => {
        uploads.push(file.name);
        return { src: `assets/${file.name}`, alt: file.name };
      },
    });
    const { view } = editor;
    const transfer = (name: string) => {
      const data = new DataTransfer();
      data.items.add(new File(["image"], name, { type: "image/png" }));
      return data;
    };
    await editor.select(editor.find("words"));
    await act(() => view.dispatch(view.state.tr.insertText("few ")));
    await act(() =>
      view.dom.dispatchEvent(
        new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: transfer("pasted.png"),
        }),
      ),
    );
    const pasted = "First few ![pasted.png](assets/pasted.png)words.\n\nSecond words.\n";
    await vi.waitFor(() => expect(editor.draft()).toBe(pasted));
    // Undo takes back the image, not the words typed just before it.
    await act(() => expect(editor.controller.execute("undo")).toBe(true));
    expect(editor.draft()).toBe("First few words.\n\nSecond words.\n");
    await act(() => expect(editor.controller.execute("redo")).toBe(true));
    expect(editor.draft()).toBe(pasted);

    const { left, top, bottom } = view.coordsAtPos(editor.find("Second"));
    await act(() =>
      view.dom.dispatchEvent(
        new DragEvent("drop", {
          bubbles: true,
          cancelable: true,
          clientX: left + 1,
          clientY: (top + bottom) / 2,
          dataTransfer: transfer("dropped.png"),
        }),
      ),
    );
    await vi.waitFor(() => expect(editor.draft()).toContain("dropped.png"));
    expect(uploads).toEqual(["pasted.png", "dropped.png"]);
    expect(editor.draft()).toBe(
      "First few ![pasted.png](assets/pasted.png)words.\n\n![dropped.png](assets/dropped.png)Second words.\n",
    );
  });

  it("puts the caret in a selected citation on Enter, and in a new footnote", async () => {
    await using editor = openEditor("See [@smith] here.\n");
    const { controller, view } = editor;
    let citation = -1;
    view.state.doc.descendants((node, position) => {
      if (node.type.name === "citation") citation = position;
    });
    await act(() =>
      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, citation))),
    );
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    await act(() => view.dom.dispatchEvent(enter));
    expect(document.activeElement).toBe(editor.element(".scient-markdown-reference-source"));

    await editor.select(editor.find(" here"));
    await act(() => expect(controller.execute("footnote")).toBe(true));
    await vi.waitFor(() =>
      expect(
        document.activeElement?.closest(".scient-markdown-footnote-definition"),
      ).not.toBeNull(),
    );
    expect(document.activeElement).toBeInstanceOf(HTMLTextAreaElement);
  });

  it("runs a slash command in place of its text, and offers Result inside a sentence", async () => {
    const selectResult = vi.fn();
    await using editor = openEditor("/head\n\nWe enrolled\n", { selectResult });
    const { controller, view } = editor;
    await editor.select(editor.find("/head") + 5);
    expect(controller.getSnapshot().slashQuery).toBe("head");
    await act(() => expect(controller.executeSlashCommand("heading-2")).toBe(true));
    expect(view.state.doc.child(0).type.name).toBe("heading");
    expect(view.state.doc.child(0).attrs.level).toBe(2);
    expect(view.state.doc.child(0).textContent).toBe("");

    await act(() =>
      view.dispatch(view.state.tr.insertText(" /result", editor.find("enrolled") + 8)),
    );
    await editor.select(editor.find("/result") + 7);
    expect(controller.getSnapshot().slashQuery).toBe("result");
    await act(() => expect(controller.executeSlashCommand("result")).toBe(true));
    expect(selectResult).toHaveBeenCalledOnce();
    expect(editor.draft()).not.toContain("/result");
  });
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    _ownedDOM: [] as Node[],

    mounted: [] as ScientMarkdownEditorView[],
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
