import { sourceStringChange } from "@scientfactory/scient-document";
import { msg } from "gt-react";
import type { Node as ProseMirrorNode } from "prosemirror-model";
import { NodeSelection } from "prosemirror-state";
import type { EditorView, NodeView } from "prosemirror-view";
import { closeHistory } from "prosemirror-history";
import type { MessageResolver } from "~/i18n/messages";
import { MathInputController } from "~/scient/math/input/controller";
import { MathInputTools } from "~/scient/math/input/MathInputTools";
import { isPlausibleScientSingleDollarTex } from "~/scient/math/scientSingleDollarMath";
import { matchesScientMarkdownShortcut } from "../shortcuts";

import {
  getScientKatexRuntimePromise,
  mathMarkdownCopySource,
  renderCachedScientMath,
  ScientDisplayMath,
  ScientInlineMath,
} from "~/scient/math/ScientMath";

import { createEditorWidgetRoot, type EditorWidgetRoot } from "../editorWidgetRoots";
import { rebaseFieldText, replaceFieldText } from "../prosemirror/nestedFieldCarets";
import { fieldText, withLineEndsOf } from "../prosemirror/nestedFieldSource";
import {
  nestedFieldContaining,
  nestedFieldOf,
  registerNestedField,
  selectTextareaRange,
  textareaSelection,
  type ScientNestedFieldSelection,
} from "./nestedField";
import { lazyViewportOf, type LazyViewport } from "./lazyViewport";
import {
  runScientMarkdownHistory,
  scientMarkdownHistoryIntentKey,
  scientMarkdownTransactionOriginKey,
} from "../prosemirror/plugins";

import {
  computedTextDirection,
  handleInlineAtomEditorKeyDown,
  leaveAtomEditor,
} from "../prosemirror/safeSelection";

class ScientMathNodeView implements NodeView {
  readonly dom: HTMLElement;
  private readonly renderHost: HTMLSpanElement;
  private readonly sourceEditor: HTMLInputElement | HTMLTextAreaElement;
  private readonly retainedNotice: HTMLSpanElement;
  /** The typeset preview; built only near the visible area (see `LazyViewport`). */
  private reactRoot: EditorWidgetRoot | null = null;
  private readonly viewport: LazyViewport | null;
  private readonly stopObserving: (() => void) | null;
  private toolsRoot: EditorWidgetRoot | null = null;
  private readonly mathInput: MathInputController;
  private readonly toolsHost: HTMLSpanElement;
  private readonly releaseMathInput: () => void;
  private readonly unregisterField: () => void;
  private node: ProseMirrorNode;
  private destroyed = false;
  private validationVersion = 0;
  private lastValidTex: string | null = null;
  private renderedTex: string | undefined;
  private validationTimer: ReturnType<typeof setTimeout> | undefined;
  /** The TeX (as the field shows it) the field's text was last taken from or written to. */
  private fieldBase: string | null = null;
  /** An input method is composing in the field; its text is not the field's to replace. */
  private composing = false;
  /** An undo or redo runs from the field: a caret at a change goes after its new text. */
  private replaying = false;

