import { type InkBlock, type InkEmbeddedBlock, type InkNode } from "../display";
import { latexListOverlayShown, withLatexBeamerSetup } from "../latexBeamer";
import { latexCounterLabel } from "../latexDocumentStructure";
import { latexMathGlyphs } from "../latexFrontMatter";
import { LATEX_COUNTER_STYLES } from "../latexListNumbering";
import { latexListBullet, latexListLabelPresentation } from "../latexListOptions";
import type { LatexVisualSourceBlock } from "./model";
import { type JSONContent } from "../nodes";
import type { readSubBlock } from "./inkEmbedded";
import { cell, proseCell, withTypedSpaces, type BlockState } from "./inkFields";
import { tagDisplay } from "./inkDisplayTags";
import { documentListLabel } from "./inkListLabels";
import { protectedBlockLabel } from "./inkProtected";
import { metadataText } from "./inline";
import {
  itemOpening,
  listNumberingOptions,
  type LatexListItemSource,
  type LatexListSource,
} from "./lists";

function listNode({ node }: LatexVisualSourceBlock) {
  return node.type === "bulletList" || node.type === "orderedList"
    ? node
    : node.attrs?.sourceMeta?.partialList;
}

export function listItems(block: LatexVisualSourceBlock) {
  return listNode(block)?.attrs?.sourceMeta?.items;
}

/** What `\item[label]` prints, or the label's source when it is more than text and symbols. */
function itemMarker(label: string): string {
  const source = label.trim();
  const styled =
    /^\\(?:textbf|textit|textrm|textup|textnormal|textsc|emph)\s*\{([^{}]*)\}$/u.exec(source) ??
    /^\{\s*\\(?:bf|it|rm|em|sc|bfseries|itshape|rmfamily|upshape)(?![A-Za-z])\s*([^{}]*)\}$/u.exec(
      source,
    );
  const text = styled ? styled[1]!.trim() : source;
  const plain = metadataText(text);
  if (plain !== null) return plain;
  const glyphs = latexMathGlyphs(text.replace(/^\$([^$]*)\$$/u, "$1")).trim();
  return /[\\{}$_^~%]/u.test(glyphs) ? source : glyphs;
}

/** The mark a label prints, or null when it is more than text and symbols. */
function bulletMark(label: string): string | null {
  const mark = latexListBullet(label) ?? itemMarker(label);
  return /[\\{}$]/u.test(mark) ? null : mark;
}

/**
 * The markers a list prints where the page would draw others. Undefined when it draws the same:
 * 1, 2, 3 or a bullet, and a dash in a `nested` itemize. Null when the list must stay source.
 * A marker that is not proved stays blank.
 */
function listMarkers(
  state: BlockState,
  list: JSONContent,
  nested: boolean,
): InkBlock["listMarkers"] | null {
  const options = listNumberingOptions(String(list.attrs?.latexListOptions ?? ""));
  if (!options || options.resume) return null;
  const ordered = list.type === "orderedList";
  const items = list.content ?? [];
  if (state.block.listAccess === "items")
    return {
      labels: items.map((item) => itemMarker(String(item.attrs?.sourceMeta?.itemSource ?? ""))),
      style: "normal",
    };
  const own = items.some((item) => item.attrs?.sourceMeta?.itemSource !== undefined);
  const counted = items.some(
    (item) => item.attrs?.latexCounterStep || item.attrs?.latexItemNumbers,
  );
  const plain = !own && !counted && options.start === 1;
  const level = ordered ? state.enumerateDepth : state.itemizeDepth;
  const drawn = ordered ? "\\arabic*." : nested ? "–" : "∙";
  let label = options.label;
  if (label === null) {
    const { setup } = state.context;
    // A Beamer theme draws the markers. Only the first level's numbers are sure.
    if (setup?.beamer.enabled) label = plain || !ordered || level === 0 ? drawn : null;
    else label = documentListLabel(setup, ordered ? "enumerate" : "itemize", level);
  }
  if (plain && label === drawn) return undefined;
  const format = ordered && label !== null ? latexListLabelPresentation(label) : null;
  const bullet = ordered || label === null ? null : bulletMark(label);
  if (options.label !== null && !format && bullet === null) return null;
  const font = format?.font;
  const style =
    font === "textbf"
      ? "bold"
      : font === "textsc"
        ? "small-caps"
        : font === "textit" || font === "emph"
          ? "italic"
          : "normal";
  // One style covers all the markers, and the label's font is not the one of `\item[...]`.
  if (own && style !== "normal") return null;
  const counter =
    Object.entries(LATEX_COUNTER_STYLES).find(([, css]) => css === format?.style)?.[0] ?? "arabic";
  let value = options.start - 1;
  const labels = items.map(({ attrs }) => {
    const item = attrs?.sourceMeta?.itemSource;
    if (item !== undefined) return itemMarker(String(item));
    if (!ordered) return bullet ?? "";
    const step = /^counter-(set|increment): \S+ (-?\d+)$/u.exec(
      String(attrs?.latexCounterStep ?? ""),
    );
    value = (step?.[1] === "set" ? 0 : value) + Number(step?.[2] ?? 1);
    if (attrs?.latexItemNumbers || !format) return "";
    return format.prefix + latexCounterLabel(value, counter) + format.suffix;
  });
  return { labels, style };
}

/** Read both complete lists and the proved parts of otherwise raw lists. The
 * same markers and item ranges apply at the root, on slides and in nested lists. */
