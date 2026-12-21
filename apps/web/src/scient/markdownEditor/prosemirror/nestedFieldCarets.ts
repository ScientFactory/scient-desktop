import type { Node as ProseMirrorNode } from "prosemirror-model";
import { NodeSelection } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";

import {
  nestedFieldContaining,
  nestedFieldOf,
  type ScientNestedField,
  type ScientNestedFieldSelection,
} from "../nodes/nestedField";
import {
  alignFieldText,
  captionFieldSourceOffsets,
  fieldOffsetForSourceOffset,
  fieldText,
  mathFieldSourceOffsets,
  type SourceOffsets,
} from "./nestedFieldSource";
import { scientMarkdownTransactionOriginKey } from "./plugins";

/** The part of the session the carets read: the source and its mapping to the document. */
export interface NestedFieldSourceMap {
  readonly session: { readonly draftSource: string };
  sourceSelectionForDocumentSelection(
    anchor: number,
    head: number,
  ): { readonly anchor: number; readonly head: number } | null;
  documentSelectionForSourceSelection(
    anchor: number,
    head: number,
  ): { readonly anchor: number; readonly head: number } | null;
}

interface SourceSelection {
  readonly anchor: number;
  readonly head: number;
}

/** Where a node's field text is written: each boundary's offset, and the span that maps to it. */
interface FieldSource {
  readonly text: string;
  readonly offsets: SourceOffsets;
  /** Source selections from `from` to `to` (inclusive) are inside the field. */
  readonly from: number;
  readonly to: number;
}

const ATOM_FIELDS = new Set(["inline_math", "display_math", "image"]);

/**
 * The caret between Source and a nested field (TeX, code, a caption). The field last worked in
 * gives Source its selection, also after focus left for a toolbar; a source selection inside a
 * field's text selects its node and the field's text without focus, for the next `focus()`.
 */
export class ScientNestedFieldCarets {
  private last: ScientNestedField | null = null;
  private handoff: ScientNestedField | null = null;

  constructor(private readonly map: NestedFieldSourceMap) {}

  /** For a `focusin` listener on the editor: focus elsewhere in it ends working in a field. */
  track(event: FocusEvent, root: Element): void {
    this.last = nestedFieldContaining(event.target, root);
  }

  forgetHandoff(): void {
    this.handoff = null;
  }

  /** The source selection for the field the writer is working in, or null. */
  capture(view: EditorView): SourceSelection | null {
    const field = this.last;
    if (!field?.element.isConnected) return null;
    const { selection } = view.state;
    // Working in the field selects its node; anything else moved the selection on since.
    if (!(selection instanceof NodeSelection) || selection.from !== field.position()) return null;
    const located = this.locate(selection.from, selection.node);
    const current = field.selection();
    if (!located || !current || field.text() !== located.text) return null;
    const anchor = located.offsets[current.anchor];
    const head = located.offsets[current.head];
    return anchor === undefined || head === undefined ? null : { anchor, head };
  }

