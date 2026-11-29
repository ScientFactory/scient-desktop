import { GapCursor } from "prosemirror-gapcursor";
import { DOMParser, DOMSerializer } from "prosemirror-model";
import { EditorState, NodeSelection, TextSelection, type Transaction } from "prosemirror-state";
import { CellSelection, mergeCells } from "prosemirror-tables";
import { EditorView } from "prosemirror-view";
import { describe, expect, it, vi } from "vite-plus/test";

import { createScientMarkdownProjection } from "./projection";
import {
  handleInlineAtomEditorKeyDown,
  leaveAtomEditor,
  selectionBesideNode,
  selectionOutsideNode,
} from "./safeSelection";
import { scientMarkdownSchema } from "./schema";
import { ScientProseMirrorSession } from "./session";
import { inlineTableArrow, inlineTableEnter } from "./tableNavigation";
import { ScientMarkdownEditorView, type ScientMarkdownEditorViewOptions } from "./view";

describe("safe atom selections", () => {
  it("prefers the following writable text block", () => {
    const document = createScientMarkdownProjection("$$\nx^2\n$$\n\nAfter.\n").document;
    const atom = document.firstChild!;
    const selection = selectionOutsideNode(document, 0, atom.nodeSize);

    expect(selection).toBeInstanceOf(TextSelection);
    expect(selection?.$head.parent.textContent).toBe("After.");
  });

  it("uses a non-mutating gap when the atom is the whole document", () => {
    const document = createScientMarkdownProjection("$$\nx^2\n$$\n").document;
    const atom = document.firstChild!;
    const selection = selectionOutsideNode(document, 0, atom.nodeSize);

    expect(selection).toBeInstanceOf(GapCursor);
    expect(selection?.head).toBe(document.content.size);
    expect(
      (
        GapCursor as unknown as {
          valid(position: NonNullable<typeof selection>["$head"]): boolean;
        }
      ).valid(selection!.$head),
    ).toBe(true);
  });

  it("moves a nested editor out of its node selection before returning focus", () => {
    const document = createScientMarkdownProjection("$$\nx^2\n$$\n\nAfter.\n").document;
    const atom = document.firstChild!;
    let state = EditorState.create({ doc: document });
    const focus = vi.fn();
    const view = {
      get state() {
        return state;
      },
      dispatch(transaction: Transaction) {
        state = state.apply(transaction);
      },
      focus,
    } as Pick<EditorView, "dispatch" | "focus" | "state"> as EditorView;

    expect(leaveAtomEditor(view, () => 0, atom)).toBe(true);
    expect(state.selection).toBeInstanceOf(TextSelection);
    expect(state.selection.$head.parent.textContent).toBe("After.");
    expect(focus).toHaveBeenCalledOnce();
  });

  it("finds the requested side of an inline atom", () => {
    const markdownDocument = createScientMarkdownProjection("Before [@source] after.\n").document;
    let position = -1;
    let atom = markdownDocument;
    markdownDocument.descendants((node, nodePosition) => {
      if (node.type.name !== "citation") return;
      position = nodePosition;
      atom = node;
    });

    const before = selectionBesideNode(markdownDocument, position, atom.nodeSize, "before");
    const after = selectionBesideNode(markdownDocument, position, atom.nodeSize, "after");

    expect(before).toBeInstanceOf(TextSelection);
    expect(before?.head).toBe(position);
    expect(after).toBeInstanceOf(TextSelection);
    expect(after?.head).toBe(position + atom.nodeSize);
  });

  it.each([
    // Field direction picks the boundary and prose direction picks the side,
    // independently: these rows give each choice both outcomes.
    ["ltr", "ltr", "ArrowLeft", "start", "before"],
    ["rtl", "ltr", "ArrowLeft", "end", "before"],
    ["ltr", "rtl", "ArrowLeft", "start", "after"],
    ["rtl", "rtl", "ArrowRight", "start", "before"],
  ] as const)(
    "moves a %s field in %s prose through its physical %s boundary",
    (fieldDirection, surroundingDirection, key, boundary, expectedSide) => {
      const markdownDocument = createScientMarkdownProjection("Before [@source] after.\n").document;
      let position = -1;
      let atom = markdownDocument;
      markdownDocument.descendants((node, nodePosition) => {
        if (node.type.name !== "citation") return;
        position = nodePosition;
        atom = node;
      });
      let state = EditorState.create({
        doc: markdownDocument,
        selection: NodeSelection.create(markdownDocument, position),
      });
      const view = {
        get state() {
          return state;
        },
        dispatch(transaction: Transaction) {
          state = state.apply(transaction);
        },
        focus: vi.fn(),
      } as Pick<EditorView, "dispatch" | "focus" | "state"> as EditorView;
      const editor = globalThis.document.createElement("input");
      editor.value = fieldDirection === "rtl" ? "@מקור" : "@source";
      const caret = boundary === "start" ? 0 : editor.value.length;
      editor.setSelectionRange(caret, caret);
      const event = new KeyboardEvent("keydown", { key, cancelable: true });

      expect(
        handleInlineAtomEditorKeyDown({
          editor,
          event,
          fieldDirection,
          getPos: () => position,
          node: atom,
          surroundingDirection,
          view,
        }),
      ).toBe(true);
      expect(event.defaultPrevented).toBe(true);
      expect(state.selection.head).toBe(
        expectedSide === "before" ? position : position + atom.nodeSize,
      );
    },
  );

  // regression: c66c948db0 chore(upstream): merge t3 through 81dea7821d
  it.each([
    ["Shift+ArrowLeft", { key: "ArrowLeft", shiftKey: true }],
    ["Alt+ArrowRight", { altKey: true, key: "ArrowRight" }],
    ["Meta+Enter", { key: "Enter", metaKey: true }],
    ["Control+Backspace", { ctrlKey: true, key: "Backspace" }],
  ] as const)("leaves %s to the nested field", (_label, eventInit) => {
    const markdownDocument = createScientMarkdownProjection("Before [@source] after.\n").document;
    let position = -1;
    let atom = markdownDocument;
    markdownDocument.descendants((node, nodePosition) => {
      if (node.type.name !== "citation") return;
      position = nodePosition;
      atom = node;
    });
    let state = EditorState.create({
      doc: markdownDocument,
      selection: NodeSelection.create(markdownDocument, position),
    });
    const view = {
      get state() {
        return state;
      },
      dispatch(transaction: Transaction) {
        state = state.apply(transaction);
      },
      focus: vi.fn(),
    } as Pick<EditorView, "dispatch" | "focus" | "state"> as EditorView;
    const editor = globalThis.document.createElement("input");
    editor.value = eventInit.key === "Backspace" ? "" : "@source";
    const caret = eventInit.key === "ArrowRight" ? editor.value.length : 0;
    editor.setSelectionRange(caret, caret);
    const event = new KeyboardEvent("keydown", { ...eventInit, cancelable: true });

    expect(
      handleInlineAtomEditorKeyDown({
        editor,
        event,
        fieldDirection: "ltr",
        getPos: () => position,
        node: atom,
        surroundingDirection: "ltr",
        view,
      }),
    ).toBe(false);
    expect(event.defaultPrevented).toBe(false);
    expect(state.selection).toBeInstanceOf(NodeSelection);
    expect(state.selection.from).toBe(position);
  });
});