export function readListBlock(
  state: BlockState,
  block: LatexVisualSourceBlock,
  base: number,
  depth: number,
  readEmbedded: typeof readSubBlock,
): InkEmbeddedBlock | null {
  const list = listNode(block);
  if (state.block.listAccess === "source" || block.listAccess === "source") return null;
  const meta = list?.attrs?.sourceMeta;
  if (!list || !meta?.items || meta.raw !== block.source || block.node.attrs?.lockedSource)
    return null;
  const ordered = list.type === "orderedList";
  const markers = listMarkers(state, list, state.inList);
  if (markers === null) return null;
  const restore = state.mark();
  const level = ordered ? "enumerateDepth" : "itemizeDepth";
  state[level]++;
  try {
    const items = readItems(state, block.source, base, meta.items, depth, readEmbedded);
    if (items && !state.invalid)
      return {
        list: ordered ? "ordered" : "bullet",
        ...(markers ? { listMarkers: markers } : {}),
        tree: { kind: "row", items },
      };
    restore();
    return null;
  } finally {
    state[level]--;
  }
}

// One item can hold a command, a display or a float the page cannot edit. Protect those bytes
// alone. A failed reader must leave no field, scope or owner behind for the next one.
function readPart(
  state: BlockState,
  source: string,
  base: number,
  read: () => InkNode | null,
  label = source.replace(/\s+/gu, " ").trim(),
): InkNode {
  const restore = state.mark();
  const part = read();
  if (part && !state.invalid) return part;
  restore();
  state.protect(base, base + source.length);
  const text = `⬚ ${label}`;
  const from = state.offset;
  state.offset += text.length + 1;
  const chip: InkNode = {
    kind: "symbol",
    prose: true,
    chip: true,
    text,
    from,
    to: state.offset - 1,
  };
  // A display that cannot be drawn still shows its tags. Those of other displays in the same
  // protected source would have no place of their own.
  const tags = state.displayTags;
  if (!tags) return chip;
  const rows = tags.at({ at: base });
  if (!rows || rows !== tags.only(base, base + source.length)) return chip;
  const display: InkNode = { kind: "row", presentation: "display", items: [chip] };
  tagDisplay(display, rows);
  return display;
}

// The parser includes whitespace through the next marker in an empty item's prefix.
// Its caret and both join operations must instead agree on the end of this line.
export function listBodyRange(
  state: Pick<BlockState, "block" | "source">,
  item: LatexListItemSource,
  base = 0,
) {
  const from = base + item.bodyFrom;
  if (item.bodyFrom !== item.bodyTo)
    return withTypedSpaces(state, { from, to: base + item.bodyTo });
  // A label may begin on a line after \item. Only the whitespace after
  // the complete opening belongs to the insertion slot.
  const marker = base + item.from;
  const start = marker + state.source.slice(marker, from).trimEnd().length;
  const newline = state.source.slice(start, from).search(/[\r\n]/u);
  const at = newline < 0 ? from : start + newline;
  return withTypedSpaces(state, { from: at, to: at });
}

function readItems(
  state: BlockState,
  source: string,
  base: number,
  listItems: LatexListSource["items"],
  depth: number,
  readEmbedded: typeof readSubBlock,
): InkNode[] | null {
  const result: InkNode[] = [];
  for (const item of listItems) {
    const prefix = source.slice(item.from, item.bodyFrom);
    if (!/^\\item(?:\s*\[[^\]\r\n]*\])?\s*$/u.test(prefix)) {
      const deck = state.context.setup?.beamer;
      if (!deck?.enabled) return null;
      const opening = withLatexBeamerSetup(deck, () => itemOpening(prefix, 0));
      if (!opening || opening === "unread" || opening.length !== prefix.length) return null;
      for (const [spec] of prefix.matchAll(/<[^<>{}\r\n]*>/gu))
        if (!latexListOverlayShown(spec, deck)) return null;
    }
    if (item.bodyFrom === item.bodyTo) {
      const { from, to } = listBodyRange(state, item, base);
      result.push(cell(state, state.source.slice(from, to), from));
      continue;
    }
    if (!item.blocks.length) return null;
    if (item.blocks.length === 1 && item.blocks[0]!.node.type === "paragraph") {
      const body = source.slice(item.bodyFrom, item.bodyTo);
      const from = base + item.bodyFrom;
      result.push(
        readPart(state, body, from, () => proseCell(state, body, from, false, "literals")),
      );
      continue;
    }
    const parts: InkNode[] = [];
    for (const child of item.blocks) {
      const at = item.bodyFrom + child.from;
      if (at + child.source.length > item.bodyTo || !source.startsWith(child.source, at))
        return null;
      parts.push(readChild(state, child, base + at, depth, readEmbedded));
    }
    result.push(parts.length === 1 ? parts[0]! : { kind: "row", items: parts });
  }
  return result;
}

function readChild(
  state: BlockState,
  child: LatexVisualSourceBlock,
  base: number,
  depth: number,
  readEmbedded: typeof readSubBlock,
): InkNode {
  const { node, source } = child;
  const environment = source.startsWith("\\begin{");
  if (
    node.type === "paragraph" ||
    (node.type === "latexRawBlock" && !environment && !node.attrs?.lockedSource)
  )
    return readPart(state, source, base, () =>
      proseCell(state, source.trimEnd(), base, true, "literals"),
    );
  const read = () => {
    if (node.attrs?.lockedSource) return null;
    // Keep the delimiters for the flow reader and map every field against the original
    // list, including indentation and line endings.
    if (node.type === "latexDisplayMath" || /^\\begin\{verbatim\*?\}/u.test(source))
      return cell(state, source, base, true, false, "literals");
    const part = readEmbedded(state, child, base, depth + 1);
    if (part && (part.kind !== "block" || !part.block.protectedBlock)) return part;
    // Spacing and other commands between paragraphs read as they do in running text.
    return environment ? null : cell(state, source, base, true, false, "literals");
  };
  return readPart(state, source, base, read, environment ? protectedBlockLabel(child) : undefined);
}
