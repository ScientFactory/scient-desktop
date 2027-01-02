import { emptyMath } from "../latexDocumentMacros";
import { requiresNumber } from "../latexTableSyntax";
import { hasCaretStop, hasEditableRun } from "./inkRuns";
import { slideMathOptions } from "./inkSlideMath";
import { emptyTableMath } from "./fields";
import { matchingEnvironmentEnd } from "./syntax";
import { inkProse, type InkContext } from "./inkProse";
import { ReferenceReads } from "./inkReferenceReads";
import { displayOrigins, tagDisplay, type DisplayTags } from "./inkDisplayTags";
import { type InkBlock, type InkNode, type InkStyle } from "../display";
import { type LatexVisualSourceBlock } from "../latexVisualDocument";
import { selectionScopes, bareArguments, parseLine, scoped, structuredCells } from "./inkParse";
import type { ListingPresentation } from "../objects";

export function listingTheme(
  style: ListingPresentation | null | undefined,
  { colors, fontScales }: InkContext,
) {
  if (!style) return {};
  const paint = ({ color, bold, italic }: ListingPresentation["basic"]) => ({
    color: color.replace(
      /var\(--scient-color-([\w-]+)\)/gu,
      (_token, name: string) => colors[name] ?? "inherit",
    ),
    bold,
    italic,
  });
  return {
    scale: Object.hasOwn(fontScales, style.basic.size) ? fontScales[style.basic.size]! : 1,
    theme: {
      basic: paint(style.basic),
      keyword: paint(style.keyword),
      string: paint(style.string),
      comment: paint(style.comment),
      number: paint(style.number),
      language: style.language,
    },
  };
}

export interface SourceRange {
  readonly from: number;
  readonly to: number;
}

export interface TableCellOwner {
  readonly row: number;
  readonly column: number;
  readonly loc: SourceRange;
  readonly numeric: boolean;
}

// TeX ignores spaces around a table cell, list item or caption, so their readers leave that
// padding out. A space just typed there is the start of the next word. Remember
// the edited field's own bytes, so the reader can tell it from the padding.
const typedRanges = new WeakMap<LatexVisualSourceBlock, readonly SourceRange[]>();
export function hasTypedSpaces(block: LatexVisualSourceBlock) {
  return typedRanges.has(block);
}
export function rememberTyped(block: LatexVisualSourceBlock, ranges: readonly SourceRange[]) {
  if (ranges.length) typedRanges.set(block, ranges);
}
// Keep remembered fields at the same bytes when `change` replaces another part of the block.
export function typedRangesAfter(
  block: LatexVisualSourceBlock,
  change: SourceRange & { readonly length: number },
) {
  const shift = change.length - (change.to - change.from);
  return (typedRanges.get(block) ?? []).flatMap((range) => {
    if (range.to <= change.from) return [range];
    return range.from >= change.to ? [{ from: range.from + shift, to: range.to + shift }] : [];
  });
}
// Extend a trimmed range over the spaces typed at its edges, and over nothing else.
export function withTypedSpaces(
  state: Pick<BlockState, "block" | "source">,
  range: SourceRange,
): SourceRange {
  const blank = (from: number, to: number) => !state.source.slice(from, to).trim();
  for (const typed of typedRanges.get(state.block) ?? []) {
    // An empty range can lie anywhere in the padding, also on another line.
    if (range.from === range.to) {
      if (blank(Math.min(range.from, typed.from), Math.max(range.to, typed.to))) range = typed;
    } else if (
      typed.from <= range.to &&
      range.from <= typed.to &&
      blank(typed.from, range.from) &&
      blank(range.to, typed.to)
    )
      range = { from: Math.min(range.from, typed.from), to: Math.max(range.to, typed.to) };
  }
  return range;
}