describe("inline GFM table keyboard behavior", () => {
  const TABLE = "| Alpha | Beta |\n| --- | --- |\n| Gamma | Delta |\n| Epsilon | Zeta |\n";

  async function _cleanupFixture0(_fixture: _Fixture) {
    _fixture.controllers.splice(0).forEach((controller) => controller.destroy());
    vi.restoreAllMocks();
    _clearOwnedDOM(_fixture);
  }

  function mount(_fixture: _Fixture, source = `Before\n\n${TABLE}\nAfter\n`) {
    const onUserSourceChange = vi.fn();
    const controller = new ScientMarkdownEditorView({
      source,
      revision: "r0",
      mode: "write",
      ariaLabel: "Table navigation",
      onUserSourceChange,
    });
    const host = document.createElement("div");
    document.body.append(_ownDOM(_fixture, host));
    _fixture.controllers.push(controller);
    const view = controller.mount(host);
    const cells: { pos: number; start: number; end: number }[] = [];
    view.state.doc.descendants((node, pos) => {
      if (node.type.spec.tableRole === "cell" || node.type.spec.tableRole === "header_cell") {
        cells.push({ pos, start: pos + 1, end: pos + 1 + node.content.size });
      }
    });
    const atEdge = vi.spyOn(view, "endOfTextblock").mockReturnValue(true);
    const move = (pos: number) =>
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)));
    const key = (name: string, init: KeyboardEventInit = {}) =>
      Boolean(
        view.someProp("handleKeyDown", (handler) =>
          handler(view, new KeyboardEvent("keydown", { key: name, ...init })),
        ),
      );
    return { controller, view, cells, move, key, atEdge, onUserSourceChange };
  }

  it.each([0, 2])(
    "inserts a single line break in cell %s and preserves it through save and undo",
    async (index) => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

      const { controller, view, cells, move, key } = mount(_fixture, TABLE);
      const original = view.state.doc;
      const text = index === 0 ? "Alpha" : "Gamma";
      move(cells[index]!.start + 2);
      expect(key("Enter")).toBe(true);
      expect(view.state.selection.head).toBe(cells[index]!.start + 3);
      expect(view.state.selection.$head.parent.child(1).type.name).toBe("hard_break");
      const saved = controller.session.session.draftSource;
      expect(saved).toContain(`${text.slice(0, 2)}<br>${text.slice(2)}`);
      const reopened = new ScientProseMirrorSession({ source: saved, revision: "r1" });
      expect(reopened.state.doc.firstChild!.content.eq(view.state.doc.firstChild!.content)).toBe(
        true,
      );
      expect(controller.execute("undo")).toBe(true);
      expect(view.state.doc.eq(original)).toBe(true);
      expect(controller.execute("redo")).toBe(true);
      expect(controller.session.session.draftSource).toBe(saved);
    },
  );

  it("replaces selected text with a line break and keeps Shift-Enter in the same cell", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { view, cells, key } = mount(_fixture, TABLE);
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, cells[2]!.start + 1, cells[2]!.end - 1),
      ),
    );
    expect(key("Enter")).toBe(true);
    expect(view.state.selection.$head.parent.textContent).toBe("Ga");
    expect(key("Enter", { shiftKey: true })).toBe(true);
    expect(view.state.selection.$head.parent.childCount).toBe(4);
    expect(view.state.selection.$head.parent.child(2).type.name).toBe("hard_break");
    expect(view.state.doc.firstChild!.childCount).toBe(3);
  });

  it("limits plain Enter line breaks to editable text within a single cell", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { controller, view, cells, move } = mount(_fixture);
    move(2);
    expect(inlineTableEnter(view.state, view.dispatch, view)).toBe(false);
    view.dispatch(
      view.state.tr.setSelection(
        CellSelection.create(view.state.doc, cells[2]!.pos, cells[3]!.pos),
      ),
    );
    expect(inlineTableEnter(view.state, view.dispatch, view)).toBe(false);
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, cells[2]!.start, cells[3]!.end),
      ),
    );
    expect(inlineTableEnter(view.state, view.dispatch, view)).toBe(false);
    move(cells[2]!.start);
    controller.setMode("read");
    const original = view.state.doc;
    expect(inlineTableEnter(view.state, view.dispatch, view)).toBe(false);
    expect(view.state.doc).toBe(original);
  });

  it("moves Up/Down to the adjacent row in the same column without changing the table", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { controller, view, cells, move, key, onUserSourceChange } = mount(_fixture);
    const doc = view.state.doc;
    const tableDOM = view.dom.querySelector("table");
    move(cells[3]!.start + 2);
    expect(key("ArrowUp")).toBe(true);
    expect(view.state.selection.$head.parent.textContent).toBe("Beta");
    expect(key("ArrowDown")).toBe(true);
    expect(view.state.selection.$head.parent.textContent).toBe("Delta");
    expect(key("ArrowDown")).toBe(true);
    expect(view.state.selection.$head.parent.textContent).toBe("Zeta");
    expect(view.state.selection).toBeInstanceOf(TextSelection);
    expect(view.state.doc).toBe(doc);
    expect(view.dom.querySelector("table")).toBe(tableDOM);
    expect(controller.createSaveIntent()).toBeNull();
    expect(controller.getSnapshot().canUndo).toBe(false);
    expect(onUserSourceChange).not.toHaveBeenCalled();
  });

  it("crosses left/right cell boundaries and uses text positions rather than table selection", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { view, cells, move, key } = mount(_fixture);
    move(cells[2]!.end);
    expect(key("ArrowRight")).toBe(true);
    expect(view.state.selection.head).toBe(cells[3]!.start);
    expect(key("ArrowLeft")).toBe(true);
    expect(view.state.selection.head).toBe(cells[2]!.end);
  });

  it("leaves in-cell characters, wrapped lines, and modifier shortcuts to native handlers", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { view, cells, move, key, atEdge } = mount(_fixture);
    move(cells[2]!.start + 2);
    atEdge.mockReturnValue(false);
    const selection = view.state.selection;
    for (const arrow of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]) {
      expect(key(arrow)).toBe(false);
      expect(view.state.selection).toBe(selection);
    }
    atEdge.mockReturnValue(true);
    expect(key("ArrowLeft", { ctrlKey: true })).toBe(false);
    expect(key("ArrowRight", { metaKey: true })).toBe(false);
    expect(view.state.selection).toBe(selection);
  });

  it("does not replace an existing text selection with an unrelated cell", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { view, cells } = mount(_fixture);
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, cells[2]!.start, cells[2]!.end),
      ),
    );
    // Generic ProseMirror handlers still own collapsing existing selections.
    expect(inlineTableArrow("down")(view.state, view.dispatch, view)).toBe(false);
    expect(view.state.selection.from).toBe(cells[2]!.start);
    expect(view.state.selection.to).toBe(cells[2]!.end);
  });

  it("keeps Shift-arrow cell selection, Tab, and Shift-Tab on the existing table machinery", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { view, cells, move, key } = mount(_fixture);
    move(cells[2]!.end);
    expect(key("ArrowRight", { shiftKey: true })).toBe(true);
    expect(view.state.selection).toBeInstanceOf(CellSelection);
    const selection = view.state.selection as CellSelection;
    expect(selection.$anchorCell.pos).toBe(cells[2]!.pos);
    expect(selection.$headCell.pos).toBe(cells[3]!.pos);
    expect(key("ArrowDown", { shiftKey: true })).toBe(true);
    expect((view.state.selection as CellSelection).$headCell.pos).toBe(cells[5]!.pos);
    move(cells[2]!.start);
    expect(key("Tab")).toBe(true);
    expect(view.state.selection.$head.parent.textContent).toBe("Delta");
    expect(key("Tab", { shiftKey: true })).toBe(true);
    expect(view.state.selection.$head.parent.textContent).toBe("Gamma");
  });

  it("leaves the top/bottom of a table through adjacent text without selecting the table", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { view, cells, move, key } = mount(_fixture);
    move(cells[1]!.start);
    expect(key("ArrowUp")).toBe(true);
    expect(view.state.selection.$head.parent.textContent).toBe("Before");
    move(cells[5]!.end);
    expect(key("ArrowDown")).toBe(true);
    expect(view.state.selection.$head.parent.textContent).toBe("After");
    expect(view.state.selection).toBeInstanceOf(TextSelection);
  });

  it("uses the existing gap cursor outside a table-only file without inserting a paragraph", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { view, cells, move, key, onUserSourceChange } = mount(_fixture, TABLE);
    const doc = view.state.doc;
    move(cells[0]!.start);
    expect(key("ArrowUp")).toBe(true);
    expect(view.state.selection).toBeInstanceOf(GapCursor);
    expect(view.state.selection.head).toBe(0);
    move(cells[5]!.end);
    expect(key("ArrowDown")).toBe(true);
    expect(view.state.selection).toBeInstanceOf(GapCursor);
    expect(view.state.selection.head).toBe(doc.content.size);
    expect(view.state.doc).toBe(doc);
    expect(onUserSourceChange).not.toHaveBeenCalled();
  });

  it("never exposes a typing gap between cells inside a row", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { view, cells } = mount(_fixture, TABLE);
    const gapAt = (pos: number) => {
      const $pos = view.state.doc.resolve(pos);
      return view.someProp("createSelectionBetween", (handler) => handler(view, $pos, $pos));
    };
    for (const cell of cells) {
      expect(gapAt(cell.pos)).not.toBeInstanceOf(GapCursor);
      expect(gapAt(cell.end + 1)).not.toBeInstanceOf(GapCursor);
    }
    expect(gapAt(0)).toBeInstanceOf(GapCursor);
    expect(gapAt(view.state.doc.content.size)).toBeInstanceOf(GapCursor);
  });

  it("handles empty cells and mixed-direction text without changing file contents", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { view, cells, move, key, onUserSourceChange } = mount(
      _fixture,
      "| שם | value |\n| --- | --- |\n| | שלום 123 |\n",
    );
    const original = view.state.doc;
    expect(getComputedStyle(view.dom.querySelector("table")!).direction).toBe("rtl");
    move(cells[2]!.start);
    expect(key("ArrowLeft")).toBe(true);
    expect(view.state.selection.$head.parent.textContent).toBe("שלום 123");
    expect(key("ArrowUp")).toBe(true);
    expect(view.state.selection.$head.parent.textContent).toBe("value");
    expect(view.state.doc).toBe(original);
    expect(onUserSourceChange).not.toHaveBeenCalled();
  });

  it("follows visual column order in an RTL table", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { view, cells, move, key } = mount(_fixture);
    view.dom.querySelector("table")!.style.direction = "rtl";
    move(cells[3]!.end);
    expect(key("ArrowRight")).toBe(true);
    expect(view.state.selection.$head.parent.textContent).toBe("Gamma");
    expect(key("ArrowLeft")).toBe(true);
    expect(view.state.selection.$head.parent.textContent).toBe("Delta");
  });

  it.each(["ArrowUp", "ArrowDown"])(
    "keeps the visual x and enters the nearest line on %s",
    async (arrow) => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

      const { view, cells, move, key } = mount(_fixture);
      move(cells[2]!.start + 3);
      const target = cells[arrow === "ArrowUp" ? 0 : 4]!;
      const dom = view.nodeDOM(target.pos) as HTMLElement;
      vi.spyOn(dom, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 100, 180, 80));
      vi.spyOn(view, "coordsAtPos").mockImplementation((pos) =>
        pos === view.state.selection.head
          ? { left: 95, right: 95, top: 50, bottom: 70 }
          : {
              left: 25,
              right: 25,
              top: arrow === "ArrowUp" ? 150 : 105,
              bottom: arrow === "ArrowUp" ? 170 : 125,
            },
      );
      const hit = vi
        .spyOn(view, "posAtCoords")
        .mockReturnValue({ pos: target.start + 2, inside: target.pos });
      expect(key(arrow)).toBe(true);
      expect(hit).toHaveBeenCalledWith({ left: 95, top: arrow === "ArrowUp" ? 160 : 115 });
      expect(view.state.selection.head).toBe(target.start + 2);
    },
  );

  it("rejects hit tests outside the neighboring cell", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { view, cells, move, key } = mount(_fixture);
    move(cells[2]!.start);
    vi.spyOn(view.nodeDOM(cells[4]!.pos) as HTMLElement, "getBoundingClientRect").mockReturnValue(
      new DOMRect(20, 100, 180, 80),
    );
    vi.spyOn(view, "posAtCoords").mockReturnValue({ pos: 1, inside: 0 });
    expect(key("ArrowDown")).toBe(true);
    expect(view.state.selection.head).toBe(cells[4]!.start);
  });

  it.each(["ArrowLeft", "ArrowRight"])(
    "enters bidi text from the visual side on %s",
    async (arrow) => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

      const { view, cells, move, key } = mount(
        _fixture,
        "| A | B |\n| --- | --- |\n| שלום | English |\n",
      );
      const target = cells[arrow === "ArrowRight" ? 3 : 2]!;
      move(cells[arrow === "ArrowRight" ? 2 : 3]!.start);
      vi.spyOn(view.nodeDOM(target.pos) as HTMLElement, "getBoundingClientRect").mockReturnValue(
        new DOMRect(20, 100, 180, 80),
      );
      vi.spyOn(view, "coordsAtPos").mockReturnValue({ left: 95, right: 95, top: 110, bottom: 130 });
      const hit = vi
        .spyOn(view, "posAtCoords")
        .mockReturnValue({ pos: target.end, inside: target.pos });
      expect(key(arrow)).toBe(true);
      expect(hit).toHaveBeenCalledWith({ left: arrow === "ArrowRight" ? 21 : 199, top: 120 });
      expect(view.state.selection.head).toBe(target.end);
    },
  );

  it("uses TableMap to cross merged cells without changing their structure", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { view: original, cells } = mount(_fixture);
    // Qualify the navigation adapter independently of the GFM writer, whose
    // public commands deliberately reject merged tables.
    let state = EditorState.create({
      doc: original.state.doc,
      selection: CellSelection.create(original.state.doc, cells[2]!.pos, cells[3]!.pos),
    });
    mergeCells(state, (transaction) => {
      state = state.apply(transaction);
    });
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, cells[1]!.start)));
    const host = document.createElement("div");
    document.body.append(_ownDOM(_fixture, host));
    const view = new EditorView(host, { state });
    vi.spyOn(view, "endOfTextblock").mockReturnValue(true);
    const doc = view.state.doc;
    const cellDOM = view.dom.querySelector("td[colspan='2']");
    expect(inlineTableArrow("down")(view.state, view.dispatch, view)).toBe(true);
    expect(view.state.selection.$head.parent.attrs.colspan).toBe(2);
    expect(inlineTableArrow("down")(view.state, view.dispatch, view)).toBe(true);
    expect(view.state.selection.$head.parent.textContent).toBe("Epsilon");
    expect(view.state.doc).toBe(doc);
    expect(view.dom.querySelector("td[colspan='2']")).toBe(cellDOM);
    view.destroy();
  });

  it("does not take over read-only documents or ordinary paragraphs", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { controller, view, cells, move } = mount(_fixture);
    move(1);
    expect(inlineTableArrow("down")(view.state, view.dispatch, view)).toBe(false);
    move(cells[2]!.start);
    controller.setMode("read");
    const selection = view.state.selection;
    expect(inlineTableArrow("down")(view.state, view.dispatch, view)).toBe(false);
    expect(view.state.selection).toBe(selection);
  });

  it("extends an existing text range across a cell boundary while retaining the anchor", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { view, cells, key } = mount(_fixture);
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, cells[2]!.start + 1, cells[2]!.end),
      ),
    );
    expect(key("ArrowRight", { shiftKey: true })).toBe(true);
    const selection = view.state.selection as CellSelection;
    expect(selection).toBeInstanceOf(CellSelection);
    expect(selection.$anchorCell.pos).toBe(cells[2]!.pos);
    expect(selection.$headCell.pos).toBe(cells[3]!.pos);
  });

  it("does not discard a text-selection anchor outside the table on Shift-arrow", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { view, cells } = mount(_fixture);
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, cells[2]!.end)),
    );
    const selection = view.state.selection;
    expect(inlineTableArrow("down", true)(view.state, view.dispatch, view)).toBe(false);
    expect(view.state.selection).toBe(selection);
    expect(view.state.selection.anchor).toBe(1);
  });

  it("extends and contracts repeated RTL Shift-arrows in visual column order", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { view, cells, move, key } = mount(
      _fixture,
      "| A | B | C |\n| --- | --- | --- |\n| One | Two | Three |\n",
    );
    view.dom.querySelector("table")!.style.direction = "rtl";
    move(cells[3]!.end);
    expect(key("ArrowLeft", { shiftKey: true })).toBe(true);
    expect((view.state.selection as CellSelection).$headCell.pos).toBe(cells[4]!.pos);
    expect(key("ArrowLeft", { shiftKey: true })).toBe(true);
    expect((view.state.selection as CellSelection).$headCell.pos).toBe(cells[5]!.pos);
    expect((view.state.selection as CellSelection).$anchorCell.pos).toBe(cells[3]!.pos);
    expect(key("ArrowLeft", { shiftKey: true })).toBe(true);
    expect((view.state.selection as CellSelection).$headCell.pos).toBe(cells[5]!.pos);
    expect(key("ArrowRight", { shiftKey: true })).toBe(true);
    expect((view.state.selection as CellSelection).$headCell.pos).toBe(cells[4]!.pos);
    expect(key("ArrowRight")).toBe(true);
    expect(view.state.selection).toBeInstanceOf(TextSelection);
    expect(view.state.selection.$head.parent.textContent).toBe("Two");
  });

  it("does not skip an atomic block immediately outside the table", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { view, cells, move, key } = mount(_fixture, `${TABLE}\n---\n\nAfter\n`);
    const tableEnd = view.state.doc.firstChild!.nodeSize;
    move(cells[5]!.end);
    expect(key("ArrowDown")).toBe(true);
    expect(view.state.selection).toBeInstanceOf(GapCursor);
    expect(view.state.selection.head).toBe(tableEnd);
  });

  function _createFixture() {
    const stack = new AsyncDisposableStack();
    const cleanup = new AsyncDisposableStack();
    return {
      _ownedDOM: [] as Node[],

      controllers: [] as ScientMarkdownEditorView[],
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

describe("whole Markdown table selection", () => {
  const TABLE = "| Name | Value |\n| --- | ---: |\n| שלום | 42 |\n| World | 7 |";
  const SOURCE = `Before.\n\n${TABLE}\n\nAfter.\n`;

  async function _cleanupFixture0(_fixture: _Fixture) {
    _fixture.controllers.splice(0).forEach((controller) => controller.destroy());
    _clearOwnedDOM(_fixture);
  }

  function mount(
    _fixture: _Fixture,
    source = SOURCE,
    options: Partial<
      Pick<ScientMarkdownEditorViewOptions, "showLinkContextMenu" | "showTableContextMenu">
    > = {},
  ) {
    const onUserSourceChange = vi.fn();
    const controller = new ScientMarkdownEditorView({
      source,
      revision: "r0",
      mode: "write",
      ariaLabel: "Tables",
      onUserSourceChange,
      ...options,
    });
    _fixture.controllers.push(controller);
    const host = document.body.appendChild(_ownDOM(_fixture, document.createElement("div")));
    const view = controller.mount(host);
    const cells: number[] = [];
    view.state.doc.descendants((node, pos) => {
      if (node.type.spec.tableRole === "cell" || node.type.spec.tableRole === "header_cell")
        cells.push(pos);
    });
    const select = (pos: number) =>
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)));
    return { controller, host, view, cells, select, onUserSourceChange };
  }

  it("round-trips a directed nested table without losing its blockquote or trailing CRLF prose", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const source = `${TABLE.split("\n")
      .map((line) => `> ${line}`)
      .join("\r\n")}\r\n\r\nUntouched  tail.\r\n`;
    const { controller, view, cells, select } = mount(_fixture, source);
    select(cells[2]! + 1);
    controller.execute("select-table");
    controller.execute("direction-rtl");
    expect(view.state.doc.firstChild?.type.name).toBe("blockquote");
    const saved = controller.session.session.draftSource;
    expect(saved.endsWith("\r\n\r\nUntouched  tail.\r\n")).toBe(true);
    const parsed = createScientMarkdownProjection(saved).document;
    expect(parsed.firstChild?.firstChild?.type.name, saved).toBe("table");
    expect(parsed.firstChild?.firstChild?.attrs.dir).toBe("rtl");
    expect(parsed.firstChild?.textContent).toBe(view.state.doc.firstChild?.textContent);
    controller.execute("undo");
    expect(controller.session.session.draftSource).toBe(source);
  });
  it("activates only the current table and selects every cell without changing source or save state", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { controller, host, view, cells, select, onUserSourceChange } = mount(
      _fixture,
      `${SOURCE}\n${TABLE}\n`,
    );
    expect(host.querySelector(".is-active-table")).toBeNull();
    select(cells[3]! + 1);
    const active = host.querySelector(".is-active-table")!;
    expect(host.querySelectorAll(".is-active-table")).toHaveLength(1);
    const originalTableDOM = active.querySelector("table");
    const button = active.querySelector<HTMLButtonElement>("button")!;
    expect(button.getAttribute("aria-label")).toBe("Select whole table");
    expect(button.querySelector("svg")?.getAttribute("stroke-width")).toBe("1.5");
    button.click();
    expect(view.state.selection).toBeInstanceOf(CellSelection);
    const selection = view.state.selection as CellSelection;
    expect(selection.isRowSelection()).toBe(true);
    expect(selection.isColSelection()).toBe(true);
    expect(selection.$anchorCell.pos).toBe(cells[0]);
    expect(selection.$headCell.pos).toBe(cells[5]);
    expect(active.querySelector("table")).toBe(originalTableDOM);
    expect(view.hasFocus()).toBe(true);
    expect(controller.getSnapshot().inTable).toBe(true);
    expect(controller.getSnapshot().canUndo).toBe(false);
    expect(onUserSourceChange).not.toHaveBeenCalled();
    expect(controller.session.session.draftSource).toBe(`${SOURCE}\n${TABLE}\n`);
    select(cells[7]! + 1);
    expect(active.classList.contains("is-active-table")).toBe(false);
    select(1);
    expect(host.querySelector(".is-active-table")).toBeNull();
  });

  it("shares selection with the command menu and ignores inactive or read-only button activation", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { controller, host, view, cells, select } = mount(_fixture);
    const button = host.querySelector<HTMLButtonElement>(".scient-markdown-table-select")!;
    const before = view.state.selection;
    button.click();
    expect(view.state.selection.eq(before)).toBe(true);
    expect(controller.execute("select-table")).toBe(false);
    select(cells[2]! + 1);
    controller.setMode("read");
    button.click();
    expect(view.state.selection).toBeInstanceOf(TextSelection);
    expect(controller.execute("select-table")).toBe(false);
    controller.setMode("write");
    expect(controller.execute("select-table")).toBe(true);
    expect((view.state.selection as CellSelection).isColSelection()).toBe(true);
    expect(controller.execute("bold")).toBe(true);
    expect(controller.session.session.draftSource).toContain("| **Name** | **Value** |");
    expect(controller.session.session.draftSource).toContain("| **שלום** | **42** |");
    expect(controller.session.session.draftSource.startsWith("Before.\n\n")).toBe(true);
    expect(controller.session.session.draftSource.endsWith("\n\nAfter.\n")).toBe(true);
    controller.execute("undo");
    expect(controller.session.session.draftSource).toBe(SOURCE);
  });

  it("runs the existing table command against the right-clicked cell", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const showTableContextMenu = vi.fn(async () => "delete-row" as const);
    const { controller, host, view, cells, select, onUserSourceChange } = mount(_fixture, SOURCE, {
      showTableContextMenu,
    });
    select(cells[0]! + 1);
    const target = host.querySelectorAll<HTMLTableCellElement>("tbody td")[2]!;
    const event = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: 38,
      clientY: 52,
    });

    target.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(showTableContextMenu).toHaveBeenCalledExactlyOnceWith({ x: 38, y: 52 });
    await vi.waitFor(() => expect(controller.session.session.draftSource).not.toContain("World"));
    expect(controller.session.session.draftSource).toContain("שלום");
    expect(onUserSourceChange).toHaveBeenCalledOnce();
    expect(view.hasFocus()).toBe(true);
  });

  it("opens the handle menu without selecting or mutating the table", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const showTableContextMenu = vi.fn(async () => null);
    const { controller, host, view, cells, select, onUserSourceChange } = mount(_fixture, SOURCE, {
      showTableContextMenu,
    });
    select(cells[2]! + 1);
    const beforeSelection = view.state.selection;
    const button = host.querySelector<HTMLButtonElement>(".scient-markdown-table-select")!;
    const primaryMouseDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    button.dispatchEvent(primaryMouseDown);
    expect(primaryMouseDown.defaultPrevented).toBe(true);
    const secondaryMouseDown = new MouseEvent("mousedown", {
      bubbles: true,
      button: 2,
      cancelable: true,
    });
    button.dispatchEvent(secondaryMouseDown);
    expect(secondaryMouseDown.defaultPrevented).toBe(false);
    const event = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: 11,
      clientY: 19,
    });

    button.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(showTableContextMenu).toHaveBeenCalledExactlyOnceWith({ x: 11, y: 19 });
    await vi.waitFor(() => expect(showTableContextMenu).toHaveBeenCalledOnce());
    expect(view.state.selection.eq(beforeSelection)).toBe(true);
    expect(controller.session.session.draftSource).toBe(SOURCE);
    expect(onUserSourceChange).not.toHaveBeenCalled();
  });

  it("preserves native text actions and gives links precedence inside cells", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const showTableContextMenu = vi.fn(async () => null);
    const showLinkContextMenu = vi.fn(async () => null);
    const source = "| Link |\n| --- |\n| [[Notes]] and words |\n";
    const { host, view, cells } = mount(_fixture, source, {
      showLinkContextMenu,
      showTableContextMenu,
    });
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, cells[1]! + 1, cells[1]! + 3),
      ),
    );
    const cell = host.querySelector<HTMLTableCellElement>("tbody td")!;
    const textEvent = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    cell.dispatchEvent(textEvent);
    expect(textEvent.defaultPrevented).toBe(false);
    expect(showTableContextMenu).not.toHaveBeenCalled();

    const link = host.querySelector<HTMLElement>("[data-scient-markdown-wiki-link]")!;
    link.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 24,
        clientY: 31,
      }),
    );
    await vi.waitFor(() => expect(showLinkContextMenu).toHaveBeenCalledOnce());
    expect(showTableContextMenu).not.toHaveBeenCalled();
  });

  it("ignores a delayed table action after the selection leaves its context", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    let resolveMenu!: (action: "delete-row") => void;
    const showTableContextMenu = vi.fn(
      () =>
        new Promise<"delete-row">((resolve) => {
          resolveMenu = resolve;
        }),
    );
    const { controller, host, view, onUserSourceChange } = mount(_fixture, SOURCE, {
      showTableContextMenu,
    });
    const target = host.querySelector<HTMLTableCellElement>("tbody td")!;
    target.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 17,
        clientY: 29,
      }),
    );
    expect(showTableContextMenu).toHaveBeenCalledOnce();

    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)));
    resolveMenu("delete-row");
    await Promise.resolve();

    expect(controller.session.session.draftSource).toBe(SOURCE);
    expect(onUserSourceChange).not.toHaveBeenCalled();
  });

  it.each(["ltr", "rtl"] as const)(
    "persists %s direction, preserves cell selection, and reverses through undo/redo and Auto",
    async (dir) => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

      const { controller, host, view, cells, select } = mount(_fixture);
      select(cells[2]! + 1);
      controller.execute("select-table");
      controller.execute(`direction-${dir}`);
      const source = controller.session.session.draftSource;
      expect(source).toContain(`<div dir="${dir}">\n\n${TABLE}\n\n</div>`);
      expect(view.state.selection).toBeInstanceOf(CellSelection);
      expect(controller.getSnapshot().textDirection).toBe(dir);
      expect(host.querySelector("table")?.getAttribute("dir")).toBe(dir);
      const reopened = createScientMarkdownProjection(source).document;
      expect(reopened.child(1).type.name).toBe("table");
      expect(reopened.child(1).attrs.dir).toBe(dir);
      expect(reopened.child(1).childCount).toBe(3);
      expect(reopened.child(1).child(1).textContent).toBe("שלום42");
      controller.execute("undo");
      expect(controller.session.session.draftSource).toBe(SOURCE);
      expect(host.querySelector("table")?.hasAttribute("dir")).toBe(false);
      controller.execute("redo");
      expect(controller.session.session.draftSource).toBe(source);
      controller.execute("direction-auto");
      expect(controller.session.session.draftSource).toBe(SOURCE);
      expect(controller.getSnapshot().textDirection).toBeNull();
      expect(host.querySelector("table")?.hasAttribute("dir")).toBe(false);
    },
  );

  it("keeps direction and valid GFM through structural edits, delete/undo, and DOM copying", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { controller, host, view, cells, select } = mount(
      _fixture,
      `<div dir="rtl">\n\n${TABLE}\n\n</div>\n`,
    );
    select(cells[2]! + 1);
    controller.execute("add-row-after");
    expect(view.state.doc.firstChild?.childCount).toBe(4);
    expect(host.querySelector("table")?.dir).toBe("rtl");
    const clipboard = document.createElement("div");
    clipboard.append(
      DOMSerializer.fromSchema(scientMarkdownSchema).serializeFragment(view.state.doc.content),
    );
    const copied = DOMParser.fromSchema(scientMarkdownSchema).parse(clipboard);
    expect(copied.firstChild?.attrs.dir).toBe("rtl");
    expect(copied.firstChild?.childCount).toBe(4);
    controller.execute("select-table");
    const beforeDelete = controller.session.session.draftSource;
    controller.execute("delete-table");
    expect(host.querySelector("table")).toBeNull();
    controller.execute("undo");
    expect(controller.session.session.draftSource).toBe(beforeDelete);
    expect(host.querySelector("table")?.dir).toBe("rtl");
  });

  it("applies direction as a block attribute from a cell without changing its caret or adjacent prose", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { controller, view, cells, select } = mount(_fixture);
    select(cells[3]! + 1);
    const position = view.state.selection.head;
    controller.execute("direction-rtl");
    expect(view.state.selection.head).toBe(position);
    expect(view.state.doc.child(0).attrs.dir).toBeNull();
    expect(view.state.doc.child(1).attrs.dir).toBe("rtl");
    expect(view.state.doc.child(2).attrs.dir).toBeNull();
    const reopened = createScientMarkdownProjection(controller.session.session.draftSource);
    expect(reopened.document.childCount).toBe(3);
  });

  function _createFixture() {
    const stack = new AsyncDisposableStack();
    const cleanup = new AsyncDisposableStack();
    return {
      _ownedDOM: [] as Node[],

      controllers: [] as ScientMarkdownEditorView[],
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
