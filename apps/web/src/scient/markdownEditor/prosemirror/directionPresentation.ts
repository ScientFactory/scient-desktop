import type { Node as ProseMirrorNode } from "prosemirror-model";
import { Plugin, PluginKey, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";

import {
  countStrongScripts,
  countTableStrongScripts,
  findRtlFlowArrowSpans,
  resolveDominantDirectionFromCounts,
  resolveHeadingSectionDirectionFromCounts,
  resolveProseBlockDirectionFromCounts,
  resolveStructuredDirectionFromCounts,
  resolveTableCellDirectionFromCounts,
  resolveTableColumnDirectionFromCounts,
  type FixedContentDirection,
  type StrongScriptCounts,
} from "../../bidi/contentDirection";
import { currentInterfaceDirection } from "../../bidi/interfaceDirection";

interface DirectionPresentationState {
  readonly direction: FixedContentDirection;
  readonly decorations: DecorationSet;
  readonly headingDirections: ReadonlyMap<ProseMirrorNode, FixedContentDirection>;
}

interface DirectionContext {
  readonly domDirection: FixedContentDirection;
  readonly inheritedDirection?: FixedContentDirection;
  readonly tableContentDirection?: FixedContentDirection;
}

interface TableColumnCounts {
  readonly prose: ReadonlyArray<StrongScriptCounts>;
  readonly raw: ReadonlyArray<StrongScriptCounts>;
}

const directionPresentationKey = new PluginKey<DirectionPresentationState>(
  "scientMarkdownDirectionPresentation",
);

const TECHNICAL_NODE_NAMES = new Set([
  "citation",
  "code_block",
  "display_math",
  "footnote_definition",
  "footnote_reference",
  "inline_math",
  "raw_block",
]);

const ZERO_COUNTS: StrongScriptCounts = { ltr: 0, rtl: 0 };
const proseCountCache = new WeakMap<ProseMirrorNode, StrongScriptCounts>();
const tableCountCache = new WeakMap<ProseMirrorNode, StrongScriptCounts>();
const tableRowColumnCountCache = new WeakMap<ProseMirrorNode, TableColumnCounts>();

function addRtlFlowArrowDecorations(
  node: ProseMirrorNode,
  position: number,
  decorations: Decoration[],
): void {
  node.forEach((child, offset) => {
    if (
      !child.isText ||
      child.marks.some((mark) => mark.type.name === "code" || mark.type.name === "link")
    ) {
      return;
    }
    for (const span of findRtlFlowArrowSpans(child.text ?? "")) {
      const classes = ["scient-markdown-rtl-flow-arrow"];
      if (span.replacement !== "←") classes.push("is-weighted");
      if (span.replacement === "⟵") classes.push("is-long");
      decorations.push(
        Decoration.inline(
          position + 1 + offset + span.start,
          position + 1 + offset + span.end,
          {
            class: classes.join(" "),
          },
          { inclusiveEnd: false, inclusiveStart: false },
        ),
      );
    }
  });
}

function explicitDirection(node: ProseMirrorNode): FixedContentDirection | null {
  return node.attrs.dir === "rtl" ? "rtl" : node.attrs.dir === "ltr" ? "ltr" : null;
}

function addCounts(left: StrongScriptCounts, right: StrongScriptCounts): StrongScriptCounts {
  return { ltr: left.ltr + right.ltr, rtl: left.rtl + right.rtl };
}

/**
 * A cached count of a node's strong scripts. Code, equations, exact source and
 * reference syntax do not steer layout; `countAtoms` adds image alt text and
 * wiki-link labels.
 */
function scriptCounter(
  cache: WeakMap<ProseMirrorNode, StrongScriptCounts>,
  countText: (text: string) => StrongScriptCounts,
  countAtoms: boolean,
): (node: ProseMirrorNode) => StrongScriptCounts {
  const count = (node: ProseMirrorNode): StrongScriptCounts => {
    const cached = cache.get(node);
    if (cached) return cached;

    let counts = ZERO_COUNTS;
    if (!TECHNICAL_NODE_NAMES.has(node.type.name)) {
      if (node.isText) {
        counts = node.marks.some((mark) => mark.type.name === "code")
          ? ZERO_COUNTS
          : countText(node.text ?? "");
      } else if (countAtoms && node.type.name === "image") {
        counts = countText(String(node.attrs.alt ?? ""));
      } else if (countAtoms && node.type.name === "wiki_link") {
        counts = countText(String(node.attrs.label ?? node.attrs.target ?? ""));
      } else if (!node.isLeaf) {
        node.forEach((child) => {
          counts = addCounts(counts, count(child));
        });
      }
    }
    cache.set(node, counts);
    return counts;
  };
  return count;
}

/** Visible prose only, with image alt text and wiki-link labels. */
const proseCounts = scriptCounter(proseCountCache, countStrongScripts, true);
const tableDirectionCounts = scriptCounter(tableCountCache, countTableStrongScripts, false);

function tableRowColumnCounts(row: ProseMirrorNode): TableColumnCounts {
  const cached = tableRowColumnCountCache.get(row);
  if (cached) return cached;
  const prose: StrongScriptCounts[] = [];
  const raw: StrongScriptCounts[] = [];
  row.forEach((cell, _offset, column) => {
    prose[column] = tableDirectionCounts(cell);
    raw[column] = proseCounts(cell);
  });
  const counts = { prose, raw };
  tableRowColumnCountCache.set(row, counts);
  return counts;
}

export function resolveProseMirrorTableColumnDirections(
  table: ProseMirrorNode,
  tableDirection: FixedContentDirection,
): ReadonlyArray<FixedContentDirection> {
  const proseLtr: number[] = [];
  const proseRtl: number[] = [];
  const rawLtr: number[] = [];
  const rawRtl: number[] = [];
  let width = 0;
  table.forEach((row) => {
    const counts = tableRowColumnCounts(row);
    width = Math.max(width, counts.prose.length, counts.raw.length);
    for (let column = 0; column < counts.prose.length; column += 1) {
      const prose = counts.prose[column] ?? ZERO_COUNTS;
      const raw = counts.raw[column] ?? ZERO_COUNTS;
      proseLtr[column] = (proseLtr[column] ?? 0) + prose.ltr;
      proseRtl[column] = (proseRtl[column] ?? 0) + prose.rtl;
      rawLtr[column] = (rawLtr[column] ?? 0) + raw.ltr;
      rawRtl[column] = (rawRtl[column] ?? 0) + raw.rtl;
    }
  });
  return Array.from({ length: width }, (_, column) =>
    resolveTableColumnDirectionFromCounts(
      { ltr: proseLtr[column] ?? 0, rtl: proseRtl[column] ?? 0 },
      { ltr: rawLtr[column] ?? 0, rtl: rawRtl[column] ?? 0 },
      tableDirection,
    ),
  );
}

export function resolveScientMarkdownDocumentDirection(
  document: ProseMirrorNode,
): FixedContentDirection {
  const blocks: StrongScriptCounts[] = [];
  let aggregate = ZERO_COUNTS;
  document.forEach((node) => {
    const counts = node.type.name === "table" ? tableDirectionCounts(node) : proseCounts(node);
    blocks.push(counts);
    aggregate = addCounts(aggregate, counts);
  });
  // A document with no letters yet starts on the interface's reading side.
  return resolveStructuredDirectionFromCounts(blocks, aggregate, currentInterfaceDirection());
}

export function resolveProseMirrorTableDirection(
  table: ProseMirrorNode,
  fallbackDirection: FixedContentDirection,
): FixedContentDirection {
  return resolveDominantDirectionFromCounts(tableDirectionCounts(table), fallbackDirection);
}

interface HeadingSection {
  readonly heading: ProseMirrorNode;
  readonly level: number;
  counts: StrongScriptCounts;
}

function resolveHeadingDirections(
  document: ProseMirrorNode,
  fallbackDirection: FixedContentDirection,
): ReadonlyMap<ProseMirrorNode, FixedContentDirection> {
  const directions = new Map<ProseMirrorNode, FixedContentDirection>();
  const activeSections: HeadingSection[] = [];
  const finish = (section: HeadingSection) => {
    directions.set(
      section.heading,
      resolveHeadingSectionDirectionFromCounts(
        proseCounts(section.heading),
        section.counts,
        fallbackDirection,
      ),
    );
  };

  document.forEach((node) => {
    if (node.type.name === "heading") {
      const level = Number(node.attrs.level ?? 1);
      while (
        activeSections.length > 0 &&
        activeSections[activeSections.length - 1]!.level >= level
      ) {
        finish(activeSections.pop()!);
      }
      activeSections.push({ counts: ZERO_COUNTS, heading: node, level });
      return;
    }

    const counts = node.type.name === "table" ? tableDirectionCounts(node) : proseCounts(node);
    for (const section of activeSections) section.counts = addCounts(section.counts, counts);
  });
  while (activeSections.length > 0) finish(activeSections.pop()!);
  return directions;
}

function directionsEqual(
  left: ReadonlyMap<ProseMirrorNode, FixedContentDirection>,
  right: ReadonlyMap<ProseMirrorNode, FixedContentDirection>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [node, direction] of left) {
    if (right.get(node) !== direction) return false;
  }
  return true;
}

