import { mSource } from "gt-react";
import { TextSelection } from "prosemirror-state";
import { createElement, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, render as _fixtureRender } from "../../../../test/render";
import { rehypeScientBidi } from "../../bidi/rehypeScientBidi";
import { markClipboardDirection } from "../../clipboard/clipboardDirection";
import { isMacKeyboard } from "../../keyboard/keys";

import { resolveScientMarkdownDocumentDirection } from "./directionPresentation";
import { scientMarkdownParser } from "./schema";
import { ScientMarkdownEditorView } from "./view";

describe("Markdown editor paste of direction-marked chat copies", () => {
  async function _setupFixture0(_fixture: _Fixture) {
    await undefined;
  }
  async function _cleanupFixture1(_fixture: _Fixture) {
    await act(() => _fixture.editors.splice(0).forEach((editor) => editor.destroy()));

    vi.unstubAllGlobals();
  }

  async function editor(_fixture: _Fixture) {
    const view = new ScientMarkdownEditorView({
      messages: () => mSource,
      source: "",
      revision: "r0",
      mode: "write",
      ariaLabel: "Paste target",
      onUserSourceChange: vi.fn(),
    });
    _fixture.editors.push(view);
    const host = document.createElement("div");

    await act(() => {
      view.mount(host);
    });
    return view;
  }

  function pasteEvent(flavors: Readonly<Record<string, string>>): ClipboardEvent {
    return {
      clipboardData: { files: [], getData: (type: string) => flavors[type] ?? "" },
      preventDefault: () => {},
    } as unknown as ClipboardEvent;
  }

  async function pasteHtml(
    _fixture: _Fixture,
    html: string,
    flavors?: Readonly<Record<string, string>>,
  ) {
    const target = await editor(_fixture);
    await act(() => {
      target.view!.pasteHTML(html, flavors ? pasteEvent(flavors) : undefined);
    });
    return target.session.session.draftSource;
  }

  async function pasteText(_fixture: _Fixture, text: string) {
    const target = await editor(_fixture);
    await act(() => {
      target.view!.pasteText(text);
    });
    return target.session.session.draftSource;
  }

  /** The chat renderer's direction pipeline, as the copied DOM carries it. */
  async function renderedChat(_fixture: _Fixture, markdown: string): Promise<HTMLElement> {
    const container = await _nativeContainer(
      _fixture,
      createElement(
        ReactMarkdown,
        {
          remarkPlugins: [remarkGfm],
          rehypePlugins: [[rehypeScientBidi, { direction: "rtl", requestedDirection: "auto" }]],
        },
        markdown,
      ),
    );
    return container;
  }

  const MIXED_MESSAGE = [
    "## סיכום",
    "",
    "הרצנו את `npm test` ב-/Users/me/project/ עם Python, ראו https://example.com/docs/.",
    "",
    "An English paragraph with **bold** text.",
    "",
    "- פריט ראשון",
    "- פריט שני",
    "",
    "1. first",
    "2. second",
    "",
    "> ציטוט בעברית",
    "",
    "| עמודה | Column |",
    "| --- | ---: |",
    "| ערך | value |",
    "",
    "```ts",
    "const x = 1; // הערה",
    "```",
  ].join("\n");

  it("produces the same document with and without the clipboard direction marks", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const container = await renderedChat(_fixture, MIXED_MESSAGE);
    const unmarked = `<meta charset="utf-8">${container.innerHTML}`;
    markClipboardDirection(container, "rtl");
    const marked = `<meta charset="utf-8">${container.innerHTML}`;
    expect(marked).not.toBe(unmarked);
    const pastedUnmarked = await pasteHtml(_fixture, unmarked);
    expect(pastedUnmarked).toContain("npm test");
    expect(await pasteHtml(_fixture, marked)).toBe(pastedUnmarked);
  });

  it("produces the same text for an inline fragment wrapped in its paragraph direction", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const container = document.createElement("div");
    container.append("משפט חלקי עם ./src/app.ts בתוכו");
    const unmarked = `<meta charset="utf-8">${container.innerHTML}`;
    markClipboardDirection(container, "rtl");
    const marked = `<meta charset="utf-8">${container.innerHTML}`;
    expect(marked).toContain('<span dir="rtl"');
    expect(await pasteHtml(_fixture, marked)).toBe(await pasteHtml(_fixture, unmarked));
  });

  it("pastes the Copy message button's Markdown text rather than its rendered HTML", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const markdown = "## כותרת\n\n- פריט **מודגש**";
    const container = await renderedChat(_fixture, markdown);
    markClipboardDirection(container, "rtl");
    const html = `<meta charset="utf-8"><div data-scient-message-copy="">${container.innerHTML}</div>`;
    const pasted = await pasteHtml(_fixture, html, { "text/plain": markdown, "text/html": html });
    expect(pasted).toBe(await pasteText(_fixture, markdown));
    expect(pasted).not.toBe(await pasteHtml(_fixture, html));
  });

  function _createFixture() {
    const stack = new AsyncDisposableStack();
    const cleanup = new AsyncDisposableStack();
    return {
      editors: [] as ScientMarkdownEditorView[],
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

  async function _nativeContainer(_fixture: _Fixture, ui: ReactNode): Promise<HTMLElement> {
    const screen = _fixture.stack.use(await _fixtureRender(ui, { router: false }));
    return screen.container;
  }
});

