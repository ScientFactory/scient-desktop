import "./scient-latex.css";

import { Schema, type NodeSpec } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { EditorView } from "@tiptap/pm/view";
import { describe, expect, it, vi } from "vite-plus/test";

import { fakeTimers } from "../../../test/render";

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

  it.each(["latexRichPreview", "latexDisplayMath"])(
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

  it("returning to a nested selector releases the document fence", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { position, element } = mount(_fixture, "latexRichPreview");
    pointer(element.querySelector("textarea")!, "pointerdown", element);
    handoff(_fixture, position);
    setLatexObjectDragSelection(_fixture.view, null);
    const returned = TextSelection.create(_fixture.view.state.doc, 2);
    _fixture.view.dispatch(_fixture.view.state.tr.setSelection(returned));
    pointer(window, "pointerup", element);
    window.dispatchEvent(new MouseEvent("mouseup", { cancelable: true }));
    await Promise.resolve();
    expect(_fixture.view.state.selection.eq(returned)).toBe(true);
  });

  it("returning inside on release does not replay the preceding outside range", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { position, element } = mount(_fixture, "latexRichPreview");
    pointer(element.querySelector("textarea")!, "pointerdown", element);
    handoff(_fixture, position);
    pointer(window, "pointerup", element);
    // The embedded owner's release handler runs after the document listener.
    setLatexObjectDragSelection(_fixture.view, null);
    const returned = TextSelection.create(_fixture.view.state.doc, 2);
    _fixture.view.dispatch(_fixture.view.state.tr.setSelection(returned));
    window.dispatchEvent(new MouseEvent("mouseup", { cancelable: true }));
    await Promise.resolve();
    expect(_fixture.view.state.selection.eq(returned)).toBe(true);
  });

  it("a newer pointer gesture cancels queued mouse-release restoration", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { position, element } = mount(_fixture, "latexDisplayMath");
    pointer(element.querySelector("textarea")!, "pointerdown", element);
    handoff(_fixture, position);
    pointer(window, "pointerup", element);
    window.dispatchEvent(new MouseEvent("mouseup", { cancelable: true }));
    pointer(
      _fixture.view.dom.firstElementChild!,
      "pointerdown",
      _fixture.view.dom.firstElementChild!,
    );
    const newer = TextSelection.create(_fixture.view.state.doc, 2);
    _fixture.view.dispatch(_fixture.view.state.tr.setSelection(newer));
    await Promise.resolve();
    expect(_fixture.view.state.selection.eq(newer)).toBe(true);
  });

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

  it("release coordinates keep the starting object included without a final move", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { position, element } = mount(_fixture, "latexRawBlock");
    pointer(element.querySelector("textarea")!, "pointerdown", element);
    pointer(window, "pointermove", _fixture.view.dom.lastElementChild!);
    pointer(window, "pointerup", _fixture.view.dom.firstElementChild!);
    window.dispatchEvent(new MouseEvent("mouseup", { cancelable: true }));
    await Promise.resolve();
    expect(_fixture.view.state.selection.from).toBeLessThanOrEqual(position);
    expect(_fixture.view.state.selection.to).toBeGreaterThanOrEqual(position + 1);
  });

  it("active and document-selected embedded content stays uncontained", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { position, element } = mount(_fixture, "latexRichPreview");
    const field = element.querySelector("textarea")!;
    field.setAttribute("data-scient-active-slot", "");
    expect(getComputedStyle(element).contentVisibility).toBe("visible");
    field.removeAttribute("data-scient-active-slot");
    handoff(_fixture, position);
    expect(element.hasAttribute("data-latex-document-selection")).toBe(true);
    expect(getComputedStyle(element).contentVisibility).toBe("visible");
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

describe("LaTeX selection overlays", () => {
  const frame = () => vi.advanceTimersByTimeAsync(32);

  async function _setupFixture0(_fixture: _Fixture) {
    _fixture.workspace = document.createElement("div");
    _fixture.workspace.className = "scient-latex-visual-workspace";
    const layer = document.createElement("div");
    layer.className = "scient-latex-page-zoom-frame";
    layer.style.cssText =
      "position:relative;transform:scale(1.37);transform-origin:0 0;width:600px";
    _fixture.surface = document.createElement("div");
    _fixture.surface.className = "scient-latex-visual-document";
    _fixture.surface.contentEditable = "true";
    _fixture.surface.style.cssText =
      "font:20px/28px monospace;padding:20px;min-height:100px;--scient-latex-selection-background:rgba(20,90,160,.22);--scient-latex-retained-selection-background:rgba(100,110,120,.24)";
    const paragraph = document.createElement("p");
    const text = document.createTextNode("A short selection for ink geometry.");
    paragraph.append(text);
    _fixture.surface.append(paragraph);
    layer.append(_fixture.surface);
    _fixture.workspace.append(layer);
    document.body.append(_fixture.workspace);
    _fixture.range = document.createRange();
    _fixture.range.setStart(text, 2);
    _fixture.range.setEnd(text, 17);
    _fixture.surface.focus();
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(_fixture.range.cloneRange());
    _fixture.stack.use(fakeTimers());
    _fixture.registration = registerLatexSelection({
      element: _fixture.surface,
      command: () => false,
      capture: () => ({
        path: ["Text"],
        scopes: () => [],
        selection: () => [..._fixture.range.getClientRects()],
        caret: () => [..._fixture.range.getClientRects()],
        selectionOverlay: true,
        restore: (focus) => {
          if (focus) _fixture.surface.focus();
          document.getSelection()!.removeAllRanges();
          document.getSelection()!.addRange(_fixture.range.cloneRange());
          return true;
        },
      }),
    });
  }

  async function _cleanupFixture1(_fixture: _Fixture) {
    vi.restoreAllMocks();
    _fixture.registration.dispose();
    document.getSelection()?.removeAllRanges();
    _fixture.workspace.remove();
    for (const root of _fixture.splitRoots.splice(0)) root.remove();
  }

  function watchOverlayWrites(_fixture: _Fixture) {
    const writes: string[] = [];
    const original = CSSStyleDeclaration.prototype.setProperty;
    vi.spyOn(CSSStyleDeclaration.prototype, "setProperty").mockImplementation(function (
      this: CSSStyleDeclaration,
      name,
      value,
      priority,
    ) {
      if (
        this ===
        _fixture.workspace.querySelector<HTMLElement>(".scient-latex-selection-overlay")?.style
      )
        writes.push(name);
      return original.call(this, name, value, priority);
    });
    return writes;
  }

  it("reads colors before overlay writes and keeps ink aligned at fractional zoom", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const order: string[] = [];
    const nativeComputed = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => {
      const style = nativeComputed(element, pseudo);
      if (element !== _fixture.surface) return style;
      return new Proxy(style, {
        get(target, key) {
          if (key === "getPropertyValue")
            return (name: string) => {
              order.push(`read:${name}`);
              return target.getPropertyValue(name);
            };
          return Reflect.get(target, key, target);
        },
      });
    });
    const original = CSSStyleDeclaration.prototype.setProperty;
    vi.spyOn(CSSStyleDeclaration.prototype, "setProperty").mockImplementation(function (
      this: CSSStyleDeclaration,
      name,
      value,
      priority,
    ) {
      if (
        this ===
        _fixture.workspace.querySelector<HTMLElement>(".scient-latex-selection-overlay")?.style
      )
        order.push(`write:${name}`);
      return original.call(this, name, value, priority);
    });
    await frame();
    const writesAt = order.findIndex((entry) => entry.startsWith("write:"));
    expect(writesAt).toBeGreaterThan(0);
    expect(order.slice(0, writesAt).filter((entry) => entry.startsWith("read:"))).toHaveLength(3);
    expect(order.slice(writesAt).some((entry) => entry.startsWith("read:"))).toBe(false);
    const ink = _fixture.range.getBoundingClientRect();
    const highlight = _fixture.workspace
      .querySelector<HTMLElement>(".scient-latex-range-selection")!
      .getBoundingClientRect();
    for (const edge of ["left", "top", "right", "bottom"] as const)
      expect(Math.abs(ink[edge] - highlight[edge])).toBeLessThan(0.1);
    expect(_fixture.surface.textContent).toBe("A short selection for ink geometry.");
  });

  it("does not rewrite unchanged overlay variables and responds to a changed color", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await frame();
    const writes = watchOverlayWrites(_fixture);
    _fixture.registration.refresh();
    await frame();
    expect(writes).toEqual([]);
    _fixture.surface.style.setProperty(
      "--scient-latex-selection-background",
      "rgba(70,80,190,.22)",
    );
    _fixture.registration.refresh();
    await frame();
    expect(writes).toEqual([
      "--scient-latex-selection-background",
      "--scient-latex-cell-selection-background",
    ]);
    expect(
      _fixture.workspace
        .querySelector<HTMLElement>(".scient-latex-selection-overlay")!
        .style.getPropertyValue("--scient-latex-selection-background"),
    ).toBe("rgba(70,80,190,.22)");
  });

  it("retains selected ink and muted colors through menu focus, then restores active ink", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    await frame();
    const ink = _fixture.range.getBoundingClientRect();
    const menu = document.createElement("button");
    const toolbar = document.createElement("div");
    toolbar.className = "scient-latex-writing-toolbar";
    toolbar.append(menu);
    _fixture.workspace.append(toolbar);
    menu.focus();
    await frame();
    const held = _fixture.workspace.querySelector<HTMLElement>(".scient-latex-retained-selection")!;
    expect(held).toBeTruthy();
    expect(Math.abs(held.getBoundingClientRect().left - ink.left)).toBeLessThan(0.1);
    expect(_fixture.workspace.hasAttribute("data-scient-selection-held")).toBe(true);
    _fixture.surface.focus();
    _fixture.registration.refresh();
    await frame();
    expect(_fixture.workspace.querySelector(".scient-latex-retained-selection")).toBeNull();
    expect(_fixture.workspace.querySelector(".scient-latex-range-selection")).toBeTruthy();
    expect(_fixture.workspace.hasAttribute("data-scient-selection-held")).toBe(false);
    expect(_fixture.surface.textContent).toBe("A short selection for ink geometry.");
  });

  it("retains Visual ink when Source takes focus in Split", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const split = document.createElement("div");
    split.dataset.latexSplit = "true";
    _fixture.workspace.before(split);
    split.append(_fixture.workspace);
    _fixture.splitRoots.push(split);
    const source = document.createElement("textarea");
    source.className = "scient-latex-pane";
    split.append(source);
    // DOM reparenting moves live Range boundaries; the model range stays on its ink.
    const text = _fixture.surface.querySelector("p")!.firstChild!;
    _fixture.range.setStart(text, 2);
    _fixture.range.setEnd(text, 17);
    _fixture.surface.focus();
    _fixture.registration.refresh();
    await frame();
    source.focus();
    await frame();
    expect(_fixture.workspace.querySelector(".scient-latex-retained-selection")).toBeTruthy();
    expect(document.activeElement).toBe(source);
    _fixture.surface.focus();
    _fixture.registration.refresh();
    await frame();
    expect(_fixture.workspace.querySelector(".scient-latex-range-selection")).toBeTruthy();
  });

  function _createFixture() {
    const stack = new AsyncDisposableStack();
    const cleanup = new AsyncDisposableStack();
    return {
      range: undefined! as Range,
      registration: undefined! as ReturnType<typeof registerLatexSelection>,

      workspace: undefined! as HTMLDivElement,
      surface: undefined! as HTMLDivElement,
      splitRoots: [] as HTMLElement[],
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

  it("maps a title click to the current declaration rather than maketitle", () => {
    const source = "\\title{ישן}\\title{כותרת בעברית}\\begin{document}\\maketitle\\end{document}";
    const field = document.createElement("textarea");
    field.setAttribute("aria-label", "Document title");
    field.value = "כותרת בעברית";
    field.setSelectionRange(6, 12);
    const range = latexVisualObjectSourceRange(
      { attrs: { kind: "title" } },
      "\\maketitle",
      source.indexOf("\\maketitle"),
      field,
      null,
      source,
    );
    expect(range).toEqual({ from: source.indexOf("בעברית"), to: source.indexOf("בעברית") + 6 });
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