function addNodeDecorations(
  node: ProseMirrorNode,
  position: number,
  context: DirectionContext,
  direction: FixedContentDirection,
  headingDirections: ReadonlyMap<ProseMirrorNode, FixedContentDirection>,
  decorations: Decoration[],
): void {
  const nodeName = node.type.name;
  const tableRole = node.type.spec.tableRole;
  const authoredDirection = explicitDirection(node);
  let resolved: FixedContentDirection | null = null;
  let childContext = context;

  if (nodeName === "table") {
    const tableContentDirection = resolveProseMirrorTableDirection(node, direction);
    resolved = authoredDirection ?? tableContentDirection;
    childContext = {
      domDirection: resolved,
      tableContentDirection,
    };
  } else if (nodeName === "bullet_list" || nodeName === "ordered_list") {
    resolved =
      context.inheritedDirection ??
      context.tableContentDirection ??
      resolveProseBlockDirectionFromCounts(proseCounts(node), direction);
    childContext = { ...context, domDirection: resolved, inheritedDirection: resolved };
  } else if (tableRole === "cell" || tableRole === "header_cell") {
    resolved = resolveTableCellDirectionFromCounts(
      proseCounts(node),
      context.tableContentDirection ?? context.inheritedDirection ?? direction,
    );
    childContext = { ...context, domDirection: resolved, inheritedDirection: resolved };
  } else if (nodeName === "heading") {
    resolved =
      authoredDirection ??
      context.inheritedDirection ??
      context.tableContentDirection ??
      headingDirections.get(node) ??
      resolveProseBlockDirectionFromCounts(proseCounts(node), direction);
  } else if (nodeName === "paragraph") {
    resolved =
      authoredDirection ??
      context.inheritedDirection ??
      context.tableContentDirection ??
      resolveProseBlockDirectionFromCounts(proseCounts(node), direction);
  } else if (nodeName === "blockquote") {
    resolved =
      context.inheritedDirection ??
      context.tableContentDirection ??
      resolveProseBlockDirectionFromCounts(proseCounts(node), direction);
  }

  if (authoredDirection === null && resolved !== null && resolved !== context.domDirection) {
    decorations.push(
      Decoration.node(position, position + node.nodeSize, {
        dir: resolved,
      }),
    );
  }

  if (node.inlineContent && resolved === "rtl") {
    addRtlFlowArrowDecorations(node, position, decorations);
  }

  if (node.isLeaf || node.inlineContent) return;
  if (resolved !== null && nodeName === "blockquote") {
    childContext = { ...childContext, domDirection: resolved };
  }
  node.forEach((child, offset) => {
    addNodeDecorations(
      child,
      position + 1 + offset,
      childContext,
      direction,
      headingDirections,
      decorations,
    );
  });
}

