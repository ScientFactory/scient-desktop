import {
  applyDocumentSourcePatches,
  validateDocumentSourcePatches,
  type DocumentSourcePatch,
} from "@scientfactory/scient-document";

import type { MarkdownRawBlock } from "./ledgerParse.ts";
import {
  cachedDollarLookahead,
  definitionIndexOf,
  dollarLookaheadOf,
  FRONT_MATTER_FENCE,
  FRONT_MATTER_KINDS,
  insideDollarLookahead,
  isBlankRange,
  lineEndOf,
  lineStartOf,
  parseWindow,
  rememberDollarLookahead,
  sameDefinitionSet,
  startsLikeFreshParse,
  windowDeclarations,
} from "./ledgerWindow.ts";
import {
  assembleMarkdownSourceLedger,
  markdownSourceLedgerState,
  mergeMarkdownDirectionRegions,
  type MarkdownSourceBlock,
  type MarkdownSourceLedger,
  type MarkdownSourceTextSpan,
} from "./sourceLedger.ts";

/** Which top-level blocks of the previous ledger were replaced, by index. */
export interface MarkdownLedgerChange {
  readonly from: number;
  readonly removed: number;
  readonly inserted: number;
}

export type MarkdownLedgerUpdate =
  | {
      readonly status: "incremental";
      readonly ledger: MarkdownSourceLedger;
      readonly change: MarkdownLedgerChange;
      /** Characters re-parsed to prove the result. */
      readonly parsedLength: number;
    }
  | {
      readonly status: "global";
      /**
       * Definitions can change inline parsing anywhere. An opening front matter marker
       * may depend on EOF. Both require checking the whole document.
       */
      readonly reason: "definitions" | "front-matter" | "window" | "unknown-ledger" | "patch";
    };

export interface MarkdownLedgerUpdateOptions {
  /**
   * Most characters one update may re-parse, redeclared definitions included, before it
   * reports `window`. Defaults to `INCREMENTAL_WINDOW_LENGTH`, a synchronous cost of a few
   * milliseconds; a caller parses larger changes off the main thread.
   */
  readonly maxWindowLength?: number;
}

/** Default re-parse budget of one update, in UTF-16 code units. */
export const INCREMENTAL_WINDOW_LENGTH = 8 * 1024;

let freshBlockSerial = 0;

/**
 * A block moved by an edit before it. The moved text spans are derived on first use, so an
 * edit near the start of a long document does not copy every later block's span list.
 * Do not spread these objects; read their fields.
 */
class ShiftedSourceBlock implements MarkdownSourceBlock {
  readonly id: string;
  readonly kind: MarkdownSourceBlock["kind"];
  readonly start: number;
  readonly contentEnd: number;
  readonly end: number;
  readonly source: string;
  readonly trailing: string;
  readonly logicalText: string;
  readonly nestedBlockKinds: ReadonlyArray<string>;
  readonly styleTags: ReadonlyArray<string> | "unreadable";
  declare readonly directionWrappedKind?: MarkdownSourceBlock["kind"];
  readonly base: MarkdownSourceBlock;
  readonly delta: number;
  #spans: ReadonlyArray<MarkdownSourceTextSpan> | undefined;

  constructor(base: MarkdownSourceBlock, delta: number) {
    this.base = base;
    this.delta = delta;
    this.id = base.id;
    this.kind = base.kind;
    this.start = base.start + delta;
    this.contentEnd = base.contentEnd + delta;
    this.end = base.end + delta;
    this.source = base.source;
    this.trailing = base.trailing;
    this.logicalText = base.logicalText;
    this.nestedBlockKinds = base.nestedBlockKinds;
    this.styleTags = base.styleTags;
    if (base.directionWrappedKind !== undefined) {
      (this as { directionWrappedKind?: MarkdownSourceBlock["kind"] }).directionWrappedKind =
        base.directionWrappedKind;
    }
  }

  get textSpans(): ReadonlyArray<MarkdownSourceTextSpan> {
    this.#spans ??= this.base.textSpans.map((span) => ({
      textStart: span.textStart,
      textEnd: span.textEnd,
      sourceStart: span.sourceStart + this.delta,
      sourceEnd: span.sourceEnd + this.delta,
      direct: span.direct,
    }));
    return this.#spans;
  }
}