  constructor(
    node: ProseMirrorNode,
    private readonly view: EditorView,
    private readonly getPos: () => number | undefined,
    messages: () => MessageResolver,
  ) {
    const m = messages();
    this.node = node;
    const display = this.isDisplay(node);
    // An authored \\[...\\] pair can be display-styled inside prose. Keep its
    // NodeView DOM inline-valid; only a top-level display_math node owns a div.
    this.dom = document.createElement(node.type.name === "display_math" ? "div" : "span");
    this.dom.className = display
      ? "scient-markdown-math is-display"
      : "scient-markdown-math is-inline";
    this.dom.contentEditable = "false";
    this.dom.setAttribute("data-scient-markdown-math", display ? "display" : "inline");

    this.renderHost = document.createElement("span");
    this.renderHost.className = "scient-markdown-math-render";
    this.renderHost.addEventListener("click", this.handleRenderClick);
    this.dom.append(this.renderHost);
    // Even inline equations may contain a multiline matrix. An <input> would
    // silently remove newlines and diverge from the saved equation.
    this.sourceEditor = document.createElement("textarea");
    this.sourceEditor.className = "scient-markdown-math-source";
    this.sourceEditor.dir = "ltr";
    this.sourceEditor.dataset.scientMarkdownAtomEditor = "true";
    this.sourceEditor.hidden = true;
    if (this.sourceEditor instanceof HTMLTextAreaElement) this.sourceEditor.rows = 1;
    this.sourceEditor.setAttribute(
      "aria-label",
      display ? m(msg("Display math source")) : m(msg("Inline math source")),
    );
    this.sourceEditor.addEventListener("input", this.handleInput);
    this.sourceEditor.addEventListener("compositionstart", this.handleCompositionStart);
    this.sourceEditor.addEventListener("compositionend", this.handleInput);
    this.sourceEditor.addEventListener("keydown", this.handleKeyDown);
    this.dom.append(this.sourceEditor);
    this.toolsHost = document.createElement("span");
    this.toolsHost.className = "scient-markdown-math-tools-host";
    this.toolsHost.hidden = true;
    this.dom.append(this.toolsHost);
    const controller = new MathInputController({
      read: () => ({
        source: this.sourceEditor.value,
        selection: {
          from: this.sourceEditor.selectionStart ?? 0,
          to: this.sourceEditor.selectionEnd ?? 0,
        },
        format: "tex",
        display: this.isDisplay(this.node),
        editable: this.view.editable && !this.sourceEditor.hidden,
      }),
      apply: (expected, edit) => {
        const position = this.getPos();
        const current = position === undefined ? null : this.view.state.doc.nodeAt(position);
        if (
          position === undefined ||
          !this.view.editable ||
          !current ||
          current.type !== this.node.type ||
          fieldText(String(current.attrs.tex)) !== expected.source ||
          this.sourceEditor.value !== expected.source
        )
          return false;
        const next =
          expected.source.slice(0, edit.from) + edit.insert + expected.source.slice(edit.to);
        if (next !== expected.source) this.writeTex(position, next, true);
        this.sourceEditor.value = next;
        this.fieldBase = next;
        this.sourceEditor.setSelectionRange(edit.selection.from, edit.selection.to);
        return true;
      },
      focus: () => this.sourceEditor.focus(),
    });
    this.releaseMathInput = controller.attach(this.sourceEditor);
    this.unregisterField = registerNestedField(this.dom, {
      element: this.sourceEditor,
      position: this.getPos,
      text: () => (this.sourceEditor.hidden ? null : this.sourceEditor.value),
      selection: () => (this.sourceEditor.hidden ? null : textareaSelection(this.sourceEditor)),
      place: (selection, selectNode) => {
        if (!this.view.editable) return false;
        selectNode();
        if (this.sourceEditor.hidden) return false;
        selectTextareaRange(this.sourceEditor, selection);
        return true;
      },
      focus: () => this.sourceEditor.focus({ preventScroll: true }),
    });
    this.mathInput = controller;
    this.retainedNotice = document.createElement("span");
    this.retainedNotice.className = "scient-markdown-math-retained";
    this.retainedNotice.textContent = m(msg("Preview kept at the last valid equation."));
    this.retainedNotice.setAttribute("role", "status");
    this.retainedNotice.hidden = true;
    this.dom.append(this.retainedNotice);
    this.viewport = lazyViewportOf(view);
    if (this.viewport) {
      this.dom.setAttribute("data-scient-markdown-math-validity", "pending");
      this.showStandIn(String(node.attrs.tex));
      this.stopObserving = this.viewport.observe(this.dom, {
        materialize: () => this.materialize(),
        release: () => this.release(),
      });
    } else {
      this.stopObserving = null;
      this.materialize();
    }
  }

