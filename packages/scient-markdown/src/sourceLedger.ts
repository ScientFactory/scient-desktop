import type { RootContent } from "mdast";

import {
  DIRECTION_CLOSE_TEXT,
  DIRECTION_OPEN_PATTERN,
  parseMarkdownRoot,
  rawBlocksFromRoot,
  type MarkdownRawBlock,
} from "./ledgerParse.ts";
import { parseMarkdownSourceInChunks, rememberDollarLookahead } from "./ledgerWindow.ts";

export {
  parseMarkdownRoot,
  rawBlocksFromRoot,
  type MarkdownDefinitionLabel,
  type MarkdownRawBlock,
  type MarkdownSourceBlockFacts,
} from "./ledgerParse.ts";

export interface MarkdownSourceBlock {
  /** Stable only for the lifetime of this parsed ledger. */
  readonly id: string;
  readonly kind: RootContent["type"];
  /** UTF-16 offsets used by JavaScript String#slice, never byte offsets. */
  readonly start: number;
  readonly contentEnd: number;
  /** Includes inter-block trivia owned by this block. */
  readonly end: number;
  readonly source: string;
  readonly trailing: string;
  /**
   * Only direct spans have identical UTF-16 source text and permit narrow patches without
   * normalizing surrounding Markdown. Non-direct spans preserve offsets but require block
   * serialization when edited.
   */
  readonly logicalText: string;
  readonly textSpans: ReadonlyArray<MarkdownSourceTextSpan>;
  /**
   * Include nested syntax and inline HTML so projections can detect content they cannot carry, even
   * inside containers.
   */
  readonly nestedBlockKinds: ReadonlyArray<string>;
  /**
   * The style tag pairs of the block's inline content (`markdownStyleTagPairKey`), in source
   * order, or "unreadable" when one cannot become marks without changing what the source means.
   */
  readonly styleTags: ReadonlyArray<string> | "unreadable";
  /** For a merged `<div dir>` region holding exactly one block, that block's kind. */
  readonly directionWrappedKind?: RootContent["type"];
}

export interface MarkdownSourceTextSpan {
  readonly textStart: number;
  readonly textEnd: number;
  readonly sourceStart: number;
  readonly sourceEnd: number;
  readonly direct: boolean;
}

export interface MarkdownLinkDefinition {
  /** Normalized label, as micromark compares labels. */
  readonly identifier: string;
  readonly url: string;
  readonly title: string | null;
  /** UTF-16 offset of the opening bracket. */
  readonly start: number;
}

export interface MarkdownSourceLedger {
  readonly source: string;
  /** Trivia before the first parsed block, or all source when there are no blocks. */
  readonly prefix: string;
  readonly blocks: ReadonlyArray<MarkdownSourceBlock>;
  readonly lineEnding: "\n" | "\r\n";
  readonly hasFinalLineEnding: boolean;
  /** Link definitions in document order, those nested in lists or quotes included. */
  readonly linkDefinitions: ReadonlyArray<MarkdownLinkDefinition>;
  /** Exact document-context syntax in parse order, including nested definitions. */
  readonly contextSources: readonly string[];
}

export {
  applyDocumentSourcePatches as applyMarkdownSourcePatches,
  type DocumentSourcePatch as MarkdownSourcePatch,
} from "@scientfactory/scient-document";

function lineEndingOf(source: string): "\n" | "\r\n" {
  const newline = source.indexOf("\n");
  return newline > 0 && source[newline - 1] === "\r" ? "\r\n" : "\n";
}

/**
 * Merge the blocks of a text-direction HTML region (`<div dir="...">` ...
 * `</div>`) into one block so the rich editor sees a single directed block
 * instead of literal wrapper lines. The wrapper is the only Markdown form
 * that carries paragraph direction across files.
 */
function mergeDirectionRegions(
  source: string,
  blocks: ReadonlyArray<MarkdownSourceBlock>,
): ReadonlyArray<MarkdownSourceBlock> {
  const merged: MarkdownSourceBlock[] = [];
  let index = 0;
  while (index < blocks.length) {
    const open = blocks[index];
    if (!open || !DIRECTION_OPEN_PATTERN.test(open.source.trim())) {
      if (open) merged.push(open);
      index += 1;
      continue;
    }
    let closeIndex = -1;
    for (let cursor = index + 1; cursor < blocks.length; cursor += 1) {
      if (blocks[cursor]?.source.trim() === DIRECTION_CLOSE_TEXT) {
        closeIndex = cursor;
        break;
      }
    }
    if (closeIndex < 0) {
      merged.push(open);
      index += 1;
      continue;
    }
    const close = blocks[closeIndex];
    if (!close) {
      merged.push(open);
      index += 1;
      continue;
    }
    const inner = blocks.slice(index + 1, closeIndex);
    let logicalText = "";
    const textSpans: MarkdownSourceTextSpan[] = [];
    for (const block of inner) {
      textSpans.push(
        ...block.textSpans.map((span) => ({
          ...span,
          textStart: span.textStart + logicalText.length,
          textEnd: span.textEnd + logicalText.length,
        })),
      );
      logicalText += block.logicalText;
    }
    const innerKinds = new Set<string>();
    for (const block of inner) {
      innerKinds.add(block.kind);
      for (const kind of block.nestedBlockKinds) innerKinds.add(kind);
    }
    const onlyInner = inner.length === 1 ? inner[0] : undefined;
    merged.push({
      id: open.id,
      kind: "paragraph",
      start: open.start,
      contentEnd: close.contentEnd,
      end: close.end,
      source: source.slice(open.start, close.contentEnd),
      trailing: close.trailing,
      logicalText,
      textSpans,
      nestedBlockKinds: [...innerKinds],
      styleTags: inner.some((block) => block.styleTags === "unreadable")
        ? "unreadable"
        : inner.flatMap((block) => block.styleTags),
      ...(onlyInner ? { directionWrappedKind: onlyInner.kind } : {}),
    });
    index = closeIndex + 1;
  }
  return merged;
}

