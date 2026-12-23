import { sourceStringChange } from "@scientfactory/scient-document";
import type { Node as ProseMirrorNode } from "prosemirror-model";
import { NodeSelection } from "prosemirror-state";
import type { EditorView, NodeView } from "prosemirror-view";
import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

import {
  scientMarkdownFootnoteDefinitionId,
  scientMarkdownFootnoteReferenceId,
  type ScientMarkdownFootnotePresentation,
} from "../footnotes";
import {
  computedTextDirection,
  handleInlineAtomEditorKeyDown,
  leaveAtomEditor,
} from "../prosemirror/safeSelection";
import { mapFieldSelection } from "../prosemirror/nestedFieldCarets";
import { selectTextareaRange, textareaSelection } from "./nestedField";

export interface ScientMarkdownFootnoteNodeViewRegistration {
  readonly element: HTMLElement;
  readonly getPos: () => number | undefined;
  /**
   * Hands the node view the document's footnote numbering. It is a getter: the owner computes it
   * once per document only when a node view asks, so typing elsewhere does not renumber anything.
   */
  readonly refresh: (presentation: () => ScientMarkdownFootnotePresentation) => void;
  readonly setEditable: (editable: boolean) => void;
}

export type ScientMarkdownFootnoteNodeViewRegistrar = (
  registration: ScientMarkdownFootnoteNodeViewRegistration,
) => () => void;

/** Opens what the citation at `position` names, clicked at `at`; false when nothing is known. */
export type ScientMarkdownCitationOpener = (
  position: number,
  at: { readonly x: number; readonly y: number },
) => boolean;

/** The text a node's field shows; a citation's one-line field drops line ends. */
function sourceValue(node: ProseMirrorNode): string {
  return node.type.name === "citation"
    ? String(node.attrs.source).replace(/[\r\n]+/gu, "")
    : footnoteBody(String(node.attrs.source));
}

/**
 * The field's edit of `base` into `typed`, made to `current` instead: the new text and the caret
 * after the edit. Where both changed the same words, the typed text goes in beside the others.
 */
function rebaseFieldEdit(base: string, typed: string, current: string) {
  const { start, end, afterEnd } = sourceStringChange(base, typed);
  const other = sourceStringChange(base, current);
  const insert = typed.slice(start, afterEnd);
  const mapped = mapFieldSelection(base, current, { anchor: start, head: end });
  const apart = end <= other.start || start >= other.end;
  return {
    value:
      current.slice(0, mapped.anchor) + insert + current.slice(apart ? mapped.head : mapped.anchor),
    caret: mapped.anchor + insert.length,
  };
}

function footnoteBody(source: string): string {
  const lines = source.replace(/^\[\^[^\]\r\n]+\]:[ \t]?/u, "").split(/\r?\n/u);
  return lines
    .map((line, index) => (index === 0 ? line : line.replace(/^(?: {4}|\t)/u, "")))
    .join("\n");
}

function footnoteSource(label: string, body: string): string {
  const [firstLine = "", ...continuation] = body.split(/\r?\n/u);
  return [`[^${label}]: ${firstLine}`, ...continuation.map((line) => `    ${line}`)].join("\n");
}

class ScientReferenceNodeView implements NodeView {
  readonly dom: HTMLElement;
  private readonly label = document.createElement("span");
  private readonly marker: HTMLButtonElement | null;
  private readonly sourceEditor: HTMLInputElement | HTMLTextAreaElement | null;
  private readonly unregisterFootnote: (() => void) | null;
  private node: ProseMirrorNode;
  /** The node's text the field's text was last taken from or written to. */
  private fieldBase = "";
  /** An input method is composing in the field; its text is not the field's to replace. */
  private composing = false;
  private presentation: () => ScientMarkdownFootnotePresentation = () => new Map();

