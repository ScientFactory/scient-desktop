import type { ExactSourcePatch } from "./sourceChange.ts";
import { DocumentSourcePatchError, type DocumentSourcePatch } from "./sourcePatch.ts";
import { SourceText } from "./sourceText.ts";

/**
 * One edit in an editor that shows every line break as `\n` (Pierre and other
 * single-line-ending editors). Offsets are in that normalized text, all
 * relative to the text before the change.
 */
export interface NormalizedSourceEdit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

const LINE_BREAKS = /\r\n|\r|\n/gu;

/** `text` with every CRLF and lone CR written as `\n`. */
export function normalizeSourceLineBreaks(text: string): string {
  return text.includes("\r") ? text.replace(/\r\n?/gu, "\n") : text;
}

function textOf(source: SourceText | string): SourceText {
  return typeof source === "string" ? SourceText.from(source) : source;
}

/** The character at `offset`, or "" outside the text. */
function charAt(text: SourceText, offset: number): string {
  return offset < 0 || offset >= text.length ? "" : text.slice(offset, offset + 1);
}

/** Source offset of a normalized offset; never splits a CRLF. */
export function sourceOffsetOfNormalized(source: SourceText | string, normalized: number): number {
  return textOf(source).sourceOffset(normalized);
}

/** Normalized offset (each CRLF one `\n`) of an exact source offset. */
export function normalizedOffsetOfSource(source: SourceText | string, offset: number): number {
  return textOf(source).normalizedOffset(offset);
}

/**
 * Exact source patches for edits made in a normalized view of `source`.
 * Untouched endings keep their bytes; an inserted break takes its line's ending.
 * A lone CR never joins a following LF: that break is written as CRLF instead.
 */
export function sourcePatchesFromNormalizedEdits(
  source: SourceText | string,
  edits: ReadonlyArray<NormalizedSourceEdit>,
): DocumentSourcePatch[] {
  const text = textOf(source);
  const ordered = edits.toSorted((left, right) => left.start - right.start || left.end - right.end);
  // Touching edits become one, so every seam below is against untouched text.
  const joined: NormalizedSourceEdit[] = [];
  for (const edit of ordered) {
    if (
      !Number.isInteger(edit.start) ||
      !Number.isInteger(edit.end) ||
      edit.start < 0 ||
      edit.end < edit.start ||
      edit.end > text.normalizedLength
    )
      throw new DocumentSourcePatchError(
        "bounds",
        `Editor change [${edit.start}, ${edit.end}) is outside the displayed text.`,
      );
    const previous = joined.at(-1);
    if (previous !== undefined && edit.start < previous.end)
      throw new DocumentSourcePatchError("overlap", "Editor changes overlap.");
    // Each edit's breaks count on their own: a CR ending one never joins an LF starting the next.
    const inserted = edit.text.replace(LINE_BREAKS, "\n");
    if (previous !== undefined && edit.start === previous.end)
      joined[joined.length - 1] = {
        start: previous.start,
        end: edit.end,
        text: previous.text + inserted,
      };
    else joined.push({ start: edit.start, end: edit.end, text: inserted });
  }
  const patches: DocumentSourcePatch[] = [];
  for (const edit of joined) {
    const start = text.sourceOffset(edit.start);
    const end = text.sourceOffset(edit.end);
    const ending = text.insertionLineEnding(text.lineOf(start));
    let replacement = ending === "\n" ? edit.text : edit.text.replaceAll("\n", ending);
    const before = charAt(text, start - 1);
    const after = charAt(text, end);
    if (replacement === "") {
      // Deleting what separated a lone CR from an LF: both breaks stay.
      if (before === "\r" && after === "\n") replacement = "\r";
    } else {
      if (before === "\r" && replacement.startsWith("\n")) replacement = "\r" + replacement;
      if (after === "\n" && replacement.endsWith("\r")) replacement += "\n";
    }
    const expected = text.slice(start, end);
    if (expected === "" && replacement === "") continue;
    patches.push({ start, end, replacement, expected });
  }
  return patches;
}

/**
 * The same change, for an editor that shows `source` with every line break as
 * `\n`. A patch whose edge would join or split a CRLF in either version is
 * widened by that CR or LF, so the editor's line count stays equal to the
 * source's. Patches that widening brings together are reported as one edit.
 */
export function normalizedEditsFromSourcePatches(
  source: SourceText | string,
  patches: ReadonlyArray<ExactSourcePatch>,
): NormalizedSourceEdit[] {
  const text = textOf(source);
  const at = (offset: number) => charAt(text, offset);
  const groups: { start: number; end: number; replacement: string }[] = [];
  for (const patch of patches) {
    let group = { start: patch.start, end: patch.end, replacement: patch.replacement };
    for (;;) {
      const previous = groups.at(-1);
      if (previous !== undefined && group.start <= previous.end) {
        groups.pop();
        group = {
          start: previous.start,
          end: Math.max(previous.end, group.end),
          replacement:
            previous.replacement + text.slice(previous.end, group.start) + group.replacement,
        };
      }
      // The characters on each side of both edges, before and after the change.
      const { start, end, replacement } = group;
      const firstAfter = replacement === "" ? at(end) : replacement[0];
      const lastAfter = replacement === "" ? at(start - 1) : replacement.at(-1);
      if (at(start - 1) === "\r" && (at(start) === "\n" || firstAfter === "\n")) {
        group = { start: start - 1, end, replacement: "\r" + replacement };
        continue;
      }
      if (at(end) === "\n" && (at(end - 1) === "\r" || lastAfter === "\r")) {
        group = { start, end: end + 1, replacement: replacement + "\n" };
        continue;
      }
      break;
    }
    groups.push(group);
  }
  return groups.map((group) => ({
    start: text.normalizedOffset(group.start),
    end: text.normalizedOffset(group.end),
    text: normalizeSourceLineBreaks(group.replacement),
  }));
}
