import { latexListOverlayShown, withLatexBeamerSetup } from "../latexBeamer";
import { itemOpening } from "./lists";
import { slideMathOptions } from "./inkSlideMath";
import { emptyTableMath } from "./fields";
import { inkProse, numberedDisplays, type InkContext } from "./inkProse";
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
// TeX ignores spaces around a table cell or caption, so their readers leave that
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
export function withTypedSpaces(state: BlockState, range: SourceRange): SourceRange {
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
  readonly gapBefore: string;
  constructor(block: LatexVisualSourceBlock, context: InkContext, gapBefore: string) {
    this.block = block;
    this.context = context;
    this.gapBefore = gapBefore;
    this.node = block.node;
    this.source = block.source;
  }
  readonly scopes: {
    first: number;
    last: number;
    from: number;
    to: number;
    split?: number;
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
  readonly owners: (
    | { row: number; column: number; loc: { from: number; to: number } }
    | undefined
  )[] = [];
  table: InkBlock["table"];
  heading: InkBlock["heading"];
  list: InkBlock["list"];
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
  // Slide displays keep their children outside view.tree. Record the
  // registered roots in field order for selection and clipboard traversal.
  sourceCells?: { tree: InkNode; first: number; last: number; from: number; to: number }[];
  protectedRanges?: { from: number; to: number }[];
  protect(from: number, to: number) {
    this.hasProtectedChip = this.hasOpaqueChip = true;
    if (this.node.attrs?.layout?.kind === "slide") (this.protectedRanges ??= []).push({ from, to });
  }
  offset = 0;
  nestedDisplay = 0;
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
    const {
      offset,
      nestedDisplay,
      requiresMathLayout,
      hasProtectedChip,
      hasOpaqueChip,
      rich,
      invalid,
    } = this;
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
        nestedDisplay,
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
export function hasEditableRun(n: InkNode): boolean {
  if (n.kind === "run") return n.text.trim().length > 0;
  if (n.kind === "symbol") return false;
  if (n.kind === "block") return n.block.tree ? hasEditableRun(n.block.tree) : false;
  if (n.kind === "row")
    return n.items.some(hasEditableRun) || (n.annotation ? hasEditableRun(n.annotation) : false);
  if (n.kind === "grid") return n.rows.some((r) => r.some(hasEditableRun));
  if (n.kind === "frac") return hasEditableRun(n.top) || hasEditableRun(n.bottom);
  if (n.kind === "root")
    return hasEditableRun(n.body) || (n.index ? hasEditableRun(n.index) : false);
  return (
    hasEditableRun(n.base) ||
    (n.sup ? hasEditableRun(n.sup) : false) ||
    (n.sub ? hasEditableRun(n.sub) : false)
  );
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
  return parseLine(value, state.context.setup?.math.macros ?? {}, options);
}

// Register exactly the tree that passed validation. A display the parser left
// literal must stay protected, both on its own and inside another block.
export function displayCell(state: BlockState, value: string, base: number) {
  const tree = parseFieldLine(state, value, base);
  if (tree.kind !== "row" || tree.items.some((item) => item.kind === "run" && !item.math))
    return null;
  registerCell(state, tree, value, base);
  return tree;
}

export function cell(
  state: BlockState,
  value: string,
  base: number,
  flow = false,
  proof = false,
  // `atoms` also takes a field that holds only references or chips, with no text to edit.
  allowChips: boolean | "atoms" = false,
  tableCell = false,
): InkNode {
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
    tree = inkProse(value, state.context, 0, value.length, 0, proof, { literalUrls });
    if (!tree && allowChips) {
      let usedChip = false;
      let opaque = false;
      const fallback = inkProse(value, state.context, 0, value.length, 0, proof, {
        literalUrls,
        allowProtectedChips: true,
        onProtectedChip: (kind) => {
          usedChip = true;
          if (kind !== "reference") opaque = true;
        },
      });
      if (fallback && (allowChips === "atoms" || hasEditableRun(fallback))) {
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
  function visit(
    n: InkNode,
    part?: "numerator" | "denominator",
    styles: readonly InkStyle[] = [],
  ): void {
    const first = state.fields.length;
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
        if (numberedDisplays.has(n)) {
          const number = state.context.nestedNumbers.get(state.block.id)?.[state.nestedDisplay++];
          if (number && !n.equationNumber) n.equationNumber = number;
        }
        if (n.mathGroup) state.rich = true;
        // A macro can introduce an accent, a font or a fence without
        // spelling it in the source. Choose layout from the parsed shape.
        if (structuredCells.has(n) || n.mathStyle || n.stretchFences || n.presentation || n.color)
          state.requiresMathLayout = true;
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
        if (n.annotation) visit(n.annotation, part, nextStyles);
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
    if (first < state.fields.length) {
      selectionScopes.get(n)?.forEach(({ from, to, matrix, operatorEnd }) =>
        state.scopes.push({
          first,
          last: state.fields.length - 1,
          from: base + from,
          to: base + to,
          ...(split !== undefined ? { split } : {}),
          ...(matrix ? { matrix } : {}),
          ...(operatorEnd !== undefined ? { operatorEnd: base + operatorEnd } : {}),
        }),
      );
    }
  }
  // Give the browser a source position on both sides of a paragraph
  // object. An empty run consumes no bytes, even at a citation boundary.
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
      state.list ||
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
  if (state.node.attrs?.layout?.kind === "slide") {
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
export function proseCell(state: BlockState, value: string, base: number, flow = true) {
  if (state.node.attrs?.layout?.kind === "slide" && value) {
    const end = base + value.length;
    let to = end;
    while (state.source[to] === " ") to++;
    if (to > end) value += state.source.slice(end, to);
  }
  return cell(state, value, base, flow, false, true);
}

export function readListItems(
  state: BlockState,
  listSource: string,
  baseOffset: number,
  listItems: readonly {
    from: number;
    bodyFrom: number;
    bodyTo: number;
    blocks?: readonly {
      node: LatexVisualSourceBlock["node"];
      from: number;
      to: number;
      source: string;
    }[];
  }[],
): InkNode[] | null {
  const result: InkNode[] = [];
  for (const item of listItems) {
    const prefix = listSource.slice(item.from, item.bodyFrom);
    if (!/^\\item(?:\s*\[[^\]\r\n]*\])?\s*$/u.test(prefix)) {
      const deck = state.context.setup?.beamer;
      if (!deck?.enabled) return null;
      const opening = withLatexBeamerSetup(deck, () => itemOpening(prefix, 0));
      if (!opening || opening === "unread" || opening.length !== prefix.length) return null;
      for (const [spec] of prefix.matchAll(/<[^<>{}\r\n]*>/gu))
        if (!latexListOverlayShown(spec, deck)) return null;
    }
    // An empty item owns whitespace up to the next command. Insert before
    // the newline so typing doesn't consume the separator or indent the body.
    if (item.bodyFrom === item.bodyTo) {
      const lead = listSource.slice(item.from, item.bodyFrom);
      const newline = lead.search(/[\r\n]/u);
      const insertion = newline < 0 ? item.bodyFrom : item.from + newline;
      result.push(cell(state, "", baseOffset + insertion));
      continue;
    }
    if (!item.blocks?.length) return null;
    if (item.blocks.length === 1 && item.blocks[0]!.node.type === "paragraph") {
      result.push(
        proseCell(
          state,
          listSource.slice(item.bodyFrom, item.bodyTo),
          baseOffset + item.bodyFrom,
          false,
        ),
      );
      continue;
    }
    const parts: InkNode[] = [];
    let cursor = item.bodyFrom;
    for (const child of item.blocks) {
      const idx = listSource.indexOf(child.source, cursor);
      if (idx < 0 || idx + child.source.length > item.bodyTo) return null;
      if (child.node.type === "paragraph") {
        parts.push(proseCell(state, child.source.trimEnd(), baseOffset + idx));
      } else if (
        !child.node.attrs?.lockedSource &&
        (child.node.type === "latexDisplayMath" || /^\\begin\{verbatim\*?\}/u.test(child.source))
      ) {
        // An item can contain prose, then a display or literal, then prose again.
        // Keep the child delimiters for the flow reader and map every field
        // against the original list, including indentation and line endings.
        parts.push(cell(state, child.source, baseOffset + idx, true, false, true));
      } else if (child.node.type === "bulletList" || child.node.type === "orderedList") {
        const childMeta = child.node.attrs?.sourceMeta;
        if (!Array.isArray(childMeta?.items)) return null;
        const nested = readListItems(state, child.source, baseOffset + idx, childMeta.items);
        if (!nested) return null;
        parts.push({
          kind: "row",
          presentation: child.node.type === "orderedList" ? "orderedList" : "list",
          items: nested,
        });
      } else {
        return null;
      }
      cursor = idx + child.source.length;
    }
    result.push(parts.length === 1 ? parts[0]! : { kind: "row", items: parts });
  }
  return result;
}
