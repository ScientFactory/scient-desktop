import type { DocumentHistoryMode } from "./documentHistory.ts";
import type { DocumentSelection, DocumentSourceChange } from "./sourceChange.ts";

/** One exact replacement of a range of a document's source. */
export interface DocumentSourcePatch {
  /** Inclusive UTF-16 source offset, as used by String#slice. Never a byte offset. */
  readonly start: number;
  /** Exclusive UTF-16 source offset. Equal to `start` for an insertion. */
  readonly end: number;
  readonly replacement: string;
  /**
   * Expected range text guards only that range; it cannot detect moved insertion context. Use
   * basedOnVersion to establish whole-source identity.
   */
  readonly expected?: string;
}

/** Why a set of patches was refused. The source is never partly patched. */
export type DocumentSourcePatchProblem =
  | "offset"
  | "bounds"
  | "overlap"
  | "surrogate"
  | "crlf"
  | "stale";

// oxlint-disable-next-line effecttsgo/extends-native-error -- @scientfactory/scient-document has no Effect runtime; callers branch on instanceof and problem.
export class DocumentSourcePatchError extends Error {
  readonly problem: DocumentSourcePatchProblem;
  constructor(problem: DocumentSourcePatchProblem, message: string) {
    super(message);
    this.name = "DocumentSourcePatchError";
    this.problem = problem;
  }
}

function assertSafeBoundary(source: string, offset: number): void {
  if (offset <= 0 || offset >= source.length) return;
  const previous = source.charCodeAt(offset - 1);
  const current = source.charCodeAt(offset);
  const splitsSurrogatePair =
    previous >= 0xd800 && previous <= 0xdbff && current >= 0xdc00 && current <= 0xdfff;
  if (splitsSurrogatePair) {
    throw new DocumentSourcePatchError(
      "surrogate",
      `Source patch boundary ${offset} splits a Unicode surrogate pair.`,
    );
  }
  if (source[offset - 1] === "\r" && source[offset] === "\n") {
    throw new DocumentSourcePatchError(
      "crlf",
      `Source patch boundary ${offset} splits a CRLF line ending.`,
    );
  }
}

/** Validate and order a plan without allocating a replacement document. */
export function validateDocumentSourcePatches(
  source: string,
  patches: ReadonlyArray<DocumentSourcePatch>,
): ReadonlyArray<DocumentSourcePatch> {
  const ordered = patches.toSorted(
    (left, right) => left.start - right.start || left.end - right.end,
  );
  let previousEnd = 0;
  for (const [index, patch] of ordered.entries()) {
    if (!Number.isInteger(patch.start) || !Number.isInteger(patch.end)) {
      throw new DocumentSourcePatchError("offset", "Source patch offsets must be integers.");
    }
    if (patch.start < 0 || patch.end < patch.start || patch.end > source.length) {
      throw new DocumentSourcePatchError(
        "bounds",
        `Source patch [${patch.start}, ${patch.end}) is outside the source.`,
      );
    }
    if (index > 0 && patch.start < previousEnd) {
      throw new DocumentSourcePatchError("overlap", "Source patches overlap.");
    }
    assertSafeBoundary(source, patch.start);
    assertSafeBoundary(source, patch.end);
    if (patch.expected !== undefined && source.slice(patch.start, patch.end) !== patch.expected) {
      throw new DocumentSourcePatchError(
        "stale",
        `Source patch [${patch.start}, ${patch.end}) was planned against different text.`,
      );
    }
    previousEnd = patch.end;
  }
  return ordered;
}

/**
 * Apply exact source patches, all or none. Callers first constrain the ranges
 * to their source ownership. Equal-offset insertions keep their input order
 * and precede a replacement starting at the same offset.
 */
export function applyDocumentSourcePatches(
  source: string,
  patches: ReadonlyArray<DocumentSourcePatch>,
): string {
  const ordered = validateDocumentSourcePatches(source, patches);

  let cursor = 0;
  let output = "";
  for (const patch of ordered) {
    output += source.slice(cursor, patch.start);
    output += patch.replacement;
    cursor = patch.end;
  }
  return output + source.slice(cursor);
}

/**
 * One planned change to one file, handed from a format's planner to the
 * document's persistence owner. The planner decides which ranges the edit
 * owns; the owner decides whether the plan still fits the working source.
 */
export interface DocumentSourceEdit extends DocumentChangeOptions {
  /**
   * `editVersion` of the working source the patches were planned against. It
   * advances on every local edit and on every adopted or merged outside change,
   * and is meaningful only for the lifetime of the owner that issued it.
   */
  readonly basedOnVersion: number;
  readonly patches: ReadonlyArray<DocumentSourcePatch>;
}

/** How a local change is attributed and grouped in the document's one undo history. */
export interface DocumentChangeOptions {
  /** Which view or tool made the change, e.g. "source" or "rendered". Default "edit". */
  readonly origin?: string;
  /** See `DocumentHistoryMode`. Default "auto". */
  readonly history?: DocumentHistoryMode;
  /** Selection before the change, in source offsets of the text before it. */
  readonly selectionBefore?: DocumentSelection;
  /** Selection after the change, in source offsets of the text after it. */
  readonly selectionAfter?: DocumentSelection;
}

export type DocumentSourceEditOutcome =
  | {
      readonly accepted: true;
      /** The working source's `editVersion` after the edit. */
      readonly version: number;
      /** The exact change recorded, or null when the edit changed nothing. */
      readonly change: DocumentSourceChange | null;
    }
  | {
      readonly accepted: false;
      /**
       * `version`: the working source moved since the plan was made.
       * `unavailable`: the owner cannot take edits now (disposed, or held for a rename).
       * Otherwise the patch problem. In every case the working source is unchanged.
       */
      readonly reason: "version" | "unavailable" | DocumentSourcePatchProblem;
    };
