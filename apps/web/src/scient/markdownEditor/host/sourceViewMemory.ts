import type { EditorSelection, EditorViewState } from "@pierre/diffs/edit";
import {
  mapSourceOffset,
  type ExactSourcePatch,
  type SourceText,
} from "@scientfactory/scient-document";

import { createPositionMemory } from "~/components/files/previewPosition";

import type { MarkdownPersistenceLease } from "../persistence/markdownPersistenceRegistry";
import { leaseSharesHistory } from "./sharedHistoryLease";
import { pierreForm, pierrePosition, sourceOffsetOfPierrePosition } from "./sourceLineEndings";

/**
 * A paired Source view's carets when it closed, never its text (the document keeps that; the panel
 * keeps the scroll). Same text: every caret back. Changed text: one collapsed caret, mapped through
 * the change log when its starting text matches the stored fingerprint, else at its line and column.
 */
interface SourceViewEditor {
  getText(): string;
  getViewState(): EditorViewState;
}

interface RememberedSourceView {
  readonly state: EditorViewState;
  /** The document version and a fingerprint of its source when the view closed. */
  readonly version: number;
  readonly length: number;
  readonly hash: number;
  /** Source offset of the primary caret (the last selection's moving end). */
  readonly caret: number | null;
}

/** Null: the view closed on something other than the document's source. */
const remembered = createPositionMemory<RememberedSourceView | null>();

/** Two FNV-1a variants over UTF-16 units, folded into 53 bits. */
class TextHash {
  private first = 0x811c9dc5;
  private second = 0x01000193;
  add(text: string, start = 0, end = text.length): this {
    for (let index = start; index < end; index += 1) {
      const code = text.charCodeAt(index);
      this.first = Math.imul(this.first ^ code, 0x01000193);
      this.second = Math.imul(this.second ^ code, 0x5bd1e995);
    }
    return this;
  }
  value(): number {
    return (this.first >>> 0) * 0x200000 + (this.second >>> 11);
  }
}

/** The fingerprint of the text `patches` were applied to, read from the text they made. */
function hashBefore(after: string, patches: ReadonlyArray<ExactSourcePatch>): number {
  const hash = new TextHash();
  let cursor = 0;
  let delta = 0;
  for (const patch of patches) {
    const start = patch.start + delta;
    hash.add(after, cursor, start).add(patch.removed);
    cursor = start + patch.replacement.length;
    delta += patch.replacement.length - (patch.end - patch.start);
  }
  return hash.add(after, cursor).value();
}

function caretOf(selection: EditorSelection) {
  return selection.direction === -1 ? selection.start : selection.end;
}

/** `position` moved inside `text`: last line at most, end of its line at most. */
function clampedPosition(
  text: SourceText,
  source: string,
  position: { line: number; character: number },
) {
  const line = Math.min(Math.max(position.line, 0), text.lineCount - 1);
  const start = text.lineStart(line);
  const next = line + 1 < text.lineCount ? text.lineStart(line + 1) : text.length;
  const end = next - text.lineEndingOf(line).length;
  const offset = Math.min(start + Math.max(position.character, 0), end);
  // An outside edit can put a surrogate pair across the remembered column.
  const insidePair = (source.codePointAt(offset - 1) ?? 0) > 0xffff;
  return pierrePosition(text, insidePair ? offset + 1 : offset);
}

/**
 * Remembers `editor`'s carets for `documentId`, replacing what was kept before. Kept only while
 * the editor shows the document's source, so positions read in one fit the other.
 */
export function rememberSourceView(
  documentId: string,
  lease: MarkdownPersistenceLease,
  editor: SourceViewEditor,
): void {
  // A lease from older code (kept across a hot reload) has no change log to place carets with.
  if (!leaseSharesHistory(lease)) return;
  const { editVersion, draftSource } = lease.getSnapshot();
  const state = editor.getText() === pierreForm(draftSource) ? editor.getViewState() : null;
  const primary = state?.selections?.at(-1);
  const caret =
    primary === undefined
      ? null
      : sourceOffsetOfPierrePosition(lease.getDraftText(), caretOf(primary));
  remembered.set(
    documentId,
    state === null || (primary !== undefined && caret === null)
      ? null
      : {
          state,
          version: editVersion,
          length: draftSource.length,
          hash: new TextHash().add(draftSource).value(),
          caret,
        },
  );
}

/** What was remembered for `documentId`, placed in the document's source as it is now. */
export function rememberedSourceView(
  documentId: string,
  lease: MarkdownPersistenceLease,
): EditorViewState | null {
  if (!leaseSharesHistory(lease)) return null;
  const memory = remembered.get(documentId);
  if (memory === undefined || memory === null) return null;
  const { draftSource } = lease.getSnapshot();
  if (
    draftSource.length === memory.length &&
    new TextHash().add(draftSource).value() === memory.hash
  )
    return memory.state;
  const view = memory.state.view === undefined ? {} : { view: memory.state.view };
  const primary = memory.state.selections?.at(-1);
  if (primary === undefined || memory.caret === null) return view;
  const span = lease.getChangesSince(memory.version);
  const text = lease.getDraftText();
  const caret =
    span !== null && hashBefore(draftSource, span.patches) === memory.hash
      ? pierrePosition(text, mapSourceOffset(span.patches, memory.caret))
      : caretOf(primary);
  // Inside the text, and never between a CR and its LF.
  const placed = clampedPosition(text, draftSource, caret);
  return { selections: [{ start: placed, end: placed, direction: 0 }], ...view };
}