  /** Typesets the equation: a React root, its KaTeX validation and preview. */
  private materialize(): void {
    if (this.destroyed || this.reactRoot) return;
    this.renderHost.replaceChildren();
    this.reactRoot = createEditorWidgetRoot(this.view, this.renderHost);
    this.renderedTex = undefined;
    this.render();
  }

  /**
   * Returns a distant equation to its source stand-in, unless the writer is working with it.
   * The TeX, its validity and the last valid preview stay; only the typeset DOM goes.
   */
  private release(): boolean {
    if (
      this.destroyed ||
      this.dom.classList.contains("is-selected") ||
      !this.sourceEditor.hidden ||
      this.dom.contains(this.dom.ownerDocument.activeElement)
    )
      return false;
    this.validationVersion += 1;
    clearTimeout(this.validationTimer);
    this.reactRoot?.unmount();
    this.reactRoot = null;
    this.renderedTex = undefined;
    this.retainedNotice.hidden = true;
    this.showStandIn(String(this.node.attrs.tex));
    return true;
  }

  /**
   * The same accessible literal the typeset view shows while KaTeX loads, so reading, copying
   * and find see the equation's source wherever it is not typeset yet.
   */
  private showStandIn(tex: string): void {
    const display = this.isDisplay(this.node);
    const literal = document.createElement("code");
    literal.className = display ? "scient-math-display" : "scient-math-inline";
    literal.dir = "ltr";
    literal.dataset.markdownMath = display ? "display" : "inline";
    literal.dataset.markdownCopy = mathMarkdownCopySource(tex, display);
    literal.textContent = `$$${tex}$$`;
    literal.dataset.scientMarkdownMathStandIn = "";
    this.renderHost.replaceChildren(literal);
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type !== this.node.type || this.isDisplay(node) !== this.isDisplay(this.node)) {
      return false;
    }
    this.node = node;
    this.syncField();
    this.render();
    return true;
  }

  selectNode(): void {
    this.dom.classList.add("is-selected");
    this.viewport?.materializeNow(this.dom);
    if (this.view.editable) this.showSourceEditor();
  }

  deselectNode(): void {
    this.dom.classList.remove("is-selected");
    this.sourceEditor.hidden = true;
    this.toolsHost.hidden = true;
    // The tools are built for the open field only; each equation selected once would keep its own.
    this.toolsRoot?.unmount();
    this.toolsRoot = null;
    this.viewport?.unpinned(this.dom);
  }

  stopEvent(event: Event): boolean {
    return (
      event.target === this.sourceEditor ||
      (event.target instanceof Node && this.toolsHost.contains(event.target))
    );
  }

  ignoreMutation(): boolean {
    return true;
  }

  destroy(): void {
    this.stopObserving?.();
    this.releaseMathInput();
    this.unregisterField();
    this.toolsRoot?.unmount();
    this.destroyed = true;
    this.validationVersion += 1;
    clearTimeout(this.validationTimer);
    this.renderHost.removeEventListener("click", this.handleRenderClick);
    this.sourceEditor.removeEventListener("input", this.handleInput);
    this.sourceEditor.removeEventListener("compositionstart", this.handleCompositionStart);
    this.sourceEditor.removeEventListener("compositionend", this.handleInput);
    this.sourceEditor.removeEventListener("keydown", this.handleKeyDown);
    this.reactRoot?.unmount();
    this.reactRoot = null;
  }

  private readonly handleCompositionStart = () => {
    this.composing = true;
  };

  private readonly handleInput = (event: Event) => {
    if (event.type === "compositionend") this.composing = false;
    if (!this.view.editable) return;
    if (event instanceof InputEvent && event.isComposing) return;
    const position = this.getPos();
    if (position === undefined) return;
    const currentNode = this.view.state.doc.nodeAt(position);
    if (!currentNode || currentNode.type !== this.node.type) return;
    const current = fieldText(String(currentNode.attrs.tex));
    if (this.fieldBase !== null) rebaseFieldText(this.sourceEditor, this.fieldBase, current);
    const { value } = this.sourceEditor;
    if (value === current) {
      this.fieldBase = current;
      return;
    }
    this.fieldBase = value;
    this.writeTex(position, value, false);
  };

  /** Writes the field's text; CRLF TeX keeps its line ends, so it reads back as entered. */
  private writeTex(position: number, value: string, separateHistory: boolean): void {
    const previous = this.view.state.doc.nodeAt(position);
    const tex = previous ? withLineEndsOf(value, String(previous.attrs.tex)) : value;
    this.dispatchTex(position, tex, separateHistory);
  }

  private dispatchTex(position: number, tex: string, separateHistory: boolean): void {
    const tr = this.view.state.tr
      .setNodeAttribute(position, "tex", tex)
      .setMeta(scientMarkdownHistoryIntentKey, { group: "nested" });
    // A partially typed expression is still an explicitly authored equation.
    // Keep it parseable after save/reopen, without relaxing currency detection.
    if (
      !this.isDisplay(this.node) &&
      this.node.attrs.delimiter === "$" &&
      !isPlausibleScientSingleDollarTex(tex)
    )
      tr.setNodeAttribute(position, "delimiter", "\\(");
    this.view.dispatch(separateHistory ? closeHistory(tr) : tr);
  }

  private readonly handleRenderClick = (event: Event) => {
    if (!(event instanceof MouseEvent) || event.button !== 0 || !this.view.editable) return;
    const position = this.getPos();
    if (position === undefined) return;
    const selection = this.view.state.selection;
    if (!(selection instanceof NodeSelection) || selection.from !== position) {
      this.view.dispatch(
        this.view.state.tr
          .setSelection(NodeSelection.create(this.view.state.doc, position))
          .setMeta("addToHistory", false),
      );
    }
    this.showSourceEditor();
    this.sourceEditor.focus();
    const caret = this.sourceEditor.value.length;
    this.sourceEditor.setSelectionRange(caret, caret);
  };

  private readonly handleKeyDown = (event: Event) => {
    if (!(event instanceof KeyboardEvent)) return;
    if (event.isComposing || event.defaultPrevented || !this.view.editable) return;
    const isUndo = matchesScientMarkdownShortcut(event, "undo");
    const isRedo = matchesScientMarkdownShortcut(event, "redo");
    if (isUndo || isRedo) {
      // The document's one history (shared with Source when paired), never the textarea's own.
      event.preventDefault();
      event.stopPropagation();
      this.replayHistory(isRedo ? "redo" : "undo");
      return;
    }
    if (
      !this.isDisplay(this.node) &&
      handleInlineAtomEditorKeyDown({
        editor: this.sourceEditor,
        event,
        fieldDirection: computedTextDirection(this.sourceEditor, "ltr"),
        getPos: this.getPos,
        node: this.node,
        surroundingDirection: computedTextDirection(this.dom, "ltr"),
        view: this.view,
      })
    ) {
      return;
    }
    if (event.key !== "Escape") return;
    event.preventDefault();
    leaveAtomEditor(this.view, this.getPos, this.node);
  };

  /**
   * Undo or redo from the field. A step that changed only this equation leaves the writer in its
   * field (a new node view's, when the step rebuilt it) with the caret at the change, unless the
   * history already put them there; a step elsewhere leaves them in the editor, at the selection
   * the step set. A step the history takes later (or not at all) changes nothing here.
   */
  private replayHistory(direction: "undo" | "redo"): void {
    const position = this.getPos();
    // The window the equation is drawn in, which can be a popped-out thread's.
    const doc = this.sourceEditor.ownerDocument;
    const focused = doc.activeElement === this.sourceEditor;
    const previous = this.sourceEditor.value;
    const caret = textareaSelection(this.sourceEditor);
    const before = this.view.state.doc;
    this.replaying = true;
    try {
      runScientMarkdownHistory(direction, this.view.state, this.view.dispatch);
    } finally {
      this.replaying = false;
    }
    const view = this.view;
    if (view.state.doc === before) return;
    const node =
      position === undefined ? null : changedEquationAt(before, view.state.doc, position);
    // This node view, unless the step rebuilt the equation in a new one.
    const kept = node !== null && !this.destroyed && this.getPos() === position;
    if (kept && node !== this.node) {
      // The field follows the document even where the view did not update this node view.
      this.replaying = true;
      try {
        this.update(node);
      } finally {
        this.replaying = false;
      }
    }
    const field = node === null ? null : nestedFieldOf(kept ? this.dom : view.nodeDOM(position!));
    if (node !== null && field !== null) {
      if (nestedFieldContaining(doc.activeElement, view.dom) === field) return;
      const next = fieldText(String(node.attrs.tex));
      const selection = replayedSelection(previous, next, caret);
      const selectNode = () => {
        const current = view.state.selection;
        if (current instanceof NodeSelection && current.from === position) return;
        view.dispatch(
          view.state.tr
            .setSelection(NodeSelection.create(view.state.doc, position!))
            .setMeta(scientMarkdownTransactionOriginKey, "system")
            .setMeta("addToHistory", false),
        );
      };
      if (field.place(selection, selectNode)) {
        if (focused) field.focus();
        return;
      }
    }
    if (focused && !view.dom.contains(doc.activeElement)) view.focus();
  }

  /**
   * The field shows the node's TeX. A focused field keeps its caret through the change; one an
   * input method is composing in is left alone (its edit is merged when composition ends).
   */
  private syncField(replaying = this.replaying): void {
    const next = fieldText(String(this.node.attrs.tex));
    if (this.sourceEditor.value === next) {
      if (!this.composing) this.fieldBase = next;
      return;
    }
    const field = this.sourceEditor;
    const focused = field.ownerDocument.activeElement === field;
    if (this.composing && focused) return;
    const previous = field.value;
    const caret = textareaSelection(field);
    replaceFieldText(field, next);
    if (replaying && focused) selectTextareaRange(field, replayedSelection(previous, next, caret));
    this.fieldBase = next;
  }

  private render(): void {
    const tex = String(this.node.attrs.tex);
    // Rewriting an unchanged value would move a caret placed while the field is not focused.
    if (
      this.sourceEditor !== this.sourceEditor.ownerDocument.activeElement &&
      this.sourceEditor.value !== fieldText(tex)
    ) {
      this.sourceEditor.value = fieldText(tex);
      this.fieldBase = fieldText(tex);
    }
    if (!this.reactRoot) {
      if (this.renderHost.textContent !== `$$${tex}$$`) {
        this.dom.setAttribute("data-scient-markdown-math-validity", "pending");
        this.showStandIn(tex);
      }
      return;
    }
    if (this.renderedTex === tex) return;
    const initial = this.renderedTex === undefined;
    this.renderedTex = tex;
    clearTimeout(this.validationTimer);
    const version = ++this.validationVersion;
    this.dom.setAttribute("data-scient-markdown-math-validity", "pending");
    if (this.lastValidTex !== null)
      this.renderPreview(this.lastValidTex, this.lastValidTex !== tex);
    else if (initial) this.renderPreview(tex, false);
    const display = this.isDisplay(this.node);
    const validate = () => {
      void getScientKatexRuntimePromise()
        .then((runtime) => {
          if (this.destroyed || version !== this.validationVersion) return undefined;
          return renderCachedScientMath(runtime, tex, display);
        })
        .then((html) => {
          if (this.destroyed || html === undefined || version !== this.validationVersion) return;
          if (html !== null) {
            this.lastValidTex = tex;
            this.dom.setAttribute("data-scient-markdown-math-validity", "valid");
            this.renderPreview(tex, false);
            return;
          }
          this.settleInvalid(version, tex);
        })
        .catch(() => this.settleInvalid(version, tex));
    };
    if (initial) validate();
    else this.validationTimer = setTimeout(validate, 100);
  }

  private showSourceEditor(): void {
    if (!this.toolsRoot) {
      this.toolsRoot = createEditorWidgetRoot(this.view, this.toolsHost);
      this.toolsRoot.render(<MathInputTools controller={this.mathInput} />);
    }
    this.sourceEditor.hidden = false;
    this.toolsHost.hidden = false;
    const tex = fieldText(String(this.node.attrs.tex));
    if (this.sourceEditor.value !== tex) this.sourceEditor.value = tex;
    this.fieldBase = tex;
  }

  private settleInvalid(version: number, tex: string): void {
    if (this.destroyed || version !== this.validationVersion) return;
    this.dom.setAttribute("data-scient-markdown-math-validity", "invalid");
    this.renderPreview(this.lastValidTex ?? tex, this.lastValidTex !== null);
  }

  private renderPreview(tex: string, retained: boolean): void {
    if (this.destroyed || !this.reactRoot) return;
    this.retainedNotice.hidden = !retained;
    this.dom.setAttribute(
      "data-scient-markdown-math-source-state",
      retained ? "retained" : "current",
    );
    this.reactRoot.render(
      this.isDisplay(this.node) ? <ScientDisplayMath tex={tex} /> : <ScientInlineMath tex={tex} />,
    );
  }

  private isDisplay(node: ProseMirrorNode): boolean {
    return node.type.name === "display_math" || node.attrs.display === true;
  }
}

