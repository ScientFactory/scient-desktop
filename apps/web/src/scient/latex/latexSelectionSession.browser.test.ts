import "./scient-latex.css";

import { Schema, type NodeSpec } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { EditorView } from "@tiptap/pm/view";
import { describe, expect, it, vi } from "vite-plus/test";

import { isLatexContextEvent, isLatexEditingMenuEvent } from "./latexContextEvents";
import { latexDocumentObjectSelection } from "./latexDocumentObjectSelection";
import { setLatexObjectDragSelection } from "./latexObjectSelection";
import {
  registerLatexSelection,
  runLatexSelectionCommand,
  type LatexSelectionSnapshot,
} from "./latexSelectionSession";
import { projectLatexVisualDocument } from "./latexVisualDocument";
import { latexVisualObjectSourceRange } from "./latexVisualObjectSourceRange";

describe("LaTeX footer event ownership", () => {
  async function _setupFixture0(_fixture: _Fixture) {
    _fixture.host = document.createElement("div");
    _fixture.host.innerHTML = `
      <div class="scient-latex-visual-workspace">
        <main id="document"><div id="object"><textarea id="nested-field"></textarea></div></main>
        <footer class="scient-latex-reader-footer" id="footer">
          <div class="scient-document-footer-options" id="space">
            <div class="scient-latex-context-tools" id="context"><button id="control">Label</button></div>
          </div>
          <div class="scient-document-footer-status" id="status"><span id="count">100 words</span></div>
        </footer>
        <div class="scient-latex-visual-workspace"><footer class="scient-latex-reader-footer" id="nested-document-footer"></footer></div>
      </div>
      <div class="scient-latex-visual-workspace"><footer class="scient-latex-reader-footer" id="other-footer"></footer></div>
      <button id="outside">App action</button>`;
    document.body.append(_fixture.host);
  }
  async function _cleanupFixture1(_fixture: _Fixture) {
    await _fixture.host.remove();
  }
  const element = (_fixture: _Fixture, id: string) =>
    _fixture.host.querySelector<HTMLElement>(`#${id}`)!;
  function dispatch(_fixture: _Fixture, type: string, id: string, inspect: (event: Event) => void) {
    const target = element(_fixture, id);
    target.addEventListener(type, inspect, { once: true });
    target.dispatchEvent(new Event(type, { bubbles: true, composed: true }));
  }

  it.each(["pointerdown", "focusin"])("keeps %s within the whole owning footer", async (type) => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    for (const id of ["control", "space", "footer", "status", "count"]) {
      dispatch(_fixture, type, id, (event) => {
        expect(isLatexContextEvent(event, element(_fixture, "context")), id).toBe(true);
        expect(isLatexEditingMenuEvent(event, element(_fixture, "object")), id).toBe(true);
        expect(isLatexEditingMenuEvent(event, element(_fixture, "nested-field")), id).toBe(true);
      });
    }
  });

  it.each(["pointerdown", "focusin"])("leaves other locations outside on %s", async (type) => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    for (const id of ["document", "other-footer", "nested-document-footer", "outside"]) {
      dispatch(_fixture, type, id, (event) => {
        expect(isLatexContextEvent(event, element(_fixture, "context")), id).toBe(false);
        expect(isLatexEditingMenuEvent(event, element(_fixture, "object")), id).toBe(false);
      });
    }
  });

  it("hands selection to a nested field without restyling the whole paper", async () => {
    await using fixture = _createFixture();
    fixture.cleanup.defer(() => _cleanupFixture1(fixture));
    await _setupFixture0(fixture);
    const paper = element(fixture, "document");
    paper.classList.add("scient-latex-visual-document");
    const field = element(fixture, "nested-field");
    const frame = document.createElement("div");
    frame.className = "scient-latex-page-zoom-frame";
    const stage = document.createElement("div");
    stage.className = "scient-latex-page-stage";
    const host = document.createElement("div");
    host.className = "scient-latex-selection-host";
    paper.replaceWith(frame);
    frame.append(stage, host);
    stage.append(paper);
    const scroller = element(fixture, "object");
    scroller.style.cssText = "overflow:auto;height:24px";
    field.style.height = "120px";
    const register = (element: HTMLElement) =>
      registerLatexSelection({
        element,
        capture: () => ({
          path: [],
          scopes: () => [],
          selection: () => (element === paper ? [field.getBoundingClientRect()] : []),
          selectionOverlay: element === paper,
          restore: () => true,
        }),
        command: () => false,
      });
    const outer = register(paper);
    const inner = register(field);
    try {
      for (const id of ["document", "nested-field", "document"]) {
        dispatch(fixture, "pointerdown", id, () => {});
        await vi.waitFor(() => expect(outer.isPresented()).toBe(id === "document"));
        expect(inner.isPresented()).toBe(id === "nested-field");
        expect(paper.hasAttribute("data-scient-active-slot")).toBe(false);
        expect(paper.hasAttribute("data-scient-selection-overlay")).toBe(false);
        expect(field.hasAttribute("data-scient-active-slot")).toBe(id === "nested-field");
        expect(Array.from(frame.children)).toEqual([stage, host]);
      }
      const highlight = () => host.querySelector(".scient-latex-range-selection")!;
      const first = highlight().getBoundingClientRect().top;
      expect(first).toBeCloseTo(field.getBoundingClientRect().top, 0);
      scroller.scrollTop = 16;
      await vi.waitFor(() => {
        expect(highlight().getBoundingClientRect().top).toBeCloseTo(first - 16, 0);
      });
    } finally {
      inner.dispose();
      outer.dispose();
    }
  });

  it("holds a nested selection for a footer command and releases it for another document", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const restore = vi.fn(() => true);
    const command = vi.fn(() => true);
    const field = element(_fixture, "nested-field");
    const registration = registerLatexSelection({
      element: field,
      capture: () => ({
        path: ["Equation", "Numerator"],
        scopes: () => [],
        selection: () => [],
        restore,
      }),
      command,
    });
    try {
      dispatch(_fixture, "pointerdown", "nested-field", () => {});
      dispatch(_fixture, "pointerdown", "count", () => {});
      expect(field.hasAttribute("data-scient-selection-held")).toBe(true);
      expect(runLatexSelectionCommand(field, "selectionExpand")).toBe(true);
      expect(restore).toHaveBeenCalledWith(false);
      expect(command).toHaveBeenCalledWith("selectionExpand");
      dispatch(_fixture, "pointerdown", "other-footer", () => {});
      expect(runLatexSelectionCommand(field, "selectionExpand")).toBe(false);
      expect(command).toHaveBeenCalledTimes(1);
    } finally {
      registration.dispose();
    }
  });

  function _createFixture() {
    const stack = new AsyncDisposableStack();
    const cleanup = new AsyncDisposableStack();
    return {
      host: undefined! as HTMLDivElement,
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
});