describe("rich Markdown direction presentation", () => {
  async function _cleanupFixture0(_fixture: _Fixture) {
    _fixture.mounted.splice(0).forEach((controller) => controller.destroy());
    _clearOwnedDOM(_fixture);
  }

  function mount(_fixture: _Fixture, source: string) {
    const onUserSourceChange = vi.fn();
    const controller = new ScientMarkdownEditorView({
      messages: () => mSource,
      source,
      revision: "sha256:before",
      mode: "write",
      ariaLabel: "Markdown document",
      onUserSourceChange,
    });
    const host = document.createElement("div");
    document.body.append(_ownDOM(_fixture, host));
    _fixture.mounted.push(controller);
    return { controller, onUserSourceChange, view: controller.mount(host) };
  }

  function inheritedDirection(element: Element | null): string | null {
    return element?.closest("[dir]")?.getAttribute("dir") ?? null;
  }

  it("recognizes scientific math without changing its Markdown source", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const source = String.raw`ערך $PCO_2$ ו-$HCO_3^-$ וגם $\text{HER2}^+$`;
    const { controller, onUserSourceChange, view } = mount(_fixture, source);
    const values: string[] = [];
    view.state.doc.descendants((node) => {
      if (node.type.name === "inline_math") values.push(node.attrs.tex);
    });
    expect(values).toEqual(["PCO_2", "HCO_3^-", String.raw`\text{HER2}^+`]);
    expect(controller.session.session.draftSource).toBe(source);
    expect(onUserSourceChange).not.toHaveBeenCalled();
  });

  it("derives the document base from visible prose rather than technical source", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const document = scientMarkdownParser.parse(
      [
        "English prose remains the document language.",
        "",
        "```text",
        "שלום שלום שלום שלום שלום שלום",
        "```",
        "",
        "`עברית בתוך קוד`",
      ].join("\n"),
    );

    expect(resolveScientMarkdownDocumentDirection(document)).toBe("ltr");
    expect(
      resolveScientMarkdownDocumentDirection(
        scientMarkdownParser.parse("Methods\n\nשלום עולם, זהו מסמך עברי ארוך וברור מאוד.\n"),
      ),
    ).toBe("rtl");
  });

  it("matches ordinary Markdown direction for mixed prose and structural blocks", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const source = [
      "# Methods and Results",
      "",
      "English-only paragraph.",
      "",
      "שלום עולם, זהו מסמך עברי עם תוכן נוסף.",
      "",
      "> ציטוט עברי ברור.",
      "",
      "- RF — רגיש מאוד",
      "- Anti-CCP — ספציפי מאוד",
      "",
      "1. Standard deviation",
      "2. Confidence interval",
      "",
      "- [ ] משימה פתוחה",
      "",
      "| Name | ערך |",
      "| --- | --- |",
      "| OA | אוטואימונית |",
      "",
    ].join("\n");
    const { controller, onUserSourceChange, view } = mount(_fixture, source);

    expect(view.dom.dir).toBe("rtl");
    expect(inheritedDirection(view.dom.querySelector("h1"))).toBe("rtl");
    const paragraphs = Array.from(view.dom.querySelectorAll("p"));
    expect(
      inheritedDirection(
        paragraphs.find((node) => node.textContent === "English-only paragraph.") ?? null,
      ),
    ).toBe("ltr");
    expect(
      inheritedDirection(
        paragraphs.find((node) => node.textContent?.startsWith("שלום עולם")) ?? null,
      ),
    ).toBe("rtl");
    expect(inheritedDirection(view.dom.querySelector("blockquote"))).toBe("rtl");
    expect(inheritedDirection(view.dom.querySelector("ul"))).toBe("rtl");
    expect(inheritedDirection(view.dom.querySelector("ol"))).toBe("ltr");
    const task = view.dom.querySelector("li[data-task-checked]");
    expect(inheritedDirection(task)).toBe("rtl");
    expect(inheritedDirection(view.dom.querySelector("table"))).toBe("rtl");
    expect(
      Array.from(view.dom.querySelectorAll("th, td")).map((cell) => [
        cell.textContent,
        inheritedDirection(cell),
      ]),
    ).toEqual([
      ["Name", "ltr"],
      ["ערך", "rtl"],
      ["OA", "ltr"],
      ["אוטואימונית", "rtl"],
    ]);
    expect(controller.session.session.draftSource).toBe(source);
    expect(onUserSourceChange).not.toHaveBeenCalled();
  });

  it("keeps explicit direction authoritative and recomputes automatic direction after edits", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const source = '<div dir="ltr">\n\nשלום עולם.\n\n</div>\n';
    const { controller, view } = mount(_fixture, source);
    const paragraph = view.dom.querySelector("p")!;

    expect(view.dom.dir).toBe("rtl");
    expect(paragraph.dir).toBe("ltr");
    view.dispatch(
      view.state.tr
        .setSelection(TextSelection.create(view.state.doc, 1, view.state.doc.content.size - 1))
        .insertText("English replacement."),
    );

    expect(view.dom.dir).toBe("ltr");
    expect(view.dom.querySelector("p")?.dir).toBe("ltr");
    expect(controller.session.session.draftSource).toContain("English replacement.");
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
});

