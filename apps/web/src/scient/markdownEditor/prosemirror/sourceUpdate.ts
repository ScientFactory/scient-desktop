import {
  type MarkdownLedgerChange,
  type MarkdownSourceBlock,
  type MarkdownSourceLedger,
  type MarkdownSourcePatch,
} from "@scientfactory/scient-markdown";
import { Fragment, type Node as ProseMirrorNode } from "prosemirror-model";
import { closeHistory } from "prosemirror-history";
import type { EditorState, Transaction } from "prosemirror-state";

import { scientMarkdownTransactionOriginKey } from "./plugins";
import { ScientReplaceBlocksStep } from "./replaceBlocksStep";
import {
  parseScientMarkdownBlock,
  projectScientMarkdownSource,
  sameScientMarkdownReferences,
  scientMarkdownDocument,
  type MarkdownParseEnvironment,
  type ScientMarkdownProjection,
} from "./projection";
import { scientMarkdownParseEnvironment } from "./referenceLinks";
import { withMarkdownSourceId } from "./schema";
import { sourceIdOf } from "./writebackBlocks";

/**
 * Bring a live rich document to a new source text without rebuilding it: nodes of unchanged
 * blocks stay (node views, selection, undo positions); the rest are re-parsed and replaced in
 * one transaction kept out of undo history.
 */

/** A ledger with the reference definitions of the same source. */
export interface ScientMarkdownSourceState {
  readonly ledger: MarkdownSourceLedger;
  readonly environment: MarkdownParseEnvironment;
}

interface ScientSourceRange {
  readonly from: number;
  readonly to: number;
}

/** The blocks of `next` to build and where they go; nothing in it reads the live editor. */
export interface ScientSourceUpdatePlan {
  readonly previous: ScientMarkdownSourceState;
  readonly next: ScientMarkdownSourceState;
  /** For each previous rich node, the next block index it keeps showing, or -1. */
  readonly kept: ReadonlyArray<number>;
  /** Next block indexes that need a fresh node, ascending. */
  readonly fresh: ReadonlyArray<number>;
}

export interface ScientSourceUpdateResult {
  readonly state: EditorState;
  readonly projection: ScientMarkdownProjection;
  readonly blockRanges: ReadonlyArray<ScientSourceRange>;
  readonly sourceState: ScientMarkdownSourceState;
}

/** Fields of a block that decide its rich node (`parseScientMarkdownBlock` reads only these). */
export function sameBlockMeaning(a: MarkdownSourceBlock, b: MarkdownSourceBlock): boolean {
  if (
    a.source !== b.source ||
    a.kind !== b.kind ||
    a.directionWrappedKind !== b.directionWrappedKind ||
    a.nestedBlockKinds.length !== b.nestedBlockKinds.length ||
    a.nestedBlockKinds.some((kind, index) => kind !== b.nestedBlockKinds[index])
  )
    return false;
  if (a.styleTags === "unreadable" || b.styleTags === "unreadable") {
    return a.styleTags === b.styleTags;
  }
  const tags = b.styleTags;
  return (
    a.styleTags.length === tags.length && a.styleTags.every((tag, index) => tag === tags[index])
  );
}

/**
 * Blocks unchanged at the start and the end of two ledgers, for a change that was parsed whole.
 * A block is unchanged when it has the same meaning at the same offset from the start, or from
 * the end of the text.
 */
function compareMarkdownLedgers(
  before: MarkdownSourceLedger,
  after: MarkdownSourceLedger,
): MarkdownLedgerChange {
  const a = before.blocks;
  const b = after.blocks;
  let from = 0;
  const limit = Math.min(a.length, b.length);
  while (
    from < limit &&
    a[from]!.start === b[from]!.start &&
    sameBlockMeaning(a[from]!, b[from]!)
  ) {
    from += 1;
  }
  let suffix = 0;
  while (
    suffix < limit - from &&
    before.source.length - a[a.length - 1 - suffix]!.start ===
      after.source.length - b[b.length - 1 - suffix]!.start &&
    sameBlockMeaning(a[a.length - 1 - suffix]!, b[b.length - 1 - suffix]!)
  ) {
    suffix += 1;
  }
  return { from, removed: a.length - from - suffix, inserted: b.length - from - suffix };
}