  constructor(
    node: ProseMirrorNode,
    private readonly view: EditorView,
    private readonly getPos: () => number | undefined,
    private readonly messages: () => MessageResolver,
    registerFootnote?: ScientMarkdownFootnoteNodeViewRegistrar,
    private readonly openCitation?: ScientMarkdownCitationOpener,
  ) {
    this.node = node;
    const definition = node.type.name === "footnote_definition";
    const reference = node.type.name === "footnote_reference";
    this.dom = document.createElement(definition ? "aside" : reference ? "sup" : "span");
    this.dom.className = definition
      ? "scient-markdown-footnote-definition"
      : "scient-markdown-reference";
    this.dom.contentEditable = "false";
    this.dom.setAttribute("data-scient-markdown-reference", node.type.name);
    if (definition) this.dom.tabIndex = -1;

    if (reference) {
      this.marker = document.createElement("button");
      this.marker.type = "button";
      this.marker.className = "scient-markdown-footnote-marker";
      this.marker.addEventListener("mousedown", this.handleMarkerMouseDown);
      this.marker.addEventListener("click", this.handleMarkerClick);
      this.dom.append(this.marker);
      this.sourceEditor = null;
    } else {
      this.marker = null;
      this.label.className = "scient-markdown-reference-label";
      this.dom.append(this.label);
      this.sourceEditor = document.createElement(definition ? "textarea" : "input");
      this.sourceEditor.className = "scient-markdown-reference-source";
      if (definition) {
        this.sourceEditor.classList.add("scient-markdown-footnote-body");
        this.sourceEditor.tabIndex = view.editable ? 0 : -1;
        this.sourceEditor.readOnly = !view.editable;
        (this.sourceEditor as HTMLTextAreaElement).rows = 1;
      } else {
        // Citations are source-equivalent inline text: their one authoring
        // control is always present in write mode and hidden by the read-mode
        // stylesheet, so mode changes need no per-view readOnly bookkeeping.
        this.sourceEditor.tabIndex = -1;
        this.sourceEditor.spellcheck = false;
      }
      this.sourceEditor.dir = "auto";
      this.sourceEditor.dataset.scientMarkdownAtomEditor = "true";
      this.sourceEditor.setAttribute(
        "aria-label",
        definition ? messages()(msg("Footnote text")) : messages()(msg("Citation source")),
      );
      this.sourceEditor.addEventListener("mousedown", this.handleEditorMouseDown);
      this.sourceEditor.addEventListener("input", this.handleInput);
      this.sourceEditor.addEventListener("compositionstart", this.handleCompositionStart);
      this.sourceEditor.addEventListener("compositionend", this.handleInput);
      this.sourceEditor.addEventListener("keydown", this.handleKeyDown);
      this.dom.append(this.sourceEditor);
    }

    this.unregisterFootnote =
      node.type.name.startsWith("footnote_") && registerFootnote
        ? registerFootnote({
            element: this.dom,
            getPos: this.getPos,
            refresh: (presentation) => {
              this.presentation = presentation;
              this.render();
            },
            setEditable: (editable) => this.setEditable(editable),
          })
        : null;
    this.render();
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.render();
    return true;
  }

  selectNode(): void {
    this.dom.classList.add("is-selected");
    if (this.view.editable) this.syncField();
  }

  deselectNode(): void {
    this.dom.classList.remove("is-selected");
  }

  stopEvent(event: Event): boolean {
    return event.target === this.sourceEditor || event.target instanceof HTMLButtonElement;
  }

  ignoreMutation(): boolean {
    return true;
  }

  destroy(): void {
    this.marker?.removeEventListener("mousedown", this.handleMarkerMouseDown);
    this.marker?.removeEventListener("click", this.handleMarkerClick);
    this.sourceEditor?.removeEventListener("mousedown", this.handleEditorMouseDown);
    this.sourceEditor?.removeEventListener("input", this.handleInput);
    this.sourceEditor?.removeEventListener("compositionstart", this.handleCompositionStart);
    this.sourceEditor?.removeEventListener("compositionend", this.handleInput);
    this.sourceEditor?.removeEventListener("keydown", this.handleKeyDown);
    this.unregisterFootnote?.();
  }

  private readonly handleMarkerMouseDown = (event: MouseEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
  };

  /** Only footnote definitions register for mode changes; see the constructor. */
  private setEditable(editable: boolean): void {
    if (!this.sourceEditor) return;
    this.sourceEditor.readOnly = !editable;
    this.sourceEditor.tabIndex = editable ? 0 : -1;
  }

  private readonly handleMarkerClick = (event: MouseEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const entry = this.presentation().get(String(this.node.attrs.label));
    if (entry?.definitionPosition === null || entry?.definitionPosition === undefined) return;
    this.navigateToDefinition(entry.definitionPosition);
  };

