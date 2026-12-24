import type { Node as ProseMirrorNode } from "prosemirror-model";
import { NodeSelection } from "prosemirror-state";
import type { EditorView, NodeView } from "prosemirror-view";
import { createElement } from "react";
import { msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import { isElementOfAnyWindow } from "~/lib/ownerWindow";

import type {
  ScientRichFenceAuthoringActions,
  ScientRichFenceContextMenuHandler,
} from "~/scient/presentation/RichFenceSourceActions";
import { resolveScientRichFenceKind } from "~/scient/presentation/ScientRichFence";

import { getClientSettings } from "~/hooks/useSettings";
import { createEditorWidgetRoot, type EditorWidgetRoot } from "../editorWidgetRoots";
import { mountCodeBlockHeader } from "./codeBlockActions";
import { extractFenceTitle } from "~/components/chat/MarkdownCodeBlock.logic";

import { runScientMarkdownHistory } from "../prosemirror/plugins";
import { leaveAtomEditor } from "../prosemirror/safeSelection";
import {
  createScientNestedCodeEditor,
  type ScientCodeChange,
  type ScientNestedCodeEditor,
  type ScientNestedCodeEditorRegistrar,
} from "./codeMirrorCodeEditor";
import type {
  ScientMarkdownExternalPresentationRegistrar,
  ScientMarkdownTheme,
  ScientMarkdownThemeResolver,
} from "./externalPresentation";
import { lazyViewportOf, type LazyViewport } from "./lazyViewport";
import { registerNestedField } from "./nestedField";
import { ScientEditableRichFence } from "./ScientEditableRichFence";

export type ScientMarkdownCodeEditorRegistrar = ScientNestedCodeEditorRegistrar;

const richFenceSourceOpeners = new WeakMap<HTMLElement, () => boolean>();

/** Opens the visible source owned by a mounted rich fence without coupling citation code to React. */
export function openScientRichFenceSource(block: HTMLElement): boolean {
  return richFenceSourceOpeners.get(block)?.() ?? false;
}

function codeLanguage(node: ProseMirrorNode): string {
  return String(node.attrs.params).trim().split(/\s+/u)[0] || "text";
}

function fenceMetadata(node: ProseMirrorNode): string | undefined {
  const params = String(node.attrs.params).trim();
  const firstSpace = params.search(/\s/u);
  if (firstSpace < 0) return undefined;
  const metadata = params.slice(firstSpace).trim();
  return metadata.length > 0 ? metadata : undefined;
}

function documentTheme(): ScientMarkdownTheme {
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

class ScientCodeBlockNodeView implements NodeView {
  readonly dom = document.createElement("div");
  private readonly rendered = document.createElement("div");
  private readonly editorHost = document.createElement("div");
  private readonly loadError = document.createElement("div");
  private readonly retryButton = document.createElement("button");
  private readonly headerHost = document.createElement("div");
  /** The header's React content; null while the block shows its stand-in. */
  private header: ReturnType<typeof mountCodeBlockHeader> | null = null;
  private readonly viewport: LazyViewport | null;
  private stopObserving: (() => void) | undefined;
  /**
   * Whether the header and rich render are built. Ordinary code is always one persistent code
   * editor, built at once. A rich fence (a diagram, a chart) in a long document is built near the
   * visible part only; until then it shows its language and source as plain text.
   */
  private materialized = false;
  private wrapped = getClientSettings().wordWrap;
  private nestedEditor: ScientNestedCodeEditor | null = null;
  private unregisterCodeEditor: (() => void) | undefined;
  private reactRoot: EditorWidgetRoot | null = null;
  private node: ProseMirrorNode;
  private destroyed = false;
  private selected = false;
  /** Selecting the block from its code (a click, focus, the other view's caret): focus stays. */
  private selectingWithoutFocus = false;
  private richSourceOpen = false;
  private inlineSourceHost: HTMLElement | null = null;
  private focusSourceOnMount = false;
  private readonly authoringActions: ScientRichFenceAuthoringActions;
  private readonly unregisterExternalPresentation: (() => void) | undefined;
  private readonly unregisterField: () => void;

  constructor(
    node: ProseMirrorNode,
    private readonly view: EditorView,
    private readonly getPos: () => number | undefined,
    private readonly messages: () => MessageResolver,
    private readonly resolveTheme: ScientMarkdownThemeResolver = documentTheme,
    registerExternalPresentation?: ScientMarkdownExternalPresentationRegistrar,
    showRichFenceContextMenu?: ScientRichFenceContextMenuHandler,
    private readonly registerCodeEditor?: ScientMarkdownCodeEditorRegistrar,
  ) {
    this.node = node;
    this.authoringActions = {
      onEditSource: this.requestSourceEdit,
      ...(showRichFenceContextMenu ? { showContextMenu: showRichFenceContextMenu } : {}),
    };
    this.dom.className = "scient-markdown-code-block";
    this.dom.contentEditable = "false";
    this.dom.dir = "ltr";
    this.dom.setAttribute("data-scient-markdown-code-block", "true");
    richFenceSourceOpeners.set(this.dom, () => {
      if (!this.isRichFence() || !this.view.editable) return false;
      this.openSourceEditor(false);
      return true;
    });
    this.headerHost.className = "scient-markdown-code-header";
    this.dom.dataset.wrap = String(this.wrapped);
    this.dom.append(this.headerHost);
    this.rendered.className = "scient-markdown-code-render";
    this.dom.append(this.rendered);
    this.editorHost.className = "scient-markdown-code-editor";
    this.editorHost.hidden = true;
    this.dom.append(this.editorHost);
    this.loadError.className = "scient-markdown-code-load-error";
    this.loadError.hidden = true;
    this.loadError.setAttribute("role", "status");
    const m = messages();
    this.loadError.append(
      m(msg("Code editor could not open. Markdown source is still available.")),
    );
    this.retryButton.type = "button";
    this.retryButton.textContent = m(msg("Retry"));
    this.retryButton.setAttribute("aria-label", m(msg("Retry code editor")));
    this.retryButton.addEventListener("click", this.retryEditor);
    this.loadError.append(this.retryButton);
    this.dom.append(this.loadError);
    // Ordinary code is always one CodeMirror surface. Rich cards own every
    // event in their rendered surface and expose source editing explicitly.
    this.dom.addEventListener("mousedown", this.handleMouseDown);
    this.editorHost.addEventListener("focusin", this.handleEditorFocus);
    this.unregisterField = registerNestedField(this.dom, {
      element: this.editorHost,
      position: this.getPos,
      text: () => this.shownEditor()?.selection().code ?? null,
      selection: () => {
        const selection = this.shownEditor()?.selection();
        return selection ? { anchor: selection.anchor, head: selection.head } : null;
      },
      place: (selection, selectNode) => {
        // A card shows its source on request only; it is selected instead.
        if (this.destroyed || !this.view.editable || (this.isRichFence() && !this.inlineSourceHost))
          return false;
        this.selectWithoutFocus(selectNode);
        const editor = this.shownEditor();
        if (!editor) return false;
        editor.select(selection.anchor, selection.head);
        return true;
      },
      focus: () => this.shownEditor()?.focus(),
    });
    this.dom.addEventListener("focusout", this.handleFocusOut);
    this.unregisterExternalPresentation = registerExternalPresentation?.((change) => {
      if (change === "appearance" || (change === "mode" && this.isRichFence())) {
        if (!this.view.editable) {
          this.richSourceOpen = false;
          this.loadError.hidden = true;
        }
        this.render();
      }
    });
    this.viewport = resolveScientRichFenceKind(codeLanguage(node)) ? lazyViewportOf(view) : null;
    if (this.viewport) {
      this.stopObserving = this.viewport.observe(
        this.dom,
        { materialize: () => this.materialize(), release: () => this.release() },
        { eager: true },
      );
      if (!this.materialized) this.render();
    } else {
      this.materialize();
    }
  }

  private materialize(): void {
    if (this.destroyed || this.materialized) return;
    this.materialized = true;
    this.headerHost.replaceChildren();
    this.header = mountCodeBlockHeader(
      this.headerHost,
      () => this.node.textContent,
      this.setWordWrap,
      this.view,
    );
    this.dom.removeAttribute("data-scient-markdown-code-stand-in");
    this.render();
  }

  /** Returns a distant rich fence to its stand-in, unless the writer is working with it. */
  private release(): boolean {
    if (this.destroyed || !this.materialized) return true;
    if (
      !this.isRichFence() ||
      this.selected ||
      this.richSourceOpen ||
      this.inlineSourceHost ||
      this.dom.contains(this.dom.ownerDocument.activeElement)
    )
      return false;
    this.materialized = false;
    this.unregisterCodeEditor?.();
    this.unregisterCodeEditor = undefined;
    this.nestedEditor?.destroy();
    this.nestedEditor = null;
    this.reactRoot?.unmount();
    this.reactRoot = null;
    this.header?.destroy();
    this.header = null;
    this.render();
    return true;
  }

  /** Language and code as plain text: readable, searchable and as tall as the code. */
  private renderStandIn(language: string, code: string, richKind: string | null): void {
    this.dom.setAttribute("data-scient-markdown-code-stand-in", "true");
    if (richKind) this.dom.setAttribute("data-scient-markdown-rich-fence", richKind);
    else this.dom.removeAttribute("data-scient-markdown-rich-fence");
    const label = document.createElement("span");
    label.className = "scient-markdown-code-language";
    label.textContent = language === "text" ? this.messages()(msg("Plain text")) : language;
    this.headerHost.replaceChildren(label);
    this.rendered.textContent = code;
    this.rendered.hidden = false;
    this.editorHost.hidden = true;
    this.loadError.hidden = true;
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.render();
    return true;
  }

  selectNode(): void {
    this.selected = true;
    this.viewport?.materializeNow(this.dom);
    if (!this.isRichFence() && this.view.editable) {
      this.activateEditor(!this.selectingWithoutFocus);
    }
  }

  deselectNode(): void {
    this.selected = false;
    if (!this.isRichFence()) {
      this.viewport?.unpinned(this.dom);
      return;
    }
    this.richSourceOpen = false;
    this.editorHost.hidden = !this.inlineSourceHost;
    this.loadError.hidden = true;
    this.render();
    this.viewport?.unpinned(this.dom);
  }

  stopEvent(event: Event): boolean {
    if (this.editorHost.contains(event.target as globalThis.Node)) return true;
    if (this.isRichFenceRenderedTarget(event.target)) return true;
    return (
      isElementOfAnyWindow(event.target) &&
      event.target.closest("button, a, input, select, textarea, [role='button']") !== null
    );
  }

  ignoreMutation(): boolean {
    return true;
  }

  destroy(): void {
    this.destroyed = true;
    richFenceSourceOpeners.delete(this.dom);
    this.stopObserving?.();
    this.header?.destroy();
    this.unregisterCodeEditor?.();
    this.unregisterCodeEditor = undefined;
    this.nestedEditor?.destroy();
    this.nestedEditor = null;
    this.reactRoot?.unmount();
    this.reactRoot = null;
    this.unregisterExternalPresentation?.();
    this.retryButton.removeEventListener("click", this.retryEditor);
    this.dom.removeEventListener("mousedown", this.handleMouseDown);
    this.editorHost.removeEventListener("focusin", this.handleEditorFocus);
    this.dom.removeEventListener("focusout", this.handleFocusOut);
    this.unregisterField();
  }

  /** Focus leaving a deselected block ends the writer's work with it, as deselection does. */
  private readonly handleFocusOut = (event: FocusEvent) => {
    if (this.selected || !this.viewport) return;
    if (isElementOfAnyWindow(event.relatedTarget) && this.dom.contains(event.relatedTarget)) return;
    queueMicrotask(() => {
      if (!this.destroyed && !this.selected) this.viewport?.unpinned(this.dom);
    });
  };

  private isRichFenceRenderedTarget(target: EventTarget | null): boolean {
    return this.isRichFence() && isElementOfAnyWindow(target) && this.rendered.contains(target);
  }

  private isRichFence(): boolean {
    return this.dom.hasAttribute("data-scient-markdown-rich-fence");
  }

  private readonly handleMouseDown = (event: MouseEvent) => {
    if (event.button !== 0 || !isElementOfAnyWindow(event.target)) return;
    if (this.editorHost.contains(event.target)) {
      if (!this.view.editable) return;
      if (this.inlineSourceHost) {
        this.openSourceEditor(false);
        return;
      }
      if (this.isRichFence() || this.selected) return;
      const position = this.getPos();
      if (position !== undefined) this.selectWithoutFocus(() => this.selectSelf(position));
      // Keep the native CodeMirror pointer event. It owns exact caret placement.
      return;
    }
    if (this.isRichFenceRenderedTarget(event.target)) return;
    if (event.target.closest("button, a, input, select, textarea, [role='button']")) return;
    if (!this.view.editable) return;
    const position = this.getPos();
    if (position === undefined) return;
    event.preventDefault();
    if (this.isRichFence()) {
      // A bare click selects the visual fence. Its visible source or explicit
      // source action owns entry into editing.
      if (!this.selected) this.selectSelf(position);
      return;
    }
    if (!this.selected) this.selectSelf(position);
    else this.activateEditor(true);
  };

  private selectSelf(position: number): void {
    this.view.dispatch(
      this.view.state.tr.setSelection(NodeSelection.create(this.view.state.doc, position)),
    );
  }

  private readonly requestSourceEdit = () => this.openSourceEditor(true);

  private selectWithoutFocus(select: () => void): void {
    this.selectingWithoutFocus = true;
    try {
      select();
    } finally {
      this.selectingWithoutFocus = false;
    }
  }

  private readonly handleEditorFocus = () => {
    if (this.inlineSourceHost) {
      this.openSourceEditor(false);
      return;
    }
    // Working in the code selects its block, as a click in it does (keyboard focus too), so the
    // Source view continues from the caret in the code.
    if (this.selected || this.isRichFence() || !this.view.editable) return;
    const position = this.getPos();
    if (position !== undefined) this.selectWithoutFocus(() => this.selectSelf(position));
  };

  /** The code editor while it is shown. */
  private shownEditor(): ScientNestedCodeEditor | null {
    return this.nestedEditor && !this.editorHost.hidden ? this.nestedEditor : null;
  }

  private openSourceEditor(focus: boolean): void {
    if (this.destroyed || !this.view.editable) return;
    const position = this.getPos();
    if (position === undefined) return;
    this.viewport?.materializeNow(this.dom);
    const selection = this.view.state.selection;
    if (!(selection instanceof NodeSelection && selection.from === position)) {
      this.view.dispatch(
        this.view.state.tr
          .setSelection(NodeSelection.create(this.view.state.doc, position))
          .setMeta("addToHistory", false),
      );
    }
    if (this.richSourceOpen && !focus) return;
    this.richSourceOpen = true;
    this.render(focus);
  }

  private readonly mountSourceEditor = (host: HTMLElement): (() => void) => {
    this.inlineSourceHost = host;
    this.editorHost.classList.add("is-inline-rich-source");
    host.append(this.editorHost);
    const focus = this.focusSourceOnMount;
    this.focusSourceOnMount = false;
    this.activateEditor(focus);
    return () => {
      this.inlineSourceHost = null;
      if (this.destroyed) return;
      this.editorHost.classList.remove("is-inline-rich-source");
      this.dom.insertBefore(this.editorHost, this.loadError);
      this.editorHost.hidden = !this.richSourceOpen;
    };
  };

  private readonly retryEditor = () => {
    if (this.destroyed || !this.materialized) return;
    if (this.inlineSourceHost) {
      this.activateEditor(false);
    } else if (this.isRichFence()) {
      if (!this.view.editable || !this.selected) return;
      this.richSourceOpen = true;
      this.render(true);
    } else {
      this.activateEditor(this.view.editable);
    }
  };

  private readonly setWordWrap = (wrapped: boolean) => {
    this.wrapped = wrapped;
    this.dom.dataset.wrap = String(wrapped);
    this.nestedEditor?.setWordWrap(wrapped);
  };

  private ensureEditor(): ScientNestedCodeEditor | null {
    if (this.nestedEditor) return this.nestedEditor;
    this.editorHost.replaceChildren();
    try {
      const editor = createScientNestedCodeEditor({
        parent: this.editorHost,
        code: this.node.textContent,
        editable: this.view.editable,
        language: codeLanguage(this.node),
        wordWrap: this.wrapped,
        historyCommands: {
          undo: () => {
            if (this.view.editable)
              runScientMarkdownHistory("undo", this.view.state, this.view.dispatch);
            return true;
          },
          redo: () => {
            if (this.view.editable)
              runScientMarkdownHistory("redo", this.view.state, this.view.dispatch);
            return true;
          },
        },
        onEscape: () => leaveAtomEditor(this.view, this.getPos, this.node),
        onUserCodeChange: (code, changes) => this.replaceCode(code, changes),
      });
      let unregister: (() => void) | undefined;
      try {
        unregister = this.registerCodeEditor?.(editor);
      } catch (error) {
        editor.destroy();
        throw error;
      }
      this.nestedEditor = editor;
      this.unregisterCodeEditor = unregister;
      return editor;
    } catch {
      this.editorHost.replaceChildren();
      return null;
    }
  }

  private activateEditor(focus: boolean): void {
    if (this.destroyed || !this.materialized) return;
    if (this.isRichFence() && !this.inlineSourceHost && (!this.selected || !this.richSourceOpen))
      return;
    const editor = this.ensureEditor();
    if (!editor) {
      this.editorHost.hidden = !this.inlineSourceHost;
      if (this.inlineSourceHost) {
        this.editorHost.classList.add("is-source-fallback");
        this.editorHost.textContent = this.node.textContent;
      }
      this.rendered.hidden = false;
      this.loadError.hidden = false;
      return;
    }
    editor.replaceExternalCode(this.node.textContent, codeLanguage(this.node));
    this.editorHost.classList.remove("is-source-fallback");
    this.loadError.hidden = true;
    this.rendered.hidden = !this.isRichFence();
    this.editorHost.hidden = false;
    if (focus && this.view.editable) editor.focus();
  }

  private replaceCode(code: string, changes: readonly ScientCodeChange[]): void {
    if (!this.view.editable) return;
    const position = this.getPos();
    if (position === undefined || code === this.node.textContent) return;
    const transaction = this.view.state.tr;
    // CodeMirror ranges refer to the old document. Apply from the end so each
    // ProseMirror step retains precise positions for history and source mapping.
    for (const change of [...changes].reverse()) {
      transaction.replaceWith(
        position + 1 + change.from,
        position + 1 + change.to,
        change.insert ? this.node.type.schema.text(change.insert) : [],
      );
    }
    this.view.dispatch(transaction);
  }

  private render(focusEditor = false): void {
    const language = codeLanguage(this.node);
    const code = this.node.textContent;
    const richKind = resolveScientRichFenceKind(language);
    const metadata = fenceMetadata(this.node);
    // Fenced code that stops being a rich fence is ordinary code again: built now, for good.
    if (!this.materialized && richKind === null) {
      if (this.viewport) this.viewport.materializeNow(this.dom);
      else this.materialize();
      return;
    }
    if (!this.materialized) {
      this.dom.classList.toggle(
        "is-empty",
        code.length === 0 && language === "text" && richKind === null,
      );
      this.renderStandIn(language, code, richKind);
      return;
    }
    const theme = this.resolveTheme();
    this.header?.updateTitle({
      language: language === "text" ? this.messages()(msg("Plain text")) : language,
      fenceTitle: extractFenceTitle(metadata),
      theme,
    });
    this.dom.classList.toggle(
      "is-empty",
      code.length === 0 && language === "text" && richKind === null,
    );
    this.nestedEditor?.replaceExternalCode(code, language);
    if (richKind) {
      this.dom.setAttribute("data-scient-markdown-rich-fence", richKind);
      this.rendered.hidden = false;
      if (this.inlineSourceHost || (richKind !== "mermaid" && this.richSourceOpen)) {
        this.activateEditor(focusEditor);
      } else {
        this.editorHost.hidden = true;
        this.focusSourceOnMount = focusEditor;
      }
      if (!this.reactRoot) {
        // The stand-in's plain code goes; the rich render takes the container over.
        this.rendered.replaceChildren();
        this.reactRoot = createEditorWidgetRoot(this.view, this.rendered);
      }
      this.reactRoot.render(
        createElement(ScientEditableRichFence, {
          authoringActions: this.view.editable ? this.authoringActions : undefined,
          sourceEditor:
            richKind === "mermaid"
              ? {
                  open: this.richSourceOpen,
                  mount: this.mountSourceEditor,
                }
              : undefined,
          kind: richKind,
          language,
          source: code,
          theme,
          title: null,
          ...(metadata ? { fenceMeta: metadata } : {}),
        }),
      );
      return;
    }

    this.dom.removeAttribute("data-scient-markdown-rich-fence");
    this.richSourceOpen = false;
    if (this.reactRoot) {
      this.reactRoot.unmount();
      this.reactRoot = null;
    }
    this.rendered.textContent = code;
    const editor = this.ensureEditor();
    if (editor) {
      editor.replaceExternalCode(code, language);
      this.rendered.hidden = true;
      this.editorHost.hidden = false;
      this.loadError.hidden = true;
    } else {
      this.rendered.hidden = false;
      this.editorHost.hidden = true;
      this.loadError.hidden = false;
    }
  }
}

export function createScientCodeBlockNodeView(
  node: ProseMirrorNode,
  view: EditorView,
  getPos: () => number | undefined,
  messages: () => MessageResolver,
  resolveTheme?: ScientMarkdownThemeResolver,
  registerExternalPresentation?: ScientMarkdownExternalPresentationRegistrar,
  showRichFenceContextMenu?: ScientRichFenceContextMenuHandler,
  registerCodeEditor?: ScientMarkdownCodeEditorRegistrar,
): NodeView {
  return new ScientCodeBlockNodeView(
    node,
    view,
    getPos,
    messages,
    resolveTheme,
    registerExternalPresentation,
    showRichFenceContextMenu,
    registerCodeEditor,
  );
}