/**
 * The equation at `position` when a step changed its TeX and nothing around it. A parse gives
 * rebuilt blocks new ids, so the surroundings are compared by their content.
 */
function changedEquationAt(
  before: ProseMirrorNode,
  after: ProseMirrorNode,
  position: number,
): ProseMirrorNode | null {
  const $before = before.resolve(position);
  const $after = after.resolve(position);
  const previous = $before.nodeAfter;
  const node = $after.nodeAfter;
  if (
    !previous ||
    node?.type !== previous.type ||
    node.attrs.tex === previous.attrs.tex ||
    $after.depth !== $before.depth
  )
    return null;
  for (let depth = 0; depth <= $before.depth; depth += 1) {
    const was = $before.node(depth);
    const is = $after.node(depth);
    const index = $before.index(depth);
    if (was.type !== is.type || was.childCount !== is.childCount || $after.index(depth) !== index)
      return null;
    for (let child = 0; child < was.childCount; child += 1)
      if (child !== index && !sameContent(was.child(child), is.child(child))) return null;
  }
  return node;
}

function sameContent(a: ProseMirrorNode, b: ProseMirrorNode): boolean {
  return (
    a === b ||
    a.eq(b) ||
    (a.type === b.type && a.childCount === b.childCount && a.textContent === b.textContent)
  );
}

/** A selection after an undo or redo: an offset in the replayed change goes after its new text. */
function replayedSelection(
  previous: string,
  next: string,
  { anchor, head }: ScientNestedFieldSelection,
): ScientNestedFieldSelection {
  const { start, end, afterEnd } = sourceStringChange(previous, next);
  const map = (offset: number) => {
    if (offset >= end) return offset + afterEnd - end;
    return offset > start ? afterEnd : offset;
  };
  return { anchor: map(anchor), head: map(head) };
}

export function createScientMathNodeView(
  node: ProseMirrorNode,
  view: EditorView,
  getPos: () => number | undefined,
  messages: () => MessageResolver,
): NodeView {
  return new ScientMathNodeView(node, view, getPos, messages);
}