function buildDirectionPresentation(document: ProseMirrorNode): DirectionPresentationState {
  const direction = resolveScientMarkdownDocumentDirection(document);
  const headingDirections = resolveHeadingDirections(document, direction);
  const decorations: Decoration[] = [];

  document.forEach((child, offset) => {
    addNodeDecorations(
      child,
      offset,
      { domDirection: direction },
      direction,
      headingDirections,
      decorations,
    );
  });
  return {
    direction,
    decorations: DecorationSet.create(document, decorations),
    headingDirections,
  };
}

/**
 * Where the transaction kept a top-level block whole: the same node, mapped without any part
 * deleted, so its decorations mapped with it. A moved block is deleted and reinserted as the same
 * node and loses its decorations, so it is not kept.
 */
function keptTopLevelPositions(transaction: Transaction, document: ProseMirrorNode): Set<number> {
  const after = new Map<number, ProseMirrorNode>();
  document.forEach((node, position) => after.set(position, node));
  const kept = new Set<number>();
  transaction.before.forEach((node, position) => {
    const from = transaction.mapping.mapResult(position, 1);
    const to = transaction.mapping.mapResult(position + node.nodeSize, -1);
    if (
      !from.deleted &&
      !to.deleted &&
      to.pos - from.pos === node.nodeSize &&
      after.get(from.pos) === node
    ) {
      kept.add(from.pos);
    }
  });
  return kept;
}

