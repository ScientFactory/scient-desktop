import { sourceStringChange } from "@scientfactory/scient-document";
import type { Node as ProseMirrorNode } from "prosemirror-model";
import { NodeSelection, TextSelection } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";

import {
  nestedFieldContaining,
  nestedFieldOf,
  selectTextareaRange,
  textareaSelection,
  type ScientNestedField,
  type ScientNestedFieldSelection,
  type TextField,
} from "../nodes/nestedField";
import {
  alignFieldText,
  captionFieldSpan,
  fieldOffsetForSourceOffset,
  fieldText,
  mathFieldSpan,
  sourceOffsetForFieldOffset,
  type FieldSpan,
} from "./nestedFieldSource";
import { scientMarkdownTransactionOriginKey } from "./plugins";

/** The part of the session the carets read: the source and its mapping to the document. */
interface NestedFieldSourceMap {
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

/** A replacement of `start`…`end` in the source before a change. */
interface SourcePatch {
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
}

/**
 * A source offset after non-overlapping patches; one at an insertion stays before it unless
 * `after`, one inside a replaced range goes to its start.
 */
function mapSourceOffset(
  offset: number,
  patches: ReadonlyArray<SourcePatch>,
  after: boolean,
): number {
  let shift = 0;
  for (const patch of [...patches].sort((a, b) => a.start - b.start)) {
    if (offset < patch.start || (offset === patch.start && !(after && patch.end === offset))) break;
    if (offset < patch.end) return patch.start + shift;
    shift += patch.replacement.length - (patch.end - patch.start);
  }
  return offset + shift;
}

/** A selection after patches. Text put right before it stays out, or typing would replace it. */
function mapSourceSelection(
  { anchor, head }: SourceSelection,
  patches: ReadonlyArray<SourcePatch>,
): SourceSelection {
  return {
    anchor: mapSourceOffset(anchor, patches, anchor < head),
    head: mapSourceOffset(head, patches, head < anchor),
  };
}

/** A field's selection after its text changed from `before` to `after`, placed as in the source. */
export function mapFieldSelection(
  before: string,
  after: string,
  selection: ScientNestedFieldSelection,
): ScientNestedFieldSelection {
  const { start, end, afterEnd } = sourceStringChange(before, after);
  return mapSourceSelection(selection, [{ start, end, replacement: after.slice(start, afterEnd) }]);
}

/** Replaces a field's text, mapping a focused field's selection through the change. */
export function replaceFieldText(field: TextField, next: string): void {
  if (field.value === next) return;
  const previous = field.value;
  const selection = field === field.ownerDocument.activeElement ? textareaSelection(field) : null;
  field.value = next;
  if (selection) selectTextareaRange(field, mapFieldSelection(previous, next, selection));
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

/**
 * The node's text became `current` while an input method held the field, which still shows an
 * edit of `base`: only the writer's own edit goes onto the new text, never the old text around it.
 */
export function rebaseFieldText(field: TextField, base: string, current: string): void {
  const typed = field.value;
  if (base === current || typed === current) return;
  if (typed === base) {
    replaceFieldText(field, current);
    return;
  }
  const { value, caret } = rebaseFieldEdit(base, typed, current);
  field.value = value;
  field.setSelectionRange(caret, caret);
}

/** Where a node's field text is written, and the source selections that map into it. */
interface FieldSource {
  readonly text: string;
  readonly span: FieldSpan;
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
    const inField = (offset: number) => offset >= 0 && offset <= located.span.length;
    if (!inField(current.anchor) || !inField(current.head)) return null;
    const source = this.map.session.draftSource;
    return {
      anchor: sourceOffsetForFieldOffset(source, located.span, current.anchor),
      head: sourceOffsetForFieldOffset(source, located.span, current.head),
    };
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
      const from = located ? this.fieldOffset(located, low) : 0;
      const to = located ? this.fieldOffset(located, high) : 0;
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
      const from = this.fieldOffset(located, low);
      const to = this.fieldOffset(located, high);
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

  /** `capture`, while the field has focus. */
  captureFocused(view: EditorView): SourceSelection | null {
    const focused = nestedFieldContaining(view.root.activeElement, view.dom);
    return focused !== null && focused === this.last ? this.capture(view) : null;
  }

  /**
   * After an outside change: if it rebuilt, closed or deselected the field the writer was typing
   * in, they go on in the field now holding their caret, mapped through the change, or in the
   * editor there. Focus alone does not tell: a field kept in place stays focused when its block's
   * new content dropped the selection, or when the change hid it.
   */
  keepWorking(
    view: EditorView,
    before: SourceSelection,
    patches: ReadonlyArray<SourcePatch>,
  ): void {
    if (this.captureFocused(view)) return;
    const source = mapSourceSelection(before, patches);
    this.handoff = null;
    if (this.place(view, source) && this.focusHandoff(view)) return;
    const mapped = this.map.documentSelectionForSourceSelection(source.anchor, source.head);
    if (mapped) {
      const doc = view.state.doc;
      const clamp = (position: number) => Math.max(0, Math.min(position, doc.content.size));
      view.dispatch(
        view.state.tr
          .setSelection(
            TextSelection.between(
              doc.resolve(clamp(mapped.anchor)),
              doc.resolve(clamp(mapped.head)),
            ),
          )
          .setMeta(scientMarkdownTransactionOriginKey, "system")
          .setMeta("addToHistory", false),
      );
    }
    view.focus();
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

  private fieldOffset(located: FieldSource, sourceOffset: number): number {
    return fieldOffsetForSourceOffset(this.map.session.draftSource, located.span, sourceOffset);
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
      const span = alignFieldText(source, start.head, end.head, text);
      return span ? { text, span, from: span.from, to: span.to } : null;
    }
    const span = this.map.sourceSelectionForDocumentSelection(position, position + node.nodeSize);
    if (!span) return null;
    const from = Math.min(span.anchor, span.head);
    const to = Math.max(span.anchor, span.head);
    if (node.type.name === "image") {
      const text = fieldText(String(node.attrs.title ?? ""));
      const span = captionFieldSpan(source, from, to, text);
      return span ? { text, span, from: span.from, to: span.to } : null;
    }
    if (node.type.name === "inline_math" || node.type.name === "display_math") {
      const text = fieldText(String(node.attrs.tex));
      const span = mathFieldSpan(source, from, to, text);
      // Anywhere between the delimiters; the delimiters' edges are the text around it.
      return span ? { text, span, from: from + 1, to: to - 1 } : null;
    }
    return null;
  }
}
