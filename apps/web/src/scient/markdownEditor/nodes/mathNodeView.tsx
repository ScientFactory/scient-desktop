import { msg } from "gt-react";
import type { Node as ProseMirrorNode } from "prosemirror-model";
import { NodeSelection } from "prosemirror-state";
import type { EditorView, NodeView } from "prosemirror-view";
import { closeHistory, undo, redo } from "prosemirror-history";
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
import { fieldText, withLineEndsOf } from "../prosemirror/nestedFieldSource";
import { registerNestedField, selectTextareaRange, textareaSelection } from "./nestedField";
import { lazyViewportOf, type LazyViewport } from "./lazyViewport";
import {
  scientMarkdownExternalHistory,
  scientMarkdownHistoryIntentKey,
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
  /**
   * With an external document history, the field's own steps since it opened: undo inside the
   * open field walks these first, then hands over to the document history. Cleared when the field
   * closes, so the document keeps one entry per accepted equation edit.
   */
  private fieldUndo: string[] = [];
  private fieldRedo: string[] = [];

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
      this.dom.contains(document.activeElement)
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
    // Rewriting an unchanged value would move a caret placed while the field is not focused.
    const tex = fieldText(String(node.attrs.tex));
    if (this.sourceEditor !== document.activeElement && this.sourceEditor.value !== tex) {
      this.sourceEditor.value = tex;
    }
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
    this.fieldUndo = [];
    this.fieldRedo = [];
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
    this.sourceEditor.removeEventListener("compositionend", this.handleInput);
    this.sourceEditor.removeEventListener("keydown", this.handleKeyDown);
    this.reactRoot?.unmount();
    this.reactRoot = null;
  }

  private readonly handleInput = (event: Event) => {
    if (!this.view.editable) return;
    if (event instanceof InputEvent && event.isComposing) return;
    const position = this.getPos();
    if (position === undefined) return;
    const currentNode = this.view.state.doc.nodeAt(position);
    if (
      !currentNode ||
      currentNode.type !== this.node.type ||
      this.sourceEditor.value === fieldText(String(currentNode.attrs.tex))
    ) {
      return;
    }
    this.writeTex(position, this.sourceEditor.value, false);
  };

  /** Writes the field's text; CRLF TeX keeps its line ends, so it reads back as entered. */
  private writeTex(position: number, value: string, separateHistory: boolean): void {
    const previous = this.view.state.doc.nodeAt(position);
    if (scientMarkdownExternalHistory(this.view.state) && previous) {
      this.fieldUndo.push(String(previous.attrs.tex));
      this.fieldRedo = [];
    }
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
      // Never fall back to the textarea's independent browser history, even
      // when the document has nothing left to undo.
      event.preventDefault();
      event.stopPropagation();
      const external = scientMarkdownExternalHistory(this.view.state);
      if (external) {
        this.replayExternal(isRedo, external);
        return;
      }
      const replay = isRedo ? redo : undo;
      if (replay(this.view.state, this.view.dispatch)) {
        const position = this.getPos();
        const node = position === undefined ? null : this.view.state.doc.nodeAt(position);
        if (node?.type === this.node.type)
          this.sourceEditor.value = fieldText(String(node.attrs.tex));
      }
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

  /** Field-local steps first; past them, the document's own history. */
  private replayExternal(
    isRedo: boolean,
    external: NonNullable<ReturnType<typeof scientMarkdownExternalHistory>>,
  ): void {
    const position = this.getPos();
    const current = position === undefined ? null : this.view.state.doc.nodeAt(position);
    const from = isRedo ? this.fieldRedo : this.fieldUndo;
    const to = isRedo ? this.fieldUndo : this.fieldRedo;
    const target = from.pop();
    if (position !== undefined && current?.type === this.node.type && target !== undefined) {
      to.push(String(current.attrs.tex));
      this.dispatchTex(position, target, false);
      this.sourceEditor.value = fieldText(target);
      return;
    }
    if (isRedo) external.redo();
    else external.undo();
    const after = this.getPos();
    const node = after === undefined ? null : this.view.state.doc.nodeAt(after);
    if (node?.type === this.node.type) this.sourceEditor.value = fieldText(String(node.attrs.tex));
  }

  private render(): void {
    const tex = String(this.node.attrs.tex);
    // Rewriting an unchanged value would move a caret placed while the field is not focused.
    if (this.sourceEditor !== document.activeElement && this.sourceEditor.value !== fieldText(tex))
      this.sourceEditor.value = fieldText(tex);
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

export function createScientMathNodeView(
  node: ProseMirrorNode,
  view: EditorView,
  getPos: () => number | undefined,
  messages: () => MessageResolver,
): NodeView {
  return new ScientMathNodeView(node, view, getPos, messages);
}