function updateDirectionPresentation(
  transaction: Transaction,
  current: DirectionPresentationState,
  document: ProseMirrorNode,
): DirectionPresentationState {
  if (!transaction.docChanged) return current;
  const direction = resolveScientMarkdownDocumentDirection(document);
  const headingDirections = resolveHeadingDirections(document, direction);
  // Checking every block against every step of a long transaction (a paste with one source
  // identity step per block) costs more than rebuilding.
  if (
    direction !== current.direction ||
    !directionsEqual(headingDirections, current.headingDirections) ||
    transaction.steps.length > 1
  ) {
    return buildDirectionPresentation(document);
  }

  const kept = keptTopLevelPositions(transaction, document);
  let decorations = current.decorations.map(transaction.mapping, document);
  document.forEach((node, position) => {
    if (kept.has(position)) return;
    const end = position + node.nodeSize;
    // `find` also returns the decorations of the blocks this one touches.
    decorations = decorations.remove(
      decorations.find(position, end).filter((found) => found.from >= position && found.to <= end),
    );
    const replacements: Decoration[] = [];
    addNodeDecorations(
      node,
      position,
      { domDirection: direction },
      direction,
      headingDirections,
      replacements,
    );
    decorations = decorations.add(document, replacements);
  });
  return { decorations, direction, headingDirections };
}

/** Semantic `dir` is presentation state: it never enters transactions or Markdown source. */
export function scientMarkdownDirectionPresentationPlugin(): Plugin<DirectionPresentationState> {
  return new Plugin<DirectionPresentationState>({
    key: directionPresentationKey,
    state: {
      init: (_config, state) => buildDirectionPresentation(state.doc),
      apply: (transaction, current, _oldState, newState) =>
        updateDirectionPresentation(transaction, current, newState.doc),
    },
    props: {
      attributes: (state) => ({
        dir: directionPresentationKey.getState(state)?.direction ?? "ltr",
      }),
      decorations: (state) =>
        directionPresentationKey.getState(state)?.decorations ?? DecorationSet.empty,
    },
  });
}
