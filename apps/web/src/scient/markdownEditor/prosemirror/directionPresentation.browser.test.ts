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
import { drawnPointsAt } from "../../writing/fontChoices";

import { resolveScientMarkdownDocumentDirection } from "./directionPresentation";
import { scientMarkdownParser } from "./schema";
import { selectionMarkValue } from "./selectionMarkValue";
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

  it("still pastes ordinary rich HTML as HTML", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const html = "<p><strong>Bold</strong> text</p>";
    const pasted = await pasteHtml(_fixture, html, {
      "text/plain": "Bold text",
      "text/html": html,
    });
    expect(pasted).toBe("**Bold** text");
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

  it("keeps cell text flow independent from manual table layout and restores Auto", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const source = [
      "| Label | Details |",
      "| --- | --- |",
      "| English | A sentence, with punctuation. |",
      "| Mixed RTL | English בתוך עברית נוספת. |",
      "| Mixed LTR | English sentence with עברית. |",
      "| Arabic | العربية فقط. |",
      "| Neutral | 123 — — |",
      "",
    ].join("\n");
    const { controller, onUserSourceChange, view } = mount(_fixture, source);
    const table = view.dom.querySelector("table")!;
    const cells = Array.from(view.dom.querySelectorAll("th, td"));
    const directionFor = (text: string) =>
      inheritedDirection(cells.find((cell) => cell.textContent === text) ?? null);

    expect(inheritedDirection(table)).toBe("ltr");
    expect(directionFor("A sentence, with punctuation.")).toBe("ltr");
    expect(directionFor("English בתוך עברית נוספת.")).toBe("rtl");
    expect(directionFor("English sentence with עברית.")).toBe("ltr");
    expect(directionFor("العربية فقط.")).toBe("rtl");
    expect(directionFor("123 — —")).toBe("ltr");
    expect(controller.session.session.draftSource).toBe(source);
    expect(onUserSourceChange).not.toHaveBeenCalled();

    let firstCellPosition: number | null = null;
    view.state.doc.descendants((node, position) => {
      if (firstCellPosition === null && node.type.spec.tableRole === "header_cell") {
        firstCellPosition = position;
        return false;
      }
      return true;
    });
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, firstCellPosition! + 2)),
    );
    expect(controller.execute("direction-rtl")).toBe(true);

    expect(table.getAttribute("dir")).toBe("rtl");
    expect(inheritedDirection(table)).toBe("rtl");
    expect(directionFor("A sentence, with punctuation.")).toBe("ltr");
    expect(directionFor("English בתוך עברית נוספת.")).toBe("rtl");
    expect(directionFor("English sentence with עברית.")).toBe("ltr");
    expect(directionFor("العربية فقط.")).toBe("rtl");
    expect(directionFor("123 — —")).toBe("ltr");
    expect(controller.session.session.draftSource).toContain('<div dir="rtl">');

    expect(controller.execute("direction-auto")).toBe(true);
    expect(table.getAttribute("dir")).toBeNull();
    expect(inheritedDirection(table)).toBe("ltr");
    expect(directionFor("English בתוך עברית נוספת.")).toBe("rtl");
    expect(directionFor("English sentence with עברית.")).toBe("ltr");
    expect(directionFor("123 — —")).toBe("ltr");
    expect(controller.session.session.draftSource).toBe(source);
    expect(onUserSourceChange).toHaveBeenCalled();
  });

  it("keeps scientific identifiers from deciding automatic table column order", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const source = [
      "| מאפיין HER2 TNBC cN0 BCS NET | טיפול |",
      "| --- | --- |",
      "| HER2 TNBC BCS NET | טיפול מותאם |",
      "",
    ].join("\n");
    const { controller, onUserSourceChange, view } = mount(_fixture, source);
    await vi.waitFor(() =>
      expect(view.dom.querySelector("th")?.getAttribute("data-scient-table-column-direction")).toBe(
        "rtl",
      ),
    );
    expect(view.dom.querySelector(".scient-markdown-table")).not.toBeNull();
    const table = view.dom.querySelector("table");
    const cells = Array.from(view.dom.querySelectorAll("th, td"));

    expect(inheritedDirection(table)).toBe("rtl");
    expect(
      inheritedDirection(cells.find((cell) => cell.textContent?.includes("HER2")) ?? null),
    ).toBe("ltr");
    expect(
      inheritedDirection(cells.find((cell) => cell.textContent === "טיפול מותאם") ?? null),
    ).toBe("rtl");
    expect(cells.map((cell) => cell.getAttribute("data-scient-table-column-direction"))).toEqual([
      "rtl",
      "rtl",
      "rtl",
      "rtl",
    ]);
    expect(controller.session.session.draftSource).toBe(source);
    expect(onUserSourceChange).not.toHaveBeenCalled();
  });

  it("aligns logical columns consistently without changing each cell's text direction", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const source = [
      "| אבחנה | Treatment | Explicit |",
      "| --- | --- | :---: |",
      "| TNBC | טיפול | מרכז |",
      "",
    ].join("\n");
    const { controller, onUserSourceChange, view } = mount(_fixture, source);
    await vi.waitFor(() =>
      expect(view.dom.querySelector("th")?.getAttribute("data-scient-table-column-direction")).toBe(
        "rtl",
      ),
    );
    const rows = Array.from(view.dom.querySelectorAll("tr")).map((row) =>
      Array.from(row.querySelectorAll("th, td")),
    );

    expect(inheritedDirection(rows[1]?.[0] ?? null)).toBe("ltr");
    expect(inheritedDirection(rows[1]?.[1] ?? null)).toBe("rtl");
    expect(rows.map((row) => row[0]?.getAttribute("data-scient-table-column-direction"))).toEqual([
      "rtl",
      "rtl",
    ]);
    expect(rows.map((row) => row[1]?.getAttribute("data-scient-table-column-direction"))).toEqual([
      "ltr",
      "ltr",
    ]);
    expect(rows[0]?.[2]?.getAttribute("data-alignment")).toBe("center");
    expect(rows[1]?.[2]?.getAttribute("data-alignment")).toBe("center");
    expect(rows[0]?.[2]?.hasAttribute("data-scient-table-column-direction")).toBe(false);
    expect(rows[1]?.[2]?.hasAttribute("data-scient-table-column-direction")).toBe(false);
    expect(controller.session.session.draftSource).toBe(source);
    expect(onUserSourceChange).not.toHaveBeenCalled();
  });

  it("updates a complete column when an edit changes its dominant prose", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const source = ["| אבחנה | Value |", "| --- | --- |", "| TNBC | stable |", ""].join("\n");
    const { controller, onUserSourceChange, view } = mount(_fixture, source);
    await vi.waitFor(() =>
      expect(view.dom.querySelector("th")?.getAttribute("data-scient-table-column-direction")).toBe(
        "rtl",
      ),
    );
    const columnDirections = () =>
      Array.from(view.dom.querySelectorAll("tr")).map((row) =>
        row.querySelector("th, td")?.getAttribute("data-scient-table-column-direction"),
      );
    expect(columnDirections()).toEqual(["rtl", "rtl"]);

    let headerPosition: number | null = null;
    view.state.doc.descendants((node, position) => {
      if (headerPosition === null && node.type.spec.tableRole === "header_cell") {
        headerPosition = position;
        return false;
      }
      return true;
    });
    const header = view.state.doc.nodeAt(headerPosition!);
    view.dispatch(
      view.state.tr.insertText(
        "Diagnosis details",
        headerPosition! + 1,
        headerPosition! + 1 + (header?.content.size ?? 0),
      ),
    );
    await vi.waitFor(() => expect(columnDirections()).toEqual(["ltr", "ltr"]));
    expect(controller.session.session.draftSource).toContain("Diagnosis details");
    expect(onUserSourceChange).toHaveBeenCalled();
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

  it("updates only a changed automatic block while the document base stays stable", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { controller, view } = mount(
      _fixture,
      "This English document has enough ordinary prose to keep its stable base direction.\n\nשלום עולם.\n",
    );
    let hebrewPosition: number | null = null;
    view.state.doc.descendants((node, position) => {
      if (node.type.name === "paragraph" && node.textContent === "שלום עולם.") {
        hebrewPosition = position;
        return false;
      }
      return true;
    });
    expect(hebrewPosition).not.toBeNull();
    const hebrewParagraph = Array.from(view.dom.querySelectorAll("p")).find(
      (node) => node.textContent === "שלום עולם.",
    );
    expect(view.dom.dir).toBe("ltr");
    expect(inheritedDirection(hebrewParagraph ?? null)).toBe("rtl");

    const node = view.state.doc.nodeAt(hebrewPosition!);
    view.dispatch(
      view.state.tr.insertText(
        "English replacement.",
        hebrewPosition! + 1,
        hebrewPosition! + 1 + (node?.content.size ?? 0),
      ),
    );

    const replacement = Array.from(view.dom.querySelectorAll("p")).find(
      (paragraph) => paragraph.textContent === "English replacement.",
    );
    expect(view.dom.dir).toBe("ltr");
    expect(inheritedDirection(replacement ?? null)).toBe("ltr");
    expect(controller.session.session.draftSource).toContain("English replacement.");
  });

  it("keeps a block's direction when its neighbour is edited or it is moved", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { controller, view } = mount(
      _fixture,
      "This English document has enough ordinary prose to keep its stable base direction.\n\nשלום עולם.\n\nAfter.\n\nEnd.\n",
    );
    const hebrew = () =>
      Array.from(view.dom.querySelectorAll("p")).find((node) => node.textContent === "שלום עולם.");
    const positionOf = (text: string) => {
      let found = -1;
      view.state.doc.forEach((node, position) => {
        if (node.textContent === text) found = position;
      });
      return found;
    };
    expect(inheritedDirection(hebrew() ?? null)).toBe("rtl");

    // Typing at the start of the next paragraph, and at the end of the one before.
    await act(() => view.dispatch(view.state.tr.insertText("Edited ", positionOf("After.") + 1)));
    expect(inheritedDirection(hebrew() ?? null)).toBe("rtl");
    const first = view.state.doc.child(0);
    await act(() => view.dispatch(view.state.tr.insertText(" More.", first.nodeSize - 1)));
    expect(inheritedDirection(hebrew() ?? null)).toBe("rtl");

    // Moving a block deletes and reinserts the same node.
    await act(() => {
      view.dispatch(
        view.state.tr.setSelection(
          TextSelection.create(view.state.doc, positionOf("שלום עולם.") + 2),
        ),
      );
    });
    await act(() => controller.executeBlock("move-down"));
    expect(hebrew()?.previousElementSibling?.textContent).toBe("Edited After.");
    expect(inheritedDirection(hebrew() ?? null)).toBe("rtl");
  });

  it("mirrors only eligible RTL prose arrows without changing source or copied text", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const source = [
      "שלב ראשון → שלב שני.",
      "",
      "[קישור → עברי](other.md)",
      "",
      "`קוד → עברי`",
      "",
      "עברית: H2O → CO2",
      "",
      "שלב ⟶ הבא",
      "",
    ].join("\n");
    const { controller, onUserSourceChange, view } = mount(_fixture, source);
    const arrows = Array.from(
      view.dom.querySelectorAll<HTMLElement>(".scient-markdown-rtl-flow-arrow"),
    );

    expect(arrows).toHaveLength(2);
    expect(arrows.map((arrow) => arrow.textContent)).toEqual(["→", "⟶"]);
    expect(arrows[1]?.classList.contains("is-long")).toBe(true);
    expect(view.dom.querySelector("a")?.textContent).toBe("קישור → עברי");
    expect(view.dom.querySelector("code")?.textContent).toBe("קוד → עברי");
    expect(controller.session.session.draftSource).toBe(source);
    expect(onUserSourceChange).not.toHaveBeenCalled();
  });

  it("keeps a heading with its section when the document base differs", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const source = [
      "English introduction remains left to right.",
      "",
      "## כותרת עברית",
      "",
      "- פריט ראשון",
      "- פריט שני",
      "",
    ].join("\n");
    const { controller, onUserSourceChange, view } = mount(_fixture, source);

    expect(view.dom.dir).toBe("rtl");
    expect(inheritedDirection(view.dom.querySelector("h2"))).toBe("rtl");
    expect(inheritedDirection(view.dom.querySelector("ul"))).toBe("rtl");
    expect(controller.session.session.draftSource).toBe(source);
    expect(onUserSourceChange).not.toHaveBeenCalled();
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

  it("typing a space after a bold word is accepted", async () => {
    using editor = open("**alpha**\n");
    const { controller, view } = editor;
    select(view, 5);
    await userEvent.keyboard(" more");
    expect(refused(controller)).toBe(false);
    expect(draft(controller)).toBe("**alpha more**\n");
  });

  it("holding Enter after a sized word never refuses and keeps the size on the first line only", async () => {
    using editor = open("alpha\n");
    const { controller, view } = editor;
    select(view, 0, 5);
    controller.execute("font-size-14");
    select(view, 5);
    await userEvent.keyboard("{Enter}".repeat(8));
    expect(refused(controller)).toBe(false);
    expect(draft(controller).startsWith(`<span style="font-size:14pt">alpha</span>`)).toBe(true);
    expect(draft(controller).match(/font-size/gu)).toHaveLength(1);
  });

  it("removing the size from a sized word restores plain text", async () => {
    using editor = open(`<span style="font-size:14pt">alpha</span> beta\n`);
    const { controller, view } = editor;
    select(view, 0, 5);
    controller.execute("font-size-default");
    expect(refused(controller)).toBe(false);
    expect(draft(controller)).toBe("alpha beta\n");
  });

  it("a lone space typed after a bold word is accepted", async () => {
    using editor = open("alpha **beta**\n");
    const { controller, view } = editor;
    select(view, 10);
    await userEvent.keyboard(" ");
    expect(refused(controller)).toBe(false);
  });

  it("a lone space typed after a sized word is accepted", async () => {
    using editor = open(`alpha <span style="font-size:14pt">beta</span>\n`);
    const { controller, view } = editor;
    select(view, 10);
    await userEvent.keyboard(" ");
    expect(refused(controller)).toBe(false);
  });

  it("removing bold from the last word of a paragraph is accepted", async () => {
    using editor = open("alpha **beta**\n");
    const { controller, view } = editor;
    select(view, 6, 10);
    controller.execute("bold");
    expect(refused(controller)).toBe(false);
    expect(draft(controller)).toBe("alpha beta\n");
  });

  it("a size applied across a selection ending after a bold word is accepted", async () => {
    using editor = open("alpha **beta** gamma\n");
    const { controller, view } = editor;
    select(view, 0, 11);
    controller.execute("font-size-18");
    expect(refused(controller)).toBe(false);
  });

  describe("with the selection made by real keys, in the conditions that failed before", () => {
    /** Put the caret at `from`, then extend the selection to `to` with Shift+ArrowRight. */
    async function selectByKeys(view: ReturnType<typeof open>["view"], from: number, to: number) {
      select(view, from);
      // The editor reads the browser selection asynchronously, and on a slow machine it can
      // restore its last selection over a key press it hasn't read yet. Press one key at a
      // time and press again only if the selection did not move.
      const selected = () => [view.state.selection.from, view.state.selection.to];
      for (let end = from + 1; end <= to; end += 1) {
        for (let attempt = 1; ; attempt += 1) {
          await userEvent.keyboard("{Shift>}{ArrowRight}{/Shift}");
          try {
            await vi.waitFor(() => expect(selected()).toEqual([1 + from, 1 + end]), {
              timeout: 1_000,
            });
            break;
          } catch (error) {
            if (attempt === 3 || selected()[1] !== end) throw error;
          }
        }
      }
    }

    it("a space typed between a sized word and the next word is accepted", async () => {
      using editor = open("un bien mot\n");
      const { controller, view } = editor;
      await selectByKeys(view, 3, 7);
      controller.execute("font-size-14");
      await userEvent.keyboard("{ArrowRight}");
      await vi.waitFor(() => expect(view.state.selection.empty).toBe(true));
      await userEvent.keyboard(" ");
      expect(refused(controller)).toBe(false);
      // Chromium types a non-breaking space before an existing space; it is a space for this rule.
      expect(draft(controller).replaceAll("\u00a0", " ")).toBe(
        `un <span style="font-size:14pt">bien</span>  mot\n`,
      );
    });

    it("italic over two differently sized words is accepted", async () => {
      using editor = open("aa bb cc\n");
      const { controller, view } = editor;
      await selectByKeys(view, 0, 2);
      controller.execute("font-size-14");
      await selectByKeys(view, 3, 5);
      controller.execute("font-size-20");
      await selectByKeys(view, 1, 4);
      controller.execute("italic");
      expect(refused(controller)).toBe(false);
    });

    it("removing bold from the last word of a bold phrase is accepted", async () => {
      using editor = open("**one two**\n");
      const { controller, view } = editor;
      await selectByKeys(view, 4, 7);
      controller.execute("bold");
      expect(refused(controller)).toBe(false);
      expect(draft(controller)).toBe("**one** two\n");
    });

    it("a size on the text after a sized line break is accepted", async () => {
      using editor = open("one  \ntwo three\n");
      const { controller, view } = editor;
      await selectByKeys(view, 0, 13);
      controller.execute("font-size-14");
      await selectByKeys(view, 4, 9);
      controller.execute("font-size-20");
      expect(refused(controller)).toBe(false);
    });
  });

  it("+ and − move each word of a mixed selection by one point and keep the field empty", () => {
    using editor = open(
      `<span style="font-size:11pt">alpha</span> <span style="font-size:20pt">beta</span> gamma\n`,
    );
    const { controller, view } = editor;
    const drawn = drawnPointsAt(view, 14)!;
    select(view, 0, 16);
    controller.stepFontSize(1);
    expect(refused(controller)).toBe(false);
    expect(draft(controller)).toBe(
      `<span style="font-size:12pt">alpha</span> <span style="font-size:21pt">beta</span> <span style="font-size:${drawn + 1}pt">gamma</span>\n`,
    );
    expect(selectionMarkValue(view.state, "font_size", "size", "number")).toEqual({
      value: null,
      mixed: true,
    });
    controller.stepFontSize(-1);
    expect(draft(controller)).toContain(`<span style="font-size:11pt">alpha</span>`);
  });

  it("+ on a heading word starts from the heading's drawn size", () => {
    using editor = open("# Title\n");
    const { controller, view } = editor;
    const drawn = drawnPointsAt(view, 2)!;
    select(view, 2);
    controller.stepFontSize(1);
    expect(draft(controller)).toBe(`# <span style="font-size:${drawn + 1}pt">Title</span>\n`);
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