/** @internal Assemble a ledger from unmerged blocks and register its incremental state. */
export function assembleMarkdownSourceLedger(
  source: string,
  raw: ReadonlyArray<MarkdownRawBlock>,
  merged?: ReadonlyArray<MarkdownSourceBlock>,
): MarkdownSourceLedger {
  const rawBlocks = raw.map((entry) => entry.block);
  const hasDirectionLines = raw.some((entry) => entry.facts.direction !== null);
  const blocks =
    merged ?? (hasDirectionLines ? mergeDirectionRegions(source, rawBlocks) : rawBlocks);
  const contextSourceList: string[] = [];
  const linkDefinitions: MarkdownLinkDefinition[] = [];
  for (const { block, facts } of raw) {
    for (const context of facts.context) contextSourceList.push(context);
    for (const { identifier, target } of facts.definitions) {
      if (!target) continue;
      const { url, title, offset } = target;
      linkDefinitions.push({ identifier, url, title, start: block.start + offset });
    }
  }
  const ledger: MarkdownSourceLedger = {
    source,
    prefix: blocks.length > 0 ? source.slice(0, blocks[0]!.start) : source,
    blocks,
    lineEnding: lineEndingOf(source),
    hasFinalLineEnding: source.endsWith("\n"),
    linkDefinitions,
    contextSources: contextSourceList,
  };
  ledgerStates.set(ledger, { raw, hasDirectionLines });
  return ledger;
}

/** @internal */
export function mergeMarkdownDirectionRegions(
  source: string,
  blocks: ReadonlyArray<MarkdownSourceBlock>,
): ReadonlyArray<MarkdownSourceBlock> {
  return mergeDirectionRegions(source, blocks);
}

/** @internal Incremental parse state of a ledger, kept beside it. */
export interface MarkdownSourceLedgerState {
  readonly raw: ReadonlyArray<MarkdownRawBlock>;
  readonly hasDirectionLines: boolean;
}

const ledgerStates = new WeakMap<MarkdownSourceLedger, MarkdownSourceLedgerState>();

/** @internal */
export function markdownSourceLedgerState(
  ledger: MarkdownSourceLedger,
): MarkdownSourceLedgerState | undefined {
  return ledgerStates.get(ledger);
}

/**
 * @internal The whole text in one parse. mdast prepares lists by splicing the whole event
 * array once per item, so this is quadratic in long documents; tests compare the chunked parse
 * with it.
 */
export function createMarkdownSourceLedgerInOnePass(source: string): MarkdownSourceLedger {
  const root = parseMarkdownRoot(source, true);
  // mdast excludes exactly one leading BOM from every reported offset. Keep
  // it as source prefix while aligning block and nested text ownership with
  // the original string. A second BOM remains ordinary parsed content.
  const parserOffset = source.startsWith("\uFEFF") ? 1 : 0;
  const raw = rawBlocksFromRoot(
    root,
    source,
    parserOffset,
    0,
    source.length,
    // Position is deliberately excluded: ordinary text edits can move every
    // later block offset, while their session identities must remain stable.
    (index, kind) => `source-${index + 1}-${kind}`,
  );
  if (!raw) throw new Error("Markdown parser reported a block outside the source.");
  return assembleMarkdownSourceLedger(source, raw);
}

/**
 * Parse a ledger in steps: each `next()` parses one piece of the document (about
 * `chunkLength` characters), so a caller can spread a long parse over frames. The generator
 * returns the same ledger `createMarkdownSourceLedger` returns.
 */
export function* markdownSourceLedgerSteps(
  source: string,
  chunkLength?: number,
): Generator<undefined, MarkdownSourceLedger, undefined> {
  const chunked = yield* parseMarkdownSourceInChunks(source, chunkLength);
  if (!chunked) return createMarkdownSourceLedgerInOnePass(source);
  const ledger = assembleMarkdownSourceLedger(source, chunked.raw);
  rememberDollarLookahead(ledger, chunked.dollars);
  return ledger;
}

/**
 * Parse exact top-level Markdown source ownership without normalizing bytes.
 * The syntax tree is used only to locate blocks; the original string remains
 * the source of truth for every untouched slice.
 */
export function createMarkdownSourceLedger(source: string): MarkdownSourceLedger {
  const steps = markdownSourceLedgerSteps(source);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}