function shiftBlock(block: MarkdownSourceBlock, delta: number): MarkdownSourceBlock {
  if (delta === 0) return block;
  const base = block instanceof ShiftedSourceBlock ? block.base : block;
  const total = (block instanceof ShiftedSourceBlock ? block.delta : 0) + delta;
  return total === 0 ? base : new ShiftedSourceBlock(base, total);
}

function shiftRaw(entry: MarkdownRawBlock, delta: number): MarkdownRawBlock {
  return delta === 0 ? entry : { block: shiftBlock(entry.block, delta), facts: entry.facts };
}

/** Index of the last block whose start is at or before `offset`, or -1. */
function lastStartingAtOrBefore(raw: ReadonlyArray<MarkdownRawBlock>, offset: number): number {
  let low = 0;
  let high = raw.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (raw[middle]!.block.start <= offset) {
      found = middle;
      low = middle + 1;
    } else high = middle - 1;
  }
  return found;
}

/** Index of the first block whose start is at or after `offset`, or `raw.length`. */
function firstStartingAtOrAfter(raw: ReadonlyArray<MarkdownRawBlock>, offset: number): number {
  let low = 0;
  let high = raw.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (raw[middle]!.block.start < offset) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Whether an edit leaves the file's front matter decision exactly as it was. */
function frontMatterUnaffected(
  oldSource: string,
  nextSource: string,
  raw: ReadonlyArray<MarkdownRawBlock>,
  editStart: number,
): boolean {
  if (!FRONT_MATTER_FENCE.test(oldSource) && !FRONT_MATTER_FENCE.test(nextSource)) return true;
  const first = raw[0]?.block;
  if (!first || !FRONT_MATTER_KINDS.has(first.kind)) return false;
  const after = oldSource.charCodeAt(first.contentEnd);
  // The closing fence line, with its line ending, is before the edit.
  return (after === 10 || after === 13) && editStart > first.contentEnd;
}

function sameShiftedBlock(
  before: MarkdownSourceBlock,
  after: MarkdownSourceBlock,
  delta: number,
): boolean {
  return (
    before.id === after.id &&
    before.kind === after.kind &&
    before.start + delta === after.start &&
    before.end + delta === after.end &&
    before.contentEnd + delta === after.contentEnd &&
    before.source === after.source &&
    before.trailing === after.trailing
  );
}

function mergedChange(
  before: ReadonlyArray<MarkdownSourceBlock>,
  after: ReadonlyArray<MarkdownSourceBlock>,
  delta: number,
): MarkdownLedgerChange {
  let from = 0;
  const limit = Math.min(before.length, after.length);
  while (from < limit && sameShiftedBlock(before[from]!, after[from]!, 0)) from += 1;
  let suffix = 0;
  while (
    suffix < limit - from &&
    sameShiftedBlock(before[before.length - 1 - suffix]!, after[after.length - 1 - suffix]!, delta)
  )
    suffix += 1;
  return { from, removed: before.length - from - suffix, inserted: after.length - from - suffix };
}

/**
 * Start one block early. Reuse the suffix only once a shifted block after a blank line
 * matches in kind and extent with the following line parsed. Definition changes invalidate
 * inline parsing even in distant blocks.
 */
export function updateMarkdownSourceLedger(
  previous: MarkdownSourceLedger,
  patches: ReadonlyArray<DocumentSourcePatch>,
  nextSource: string,
  options: MarkdownLedgerUpdateOptions = {},
): MarkdownLedgerUpdate {
  const state = markdownSourceLedgerState(previous);
  if (!state) return { status: "global", reason: "unknown-ledger" };
  let ordered: ReadonlyArray<DocumentSourcePatch>;
  try {
    ordered = validateDocumentSourcePatches(previous.source, patches);
    if (applyDocumentSourcePatches(previous.source, ordered) !== nextSource) {
      return { status: "global", reason: "patch" };
    }
  } catch {
    return { status: "global", reason: "patch" };
  }
  if (nextSource === previous.source) {
    return {
      status: "incremental",
      ledger: previous,
      change: { from: 0, removed: 0, inserted: 0 },
      parsedLength: 0,
    };
  }
  const changed = ordered.filter(
    (patch) => patch.end > patch.start || patch.replacement.length > 0,
  );
  const editStart = changed[0]!.start;
  const editEnd = changed.at(-1)!.end;
  const delta = nextSource.length - previous.source.length;
  const oldSource = previous.source;
  const raw = state.raw;
  const count = raw.length;
  if (!frontMatterUnaffected(oldSource, nextSource, raw, editStart)) {
    return { status: "global", reason: "front-matter" };
  }
  const maxWindowLength = options.maxWindowLength ?? INCREMENTAL_WINDOW_LENGTH;

  const definitions = definitionIndexOf(raw);
  const oldDollars = cachedDollarLookahead(previous);
  const nextDollars = dollarLookaheadOf(nextSource);
  const windowStartOf = (index: number) =>
    index === 0 ? 0 : lineStartOf(oldSource, raw[index]!.block.start);
  // The whole document reaches a restart block in the state a fresh parse starts in: its first
  // line is before the edit and alone on its line, a blank line precedes it, the block before
  // is not indented code, and no `$` lookahead is pending there. Offsets before the edit are
  // the same in both sources.
  const restartable = (index: number): boolean => {
    const start = raw[index]!.block.start;
    const lineStart = lineStartOf(oldSource, start);
    return (
      lineEndOf(oldSource, start) < editStart &&
      isBlankRange(oldSource, lineStart, start) &&
      lineStart >= raw[index - 1]!.block.contentEnd &&
      startsLikeFreshParse(oldSource, start, raw[index - 1]!.block) &&
      !insideDollarLookahead(nextDollars, nextSource, start)
    );
  };
  let windowFirst = Math.max(0, lastStartingAtOrBefore(raw, editStart) - 1);
  while (windowFirst > 0 && !restartable(windowFirst)) {
    // A restart further back than the window budget could not be parsed locally anyway.
    if (editStart - raw[windowFirst]!.block.start > maxWindowLength) {
      return { status: "global", reason: "window" };
    }
    windowFirst -= 1;
  }
  const windowStart = windowStartOf(windowFirst);
  const firstCandidate = Math.max(windowFirst, firstStartingAtOrAfter(raw, editEnd));

  for (let span = 2; ; span *= 4) {
    const lastCandidate = Math.min(count - 1, firstCandidate + span - 1);
    const atEnd = firstCandidate >= count || lastCandidate + 2 >= count;
    const windowEnd = atEnd ? nextSource.length : raw[lastCandidate + 2]!.block.start + delta;
    if (windowEnd - windowStart > maxWindowLength) return { status: "global", reason: "window" };
    // Redeclared definitions are parsed too, so they count against the budget. Only those the
    // window may reference are redeclared, so a document with many notes keeps small windows.
    const declarations = windowDeclarations(definitions, nextSource.slice(windowStart, windowEnd));
    if (windowEnd - windowStart + declarations.text.length > maxWindowLength) {
      return { status: "global", reason: "window" };
    }
    // Keep identities of blocks that are unchanged in place or only moved by the edit.
    const reusable = new Map<number, MarkdownSourceBlock>();
    const stop = atEnd ? count : lastCandidate + 2;
    for (let index = windowFirst; index < stop; index += 1) {
      const block = raw[index]!.block;
      if (block.contentEnd <= editStart) reusable.set(block.start, block);
      else if (block.start >= editEnd) reusable.set(block.start + delta, shiftBlock(block, delta));
    }
    // Null also when the piece fails to parse: unproven, so the window widens.
    const parsed = parseWindow(
      nextSource,
      windowStart,
      windowEnd,
      declarations,
      (_index, kind, start, end) => {
        const old = reusable.get(start);
        if (old && old.contentEnd === end && old.kind === kind) return old.id;
        freshBlockSerial += 1;
        return `source-u${freshBlockSerial}-${kind}`;
      },
      // New blocks outlive this version of the text; they must not keep it alive.
      true,
    );
    if (!parsed) {
      if (atEnd) return { status: "global", reason: "window" };
      continue;
    }
    const windowBlocks = parsed;
    if (windowFirst > 0 && windowBlocks[0]?.block.start !== raw[windowFirst]!.block.start) {
      return { status: "global", reason: "window" };
    }
    let convergence = -1;
    let windowCut = windowBlocks.length;
    // A window that reaches the end of the file is itself the fresh result; never trade it for
    // old blocks.
    if (!atEnd) {
      const byStart = new Map(windowBlocks.map((entry, index) => [entry.block.start, index]));
      for (let candidate = firstCandidate; candidate <= lastCandidate; candidate += 1) {
        const old = raw[candidate]!.block;
        const start = old.start + delta;
        const index = byStart.get(start);
        if (index === undefined) continue;
        const fresh = windowBlocks[index]!.block;
        // Both parses must reach `q` in a fresh-parse state: then the identical rest of the
        // text parses identically, and the old blocks from `q` on are the fresh result.
        const freshBefore =
          index > 0 ? windowBlocks[index - 1]!.block : raw[windowFirst - 1]?.block;
        // The whole line, indentation included, must be unchanged: indentation decides tab
        // stops and container content columns.
        const oldLine = lineStartOf(oldSource, old.start);
        if (
          oldLine < editEnd ||
          nextSource.slice(lineStartOf(nextSource, start), start) !==
            oldSource.slice(oldLine, old.start) ||
          fresh.kind !== old.kind ||
          fresh.contentEnd !== old.contentEnd + delta ||
          !startsLikeFreshParse(nextSource, start, freshBefore) ||
          !startsLikeFreshParse(oldSource, old.start, raw[candidate - 1]?.block) ||
          insideDollarLookahead(nextDollars, nextSource, start) ||
          insideDollarLookahead(oldDollars, oldSource, old.start)
        )
          continue;
        convergence = candidate;
        windowCut = index;
        break;
      }
    }
    if (convergence < 0 && !atEnd) continue;
    const replacedEnd = convergence < 0 ? count : convergence;
    const inserted = windowBlocks.slice(0, windowCut);
    if (!sameDefinitionSet(definitions, raw.slice(windowFirst, replacedEnd), inserted)) {
      return { status: "global", reason: "definitions" };
    }
    const nextRaw: MarkdownRawBlock[] = raw.slice(0, windowFirst);
    for (const entry of inserted) nextRaw.push(entry);
    for (let index = replacedEnd; index < count; index += 1) {
      nextRaw.push(shiftRaw(raw[index]!, delta));
    }
    const directionLines =
      state.hasDirectionLines || inserted.some((entry) => entry.facts.direction !== null);
    const nextBlocks = nextRaw.map((entry) => entry.block);
    const merged = directionLines
      ? mergeMarkdownDirectionRegions(nextSource, nextBlocks)
      : nextBlocks;
    const ledger = assembleMarkdownSourceLedger(nextSource, nextRaw, merged);
    rememberDollarLookahead(ledger, nextDollars);
    return {
      status: "incremental",
      ledger,
      change: directionLines
        ? mergedChange(previous.blocks, ledger.blocks, delta)
        : { from: windowFirst, removed: replacedEnd - windowFirst, inserted: inserted.length },
      parsedLength: windowEnd - windowStart,
    };
  }
}

/** Plain data that crosses a worker boundary and becomes an incremental ledger again. */
export interface MarkdownSourceLedgerSnapshot {
  readonly source: string;
  readonly raw: ReadonlyArray<MarkdownRawBlock>;
}

export function markdownSourceLedgerSnapshot(
  ledger: MarkdownSourceLedger,
): MarkdownSourceLedgerSnapshot {
  const state = markdownSourceLedgerState(ledger);
  if (!state) throw new Error("This Markdown ledger has no incremental state.");
  return {
    source: ledger.source,
    raw: state.raw.map((entry) => ({
      block: plainBlock(entry.block),
      facts: entry.facts,
    })),
  };
}

function plainBlock(block: MarkdownSourceBlock): MarkdownSourceBlock {
  return {
    id: block.id,
    kind: block.kind,
    start: block.start,
    contentEnd: block.contentEnd,
    end: block.end,
    source: block.source,
    trailing: block.trailing,
    logicalText: block.logicalText,
    textSpans: block.textSpans,
    nestedBlockKinds: block.nestedBlockKinds,
    styleTags: block.styleTags,
    ...(block.directionWrappedKind === undefined
      ? {}
      : { directionWrappedKind: block.directionWrappedKind }),
  };
}

/** Rebuild a ledger (with its incremental state) from a snapshot made by another thread. */
export function adoptMarkdownSourceLedgerSnapshot(
  snapshot: MarkdownSourceLedgerSnapshot,
): MarkdownSourceLedger {
  let cursor = 0;
  for (const entry of snapshot.raw) {
    const block = entry.block;
    if (
      block.start < cursor ||
      block.contentEnd < block.start ||
      block.end < block.contentEnd ||
      block.end > snapshot.source.length ||
      snapshot.source.slice(block.start, block.contentEnd) !== block.source
    ) {
      throw new Error("Markdown ledger snapshot does not match its source.");
    }
    cursor = block.end;
  }
  return assembleMarkdownSourceLedger(snapshot.source, snapshot.raw);
}