  private readonly handleEditorMouseDown = (event: Event) => {
    if (!(event instanceof MouseEvent) || event.button !== 0 || !this.view.editable) return;
    const position = this.getPos();
    if (position === undefined) return;
    // As with links, Command or Control-click follows a citation while writing.
    if (
      (event.metaKey || event.ctrlKey) &&
      this.node.type.name === "citation" &&
      this.openCitation?.(position, { x: event.clientX, y: event.clientY })
    ) {
      event.preventDefault();
      return;
    }
    const selection = this.view.state.selection;
    if (!(selection instanceof NodeSelection) || selection.from !== position) {
      this.view.dispatch(
        this.view.state.tr
          .setSelection(NodeSelection.create(this.view.state.doc, position))
          .setMeta("addToHistory", false),
      );
    }
    this.sourceEditor?.focus({ preventScroll: true });
  };

  private readonly handleCompositionStart = () => {
    this.composing = true;
  };

  private readonly handleInput = (event: Event) => {
    if (event.type === "compositionend") this.composing = false;
    if (
      !this.sourceEditor ||
      !this.view.editable ||
      (event instanceof InputEvent && event.isComposing)
    ) {
      return;
    }
    const position = this.getPos();
    if (position === undefined) return;
    const currentNode = this.view.state.doc.nodeAt(position);
    if (!currentNode || currentNode.type !== this.node.type) return;
    const current = sourceValue(currentNode);
    if (this.fieldBase !== current && this.sourceEditor.value !== current) {
      // The text changed while an input method held the field: only the writer's own edit goes
      // onto the new text, never the old text around it.
      const typed = this.sourceEditor.value;
      if (typed === this.fieldBase) this.replaceFieldText(current);
      else {
        const { value, caret } = rebaseFieldEdit(this.fieldBase, typed, current);
        this.sourceEditor.value = value;
        this.sourceEditor.setSelectionRange(caret, caret);
      }
    }
    const value = this.sourceEditor.value;
    this.fieldBase = value;
    this.fitCitationField(value);
    if (value === current) return;
    const attrs =
      currentNode.type.name === "citation"
        ? { ...currentNode.attrs, source: value }
        : {
            ...currentNode.attrs,
            source: footnoteSource(String(currentNode.attrs.label), value),
          };
    this.view.dispatch(this.view.state.tr.setNodeMarkup(position, undefined, attrs));
  };

  private readonly handleKeyDown = (event: Event) => {
    if (!(event instanceof KeyboardEvent)) return;
    if (this.node.type.name === "citation" && this.sourceEditor instanceof HTMLInputElement) {
      const surroundingDirection = computedTextDirection(this.dom, "ltr");
      if (
        handleInlineAtomEditorKeyDown({
          editor: this.sourceEditor,
          event,
          fieldDirection: computedTextDirection(this.sourceEditor, surroundingDirection),
          getPos: this.getPos,
          node: this.node,
          surroundingDirection,
          view: this.view,
        })
      ) {
        return;
      }
    }
    if (event.key !== "Escape") return;
    event.preventDefault();
    leaveAtomEditor(this.view, this.getPos, this.node);
  };

  /**
   * The stylesheet sizes the citation field to its content with
   * `field-sizing`; `size` carries the same width on engines without it.
   */
  private fitCitationField(value: string): void {
    if (this.sourceEditor instanceof HTMLInputElement) {
      this.sourceEditor.size = Math.max(1, value.length);
    }
  }

  /**
   * The field shows the node's text, also while the writer is in it: the next key would write a
   * stale text back. One an input method is composing in is left alone until composition ends.
   */
  private syncField(): void {
    const field = this.sourceEditor;
    if (!field || (this.composing && field === field.ownerDocument.activeElement)) return;
    const next = sourceValue(this.node);
    this.replaceFieldText(next);
    this.fieldBase = next;
    this.fitCitationField(next);
  }

  /** Replaces the field's text, mapping a focused field's selection through the change. */
  private replaceFieldText(next: string): void {
    const field = this.sourceEditor;
    if (!field || field.value === next) return;
    const previous = field.value;
    const selection = field === field.ownerDocument.activeElement ? textareaSelection(field) : null;
    field.value = next;
    if (selection) selectTextareaRange(field, mapFieldSelection(previous, next, selection));
  }