/** For each rich node, the previous ledger block owning exactly its span, or -1. */
function richBlocks(
  document: ProseMirrorNode,
  ranges: ReadonlyArray<ScientSourceRange>,
  ledger: MarkdownSourceLedger,
): number[] {
  const count = document.childCount;
  const owners = new Array<number>(count).fill(-1);
  // A document without blocks shows one empty paragraph that owns nothing.
  if (ranges.length !== count) return owners;
  const blocks = ledger.blocks;
  const length = ledger.source.length;
  let block = 0;
  for (let node = 0; node < count && block < blocks.length;) {
    const nodeStart = ranges[node]!.from;
    const blockStart = blocks[block]!.start;
    if (nodeStart < blockStart) node += 1;
    else if (blockStart < nodeStart) block += 1;
    else {
      const nodeEnd = ranges[node + 1]?.from ?? length;
      const blockEnd = blocks[block + 1]?.start ?? length;
      if (nodeEnd === blockEnd) owners[node] = block;
      node += 1;
      block += 1;
    }
  }
  return owners;
}

function changedText(ledger: MarkdownSourceLedger, from: number, count: number): boolean {
  for (let index = from; index < from + count; index += 1) {
    // A reference definition needs `]:`; without one, the document's definitions are the same.
    if (ledger.blocks[index]!.source.includes("]:")) return true;
  }
  return false;
}

/**
 * For each previous block, the next block it became, or -1: no patch touches its content, the
 * patches move its start to `p`, and the next text has a block of the same meaning at `p`. An
 * insertion at its start moves it; equal blocks elsewhere never stand in for it.
 */
function movedBlocks(
  before: MarkdownSourceLedger,
  after: MarkdownSourceLedger,
  patches: ReadonlyArray<MarkdownSourcePatch>,
): Int32Array {
  const ordered = patches.toSorted((a, b) => a.start - b.start || a.end - b.end);
  const moved = new Int32Array(before.blocks.length).fill(-1);
  const next = after.blocks;
  let patch = 0;
  let shift = 0;
  let candidate = 0;
  for (let index = 0; index < before.blocks.length; index += 1) {
    const block = before.blocks[index]!;
    // Before the block: ends at or before its start, and an insertion at its start.
    while (patch < ordered.length) {
      const { start, end, replacement } = ordered[patch]!;
      if (end > block.start || (start === block.start && end > start)) break;
      shift += replacement.length - (end - start);
      patch += 1;
    }
    // The first patch not before it touches its content unless it starts at its content end.
    const following = ordered[patch];
    if (following && following.start < block.contentEnd) continue;
    const target = block.start + shift;
    while (candidate < next.length && next[candidate]!.start < target) candidate += 1;
    const found = next[candidate];
    if (
      found &&
      found.start === target &&
      found.contentEnd - found.start === block.contentEnd - block.start &&
      sameBlockMeaning(block, found)
    ) {
      moved[index] = candidate;
    }
  }
  return moved;
}

/**
 * Plan the update from the rich document (`document` over `ranges`) to `nextLedger`.
 * `change` is the ledger update's block change; without one the ledgers are compared.
 * `nextEnvironment` is computed when the change may touch a definition and not given.
 */
export function planScientSourceUpdate(input: {
  readonly document: ProseMirrorNode;
  readonly ranges: ReadonlyArray<ScientSourceRange>;
  readonly previous: ScientMarkdownSourceState;
  readonly nextLedger: MarkdownSourceLedger;
  /** The patches from the previous source to the next one: what moved where. */
  readonly patches: ReadonlyArray<MarkdownSourcePatch>;
  /** The ledger update's block change, to find changed definitions; else the ledgers are compared. */
  readonly change?: MarkdownLedgerChange | undefined;
  readonly nextEnvironment?: MarkdownParseEnvironment | undefined;
  /** The previous ledger was brought up to date over text that may hold a definition. */
  readonly definitionsTouched?: boolean;
}): ScientSourceUpdatePlan {
  const { document, ranges, previous, nextLedger } = input;
  const change = input.change ?? compareMarkdownLedgers(previous.ledger, nextLedger);
  const environment =
    input.nextEnvironment ??
    (input.definitionsTouched ||
    changedText(previous.ledger, change.from, change.removed) ||
    changedText(nextLedger, change.from, change.inserted)
      ? scientMarkdownParseEnvironment(nextLedger)
      : previous.environment);
  const referencesChanged = !sameScientMarkdownReferences(previous.environment, environment);
  const owners = richBlocks(document, ranges, previous.ledger);
  const moved = movedBlocks(previous.ledger, nextLedger, input.patches);
  const kept = owners.map((block) => {
    if (block < 0) return -1;
    const next = moved[block]!;
    if (next < 0) return -1;
    // New definitions change how any bracket reads.
    if (referencesChanged && nextLedger.blocks[next]!.source.includes("[")) return -1;
    return next;
  });
  const shown = new Uint8Array(nextLedger.blocks.length);
  let last = -1;
  for (let node = 0; node < kept.length; node += 1) {
    const next = kept[node]!;
    if (next < 0) continue;
    // Kept nodes stay in order; a crossing one is rebuilt instead.
    if (next <= last) kept[node] = -1;
    else {
      shown[next] = 1;
      last = next;
    }
  }
  const fresh: number[] = [];
  for (let index = 0; index < shown.length; index += 1) if (!shown[index]) fresh.push(index);
  return { previous, next: { ledger: nextLedger, environment }, kept, fresh };
}