describe("LaTeX document object selection", () => {
  const object = (className: string): NodeSpec => ({
    group: "block",
    atom: true,
    attrs: { kind: { default: "table" } },
    toDOM: () => [
      "div",
      { class: className, "data-node-view-wrapper": "", contenteditable: "false" },
      ["textarea", { "aria-label": "Embedded text" }, "Object"],
    ],
  });
  const schema = new Schema({
    nodes: {
      doc: { content: "block+" },
      paragraph: { group: "block", content: "text*", toDOM: () => ["p", 0] },
      text: {},
      latexRichPreview: object("scient-latex-rich-preview"),
      latexDisplayMath: object("scient-latex-visual-display-math"),
      latexRawBlock: object("scient-latex-visual-raw"),
    },
  });

  async function _cleanupFixture0(_fixture: _Fixture) {
    _fixture.view?.destroy();
    _fixture.host?.remove();
  }
  function mount(_fixture: _Fixture, name: string) {
    _fixture.host = document.createElement("div");
    _fixture.host.className = "scient-latex-visual-workspace";
    _fixture.host.style.cssText = "width:600px;position:relative;";
    document.body.append(_fixture.host);
    const paragraph = (text: string) => schema.node("paragraph", null, schema.text(text));
    const before = paragraph("Before text.");
    const doc = schema.node("doc", null, [before, schema.node(name), paragraph("After text.")]);
    _fixture.view = new EditorView(_fixture.host, {
      state: EditorState.create({ schema, doc, plugins: [latexDocumentObjectSelection()] }),
      attributes: { class: "scient-latex-visual-document" },
      dispatchTransaction: (tr) => _fixture.view.updateState(_fixture.view.state.apply(tr)),
    });
    const position = before.nodeSize;
    const element = _fixture.view.nodeDOM(position) as HTMLElement;
    return { position, element };
  }
  function pointer(target: EventTarget, type: string, element: Element) {
    const rect = element.getBoundingClientRect();
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 7,
        pointerType: "mouse",
        button: 0,
        buttons: type === "pointerup" ? 0 : 1,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
      }),
    );
  }
  function handoff(_fixture: _Fixture, position: number) {
    const selection = TextSelection.create(_fixture.view.state.doc, position - 1, position + 3);
    setLatexObjectDragSelection(_fixture.view, selection);
    _fixture.view.dispatch(_fixture.view.state.tr.setSelection(selection));
    return selection;
  }

  it("does not reuse a stale native anchor on a stationary click across an object", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
    mount(_fixture, "latexRawBlock");
    const { view } = _fixture;
    view.focus();
    const end = view.dom.lastElementChild!;
    const doc = view.state.doc;
    pointer(end, "pointerdown", end);
    pointer(window, "pointerup", end);
    expect(view.state.selection.empty).toBe(true);
    expect(view.state.doc).toBe(doc);
  });

  it("ignores a slight wobble but keeps a deliberate drag after reversing direction", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
    const { element, position } = mount(_fixture, "latexRawBlock");
    const { view } = _fixture;
    const box = element.getBoundingClientRect();
    const press = {
      pointerId: 7,
      button: 0,
      buttons: 1,
      bubbles: true,
      clientX: box.left + 5,
      clientY: box.bottom - 1,
    };
    element.dispatchEvent(new PointerEvent("pointerdown", press));
    window.dispatchEvent(new PointerEvent("pointermove", { ...press, clientY: box.bottom + 1 }));
    expect(view.state.selection.empty).toBe(true);
    pointer(window, "pointermove", view.dom.lastElementChild!);
    expect(view.state.selection.from).toBeLessThanOrEqual(position);
    expect(view.state.selection.to).toBeGreaterThan(position);
    pointer(window, "pointerup", view.dom.firstElementChild!);
    expect(view.state.selection.head).toBeLessThan(position);
    expect(view.state.selection.anchor).toBeGreaterThan(position);
  });

  it.each(["latexRichPreview"])(
    "%s handoff survives native mouse release and its trailing click",
    async (name) => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

      const { position, element } = mount(_fixture, name);
      pointer(element.querySelector("textarea")!, "pointerdown", element);
      const accepted = handoff(_fixture, position);
      const doc = _fixture.view.state.doc;
      pointer(window, "pointerup", element);
      // A native mouse tracker can finish after the window's capture listener.
      const native = () =>
        _fixture.view.dispatch(_fixture.view.state.tr.setSelection(TextSelection.create(doc, 2)));
      window.addEventListener("mouseup", native, { once: true });
      window.dispatchEvent(new MouseEvent("mouseup", { cancelable: true }));
      await Promise.resolve();
      const click = new MouseEvent("click", { bubbles: true, cancelable: true });
      _fixture.view.dom.dispatchEvent(click);
      expect(click.defaultPrevented).toBe(true);
      expect(_fixture.view.state.selection.eq(accepted)).toBe(true);
      expect(_fixture.view.state.doc).toBe(doc);
    },
  );

  it("reversing a source-field drag keeps its starting object included", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { position, element } = mount(_fixture, "latexRawBlock");
    pointer(element.querySelector("textarea")!, "pointerdown", element);
    pointer(window, "pointermove", _fixture.view.dom.lastElementChild!);
    expect(_fixture.view.state.selection.from).toBeLessThanOrEqual(position);
    expect(_fixture.view.state.selection.to).toBeGreaterThanOrEqual(position + 1);
    pointer(window, "pointermove", _fixture.view.dom.firstElementChild!);
    expect(_fixture.view.state.selection.from).toBeLessThanOrEqual(position);
    expect(_fixture.view.state.selection.to).toBeGreaterThanOrEqual(position + 1);
  });

  function _createFixture() {
    const stack = new AsyncDisposableStack();
    const cleanup = new AsyncDisposableStack();
    return {
      view: undefined! as EditorView,
      host: undefined! as HTMLElement,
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
});

