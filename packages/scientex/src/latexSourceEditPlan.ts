import {
  validateDocumentSourcePatches,
  type DocumentSourcePatch,
} from "@scientfactory/scient-document/patches";

/**
 * New text with the line end of the file it goes into. The writer reads the assembled paper, which
 * looks like CRLF as soon as one of its files is.
 */
export function withFileLineEnds(contents: string, text: string): string {
  return contents.includes("\n") && !contents.includes("\r\n")
    ? text.replaceAll("\r\n", "\n")
    : text;
}

/** Boundary inserts name the side they own; synthetic project text has no owner. */
export interface LatexOwnedSourcePatch extends DocumentSourcePatch {
  readonly insertionAffinity?: "before" | "after";
}

/** Original-coordinate edits produced by the format adapter, before physical-file routing. */
export interface LatexSourceEdit {
  readonly source: string;
  readonly patches: readonly LatexOwnedSourcePatch[];
  /** A replay restores the file's exact prior bytes, including mixed line endings. */
  readonly preserveLineEndings?: true;
  /** One explicit, untrimmed selection. Insert at its leading physical byte and
   * delete the remaining selected bytes without deleting include directives. */
  readonly projectSelection?: true;
  readonly root?: {
    readonly source: string;
    readonly patches: readonly DocumentSourcePatch[];
  };
  /** Session-history inverses already know their physical owner; never remap by appearance. */
  readonly physical?: readonly {
    readonly path: string;
    readonly documentId: string;
    readonly source: string;
    readonly patches: readonly DocumentSourcePatch[];
  }[];
}

/** A disposable rendering snapshot, freshly bound to the mounted source owners. */
export interface LatexEditorSourceSnapshot {
  readonly id: string;
  readonly source: string;
  readonly setupSource: string;
  readonly rootSource?: string | null;
}

export interface LatexVisualEditRequest {
  readonly snapshot: LatexEditorSourceSnapshot;
  readonly edit: LatexSourceEdit;
  /** Check the assembled paper and its actual includes before any project file is written. */
  readonly acceptsProjection?: (source: string, setupSource: string) => boolean;
  /** A paragraph edited within one literal prose field. Never authorizes a write. */
  readonly paragraph?: { readonly from: number; readonly to: number };
  /** Extra assertion for a known live field. Never a substitute for planning. */
  readonly expectedTarget?: {
    readonly path: string;
    readonly documentId: string;
    readonly revision: string;
    readonly editVersion: number;
    readonly occurrence: number;
    readonly start: number;
    readonly end: number;
  };
  /**
   * The editor's own suggestion, such as a typed prefix's conversion. A refusal leaves the
   * writer's text as it is and is not an error to show.
   */
  readonly quiet?: boolean;
}

export type LatexVisualEditOutcome =
  | {
      readonly accepted: true;
      readonly reusedAssembly?: boolean;
      readonly snapshot: LatexEditorSourceSnapshot;
      /** A synchronous listener may already have superseded the accepted edit. */
      readonly inverseEdit: LatexSourceEdit | null;
    }
  | { readonly accepted: false; readonly reason: string };
let nextSnapshot = 0;

export function createLatexEditorSourceSnapshot(
  source: string,
  rootSource?: string | null,
  setupSource = rootSource ?? source,
): LatexEditorSourceSnapshot {
  return {
    id: `latex-source-${++nextSnapshot}`,
    source,
    setupSource,
    ...(rootSource === undefined ? {} : { rootSource }),
  };
}

const letter = (code: number) => (code >= 65 && code <= 90) || (code >= 97 && code <= 122);

/** Back up to the command's backslash only when the offset splits its name. */
export function latexCommandBoundaryBefore(source: string, offset: number): number {
  let start = offset;
  while (start > 0 && letter(source.charCodeAt(start - 1))) start--;
  let slashes = 0;
  while (start - slashes > 0 && source[start - slashes - 1] === "\\") slashes++;
  return slashes % 2 === 1 && (start === offset || letter(source.charCodeAt(offset)))
    ? start - 1
    : offset;
}

function safeBoundary(source: string, offset: number): boolean {
  if (offset <= 0 || offset >= source.length) return true;
  const before = source.charCodeAt(offset - 1);
  const after = source.charCodeAt(offset);
  return !(
    (before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) ||
    (before === 13 && after === 10) ||
    latexCommandBoundaryBefore(source, offset) !== offset
  );
}

/**
 * Minimize a replacement only inside a range the producer already owns. Never infer its file.
 * `tail` counts the characters after the caret. Typing a letter next to the same letter reads
 * as an insertion on either side of it, and only the caret tells which one the writer made.
 */
export function latexOwnedSourcePatch(
  source: string,
  from: number,
  to: number,
  replacement: string,
  insertionAffinity?: LatexOwnedSourcePatch["insertionAffinity"],
  tail?: number,
): LatexOwnedSourcePatch | null {
  if (
    !Number.isInteger(from) ||
    !Number.isInteger(to) ||
    from < 0 ||
    to < from ||
    to > source.length
  )
    throw new RangeError("Invalid owned LaTeX source range");
  const original = source.slice(from, to);
  if (original === replacement) return null;
  const kept =
    tail !== undefined &&
    Number.isInteger(tail) &&
    tail >= 0 &&
    tail <= replacement.length &&
    original.endsWith(replacement.slice(replacement.length - tail))
      ? tail
      : undefined;
  const limit = Math.min(original.length, replacement.length) - (kept ?? 0);
  let prefix = 0;
  while (prefix < limit && original[prefix] === replacement[prefix]) prefix += 1;
  while (prefix > 0 && (!safeBoundary(original, prefix) || !safeBoundary(replacement, prefix)))
    prefix -= 1;
  let suffix = kept ?? 0;
  while (
    kept === undefined &&
    suffix < original.length - prefix &&
    suffix < replacement.length - prefix &&
    original[original.length - suffix - 1] === replacement[replacement.length - suffix - 1]
  )
    suffix += 1;
  while (
    suffix > 0 &&
    (!safeBoundary(original, original.length - suffix) ||
      !safeBoundary(replacement, replacement.length - suffix))
  )
    suffix -= 1;
  const start = from + prefix;
  const end = to - suffix;
  const affinity =
    insertionAffinity ?? (from === to ? undefined : start === from ? "after" : "before");
  return {
    start,
    end,
    expected: original.slice(prefix, original.length - suffix),
    replacement: replacement.slice(prefix, replacement.length - suffix),
    ...(start === end && affinity ? { insertionAffinity: affinity } : {}),
  };
}

/** Exact native inverse in the post-edit coordinate space, including equal-offset insertions. */
export function invertLatexSourcePatches(
  source: string,
  patches: readonly DocumentSourcePatch[],
): readonly LatexOwnedSourcePatch[] {
  let delta = 0;
  return validateDocumentSourcePatches(source, patches).map((patch) => {
    const start = patch.start + delta;
    delta += patch.replacement.length - (patch.end - patch.start);
    return {
      start,
      end: start + patch.replacement.length,
      expected: patch.replacement,
      replacement: source.slice(patch.start, patch.end),
      ...(patch.replacement.length === 0
        ? { insertionAffinity: start === 0 ? ("after" as const) : ("before" as const) }
        : {}),
    };
  });
}