  private render(): void {
    if (this.node.type.name === "citation") {
      this.label.textContent = `[${String(this.node.attrs.source)}]`;
      this.syncField();
      return;
    }

    const label = String(this.node.attrs.label);
    const entry = this.presentation().get(label);
    const number = entry?.number;
    if (this.marker) {
      const occurrence = Math.max(
        1,
        (entry?.referencePositions.indexOf(this.getPos() ?? -1) ?? -1) + 1,
      );
      const visibleNumber = number?.toString() ?? "?";
      this.marker.textContent = visibleNumber;
      this.marker.id = scientMarkdownFootnoteReferenceId(label, occurrence);
      this.marker.setAttribute(
        "aria-label",
        entry?.definitionPosition == null
          ? this.messages()(msg`Footnote ${{ number: visibleNumber }} has no definition`)
          : this.messages()(msg`Go to footnote ${{ number: visibleNumber }}`),
      );
      if (entry?.definitionPosition == null) this.marker.removeAttribute("aria-describedby");
      else this.marker.setAttribute("aria-describedby", scientMarkdownFootnoteDefinitionId(label));
      this.dom.classList.toggle("is-missing", entry?.definitionPosition == null);
      return;
    }

    this.dom.id = scientMarkdownFootnoteDefinitionId(label);
    this.label.textContent = number === null || number === undefined ? "•" : `${number}.`;
    this.renderBacklinks(entry?.referencePositions.length ?? 0, label, number);
    this.syncField();
  }

  private renderBacklinks(
    referenceCount: number,
    label: string,
    number: number | null | undefined,
  ): void {
    this.dom.querySelector(".scient-markdown-footnote-backlinks")?.remove();
    if (referenceCount === 0) return;
    const backlinks = document.createElement("span");
    backlinks.className = "scient-markdown-footnote-backlinks";
    for (let index = 0; index < referenceCount; index += 1) {
      const backlink = document.createElement("button");
      backlink.type = "button";
      backlink.className = "scient-markdown-footnote-backlink";
      backlink.textContent = "↩";
      const tooltip = document.createElement("span");
      tooltip.className = "scient-markdown-footnote-backlink-tooltip";
      tooltip.textContent = this.messages()(msg("Back to text"));
      tooltip.setAttribute("aria-hidden", "true");
      backlink.append(tooltip);
      backlink.setAttribute(
        "aria-label",
        `Return to footnote ${number ?? ""} reference ${index + 1}`.replace("  ", " "),
      );
      backlink.setAttribute("aria-controls", scientMarkdownFootnoteReferenceId(label, index + 1));
      backlink.addEventListener("mousedown", (event) => event.preventDefault());
      backlink.addEventListener("click", () => this.navigateToReference(label, index));
      backlinks.append(backlink);
    }
    (this.sourceEditor ?? this.label).after(backlinks);
  }

  private navigateToDefinition(position: number): void {
    const dom = this.view.nodeDOM(position);
    if (!(dom instanceof HTMLElement)) return;
    dom.scrollIntoView?.({ block: "center" });
    dom.focus({ preventScroll: true });
  }

  /** Edits above a reference move it without renumbering, so its position is read on use. */
  private navigateToReference(label: string, index: number): void {
    const position = this.presentation().get(label)?.referencePositions[index];
    if (position === undefined) return;
    this.view.dispatch(
      this.view.state.tr
        .setSelection(NodeSelection.create(this.view.state.doc, position))
        .setMeta("addToHistory", false)
        .scrollIntoView(),
    );
    queueMicrotask(() => {
      const dom = this.view.nodeDOM(position);
      if (!(dom instanceof HTMLElement)) return;
      dom.scrollIntoView?.({ block: "center" });
      const marker = dom.querySelector<HTMLButtonElement>(".scient-markdown-footnote-marker");
      (marker ?? dom).focus({ preventScroll: true });
    });
  }
}

export function createScientReferenceNodeView(
  node: ProseMirrorNode,
  view: EditorView,
  getPos: () => number | undefined,
  messages: () => MessageResolver,
  registerFootnote?: ScientMarkdownFootnoteNodeViewRegistrar,
  openCitation?: ScientMarkdownCitationOpener,
): NodeView {
  return new ScientReferenceNodeView(node, view, getPos, messages, registerFootnote, openCitation);
}