describe("LaTeX visual object source ranges", () => {
  it("identifies the second repeated Hebrew table cell by its authored slot", () => {
    const source = "\\begin{tabular}{ll}ראשונה & ראשונה\\\\\\end{tabular}";
    const block = projectLatexVisualDocument(source).blocks[0]!;
    const cell = document.createElement("div");
    cell.dataset.tableCell = "0-1";
    const snapshot: LatexSelectionSnapshot = {
      content: { from: 1, to: 7, text: "ראשונה", kind: "prose" },
      path: [],
      scopes: () => [],
      selection: () => [],
      restore: () => true,
    };
    const range = latexVisualObjectSourceRange(
      block.node,
      source,
      0,
      cell,
      { element: cell, snapshot },
      source,
    );
    expect(range).toEqual({
      from: source.lastIndexOf("ראשונה"),
      to: source.lastIndexOf("ראשונה") + 6,
    });
  });

  it("maps a caption's selected word past its optional short caption", () => {
    const source = "\\begin{figure}\\caption[קצר]{כיתוב בעברית וחצים.}\\end{figure}";
    const field = document.createElement("textarea");
    const caption = document.createElement("figcaption");
    caption.append(field);
    field.value = "כיתוב בעברית וחצים.";
    field.setSelectionRange(13, 18);
    const range = latexVisualObjectSourceRange({}, source, 20, field, null, source);
    expect(range).toEqual({
      from: 20 + source.indexOf("וחצים"),
      to: 20 + source.indexOf("וחצים") + 5,
    });
  });

  /** A title block field as the view draws it: the declaration's place, then its text run. */
  const titleField = (label: string, index: number, piece: number, value: string) => {
    const line = document.createElement("span");
    line.className = "scient-latex-field-pieces";
    line.dataset.frontMatterIndex = String(index);
    const field = document.createElement("textarea");
    field.setAttribute("aria-label", label);
    field.dataset.frontMatterPiece = String(piece);
    field.value = value;
    line.append(field);
    return field;
  };

  it("maps a title click to its own declaration rather than maketitle", () => {
    const source = "\\title{ישן}\\title{כותרת בעברית}\\begin{document}\\maketitle\\end{document}";
    for (const [index, word] of [
      [0, "ישן"],
      [1, "בעברית"],
    ] as const) {
      const field = titleField("Document title", index, 0, index ? "כותרת בעברית" : "ישן");
      field.setSelectionRange(field.value.indexOf(word), field.value.indexOf(word) + word.length);
      const range = latexVisualObjectSourceRange(
        { attrs: { kind: "title" } },
        "\\maketitle",
        source.indexOf("\\maketitle"),
        field,
        null,
        source,
      );
      expect(range).toEqual({ from: source.indexOf(word), to: source.indexOf(word) + word.length });
    }
  });

  it("maps each author's click to its own declaration", () => {
    const source =
      "\\documentclass{revtex4-2}\n\\title{T}\n\\author{Ann}\n\\author{Bob}\n\\begin{document}\n\\maketitle\n\\end{document}";
    for (const [index, name] of [
      [1, "Ann"],
      [2, "Bob"],
    ] as const) {
      const field = titleField("Document author", index, 0, name);
      field.setSelectionRange(0, 3);
      expect(
        latexVisualObjectSourceRange(
          { attrs: { kind: "title" } },
          "\\maketitle",
          source.indexOf("\\maketitle"),
          field,
          null,
          source,
        ),
      ).toEqual({ from: source.indexOf(name), to: source.indexOf(name) + 3 });
    }
  });

  it("rejects a caption whose displayed draft differs from the source", () => {
    const source = "\\caption{כיתוב בעברית}";
    const field = document.createElement("textarea");
    document.createElement("figcaption").append(field);
    field.value = "שינוי בעברית";
    field.setSelectionRange(0, 5);
    expect(latexVisualObjectSourceRange({}, source, 0, field, null, source)).toBeNull();
  });

  it("maps a description item's body word through its authored item", () => {
    const source =
      "\\begin{description}\n  \\item[קלט] קובץ מקור בעברית.\n  \\item[פלט] מסמך עם טקסט, טבלאות ונוסחאות.\n\\end{description}";
    const block = projectLatexVisualDocument(source).blocks[0]!;
    const field = document.createElement("textarea");
    field.setAttribute("aria-label", "Description item 2 body");
    field.value = "מסמך עם טקסט, טבלאות ונוסחאות.";
    field.setSelectionRange(field.value.indexOf("ונוסחאות"), field.value.indexOf("ונוסחאות") + 8);
    expect(latexVisualObjectSourceRange(block.node, source, 0, field, null, source)).toEqual({
      from: source.indexOf("ונוסחאות"),
      to: source.indexOf("ונוסחאות") + 8,
    });
  });
});