// Replays font size and bold gestures in a real browser with real keystrokes on a throwaway
// document, and checks that no edit is refused and the file text stays as expected.
describe("font gestures in a real browser", () => {
  /** Mounts an editor on a throwaway host; `using` destroys both when the test ends. */
  function open(source: string) {
    const controller = new ScientMarkdownEditorView({
      messages: () => mSource,
      source,
      revision: "gesture-fixture",
      mode: "write",
      ariaLabel: "Gesture fixture",
    });
    const host = document.createElement("div");
    document.body.append(host);
    const view = controller.mount(host);
    view.focus();
    return {
      controller,
      view,
      [Symbol.dispose]() {
        controller.destroy();
        host.remove();
      },
    };
  }

  /** Select text offsets of the first paragraph (0 = start of its text). */
  function select(view: ReturnType<typeof open>["view"], from: number, to = from) {
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, 1 + from, 1 + to)),
    );
    view.focus();
  }

  /** Mod+Shift on a physical key, as the browser reports it: on a Mac, `key` stays unshifted. */
  function pressSizeShortcut(target: HTMLElement, code: string, key: string) {
    const mac = isMacKeyboard();
    target.dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        code,
        metaKey: mac,
        ctrlKey: !mac,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  }

  const draft = (controller: ScientMarkdownEditorView) => controller.session.session.draftSource;
  const refused = (controller: ScientMarkdownEditorView) =>
    controller.session.pendingWriteback !== null;

  it("typing a space then a word at the end of a sized word is accepted and continues the size", async () => {
    using editor = open("alpha beta\n");
    const { controller, view } = editor;
    select(view, 0, 5);
    controller.execute("font-size-14");
    select(view, 5);
    await userEvent.keyboard(" gamma");
    expect(refused(controller)).toBe(false);
    expect(draft(controller)).toBe(`<span style="font-size:14pt">alpha gamma</span> beta\n`);
  });

  it("applying a size to a selection that ends with a space does not size the space", async () => {
    using editor = open("alpha beta\n");
    const { controller, view } = editor;
    select(view, 0, 6);
    controller.execute("font-size-14");
    expect(refused(controller)).toBe(false);
    expect(draft(controller)).toBe(`<span style="font-size:14pt">alpha</span> beta\n`);
  });

  it("Mod+Shift+. and Mod+Shift+, step the size of the selection, by key position", () => {
    using editor = open("alpha beta\n");
    const { controller, view } = editor;
    select(view, 0, 5);
    controller.execute("font-size-14");
    // macOS reports the unshifted character while Cmd and Shift are held; a French keyboard
    // has ":" and ";" on those two keys.
    pressSizeShortcut(view.dom, "Period", ".");
    pressSizeShortcut(view.dom, "Period", ":");
    expect(draft(controller)).toBe(`<span style="font-size:16pt">alpha</span> beta\n`);
    pressSizeShortcut(view.dom, "Comma", ",");
    expect(draft(controller)).toBe(`<span style="font-size:15pt">alpha</span> beta\n`);
  });
});
