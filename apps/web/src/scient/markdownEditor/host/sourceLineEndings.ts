import {
  applyDocumentSourcePatches,
  diffSourceLines,
  diffSourceWords,
  DocumentSourcePatchError,
  mapSourceOffset,
  mergeSourceText,
  normalizeSourceLineBreaks,
  sourcePatchesFromNormalizedEdits,
  type DocumentChangeOptions,
  type DocumentSelection,
  type DocumentSourcePatch,
  type SourceText,
} from "@scientfactory/scient-document";

/**
 * Pierre specifics of the shared line-ending policy (`@scientfactory/scient-document`
 * `lineEndings`). Pierre keeps every line break as `\n` inside its document, reports changes in
 * those normalized offsets, and writes one line ending (the file's first) on the way out.
 */

/** One change as the Pierre editor reports it: normalized offsets, before the change. */
export interface PierreChange {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/**
 * Exact patches for Pierre's changes to the source it shows, keeping untouched line endings
 * byte-for-byte. Null when the changes do not fit that source (the editor showed another one).
 */
export function sourcePatchesForPierreChanges(
  shown: SourceText,
  changes: ReadonlyArray<PierreChange>,
): DocumentSourcePatch[] | null {
  try {
    return sourcePatchesFromNormalizedEdits(
      shown,
      changes.map(({ start, end, text }) => ({ start, end, text })),
    );
  } catch (error) {
    if (error instanceof DocumentSourcePatchError) return null;
    throw error;
  }
}

/** `source` with every line break written as `ending`. */
export function pierreText(source: string, ending: string): string {
  const normalized = normalizeSourceLineBreaks(source);
  return ending === "\n" ? normalized : normalized.replaceAll("\n", ending);
}

/** The line ending Pierre writes for a text: its first one, or LF when it has no line break. */
export function pierreLineEnding(text: string): string {
  return /\r\n|\r|\n/u.exec(text)?.[0] ?? "\n";
}

/**
 * The text Pierre shows once it holds `source`. Pierre takes the first line ending of the text it
 * is given and writes it for every line, so a uniform source is shown as it is and a mixed one in
 * its first ending; the source keeps its own endings, and edits map back through it.
 */
export function pierreForm(source: string): string {
  return pierreText(source, pierreLineEnding(source));
}

/** Zero-based line and UTF-16 character of a source offset, as Pierre positions count. */
export function pierrePosition(
  text: SourceText,
  offset: number,
): { readonly line: number; readonly character: number } {
  const clamped = Math.max(0, Math.min(offset, text.length));
  const line = text.lineOf(clamped);
  return { line, character: clamped - text.lineStart(line) };
}

/** Source offset of a Pierre position, or null when it is outside the source. */
export function sourceOffsetOfPierrePosition(
  text: SourceText,
  position: { readonly line: number; readonly character: number },
): number | null {
  if (position.line < 0 || position.line >= text.lineCount || position.character < 0) return null;
  const start = text.lineStart(position.line);
  const next = position.line + 1 < text.lineCount ? text.lineStart(position.line + 1) : text.length;
  const contentEnd = next - text.lineEndingOf(position.line).length;
  return start + position.character > contentEnd ? null : start + position.character;
}

/**
 * Edits planned on `shown`, moved to where they belong in the newer `current`. Where both changed
 * the same text, an insertion goes after it and a replaced range that changed is kept.
 */
export function carrySourcePatches(
  patches: ReadonlyArray<DocumentSourcePatch>,
  shown: string,
  current: string,
): ReadonlyArray<DocumentSourcePatch> {
  const typed = applyDocumentSourcePatches(shown, patches);
  const merged = mergeSourceText(shown, typed, current, { insideWords: true });
  if (merged !== null) return diffSourceWords(current, merged);
  const newer = diffSourceLines(shown, current);
  return patches.map(({ start, end, replacement }) => {
    const from = mapSourceOffset(newer, start);
    const to = start === end ? from : mapSourceOffset(newer, end, -1);
    if (current.slice(from, to) === shown.slice(start, end))
      return { start: from, end: to, replacement };
    const after = mapSourceOffset(newer, end);
    return { start: after, end: after, replacement };
  });
}

/**
 * How one source edit sits in the document's undo history, in source offsets. Pierre reports the
 * change, not the caret around it: before it, the replaced range (a Backspace run leaves the caret
 * at its end); after it, the end of the last replacement, where typing and pasting leave it.
 */
export function sourceEditHistoryOptions(
  patches: ReadonlyArray<DocumentSourcePatch>,
  origin: "source" | "rendered" = "source",
): DocumentChangeOptions {
  const first = patches[0];
  const last = patches.at(-1);
  if (first === undefined || last === undefined) return { origin };
  const deletesOnly = patches.every((patch) => patch.replacement === "");
  const selectionBefore: DocumentSelection = deletesOnly
    ? { anchor: last.end, head: last.end }
    : { anchor: first.start, head: last.end };
  let shift = 0;
  for (const patch of patches.slice(0, -1))
    shift += patch.replacement.length - (patch.end - patch.start);
  const caret = last.start + shift + last.replacement.length;
  return { origin, selectionBefore, selectionAfter: { anchor: caret, head: caret } };
}