export function buildScientSourceUpdateNodesNow(
  plan: ScientSourceUpdatePlan,
): ReadonlyMap<number, ProseMirrorNode> {
  const nodes = new Map<number, ProseMirrorNode>();
  for (const index of plan.fresh) {
    nodes.set(
      index,
      parseScientMarkdownBlock(plan.next.ledger.blocks[index]!, plan.next.environment),
    );
  }
  return nodes;
}

let renamedSerial = 0;

/**
 * Up to this many replaced runs and renamed blocks, an update is made of ordinary steps (each
 * O(blocks)); more become one `ScientReplaceBlocksStep` (O(blocks) in all). Few changes keep
 * exact per-step ranges for plugins that read them; past this, rebuilding the block list per
 * change costs more than a plugin's own full pass.
 */
const STEPWISE_CHANGES = 8;

function renamedBlock(block: MarkdownSourceBlock, id: string): MarkdownSourceBlock {
  return {
    id,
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

/** Rich nodes between two kept ones, and the next blocks that take their place. */
interface ReplacedRun {
  readonly nodeFrom: number;
  readonly nodeTo: number;
  readonly blockFrom: number;
  readonly blockTo: number;
}

function replacedRuns(plan: ScientSourceUpdatePlan): ReplacedRun[] {
  const runs: ReplacedRun[] = [];
  let nodeFrom = 0;
  let blockFrom = 0;
  const close = (nodeTo: number, blockTo: number) => {
    if (nodeTo > nodeFrom || blockTo > blockFrom) {
      runs.push({ nodeFrom, nodeTo, blockFrom, blockTo });
    }
    nodeFrom = nodeTo + 1;
    blockFrom = blockTo + 1;
  };
  plan.kept.forEach((block, node) => {
    if (block >= 0) close(node, block);
  });
  close(plan.kept.length, plan.next.ledger.blocks.length);
  return runs;
}

/**
 * Identities of rich nodes that fresh blocks take over: where as many blocks replace a run of
 * nodes, each keeps the identity of the node in its place if only its content differs. The view
 * then changes that block's element instead of inserting a new one, which makes the browser
 * restyle and lay out every block of a long document.
 */
function editedBlockIds(
  document: ProseMirrorNode,
  runs: ReadonlyArray<ReplacedRun>,
  nodes: ReadonlyMap<number, ProseMirrorNode>,
): ReadonlyMap<number, string> {
  const ids = new Map<number, string>();
  for (const { nodeFrom, nodeTo, blockFrom, blockTo } of runs) {
    if (nodeTo - nodeFrom !== blockTo - blockFrom) continue;
    for (let offset = 0; offset < nodeTo - nodeFrom; offset += 1) {
      const before = document.child(nodeFrom + offset);
      const id = sourceIdOf(before);
      const after = nodes.get(blockFrom + offset);
      if (
        id !== null &&
        after?.hasMarkup(
          before.type,
          { ...before.attrs, sourceId: after.attrs.sourceId },
          before.marks,
        )
      ) {
        ids.set(blockFrom + offset, id);
      }
    }
  }
  return ids;
}

/**
 * Apply a plan to `state`, which must still show the plan's previous source. Returns null when
 * the result would not write back exactly the new source (never expected; the caller then
 * builds a fresh projection).
 */
export function applyScientSourceUpdate(
  state: EditorState,
  plan: ScientSourceUpdatePlan,
  nodes: ReadonlyMap<number, ProseMirrorNode>,
): ScientSourceUpdateResult | null {
  const document = state.doc;
  const nextBlocks = plan.next.ledger.blocks;
  if (plan.kept.length !== document.childCount) return null;
  const positions = new Array<number>(document.childCount + 1);
  positions[0] = 0;
  document.forEach((node, offset, index) => {
    positions[index + 1] = offset + node.nodeSize;
  });

  const runs = replacedRuns(plan);

  // Identities: a kept node keeps its id unless an earlier node already uses it.
  const ids = new Array<string>(nextBlocks.length);
  const used = new Set<string>();
  const claim = (index: number, preferred: string | null) => {
    let id = preferred;
    if (id === null || used.has(id)) {
      renamedSerial += 1;
      id = `source-r${renamedSerial}-${nextBlocks[index]!.kind}`;
    }
    used.add(id);
    ids[index] = id;
    return id;
  };
  const renames: Array<{ readonly position: number; readonly id: string }> = [];
  for (let node = 0; node < plan.kept.length; node += 1) {
    const next = plan.kept[node]!;
    if (next < 0) continue;
    const previous = sourceIdOf(document.child(node));
    const id = claim(next, previous);
    if (id !== previous) renames.push({ position: positions[node]!, id });
  }
  // A whole parse numbers new blocks by position. Reserve matching edits first so an
  // insertion earlier in the document cannot take their identities.
  for (const [index, id] of editedBlockIds(document, runs, nodes)) {
    if (!used.has(id)) claim(index, id);
  }
  const freshNodes = new Map<number, ProseMirrorNode>();
  for (const index of plan.fresh) {
    const node = nodes.get(index);
    if (!node) return null;
    const id = ids[index] ?? claim(index, nextBlocks[index]!.id);
    freshNodes.set(index, sourceIdOf(node) === id ? node : withMarkdownSourceId(node, id));
  }

  const tr: Transaction = closeHistory(state.tr)
    .setMeta("addToHistory", false)
    .setMeta(scientMarkdownTransactionOriginKey, "external");

  if (nextBlocks.length === 0) {
    const empty = scientMarkdownDocument([]);
    const onlyNode = document.childCount === 1 ? document.child(0) : null;
    if (!onlyNode || !onlyNode.eq(empty.child(0))) {
      tr.replaceWith(0, document.content.size, empty.content);
    }
  } else {
    // Replaced from the end so earlier positions stay valid.
    const segments = runs.map((run) => ({
      from: positions[run.nodeFrom]!,
      to: positions[run.nodeTo]!,
      nodes: Array.from({ length: run.blockTo - run.blockFrom }, (_, offset) =>
        freshNodes.get(run.blockFrom + offset)!,
      ),
    }));
    if (segments.length + renames.length <= STEPWISE_CHANGES) {
      // A few changes: ordinary steps, which plugins read as exact changed ranges.
      for (const rename of renames) tr.setNodeAttribute(rename.position, "sourceId", rename.id);
      for (let index = segments.length - 1; index >= 0; index -= 1) {
        const segment = segments[index]!;
        tr.replaceWith(segment.from, segment.to, segment.nodes);
      }
    } else {
      // Each ordinary step rebuilds the whole list of top-level blocks; many scattered changes
      // become one step with the same position mapping.
      tr.step(
        new ScientReplaceBlocksStep(
          segments.map((segment) => ({
            from: segment.from,
            to: segment.to,
            nodes: Fragment.from(segment.nodes),
          })),
          renames.map((rename) => ({
            pos: rename.position,
            attrs: { ...document.nodeAt(rename.position)!.attrs, sourceId: rename.id },
          })),
        ),
      );
    }
  }

  const nextState = state.apply(tr);
  const ledger: MarkdownSourceLedger = {
    ...plan.next.ledger,
    blocks: nextBlocks.map((block, index) =>
      block.id === ids[index] ? block : renamedBlock(block, ids[index]!),
    ),
  };
  if (nextState.doc.childCount !== Math.max(1, nextBlocks.length)) return null;
  const projection: ScientMarkdownProjection = {
    ledger,
    baselineDocument: nextState.doc,
    document: nextState.doc,
    parseEnvironment: plan.next.environment,
  };
  // The rich document must write back exactly the new text before it is shown.
  const projected = projectScientMarkdownSource(projection, nextState.doc);
  if (projected.source !== plan.next.ledger.source) return null;
  return {
    state: nextState,
    projection,
    blockRanges: nextBlocks.length === 0 ? [] : projected.blockRanges,
    sourceState: plan.next,
  };
}