  /**
   * Opens the field a source selection lies inside, with the same selection. True when it
   * handled the selection; false, changing nothing, when no field holds it.
   */
  place(view: EditorView, source: SourceSelection): boolean {
    const low = Math.min(source.anchor, source.head);
    const high = Math.max(source.anchor, source.head);
    const mapped = this.map.documentSelectionForSourceSelection(source.anchor, source.head);
    if (!mapped) return false;
    const doc = view.state.doc;
    const clamp = (position: number) => Math.max(0, Math.min(position, doc.content.size));
    const $near = doc.resolve(clamp(Math.min(mapped.anchor, mapped.head)));
    const backward = source.anchor > source.head;

    // Code is text in the document: the parser maps into it, and nothing else holds it there.
    if ($near.parent.type.name === "code_block") {
      const position = $near.before();
      const node = $near.parent;
      const end = position + node.nodeSize - 1;
      if (Math.max(mapped.anchor, mapped.head) > end) return false;
      const located = this.locate(position, node);
      // Unverified code (an indented fence) opens at its start rather than at a guess.
      const from = located ? fieldOffsetForSourceOffset(located.offsets, low) : 0;
      const to = located ? fieldOffsetForSourceOffset(located.offsets, high) : 0;
      return this.open(
        view,
        position,
        backward ? { anchor: to, head: from } : { anchor: from, head: to },
        true,
      );
    }

    const candidates: number[] = [];
    if ($near.nodeAfter && ATOM_FIELDS.has($near.nodeAfter.type.name)) candidates.push($near.pos);
    if ($near.nodeBefore && ATOM_FIELDS.has($near.nodeBefore.type.name))
      candidates.push($near.pos - $near.nodeBefore.nodeSize);
    for (const position of candidates) {
      const located = this.locate(position, doc.nodeAt(position)!);
      if (!located || low < located.from || high > located.to) continue;
      const from = fieldOffsetForSourceOffset(located.offsets, low);
      const to = fieldOffsetForSourceOffset(located.offsets, high);
      if (
        this.open(
          view,
          position,
          backward ? { anchor: to, head: from } : { anchor: from, head: to },
          false,
        )
      )
        return true;
    }
    return false;
  }

  /** Focuses the field `place` opened, if its node is still selected. False otherwise. */
  focusHandoff(view: EditorView): boolean {
    const field = this.handoff;
    this.handoff = null;
    if (!field?.element.isConnected || field.text() === null) return false;
    const { selection } = view.state;
    if (!(selection instanceof NodeSelection) || selection.from !== field.position()) return false;
    field.focus();
    return true;
  }

  /**
   * Selects the node at `position` and puts the field's selection. A code block is selected even
   * when its field cannot open (a card): a caret hidden inside its code would take the next key.
   */
  private open(
    view: EditorView,
    position: number,
    selection: ScientNestedFieldSelection,
    selectAnyway: boolean,
  ): boolean {
    const selectNode = () => {
      const current = view.state.selection;
      if (current instanceof NodeSelection && current.from === position) return;
      view.dispatch(
        view.state.tr
          .setSelection(NodeSelection.create(view.state.doc, position))
          .setMeta(scientMarkdownTransactionOriginKey, "system")
          .setMeta("addToHistory", false),
      );
    };
    const field = nestedFieldOf(view.nodeDOM(position));
    if (!field?.place(selection, selectNode)) {
      if (!selectAnyway) return false;
      selectNode();
      return true;
    }
    this.last = field;
    this.handoff = field;
    return true;
  }

  /** Where the field text of the node at `position` is written, or null when not exactly. */
  private locate(position: number, node: ProseMirrorNode): FieldSource | null {
    const source = this.map.session.draftSource;
    if (node.type.name === "code_block") {
      const start = this.map.sourceSelectionForDocumentSelection(position + 1, position + 1);
      const inner = position + node.nodeSize - 1;
      const end = this.map.sourceSelectionForDocumentSelection(inner, inner);
      if (!start || !end) return null;
      const text = fieldText(node.textContent);
      const offsets = alignFieldText(source, start.head, end.head, text);
      return offsets ? { text, offsets, from: start.head, to: end.head } : null;
    }
    const span = this.map.sourceSelectionForDocumentSelection(position, position + node.nodeSize);
    if (!span) return null;
    const from = Math.min(span.anchor, span.head);
    const to = Math.max(span.anchor, span.head);
    if (node.type.name === "image") {
      const text = fieldText(String(node.attrs.title ?? ""));
      const offsets = captionFieldSourceOffsets(source, from, to, text);
      return offsets ? { text, offsets, from: offsets[0]!, to: offsets.at(-1)! } : null;
    }
    if (node.type.name === "inline_math" || node.type.name === "display_math") {
      const text = fieldText(String(node.attrs.tex));
      const offsets = mathFieldSourceOffsets(source, from, to, text);
      // Anywhere between the delimiters; the delimiters' edges are the text around it.
      return offsets ? { text, offsets, from: from + 1, to: to - 1 } : null;
    }
    return null;
  }
}