// Each projection owns its offsets and source ranges, including those of nested blocks.
export class BlockState {
  readonly node: LatexVisualSourceBlock["node"];
  readonly source: string;
  readonly block: LatexVisualSourceBlock;
  readonly context: InkContext;
  readonly reads = new ReferenceReads();
  readonly gapBefore: string;
  readonly displayTags: DisplayTags | undefined;
  constructor(block: LatexVisualSourceBlock, context: InkContext, gapBefore: string) {
    this.block = block;
    this.context = {
      ...context,
      reads: this.reads,
      ...(block.listAccess && { listAccess: block.listAccess }),
    };
    this.gapBefore = gapBefore;
    this.node = block.node;
    this.source = block.source;
    this.displayTags = context.displayTags.get(block.id)?.after(block.source);
  }
  readonly scopes: {
    first: number;
    last: number;
    from: number;
    to: number;
    split?: number;
    /** Printed symbols outside the first and last editable fields of this object. */
    printedFrom?: number;
    printedTo?: number;
    matrix?: "cell" | "grid";
    operatorEnd?: number;
  }[] = [];
  readonly fields: InkBlock["fields"][number][] = [];
  readonly ranges: number[] = [];
  references?: { from: number; to: number }[];
  singleTokenRanges: Set<number> | undefined;
  textArgumentRanges: Set<number> | undefined;
  placeholder: string | undefined;
  placeholderReplace: { from: number; to: number } | undefined;
  figureWidth: number | undefined;
  readonly owners: (TableCellOwner | undefined)[] = [];

  /** A float may stack grids with different column specifications. The grid that
   * produced a field owns both its source range and its input constraints. */
  ownTableCell(
    start: number,
    row: number,
    column: number,
    loc: SourceRange,
    kind: string | undefined,
  ) {
    const owner = { row, column, loc, numeric: requiresNumber(kind, this.source, loc) };
    for (let i = start; i < this.fields.length; i++) {
      this.owners[i] = owner;
      this.fields[i] = { ...this.fields[i]!, cell: { row, column } };
    }
  }
  table: InkBlock["table"];
  heading: InkBlock["heading"];
  list: InkBlock["list"];
  itemizeDepth = 0;
  enumerateDepth = 0;
  get inList() {
    return this.itemizeDepth > 0 || this.enumerateDepth > 0;
  }
  listMarkers: InkBlock["listMarkers"];
  description: InkBlock["description"];
  examList: InkBlock["examList"];
  algorithm: InkBlock["algorithm"];
  colorBox: InkBlock["colorBox"];
  slide: InkBlock["slide"];
  slideBlock: InkBlock["slideBlock"];
  framedBox: InkBlock["framedBox"];
  listing: InkBlock["listing"];
  statement: InkBlock["statement"];
  spacing: number | undefined;
  equationNumber: string | undefined;
  equationRows: InkBlock["equationRows"];
  alignment: InkBlock["alignment"];
  callout: InkBlock["callout"];
  columns: InkBlock["columns"];
  contents: InkBlock["contents"];
  referenceList: InkBlock["referenceList"];
  figureLayout: InkBlock["figureLayout"];
  panelArtworks:
    | Map<
        string,
        | { readonly kind: "tikz"; readonly code: string }
        | {
            readonly kind: "image";
            readonly path: string;
            readonly alt: string;
            readonly options: string;
            readonly width: string;
          }
      >
    | undefined;
  rich = false;
  // Raw input can resolve to ordinary text after command expansion.
  proseFlow = false;
  requiresMathLayout = false;
  figure = false;
  hasProtectedChip = false;
  hasOpaqueChip = false;
  // In a list or slide, adjacent fields can belong to different source
  // objects. Keep the registered roots in field order for range edits.
  sourceCells?: { tree: InkNode; first: number; last: number; from: number; to: number }[];
  protectedRanges?: { from: number; to: number }[];
  protect(from: number, to: number) {
    this.hasProtectedChip = this.hasOpaqueChip = true;
    if (this.sourceCells || this.inList || this.node.attrs?.layout?.kind === "slide")
      (this.protectedRanges ??= []).push({ from, to });
  }
  offset = 0;
  invalid = false;
  /** Roll back registrations made by a reader that declined a child or cell. */
  mark(): () => void {
    const fields = this.fields.length;
    const scopes = this.scopes.length;
    const owners = this.owners.length;
    const references = this.references?.length ?? 0;
    const sourceCells = this.sourceCells;
    const cells = sourceCells?.length ?? 0;
    const ranges = this.protectedRanges?.length ?? 0;
    const artworks = this.panelArtworks?.size ?? 0;
    const { offset, requiresMathLayout, hasProtectedChip, hasOpaqueChip, rich, invalid } = this;
    return () => {
      for (let i = fields; i < this.ranges.length; i++) {
        const start = this.ranges[i]!;
        this.singleTokenRanges?.delete(start);
        this.textArgumentRanges?.delete(start);
      }
      this.fields.length = this.ranges.length = fields;
      this.scopes.length = scopes;
      this.owners.length = owners;
      if (this.references) this.references.length = references;
      if (sourceCells) {
        this.sourceCells = sourceCells;
        sourceCells.length = cells;
      } else delete this.sourceCells;
      if (this.protectedRanges) this.protectedRanges.length = ranges;
      if (this.panelArtworks && this.panelArtworks.size > artworks) {
        for (const key of [...this.panelArtworks.keys()].slice(artworks))
          this.panelArtworks.delete(key);
      }
      Object.assign(this, {
        offset,
        requiresMathLayout,
        hasProtectedChip,
        hasOpaqueChip,
        rich,
        invalid,
      });
    };
  }
}

export const unsafe = /[\\{}^_$%&#~\r\n\t\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;

export function unsafeFieldText(field: { address?: "literal" | "argument" }, value: string) {
  return field.address === "literal"
    ? /[\\{}\r\n\t\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(value)
    : unsafe.test(value);
}

export function makeDisplaySymbol(state: BlockState, text: string, bold = false): InkNode {
  const sym: InkNode = {
    kind: "symbol",
    prose: true,
    text,
    from: state.offset,
    to: state.offset + text.length,
  };
  state.offset += text.length + 1;
  return bold ? { kind: "row", presentation: "bold", items: [sym] } : sym;
}
function parseFieldLine(state: BlockState, value: string, base: number) {
  const options = slideMathOptions(state.context, {
    onOverlayBoundary(from, to) {
      state.protect(base + from, base + to);
    },
  });
  return parseLine(value, state.context.setup?.math ?? emptyMath, options);
}

// Register exactly the tree that passed validation. A display the parser left
// literal must stay protected, both on its own and inside another block.
export function displayCell(state: BlockState, value: string, base: number) {
  const tree = parseFieldLine(state, value, base);
  if (tree.kind !== "row" || tree.items.some((item) => item.kind === "run" && !item.math))
    return null;
  tagDisplay(tree, state.displayTags?.only(base, base + value.length));
  registerCell(state, tree, value, base);
  return tree;
}

// With no text beside it, a bare placeholder says nothing. Show the command it stands for.
function nameChips(node: InkNode, value: string): void {
  if (node.kind === "row") for (const item of node.items) nameChips(item, value);
  if (node.kind !== "symbol" || !node.chip || node.text !== "⬚") return;
  node.text += " " + value.slice(node.from, node.to).replace(/\s+/gu, " ");
}

// A URL or a label key prints characters that are commands elsewhere. Typing cannot write
// them back unchanged, so show them as fixed text between the fields around them.
function fixLiterals(node: InkNode, depth = 0): InkNode {
  if (node.kind === "row") {
    node.items = node.items.map((item) => fixLiterals(item, depth + 1));
    return node;
  }
  // Depth 1 is the running text itself. Only an argument holds literal characters.
  return depth > 1 && node.kind === "run" && !node.math && unsafeFieldText(node, node.text)
    ? { kind: "symbol", prose: true, text: node.text, from: node.from, to: node.to }
    : node;
}

export function cell(
  state: BlockState,
  value: string,
  base: number,
  flow = false,
  proof = false,
  // `atoms` also takes a field that holds only references or chips, with no text to edit.
  // `literals` also shows a URL or key that cannot be typed into.
  allowChips: boolean | "atoms" | "literals" = false,
  tableCell = false,
): InkNode {
  // Most readers trim the text they pass.
  let typedEdges: ((range: SourceRange) => SourceRange) | undefined;
  if (hasTypedSpaces(state.block) && state.source.startsWith(value, base)) {
    const typed = withTypedSpaces(state, { from: base, to: base + value.length });
    base = typed.from;
    value = state.source.slice(typed.from, typed.to);
    typedEdges = ({ from, to }) => {
      const range = withTypedSpaces(state, { from: typed.from + from, to: typed.from + to });
      return { from: range.from - typed.from, to: range.to - typed.from };
    };
  }
  // Recover an empty inline slot at its actual source position. Do not
  // normalize the file on open or reinterpret display math in prose.
  const emptyCell = tableCell && emptyTableMath(value);
  const middle = value.length / 2;
  let tree: InkNode | null = emptyCell
    ? {
        kind: "row",
        items: [
          scoped({ kind: "run", math: true, from: middle, to: middle, text: "" }, 0, value.length),
        ],
      }
    : flow
      ? null
      : parseFieldLine(state, value, base);
  if (
    !tree ||
    (tree.kind === "row" &&
      tree.items.some((n) => n.kind === "run" && !n.math && unsafe.test(n.text)))
  ) {
    const literalUrls = state.node.type === "paragraph" && base === 0 && value === state.source;
    const edges = { literalUrls, ...(typedEdges && { typedEdges }) };
    tree = inkProse(value, state.context, 0, value.length, 0, proof, edges);
    if (!tree && allowChips) {
      let usedChip = false;
      let opaque = false;
      const fallback = inkProse(value, state.context, 0, value.length, 0, proof, {
        ...edges,
        allowProtectedChips: true,
        onProtectedChip: (kind) => {
          usedChip = true;
          if (kind !== "reference") opaque = true;
        },
      });
      if (fallback && (typeof allowChips === "string" || hasEditableRun(fallback))) {
        tree = fallback;
        if (usedChip) state.hasProtectedChip = true;
        if (opaque) state.protect(base, base + value.length);
      }
    }
    if (!tree) {
      state.invalid = true;
      return { kind: "row", items: [] };
    }
    state.rich = true;
    if (allowChips === "literals") {
      tree = fixLiterals(tree);
      if (!hasEditableRun(tree)) nameChips(tree, value);
    }
  }
  return registerCell(state, tree, value, base, flow, tableCell);
}

export function registerCell(
  state: BlockState,
  tree: InkNode,
  value: string,
  base: number,
  flow = false,
  tableCell = false,
) {
  // Empty symbols (for example a color declaration) occupy an internal
  // position but contribute nothing to a visible selection.
  let symbols: Extract<InkNode, { kind: "symbol" }>[] | undefined;
  function visit(
    n: InkNode,
    part?: "numerator" | "denominator",
    styles: readonly InkStyle[] = [],
  ): void {
    const first = state.fields.length;
    const firstSymbol = symbols?.length ?? 0;
    let split: number | undefined;
    switch (n.kind) {
      case "symbol":
      case "run": {
        if (n.kind === "symbol" && n.uprightOperator) state.requiresMathLayout = true;
        if (n.delimiterSize || (n.kind === "symbol" && (n.space || /^[‖∣∥]$/u.test(n.text))))
          state.requiresMathLayout = true;
        const from = n.from;
        // A chip may be produced on the first parse, without the fallback
        // reader. Register it here while we still know its source coordinates,
        // regardless of whether this is a paragraph, theorem or nested cell.
        if (n.kind === "symbol") {
          if (n.chip && !n.reference) state.hasProtectedChip = state.hasOpaqueChip = true;
          if (
            n.chip ||
            (n.prose &&
              !n.text &&
              /^\\(?:label|index|nocite)(?![A-Za-z@])/u.test(value.slice(from, n.to)))
          )
            (state.protectedRanges ??= []).push({ from: base + from, to: base + n.to });
        }
        if (n.kind === "symbol" && n.reference)
          (state.references ??= []).push({ from: base + from, to: base + n.to });
        n.from = state.offset;
        n.to = state.offset + n.text.length;
        state.offset = n.to + 1;
        if (n.kind === "symbol" && n.text) (symbols ??= []).push(n);
        if (n.kind === "run") {
          if (n.upright) (state.textArgumentRanges ??= new Set()).add(base + from);
          if (bareArguments.has(n)) (state.singleTokenRanges ??= new Set()).add(base + from);
          if (unsafeFieldText(n, n.text) || value.slice(from, from + n.text.length) !== n.text)
            state.invalid = true;
          const activeStyles = n.style && !styles.includes(n.style) ? [...styles, n.style] : styles;
          state.fields.push({
            from: n.from,
            text: n.text,
            math: n.math,
            ...(n.address ? { address: n.address } : {}),
            ...(n.cellBoundary ? { cellBoundary: true } : {}),
            ...(part ? { part } : {}),
            ...(activeStyles.length ? { styles: Object.freeze(activeStyles.slice()) } : {}),
          });
          state.ranges.push(base + from);
        }
        break;
      }
      case "row": {
        const origin = displayOrigins.get(n);
        if (origin) tagDisplay(n, state.displayTags?.at({ ...origin, at: base + origin.at }));
        if (n.mathGroup) state.rich = true;
        // A macro can introduce an accent, a font or a fence without
        // spelling it in the source. Choose layout from the parsed shape.
        if (structuredCells.has(n) || n.mathStyle || n.stretchFences || n.presentation || n.color)
          state.requiresMathLayout = true;
        if (n.raise || n.lap || n.mathClass) state.requiresMathLayout = true;
        const p = n.presentation;
        const nextStyles =
          (p === "bold" || p === "italic" || p === "underline" || p === "code" || p === "strike") &&
          !styles.includes(p)
            ? [...styles, p]
            : styles;
        if (tableCell) {
          // Adjacent control words and symbols at the end of inline
          // math have no literal character to carry the caret. Keep this
          // stop inside the formula, before offsets become display offsets.
          const items: InkNode[] = [];
          for (const [j, child] of n.items.entries()) {
            items.push(child);
            if (child.kind !== "symbol" || child.chip || child.prose) continue;
            const next = n.items[j + 1];
            const adjacent =
              next?.kind === "symbol" &&
              !next.chip &&
              child.to === next.from &&
              /^\\[A-Za-z]+$/u.test(value.slice(next.from, next.to));
            const closing = value[child.to] === "$" || value.startsWith("\\)", child.to);
            if ((adjacent || closing) && /^\\[A-Za-z]+$/u.test(value.slice(child.from, child.to)))
              items.push({
                kind: "run",
                math: true,
                from: child.to,
                to: child.to,
                text: "",
                exit: true,
              });
          }
          n.items = items;
        }
        for (const child of n.items) visit(child, part, nextStyles);
        if (n.annotation) {
          split = state.fields.length;
          visit(n.annotation, part, nextStyles);
        }
        break;
      }
      case "grid":
        for (const row of n.rows) for (const item of row) visit(item, part, styles);
        break;
      case "frac":
        if (n.binom) state.requiresMathLayout = true;
        visit(n.top, "numerator", styles);
        split = state.fields.length;
        visit(n.bottom, "denominator", styles);
        break;
      case "root":
        if (n.index) {
          state.requiresMathLayout = true;
          visit(n.index, part, styles);
        }
        visit(n.body, part, styles);
        break;
      case "block":
        break;
      case "script": {
        if (n.placement) state.requiresMathLayout = true;
        const singleBase =
          n.base.kind === "run"
            ? n.base
            : n.base.kind === "row" && n.base.items.length === 1 && n.base.items[0]!.kind === "run"
              ? n.base.items[0]!
              : null;
        if (singleBase && /[_^]/u.test(value[singleBase.to] ?? ""))
          (state.singleTokenRanges ??= new Set<number>()).add(base + singleBase.from);
        visit(n.base, part, styles);
        if (n.sub) visit(n.sub, part, styles);
        if (n.sup) visit(n.sup, part, styles);
        break;
      }
    }
    const scopes = first < state.fields.length && selectionScopes.get(n);
    if (scopes) {
      const last = state.fields.length - 1;
      const head = symbols?.[firstSymbol],
        tail = symbols?.at(-1);
      scopes.forEach(({ from, to, matrix, operatorEnd }) =>
        state.scopes.push({
          first,
          last,
          from: base + from,
          to: base + to,
          ...(head && head.from < state.fields[first]!.from ? { printedFrom: head.from } : {}),
          ...(tail && tail.from > state.fields[last]!.from ? { printedTo: tail.to } : {}),
          ...(split !== undefined ? { split } : {}),
          ...(matrix ? { matrix } : {}),
          ...(operatorEnd !== undefined ? { operatorEnd: base + operatorEnd } : {}),
        }),
      );
    }
  }
  // Give the browser a source position on both sides of a paragraph
  // object. An empty run consumes no bytes, even at a citation boundary.
  if (state.inList && tree.kind === "row" && value) {
    // Enter before math or a styled group creates an item whose first editable
    // text is inside the object. Keep a prose caret just outside it as well.
    const first = tree.items[0];
    if (
      (first?.kind !== "run" || first.math) &&
      ((first?.kind === "symbol" && first.reference) || hasCaretStop(tree))
    )
      tree.items.unshift({ kind: "run", math: false, text: "", from: 0, to: 0 });
  }
  if (state.node.type === "paragraph" && tree.kind === "row" && !base && value === state.source) {
    const first = tree.items[0];
    const last = tree.items.at(-1);
    if (
      (first?.kind === "symbol" && first.reference) ||
      (/^(?:\$(?!\$)|\\\()/u.test(value) && tree.items.length > 1)
    )
      tree.items.unshift({ kind: "run", math: false, text: "", from: 0, to: 0 });
    if (last?.kind === "row" && last.presentation === "footnote")
      tree.items.push({ kind: "run", math: false, text: "", from: value.length, to: value.length });
  }
  // ArrowRight exits inline math into prose. In a table the empty
  // exit is a caret stop, not an extra cell for Tab to visit.
  const last = tree.kind === "row" ? tree.items.at(-1) : undefined;
  if (
    (state.node.type === "paragraph" ||
      state.inList ||
      (flow && last?.kind === "row" && last.presentation === "math") ||
      (tableCell && /\$\{[^$]*\}\$$/u.test(value))) &&
    tree.kind === "row" &&
    !value.endsWith("\\$") &&
    (value.endsWith("$") || value.endsWith("\\)"))
  ) {
    tree.items.push({
      kind: "run",
      from: value.length,
      to: value.length,
      text: "",
      math: false,
      ...(tableCell ? { cellBoundary: true } : {}),
    });
  }
  const first = state.fields.length;
  visit(tree);
  if (state.sourceCells || state.inList || state.node.attrs?.layout?.kind === "slide") {
    (state.sourceCells ??= []).push({
      tree,
      first,
      last: state.fields.length - 1,
      from: base,
      to: base + value.length,
    });
  }
  return tree;
}
/** Equations that share a number, with words or several displays between the delimiters. */
export function readSubequations(
  state: BlockState,
  source: string,
  base: number,
): InkNode | undefined {
  if (
    !source.startsWith("\\begin{subequations}") ||
    matchingEnvironmentEnd(source, 0) !== source.trimEnd().length
  )
    return;
  const restore = state.mark();
  const tree = cell(state, source, base, true, false, true);
  if (!state.invalid && hasEditableRun(tree)) return tree;
  restore();
  return;
}
export function unwrapEnvironment(
  state: BlockState,
  env: string,
): { from: number; to: number } | null {
  const open = "\\begin{" + env + "}";
  const close = "\\end{" + env + "}";
  if (!state.source.startsWith(open) || !state.source.endsWith(close)) return null;
  let from = open.length;
  const body = state.source.slice(from, -close.length);
  const lead = /^\r?\n/u.exec(body)?.[0].length ?? 0;
  const trail = /\r?\n$/u.exec(body)?.[0].length ?? 0;
  from += lead;
  const to = state.source.length - close.length - trail;
  return from <= to ? { from, to } : null;
}
// Beamer slots and list items end at the last non-space token. Keep a space
// typed after it in the same editable run while leaving line breaks, indentation
// and the following command outside the field.
export function proseCell(
  state: BlockState,
  value: string,
  base: number,
  flow = true,
  allowChips: true | "literals" = true,
) {
  if (state.node.attrs?.layout?.kind === "slide" && value) {
    const end = base + value.length;
    let to = end;
    while (state.source[to] === " ") to++;
    if (to > end) value += state.source.slice(end, to);
  }
  return cell(state, value, base, flow, false, allowChips);
}
