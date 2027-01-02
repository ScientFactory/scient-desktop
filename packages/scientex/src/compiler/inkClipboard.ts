import { visitInkChildren } from "./inkTraversal";
import { allowsCellEdit } from "./inkTableEditing";
import {
  latexNeedsArgumentSeparator,
  latexNeedsCommandSeparator,
  latexNeedsTokenGroup,
} from "../latexSourceSyntax";
import { escapeText } from "./tokens";
import {
  type InkNode,
  type InkClipboardPayload,
  type InkPoint,
  type InkSelection,
} from "../display";
import { latexLabelInventory, renameLatexLabel } from "../latexLabelAuthoring";
import { hasTableGrid, latexTableSourceShape } from "../latexTableAuthoring";
import { latexTableSelectionBounds } from "./tables";
import { compileScientex, latexVisualTableCellsClipboard } from "../latexVisualDocument";
import { isBalancedLatexSlice, latexCommentRanges } from "./syntax";
import { rawCellRange } from "./inkFloats";
import { unsafe } from "./inkFields";
import {
  locatesChips,
  hasWholeEnvironments,
  inSingleParagraphArgument,
  keepsUnselectedSource,
  isProse,
  isBalancedSource,
  visibleSource,
  preservesUnselectedRanges,
  splitRange,
} from "./inkSelectionSource";
import { type Entry, describe } from "./inkProjection";
import { canSplitRawProse, plain, type EditContext } from "./inkEditContext";

// A complete object may contain non-editable parts. Keep those in the
// compiler, off the system clipboard. The key holds no document or session.
const localCopies = new WeakMap<InkClipboardPayload, string>();
export function localClipboardSource(payload: InkClipboardPayload) {
  return localCopies.get(payload);
}

function localCopy(fallback: InkClipboardPayload, source: string): InkClipboardPayload {
  if (
    !source ||
    source.length > 1_000_000 ||
    !/^\s*\\(?:begin\s*\{|begingroup\b)/u.test(source) ||
    /\\(?:input|include|subfile|import|documentclass|usepackage|write|openout)\b|\\begin\s*\{document\}/u.test(
      source,
    )
  )
    return fallback;
  const payload = { ...fallback, localOnly: true } as const;
  localCopies.set(payload, source);
  return payload;
}

// A copied equation gets a new key. Retarget only references inside the copy.
function latexEquationPasteSource(
  source: string,
  documentSource: string,
  setupSource: string,
  replaced: () => string,
): string {
  if (!source.includes("\\label") || !source.includes("\\begin")) return source;
  const incoming = latexLabelInventory(source);
  if (!incoming.targets.length || incoming.incomplete) return source;
  const destination = latexLabelInventory(documentSource);
  const defined = new Set(destination.targets.map(({ key }) => key));
  const conflicts = incoming.targets.filter(({ key, duplicate }) => !duplicate && defined.has(key));
  if (!conflicts.length) return source;

  const removed = new Set(latexLabelInventory(replaced()).targets.map(({ key }) => key));
  const reserved = new Set([...defined, ...destination.unresolved, ...incoming.unresolved]);
  for (const target of incoming.targets) reserved.add(target.key);
  if (setupSource !== documentSource) {
    const setup = latexLabelInventory(setupSource);
    for (const target of setup.targets) reserved.add(target.key);
    for (const key of setup.unresolved) reserved.add(key);
  }
  const { blocks } = compileScientex(source, 0, setupSource);
  let result = source;
  for (const { key, from, to } of conflicts) {
    if (removed.has(key) || source.slice(from, to) !== key) continue;
    const equation = blocks.find((block) => block.from <= from && to <= block.to);
    if (
      equation?.node.type !== "latexDisplayMath" ||
      !equation.node.attrs?.numberingSource ||
      equation.node.attrs.lockedSource
    )
      continue;
    let next = key + "-copy";
    for (let n = 2; reserved.has(next); n++) next = key + "-copy-" + n;
    const renamed = renameLatexLabel(result, key, next);
    if ("error" in renamed) return source;
    reserved.add(next);
    result = renamed.source;
  }
  return result;
}

// Deleting text can join a command to the next word, or turn literal
// brackets into an optional argument of a line break. Keep the caret and
// selection offsets in the original prefix and suffix.
function proseReplacement(prefix: string, text: string, suffix: string) {
  const next = text || suffix;
  if (latexNeedsCommandSeparator(prefix, next) || latexNeedsArgumentSeparator(prefix, text, suffix))
    return "{}" + text;
  return text;
}

// A space terminates a control word without introducing another math atom.
// Deleting a whole structure can bring the two remaining sides together.
function mathReplacement(prefix: string, text: string, suffix: string) {
  const next = text || suffix;
  if (/^[A-Za-z@]/u.test(next) && latexNeedsCommandSeparator(prefix, next)) text = " " + text;
  if (/^[A-Za-z@]/u.test(suffix) && latexNeedsCommandSeparator(text, suffix)) text += " ";
  return text;
}

// A paste in one item must not turn its siblings into raw source. Slides
// can also have opaque overlays without a registered source range.
function preservesContainer(left: Entry, next: Entry, from: number, to: number) {
  if (
    !(left.view.slide && next.view.slide) &&
    !(left.view.list && next.view.list) &&
    !(left.view.table && next.view.table)
  )
    return false;
  if (
    left.view.slide &&
    (left.hasOpaqueChip || next.hasOpaqueChip) &&
    !left.protectedRanges?.length
  )
    return false;
  return (
    !left.protectedRanges?.some((range) => range.from < to && range.to > from) &&
    preservesUnselectedRanges(left, from, left, to, [next], "protectedRanges")
  );
}

function editableCellSpan(entry: Entry, from: number, to: number) {
  return (
    from <= to &&
    entry.sourceCells?.some((cell) => cell.from <= from && to <= cell.to) &&
    !entry.protectedRanges?.some((range) => range.from < to && range.to > from) &&
    !latexCommentRanges(entry.source.slice(from, to)).length
  );
}

// Separate children can have a title delimiter, an overlay command
// or a list marker between them. Only whitespace is a paragraph seam.
function crossesCellBoundary(entry: Entry, first: number, last: number) {
  let previousEnd: number | undefined;
  for (const cell of entry.sourceCells ?? []) {
    if (cell.first > last) break;
    if (cell.last < first || cell.last < cell.first) continue;
    if (
      previousEnd !== undefined &&
      (previousEnd > cell.from || entry.source.slice(previousEnd, cell.from).trim())
    )
      return true;
    previousEnd = cell.to;
  }
  return false;
}

// Decide the receiving mode from the actual splice. A multi-run selection
// can be inside a single formula, or span that formula and the prose after it.
function insideMath(entry: Entry, from: InkPoint, to: InkPoint, start: number, end: number) {
  if (!entry.view.fields[from.field]?.math || !entry.view.fields[to.field]?.math) return false;
  if (entry.block.node.type === "latexDisplayMath") return true;
  if (start < end && (entry.source[start] === "$" || entry.source.startsWith("\\(", start)))
    return false;
  return (
    from.field === to.field ||
    entry.sourceCells?.some(
      (cell) =>
        cell.from < start &&
        end < cell.to &&
        /^\s*(?:\\\[|\$\$|\\begin\{(?:equation|align|eqnarray|gather|multline)\*?\})/u.test(
          entry.source.slice(cell.from, cell.to),
        ),
    ) ||
    entry.scopes.some(
      (scope) =>
        scope.from < start &&
        end < scope.to &&
        (entry.source[scope.from] === "$" || entry.source.startsWith("\\(", scope.from)),
    )
  );
}

// TeX ends a paragraph on a blank line, which cannot occur within math or
// the argument of a heading or caption. Include adjacent line endings so
// pasting one newline cannot form a pair.
function createsBlankLine(source: string, from: number, to: number, text: string) {
  if (!/[\r\n]/u.test(text) && text.trim()) return false;
  const left = /[\r\n][ \t]*$/u.test(source.slice(0, from)) ? "\n" : "";
  const right = /^[ \t]*[\r\n]/u.test(source.slice(to)) ? "\n" : "";
  return /\n[ \t]*\n/u.test(left + text.replace(/\r\n?/gu, "\n") + right);
}

// Keep spaces at the outer ends, where the text meets its neighbors.
function joinLines(text: string) {
  const lines = text.split(/[\r\n]+/u);
  return lines
    .map((line, index) => {
      if (index > 0) line = line.trimStart();
      return index < lines.length - 1 ? line.trimEnd() : line;
    })
    .filter(Boolean)
    .join(" ");
}

// A bare exponent, subscript, base or fraction slot owns exactly one token.
// Group the complete resulting argument, even for an insertion at its edge.
function groupArgument(entry: Entry, field: number, start: number, end: number, text: string) {
  const base = entry.ranges[field]!;
  if (!entry.singleTokenRanges?.has(base)) return;
  const limit = base + entry.view.fields[field]!.text.length;
  if (start < base || end > limit) return;
  const prefix = entry.source.slice(base, start);
  const value = prefix + text + entry.source.slice(end, limit);
  if (!latexNeedsTokenGroup(entry.source.slice(0, base), value)) return;
  return {
    from: base,
    to: limit,
    text: "{" + value + "}",
    caret: base + 1 + prefix.length + text.length,
  };
}

const styleTags = {
  bold: "strong",
  italic: "em",
  underline: "u",
  code: "code",
  strike: "s",
} as const;

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function pointByteOffset(entry: Entry, fieldIdx: number, caret: number): number | null {
  if (!entry.view.fields.length) return caret === 0 ? 0 : entry.source.length;
  const field = entry.view.fields[fieldIdx];
  const base = entry.ranges[fieldIdx];
  if (!field || base === undefined) return null;
  if (caret < 0 || caret > field.text.length) return null;
  return base + caret;
}

export function createClipboard(
  edit: EditContext,
  // Undefined means the field cannot take this edit. Never retry a rejected write.
  literalEdit: (
    entry: Entry,
    from: InkPoint,
    to: InkPoint,
    text: string,
    typingGroup?: object,
  ) => boolean | undefined,
) {
  const { blocks, owner, start, compile, compileFresh, commit } = edit;
  function checkProjectOwnership(fromBlock: number, toBlock: number): boolean {
    if (!owner.read || fromBlock === toBlock) return true;
    const project = owner.read();
    return Boolean(
      project &&
      project.editorSnapshot === edit.snapshot &&
      (owner.projectSelection ||
        project.map({
          snapshotId: edit.snapshot.id,
          assembled: {
            from: start(fromBlock),
            to: start(toBlock) + blocks[toBlock]!.source.length,
          },
        })),
    );
  }

  function validPoint(p: InkPoint): boolean {
    if (!Number.isInteger(p.block) || !Number.isInteger(p.field) || !Number.isInteger(p.caret))
      return false;
    const b = blocks[p.block];
    if (!b || p.caret < 0) return false;
    if (!b.view.fields.length) return p.field === 0 && p.caret === 0;
    const f = b.view.fields[p.field];
    return Boolean(f && p.caret <= f.text.length);
  }

  function isPlainRange(from: InkPoint, to: InkPoint): boolean {
    if (from.field !== 0 || to.field !== 0) return false;
    for (let i = from.block; i <= to.block; i++) {
      const b = blocks[i]!;
      if (!plain(b) || (i < to.block && !/^(?:\r?\n){2}$/u.test(b.gap))) return false;
    }
    return true;
  }

  // Fixed display symbols have no editable field. Preserve those between
  // selected fields without putting source markup in external clipboard text.
  function interveningSymbols(
    entry: Entry,
    start: number,
    end: number,
    printedFrom?: number,
    printedTo?: number,
  ) {
    if ((start === end && printedFrom === undefined && printedTo === undefined) || !entry.view.tree)
      return undefined;
    const symbols = new Map<number, string>();
    let field = 0;
    function visit(node: InkNode | null | undefined) {
      if (!node) return;
      switch (node.kind) {
        case "symbol":
          if (
            (field > start && field <= end) ||
            (field === start && printedFrom !== undefined && node.from >= printedFrom) ||
            (field === end + 1 && printedTo !== undefined && node.to <= printedTo)
          )
            symbols.set(field, (symbols.get(field) ?? "") + node.text);
          break;
        case "run":
          field++;
          break;
        default:
          visitInkChildren(node, visit);
      }
    }
    if (entry.sourceCells) {
      for (const cell of entry.sourceCells) {
        if (cell.first > end) break;
        field = cell.first;
        if (cell.last >= start) visit(cell.tree);
      }
    } else visit(entry.view.tree);
    return symbols;
  }

  function cellBreak(entry: Entry, index: number, start: number) {
    if (index === start || !entry.view.table) return "";
    const prev = entry.view.fields[index - 1]?.cell;
    const next = entry.view.fields[index]?.cell;
    if (prev?.row !== next?.row) return "\n";
    return prev?.column !== next?.column ? "\t" : "";
  }

  // Copy and the native selection must agree about fixed symbols. Build
  // both clipboard formats in one pass, skipping markup while a drag moves.
  function blockSlice(
    entry: Entry,
    startField: number,
    startCaret: number,
    endField: number,
    endCaret: number,
    printedFrom?: number,
    printedTo?: number,
    html?: string[],
  ): string {
    const fs = entry.view.fields;
    if (!fs.length) {
      const title = entry.view.title;
      if (title) html?.push(`<h1>${title.map(escapeHtml).join("<br>")}</h1>`);
      return title?.join(" ") ?? "";
    }
    const symbols = interveningSymbols(entry, startField, endField, printedFrom, printedTo);
    const parts: string[] = [];
    const tag = entry.view.heading ? `h${Math.min(6, Math.max(1, entry.view.heading.level))}` : "p";
    html?.push(`<${tag}>`);
    for (let f = startField; f <= endField && f < fs.length; f++) {
      const field = fs[f]!;
      const raw = field.text.slice(
        f === startField ? startCaret : 0,
        f === endField ? endCaret : field.text.length,
      );
      const separator = cellBreak(entry, f, startField);
      const prefix = symbols?.get(f) ?? "";
      parts.push(separator, prefix, raw);
      if (!html) continue;
      if (separator) html.push(separator === "\n" ? "<br>" : "&#9;");
      let chunk = escapeHtml(raw);
      if (field.styles) {
        for (const style of field.styles) {
          const tag = styleTags[style];
          chunk = `<${tag}>${chunk}</${tag}>`;
        }
      }
      html.push(escapeHtml(prefix), chunk);
    }
    const suffix = symbols?.get(endField + 1) ?? "";
    html?.push(escapeHtml(suffix), `</${tag}>`);
    return parts.join("") + suffix;
  }

  function overlapsProtected(entry: Entry, from: number, to: number) {
    return entry.protectedRanges?.some((range) => range.from < to && range.to > from);
  }

  // Use the same edges as the splice, including a fully selected style wrapper.
  // The first and last paragraphs can each contribute only part of their source.
  function selectsVisibleSource(index: number, from: InkPoint, to: InkPoint) {
    const entry = blocks[index]!;
    const a = index === from.block ? edgeOffset(from, to, true) : 0;
    const z = index === to.block ? edgeOffset(to, from, false) : entry.source.length;
    if (a === null || z === null || a > z) return false;
    const span = splitRange(entry.source, a, z);
    if (overlapsProtected(entry, span.from, span.to)) return false;
    return (
      !entry.source.includes("%") ||
      !latexCommentRanges(entry.source).some(
        (range) => range.from < span.to && range.to > span.from,
      )
    );
  }

  function validRange(
    version: number,
    from: InkPoint,
    to: InkPoint,
    mode: "read" | "copy" | "write" | "replace",
    unit?: InkSelection["unit"],
  ) {
    if (edit.stale || version !== edit.revision || !validPoint(from) || !validPoint(to))
      return false;
    if (
      from.block > to.block ||
      (from.block === to.block &&
        (from.field > to.field || (from.field === to.field && from.caret > to.caret)))
    )
      return false;
    // Reading visible text is safe even when hidden gaps cannot be spliced.
    if (mode === "read") return true;
    // Single-file hosts cannot publish a splice across several owners.
    const writing = mode !== "copy";
    if (writing && !checkProjectOwnership(from.block, to.block)) return false;
    const left = blocks[from.block]!;
    // Address fragments have no standalone LaTeX meaning. Within one
    // address only literal replacement can preserve its enclosing command.
    if (
      unit !== "block" &&
      (left.view.fields[from.field]?.address || blocks[to.block]!.view.fields[to.field]?.address)
    )
      return (
        mode === "replace" &&
        from.block === to.block &&
        from.field === to.field &&
        (unit === undefined || unit === "field")
      );
    // Formatting can split a paragraph into runs. Separate item bodies,
    // embedded displays and nested table cells are independent edit targets.
    if (
      (left.view.list || left.view.table?.annotations) &&
      from.block === to.block &&
      from.field !== to.field &&
      unit !== "block" &&
      !left.sourceCells?.some((part) => part.first <= from.field && to.field <= part.last)
    )
      return false;
    if (left.sourceCells && from.block === to.block && unit !== "block") {
      if (from.field !== to.field && crossesCellBoundary(left, from.field, to.field)) return false;
      // A formula can be selected by dragging or by expanding to a named
      // scope. Check its own bytes even when a sibling is opaque.
      if (typeof unit === "number" || (unit === undefined && from.field !== to.field)) {
        const selected = selectedSource(left, from, to, unit);
        const a = selected?.from ?? edgeOffset(from, to, true);
        const z = selected?.to ?? edgeOffset(to, from, false);
        if (
          a !== null &&
          z !== null &&
          left.view.fields[from.field]?.math &&
          left.view.fields[to.field]?.math &&
          (selected || insideMath(left, from, to, a, z))
        )
          return !!editableCellSpan(left, a, z);
      }
    }
    if (typeof unit === "number" && (writing ? left.hasProtectedChip : left.hasOpaqueChip))
      return false;
    if (unit === "block") {
      const entry = blocks[from.block]!;
      return (
        !!selectedSource(entry, from, to, unit) &&
        !entry.hasProtectedChip &&
        !entry.view.listing &&
        !entry.view.protectedBlock &&
        !latexCommentRanges(entry.source).length &&
        !entry.view.table?.cells.some((row) => row.some((cell) => cell.locked))
      );
    }
    if (from.block === to.block && blocks[from.block]!.view.table) {
      const fields = blocks[from.block]!.view.fields;
      const start = fields[from.field]?.cell,
        end = fields[to.field]?.cell;
      if (start?.row !== end?.row || start?.column !== end?.column) return false;
    }
    for (let i = from.block; i < to.block; i++) {
      if (!/^\s*$/u.test(blocks[i]!.gap)) return false;
    }
    for (let i = from.block; i <= to.block; i++) {
      const entry = blocks[i]!;
      if (entry.view.protectedBlock) return false;
      // A printed title is backed by declarations elsewhere in the document.
      if (entry.view.title && from.block !== to.block) return false;
      // Inside one paragraph only the selected bytes matter. What lies beside
      // them is verified after recompilation.
      const local =
        (mode === "copy" || mode === "replace") &&
        unit === undefined &&
        from.block === to.block &&
        from.field !== to.field &&
        isProse(entry) &&
        locatesChips(entry, !!edit.context.setup?.beamer.enabled);
      if ((local || entry.protectedRanges?.length) && !selectsVisibleSource(i, from, to))
        return false;
      if (local) continue;
      // A whole block carries its reference commands even when a citation
      // or forward reference has not resolved yet. Partial cuts must not
      // implicitly discard a chip, and opaque source is always protected.
      const entire =
        from.block !== to.block &&
        (i !== from.block || (from.field === 0 && from.caret === 0)) &&
        (i !== to.block ||
          (to.field === entry.view.fields.length - 1 &&
            to.caret === entry.view.fields[to.field]!.text.length));
      // Literal replacement verifies surviving references on both edges
      // after recompilation. Rich clipboard payloads cannot use this path.
      const verifyReferences =
        mode === "replace" &&
        unit === undefined &&
        (i === from.block || i === to.block) &&
        entry.block.node.type === "paragraph" &&
        !!entry.references?.length &&
        !entry.view.slide &&
        !entry.view.table &&
        !left.view.fields[from.field]?.math &&
        !blocks[to.block]!.view.fields[to.field]?.math;
      if (
        (from.block !== to.block || from.field !== to.field) &&
        ((mode === "copy" || entire || verifyReferences
          ? entry.hasOpaqueChip
          : entry.hasProtectedChip) ||
          (writing && entry.view.table?.cells.some((row) => row.some((cell) => cell.locked))) ||
          entry.view.listing ||
          /(^|[^\\])(?:\\\\)*%/u.test(entry.source))
      )
        return false;
    }
    return true;
  }
  // Visit inner scopes first. Crossing a boundary takes the whole object,
  // while two points inside it retain their original character precision.
  function edge(point: InkPoint, other: InkPoint, start: boolean) {
    const entry = blocks[point.block]!;
    const { fields, table } = entry.view;
    const outside = point.block !== other.block;
    function boundary(field: number, offset: number, head: boolean, printed?: number) {
      return { field, offset, printed, caret: head ? 0 : fields[field]!.text.length };
    }
    if (outside && (table || entry.block.node.type === "latexDisplayMath") && fields.length) {
      return start ? boundary(0, 0, true) : boundary(fields.length - 1, entry.source.length, false);
    }
    let result;
    for (const scope of entry.scopes) {
      if (scope.matrix === "cell") continue;
      if (point.field < scope.first || point.field > scope.last) continue;
      if (!outside && other.field >= scope.first && other.field <= scope.last) {
        if (scope.split === undefined || point.field < scope.split === other.field < scope.split)
          continue;
        // A lone fraction and its inline delimiters share a node and split.
        // Dragging across its arguments selects the fraction. Only an
        // explicit outer selection should replace the slide's delimiters.
        if (
          entry.sourceCells &&
          result &&
          (entry.source[scope.from] === "$" || entry.source.startsWith("\\(", scope.from))
        )
          continue;
      }
      // A range ending at the start of an atom hasn't selected it.
      // Use the outer edge of its command, even for unbraced arguments.
      const field = fields[point.field]!;
      const touches =
        field.math &&
        (start ? scope.printedTo : scope.printedFrom) === undefined &&
        (field.text.length > 0 || scope.first !== scope.last) &&
        point.field === (start ? scope.last : scope.first) &&
        point.caret === (start ? field.text.length : 0);
      const head = touches ? !start : start;
      result = head
        ? boundary(scope.first, scope.from, true, touches ? undefined : scope.printedFrom)
        : boundary(scope.last, scope.to, false, touches ? undefined : scope.printedTo);
    }
    return result;
  }
  function edgeOffset(point: InkPoint, other: InkPoint, start: boolean) {
    const entry = blocks[point.block]!;
    const boundary = edge(point, other, start);
    if (boundary) {
      if (boundary.field === point.field && point.caret === boundary.caret) return boundary.offset;
      // Raw callers must normalize a selection that cuts through an atom
      // before editing. A bare operand leaves no unmatched brace to warn us.
      if (entry.view.fields[point.field]?.math) return null;
    }
    return pointByteOffset(entry, point.field, point.caret);
  }
  // Compiler scopes are recorded inside-out. Keep the scope index, since
  // a radical, its argument and the enclosing formula can share both ends.
  function selectionSteps(point: InkPoint): InkSelection[] {
    if (!validPoint(point)) return [];
    const { block, field } = point;
    const entry = blocks[block]!;
    const { fields, table, list, statement } = entry.view;
    const current = fields[field];
    if (!current) return [];
    const steps: InkSelection[] = [];
    function add(first: number, last: number, unit: InkSelection["unit"]) {
      steps.push({
        from: { block, field: first, caret: 0 },
        to: { block, field: last, caret: fields[last]!.text.length },
        ...(unit !== undefined ? { unit } : {}),
      });
    }
    if (current.text && (current.math || current.cell)) add(field, field, "field");
    entry.scopes.forEach((scope, index) => {
      if (field < scope.first || field > scope.last) return;
      // A one-token cell already has a field step. Keep a single stop when
      // the entire slot is a literal or one complete nested expression.
      const previous = steps.at(-1);
      const prior = previous && selectedSource(entry, previous.from, previous.to, previous.unit);
      if (
        scope.matrix === "cell" &&
        previous &&
        prior &&
        prior.from === scope.from &&
        prior.to === scope.to
      ) {
        previous.matrix = "cell";
        return;
      }
      add(scope.first, scope.last, index);
      if (scope.printedFrom !== undefined) steps.at(-1)!.printedFrom = scope.printedFrom;
      if (scope.printedTo !== undefined) steps.at(-1)!.printedTo = scope.printedTo;
      if (scope.matrix) steps.at(-1)!.matrix = scope.matrix;
    });
    if (current.cell && table) {
      const { row, column } = current.cell;
      let lo = field,
        hi = field;
      const same = (j: number) =>
        fields[j]?.cell?.row === row && fields[j]?.cell?.column === column;
      while (same(lo - 1)) lo--;
      while (same(hi + 1)) hi++;
      if (lo !== hi) add(lo, hi, undefined);
      const first = fields.findIndex((f) => !!f.cell);
      const last = fields.findLastIndex((f) => !!f.cell);
      if (first < last) {
        const grid = selectionBounds(
          { block, field: first, caret: 0 },
          { block, field: last, caret: fields[last]!.text.length },
        );
        if (grid.cells) steps.push(grid);
      }
    }
    if (table || list || statement || entry.block.node.type === "latexDisplayMath")
      add(0, fields.length - 1, "block");
    return steps;
  }

  function selectedSource(entry: Entry, from: InkPoint, to: InkPoint, unit: InkSelection["unit"]) {
    if (
      from.block !== to.block ||
      from.caret !== 0 ||
      to.caret !== entry.view.fields[to.field]?.text.length
    )
      return null;
    if (unit === "block" && from.field === 0 && to.field === entry.view.fields.length - 1)
      return { from: 0, to: entry.source.length };
    if (unit === "field" && from.field === to.field) {
      const start = entry.ranges[from.field]!;
      return { from: start, to: start + to.caret };
    }
    const scope = typeof unit === "number" && entry.scopes[unit];
    return scope && scope.first === from.field && scope.last === to.field ? scope : null;
  }

  // Resolve the existing structural selection, including its exact nested
  // scope. Clipboard markup may add wrappers, so it is not a source address.
  function selectedRange({ from, to, unit, cells }: InkSelection) {
    if (cells || !validRange(edit.revision, from, to, "copy", unit)) return null;
    for (let i = from.block; i <= to.block; i++)
      if (blocks[i]!.view.generatedInvocation) return null;
    const left = blocks[from.block]!;
    const selected = selectedSource(left, from, to, unit);
    if (unit !== undefined && !selected) return null;
    const a = selected?.from ?? edgeOffset(from, to, true);
    const b = selected?.to ?? edgeOffset(to, from, false);
    if (a === null || b === null) return null;
    const first = start(from.block) + a,
      last = start(to.block) + b;
    if (first >= last) return null;
    const slice = edit.snapshot.source.slice(first, last);
    if (!isBalancedLatexSlice(slice) || !hasWholeEnvironments(slice)) return null;
    if (owner.read) {
      const project = owner.read();
      if (
        !project ||
        project.editorSnapshot !== edit.snapshot ||
        !project.map({
          snapshotId: edit.snapshot.id,
          assembled: { from: first, to: last },
        })
      )
        return null;
    }
    return { from: first, to: last };
  }

  function selectionBounds(from: InkPoint, to: InkPoint): InkSelection {
    if (!validPoint(from) || !validPoint(to)) return { from, to };
    const { fields, table } = blocks[from.block]!.view;
    const a = fields[from.field]?.cell,
      b = fields[to.field]?.cell;
    if (table && from.block === to.block && a && b && (a.row !== b.row || a.column !== b.column)) {
      const cells = {
        top: Math.min(a.row, b.row),
        bottom: Math.max(a.row, b.row),
        left: Math.min(a.column, b.column),
        right: Math.max(a.column, b.column),
      };
      // Crossing separate grids is a range in reading order. The last
      // table can have fewer columns than an earlier one.
      const firstRow = table.cells[cells.top];
      const lastRow = table.cells[cells.bottom];
      const firstCell = firstRow?.[0],
        lastCell = lastRow?.at(-1);
      if (
        firstCell &&
        lastCell &&
        cells.left === 0 &&
        cells.right === lastCell.column &&
        rawCellRange(firstCell)?.grid !== rawCellRange(lastCell)?.grid
      ) {
        for (let row = cells.top; row <= cells.bottom; row++) {
          const last = table.cells[row]?.at(-1);
          if (last) cells.right = Math.max(cells.right, last.column + last.colSpan - 1);
        }
      }
      const layout = blocks[from.block]!.block.node.attrs?.sourceMeta?.tableLayout;
      if (layout) {
        const bounds = latexTableSelectionBounds(
          layout,
          cells.top,
          cells.bottom,
          cells.left,
          cells.right,
        );
        return {
          from,
          to,
          cells: {
            top: bounds.firstRow,
            bottom: bounds.lastRow,
            left: bounds.firstColumn,
            right: bounds.lastColumn,
          },
        };
      }
      return { from, to, cells };
    }
    const left = edge(from, to, true),
      right = edge(to, from, false);
    return {
      from: left ? { block: from.block, field: left.field, caret: left.caret } : from,
      to: right ? { block: to.block, field: right.field, caret: right.caret } : to,
      ...(left?.printed !== undefined ? { printedFrom: left.printed } : {}),
      ...(right?.printed !== undefined ? { printedTo: right.printed } : {}),
    };
  }
  function tableSlice(entry: Entry, cells: NonNullable<InkSelection["cells"]>) {
    const rows = Array.from({ length: cells.bottom - cells.top + 1 }, () =>
      Array<string>(cells.right - cells.left + 1).fill(""),
    );
    const symbols = interveningSymbols(entry, -1, entry.view.fields.length);
    entry.view.fields.forEach((field, index) => {
      const cell = field.cell;
      if (
        !cell ||
        cell.row < cells.top ||
        cell.row > cells.bottom ||
        cell.column < cells.left ||
        cell.column > cells.right
      )
        return;
      const owner = entry.owners[index];
      if (owner && !entry.hasOpaqueChip) {
        const source = visibleSource(entry.source.slice(owner.loc.from, owner.loc.to));
        if (/\\(?:[tdc]?frac|sqrt|begin|binom)\b|[_^]/u.test(source)) {
          rows[cell.row - cells.top]![cell.column - cells.left] = source;
          return;
        }
      }
      rows[cell.row - cells.top]![cell.column - cells.left] +=
        (symbols?.get(index) ?? "") + field.text;
    });
    return rows.map((row) => row.join("\t")).join("\n");
  }
  function selection(
    version: number,
    from: InkPoint,
    to: InkPoint,
    unit?: InkSelection["unit"],
    html?: string[],
  ) {
    if (!validRange(version, from, to, "read")) return null;
    const bounds = selectionBounds(from, to);
    const printed = typeof unit === "number" ? blocks[from.block]!.scopes[unit] : bounds;
    if (bounds.cells) return tableSlice(blocks[from.block]!, bounds.cells);
    if (!html && isPlainRange(from, to)) {
      const parts: string[] = [];
      for (let i = from.block; i <= to.block; i++) {
        const b = blocks[i]!;
        parts.push(
          b.source.slice(i === from.block ? from.caret : 0, i === to.block ? to.caret : undefined),
        );
      }
      return parts.join("\n\n");
    }
    const parts: string[] = [];
    for (let i = from.block; i <= to.block; i++) {
      const b = blocks[i]!;
      const lastField = Math.max(0, b.view.fields.length - 1);
      const lastLen = b.view.fields[lastField]?.text.length ?? 0;
      const sf = i === from.block ? from.field : 0;
      const sc = i === from.block ? from.caret : 0;
      const ef = i === to.block ? to.field : lastField;
      const ec = i === to.block ? to.caret : lastLen;
      parts.push(
        blockSlice(
          b,
          sf,
          sc,
          ef,
          ec,
          i === from.block ? printed?.printedFrom : undefined,
          i === to.block ? printed?.printedTo : undefined,
          html,
        ),
      );
    }
    return parts.join("\n\n");
  }

  // A raw float can project several independent grids. Only use ranges
  // recorded by that projection, never the gap between consecutive cells.
  function projectedCells(entry: Entry, bounds: NonNullable<InkSelection["cells"]>) {
    const table = entry.view.table;
    if (!table) return null;
    const grids: string[] = [];
    let grid,
      spec = "";
    const lines: string[] = [];
    function finish() {
      if (lines.length)
        grids.push("\\begin{tabular}{" + spec + "}\n" + lines.join("\n") + "\n\\end{tabular}");
      lines.length = 0;
      spec = "";
    }
    for (let row = bounds.top; row <= bounds.bottom; row++) {
      const values: string[] = [];
      const cells = table.cells[row];
      if (!cells) return null;
      let column = bounds.left;
      for (const cell of cells) {
        if (cell.column > bounds.right || cell.column + cell.colSpan <= bounds.left) continue;
        const range = rawCellRange(cell);
        if (
          !range ||
          cell.colSpan > 1000 ||
          cell.column !== column ||
          column + cell.colSpan > bounds.right + 1 ||
          cell.rowSpan !== 1
        )
          return null;
        if (grid !== range.grid) {
          finish();
          grid = range.grid;
        }
        const raw = entry.source.slice(range.from, range.to);
        // Preserve the line break after a comment so it cannot swallow
        // the next cell separator when the rectangle is serialized.
        const value = latexCommentRanges(raw).length ? raw : raw.trim();
        if (/\\multirow\b/u.test(value) || !isBalancedLatexSlice(visibleSource(value))) return null;
        if (!lines.length)
          spec += (
            cell.alignment === "center" ? "c" : cell.alignment === "right" ? "r" : "l"
          ).repeat(cell.colSpan);
        values.push(value);
        column += cell.colSpan;
      }
      // LaTeX allows a row to omit trailing empty cells, for example
      // a one-cell heading in an otherwise rectangular grid.
      if (column === bounds.left) return null;
      if (column - bounds.left > spec.length)
        spec += "l".repeat(column - bounds.left - spec.length);
      lines.push(values.join(" & ") + " \\\\");
    }
    finish();
    return grids.join("\n\n");
  }

  function clipboard(
    version: number,
    from: InkPoint,
    to: InkPoint,
    unit?: InkSelection["unit"],
  ): InkClipboardPayload | null {
    const htmlParts: string[] = [];
    const plainText = selection(version, from, to, unit, htmlParts);
    if (plainText === null) return null;
    const entry = blocks[from.block]!;
    const selected = selectedSource(entry, from, to, unit);
    // An image-only grid has no editable cell to anchor a rectangle.
    // Its explicit object selection is copy-only and excludes the caption.
    if (unit === "grid") {
      const rows = entry.view.table?.cells;
      if (
        from.block !== to.block ||
        !rows?.length ||
        !rows.every((row) => row.every((cell) => cell.locked))
      )
        return null;
      const shape = latexTableSourceShape(entry.source, edit.context.setup?.tableColumnTypes);
      if (!shape || shape.long || hasTableGrid(entry.source.slice(shape.endingTo))) return null;
      return localCopy(
        { plain: "", html: "<table></table>" },
        visibleSource(entry.source.slice(shape.openingFrom, shape.endingTo)),
      );
    }
    if (unit !== undefined && !selected) return null;
    const cells = unit === undefined && entry.view.table && selectionBounds(from, to).cells;
    if (cells) {
      // The displayed grid also exists for raw tabulars with no rows on
      // the outer float. Check logical column extents, including spans.
      const rows = entry.view.table?.cells;
      const entire =
        cells.top === 0 &&
        cells.left === 0 &&
        cells.bottom + 1 === rows?.length &&
        rows.every((line) => line.every((cell) => cell.column + cell.colSpan <= cells.right + 1));
      // Copy only the grid, never the parent caption or a sibling grid.
      const shape = entire
        ? latexTableSourceShape(entry.source, edit.context.setup?.tableColumnTypes)
        : null;
      const parts = new Set(entire ? rows.map((row) => row[0] && rawCellRange(row[0])?.grid) : []);
      // A complete range across sibling tables should retain each grid's
      // original rules, column spec and omitted trailing cells.
      const grid =
        parts.size > 1 && [...parts].every((part) => part && !part.long)
          ? [...parts].map((part) => entry.source.slice(part!.from, part!.to)).join("\n\n")
          : shape &&
              !shape.long &&
              shape.columns.length === cells.right + 1 &&
              entry.owners.every(
                (owner) => !owner || (owner.loc.from >= shape.from && owner.loc.to <= shape.to),
              )
            ? entry.source.slice(shape.openingFrom, shape.endingTo)
            : undefined;
      const restricted =
        entry.hasOpaqueChip ||
        rows?.some(
          (line, row) =>
            row >= cells.top &&
            row <= cells.bottom &&
            line.some(
              (cell) =>
                cell.locked &&
                cell.column <= cells.right &&
                cell.column + cell.colSpan > cells.left,
            ),
        );
      const tableMarkup =
        grid ??
        latexVisualTableCellsClipboard(
          entry.block.node,
          cells.top,
          cells.bottom,
          cells.left,
          cells.right,
        ) ??
        projectedCells(entry, cells);
      const html = plainText
        .split("\n")
        .map(
          (row) =>
            "<tr>" +
            row
              .split("\t")
              .map((text) => "<td>" + escapeHtml(text) + "</td>")
              .join("") +
            "</tr>",
        )
        .join("");
      const fallback = { plain: plainText, html: "<table>" + html + "</table>" };
      if (!tableMarkup) return fallback;
      const source = visibleSource(tableMarkup);
      if (restricted) return localCopy(fallback, source);
      return { ...fallback, tableMarkup: source };
    }
    const html = htmlParts.join("");
    const fallback = { plain: plainText, ...(html ? { html } : {}) };
    if (
      unit !== "block" &&
      (entry.view.fields[from.field]?.address || blocks[to.block]!.view.fields[to.field]?.address)
    )
      return fallback;
    const whole = !!selectedSource(entry, from, to, "block");
    // A caption-to-last-cell selection denotes the float, unlike a grid
    // rectangle. Never expose hidden commands or locked cells on copy.
    if (
      whole &&
      (unit === undefined || unit === "block") &&
      (entry.view.statement || entry.view.list || entry.view.table || unit === "block")
    ) {
      if (entry.view.protectedBlock || entry.view.listing) return fallback;
      const source = visibleSource(entry.source);
      if (
        entry.hasOpaqueChip ||
        entry.view.table?.cells.some((line) => line.some((cell) => cell.locked))
      ) {
        // A single highlighted run is ambiguous. Require explicit object
        // selection or a range spanning multiple fields of the object.
        return (unit === "block" || from.field !== to.field) &&
          (entry.view.statement || entry.view.list || entry.view.table)
          ? localCopy(fallback, source)
          : fallback;
      }
      return {
        ...fallback,
        markup: source,
        ...(entry.view.table || entry.view.list || entry.view.statement ? { block: true } : {}),
      };
    }
    if (!validRange(version, from, to, "copy", unit)) return fallback;
    if (selected) {
      const source = entry.source.slice(selected.from, selected.to);
      if (!isBalancedLatexSlice(source)) return fallback;
      const math =
        entry.view.fields[from.field]?.math &&
        !source.startsWith("$") &&
        !source.startsWith("\\(") &&
        !entry.textArgumentRanges?.has(selected.from);
      return { ...fallback, markup: math ? "$" + source + "$" : source };
    }
    let markup: string | undefined;
    if (from.block === to.block) {
      const b = blocks[from.block]!;
      const a = edgeOffset(from, to, true);
      const z = edgeOffset(to, from, false);
      if (
        whole &&
        !b.view.slide &&
        !b.protectedRanges?.length &&
        !b.hasOpaqueChip &&
        !/(^|[^\\])(?:\\\\)*%/u.test(b.source) &&
        (b.block.node.type === "latexDisplayMath" ||
          b.block.node.type === "latexScientific" ||
          b.block.node.type === "heading" ||
          b.block.node.type === "paragraph")
      ) {
        markup = b.source;
      } else if (a !== null && z !== null && a <= z) {
        const expanded = splitRange(b.source, a, z);
        // A symbol can sit before the first editable character of an
        // expression. Take its original delimiters when all fields are selected.
        const scope =
          from.caret === 0 &&
          to.caret === b.view.fields[to.field]?.text.length &&
          b.view.fields[from.field]?.math &&
          b.view.fields[to.field]?.math
            ? b.scopes.findLast(
                (s) =>
                  s.first === from.field &&
                  s.last === to.field &&
                  /^(?:\$|\\\(|\\(?:math(?:bb|cal|frak|bf|sf|it|rm|tt)|text|operatorname|mbox)\{)/u.test(
                    b.source.slice(s.from, s.to),
                  ),
              )
            : undefined;
        // Expanding even one visible field to a whole formula can include
        // a hidden alternate. Validate the expanded bytes before copying.
        if (scope && b.sourceCells && !editableCellSpan(b, scope.from, scope.to)) return fallback;
        const candidate = scope ? b.source.slice(scope.from, scope.to) : expanded.fragment;
        if (isBalancedLatexSlice(candidate) && hasWholeEnvironments(candidate)) {
          // The first caret can be at the end of a text argument, while
          // the selected source starts after its closing brace.
          const first = b.ranges[from.field]!;
          const inText =
            !scope &&
            b.textArgumentRanges?.has(first) &&
            a >= first &&
            a <= first + b.view.fields[from.field]!.text.length;
          const formula =
            b.view.fields[from.field]?.math &&
            b.view.fields[to.field]?.math &&
            !candidate.includes("$") &&
            !candidate.startsWith("\\(") &&
            !!candidate.trim() &&
            !inText &&
            !candidate.includes("\\begin{");
          markup = formula ? "$" + candidate + "$" : candidate;
        }
      }
    } else {
      const left = blocks[from.block]!;
      const right = blocks[to.block]!;
      const startAtHead = from.field === 0 && from.caret === 0;
      const lastRightField = Math.max(0, right.view.fields.length - 1);
      const lastRightLen = right.view.fields[lastRightField]?.text.length ?? 0;
      const endAtTail =
        !right.view.fields.length || (to.field === lastRightField && to.caret === lastRightLen);
      const chunks: string[] = [];
      let validMarkup = true;
      if (startAtHead) {
        chunks.push(left.source);
      } else {
        const a = edgeOffset(from, to, true);
        if (a !== null) {
          const slice = splitRange(left.source, a, left.source.length).fragment;
          if (isBalancedLatexSlice(slice)) chunks.push(slice);
          else validMarkup = false;
        } else validMarkup = false;
      }
      for (let i = from.block + 1; i < to.block; i++) chunks.push(blocks[i]!.source);
      if (endAtTail) {
        chunks.push(right.source);
      } else {
        const z = edgeOffset(to, from, false);
        if (z !== null) {
          const slice = splitRange(right.source, 0, z).fragment;
          if (isBalancedLatexSlice(slice)) chunks.push(slice);
          else validMarkup = false;
        } else validMarkup = false;
      }
      if (validMarkup && chunks.length) {
        const joined = chunks
          .map((chunk, index) => (index ? blocks[from.block + index - 1]!.gap + chunk : chunk))
          .join("");
        // Part of a list or theorem has no source of its own. Copy its text.
        if (hasWholeEnvironments(joined)) markup = joined;
      }
    }
    return {
      plain: plainText,
      ...(markup ? { markup } : {}),
      ...(html ? { html } : {}),
    };
  }

  function caretAt(entry: Entry, offset: number) {
    let field = 0;
    let caret = 0;
    for (const [index, value] of entry.view.fields.entries()) {
      const start = entry.ranges[index]!;
      if (start > offset) break;
      field = index;
      caret = Math.min(value.text.length, offset - start);
      if (caret < value.text.length) break;
    }
    return { field, caret };
  }

  // Cell edits splice only compiler-owned bodies. A rectangular selection
  // must never turn into a continuous source deletion through separators.
  function replaceCells(
    version: number,
    from: InkPoint,
    to: InkPoint,
    text: string,
    markup?: string,
  ) {
    if (
      !validRange(version, from, to, "read") ||
      text.length > 16000 ||
      (markup?.length ?? 0) > 16000
    )
      return false;
    let bounds = selectionBounds(from, to).cells;
    const entry = blocks[from.block]!;
    const sourceTable = markup ? compileFresh(markup, "", "cells") : null;
    const rows = sourceTable?.block.node.attrs?.rows;
    if (
      markup &&
      (!sourceTable?.view.table ||
        !rows ||
        sourceTable.hasProtectedChip ||
        sourceTable.source !== markup)
    )
      return false;
    const values: string[][] = rows ?? text.split(/\r?\n/u).map((row) => row.split("\t"));
    // An unselected destination cell anchors the top left of a copied
    // rectangle. Validate every target before writing any cell.
    if (!bounds) {
      const origin = entry.owners[from.field];
      if (
        !origin ||
        from.block !== to.block ||
        from.field !== to.field ||
        from.caret !== to.caret ||
        !rows?.[0]?.length
      )
        return false;
      bounds = {
        top: origin.row,
        left: origin.column,
        bottom: origin.row + rows.length - 1,
        right: origin.column + rows[0].length - 1,
      };
    }
    const clear = !markup && !text;
    if (
      !clear &&
      (values.length !== bounds.bottom - bounds.top + 1 ||
        values.some((row) => row.length !== bounds.right - bounds.left + 1))
    )
      return false;
    const patches: { from: number; to: number; text: string }[] = [];
    const seen = new Set<string>();
    for (const owner of entry.owners) {
      if (!owner) continue;
      const { row, column, loc } = owner;
      if (row < bounds.top || row > bounds.bottom || column < bounds.left || column > bounds.right)
        continue;
      const key = row + "," + column;
      if (seen.has(key)) continue;
      seen.add(key);
      const value = clear ? "" : values[row - bounds.top]![column - bounds.left]!;
      if (
        (!markup && unsafe.test(value)) ||
        /[\r\n%&]|\\\\/u.test(value) ||
        !isBalancedLatexSlice(value) ||
        entry.source.slice(loc.from, loc.to).includes("%") ||
        overlapsProtected(entry, loc.from, loc.to)
      )
        return false;
      const separate = latexNeedsArgumentSeparator(entry.source.slice(0, loc.from), value);
      const replacement = separate ? "{" + value + "}" : value;
      if (!allowsCellEdit(owner, entry.source, loc.from, loc.to, replacement)) return false;
      patches.push({ ...loc, text: replacement });
    }
    if (patches.length !== (bounds.bottom - bounds.top + 1) * (bounds.right - bounds.left + 1))
      return false;
    let source = entry.source;
    let limit = source.length;
    for (const patch of patches.sort((a, b) => b.from - a.from)) {
      if (patch.to > limit) return false;
      source = source.slice(0, patch.from) + patch.text + source.slice(patch.to);
      limit = patch.from;
    }
    const next = compile(entry, source);
    if (
      !next?.view.table ||
      next.hasProtectedChip ||
      next.view.table.cells.length !== entry.view.table?.cells.length
    )
      return false;
    const target = next.owners.findIndex((o) => o?.row === bounds.top && o.column === bounds.left);
    return (
      target >= 0 &&
      commit({
        at: from.block,
        before: { point: from, items: [entry] },
        after: { point: { block: from.block, field: target, caret: 0 }, items: [next] },
      })
    );
  }

  function replaceSelection(
    version: number,
    from: InkPoint,
    to: InkPoint,
    text: string,
    unit?: InkSelection["unit"],
    typingGroup?: object,
  ) {
    if (text.length > 1000000 || !validRange(version, from, to, "replace", unit)) return false;
    const left = blocks[from.block]!,
      right = blocks[to.block]!;
    if (unit !== "block" && left.view.fields[from.field]?.address)
      return literalEdit(left, from, to, text, typingGroup) ?? false;
    const acrossRuns =
      unit === undefined && from.block === to.block && from.field !== to.field && isProse(left);
    // Quote only literal prose. Keep command input, math and rich clipboard
    // payloads separate. Quoted lines must be parsed, even in plain text.
    const quote =
      unit === undefined &&
      (acrossRuns ||
        (left.block.node.type === "paragraph" && right.block.node.type === "paragraph")) &&
      !left.view.fields[from.field]?.math &&
      !right.view.fields[to.field]?.math &&
      /[%&_#${}^~]/u.test(text);
    const lines = text.split(/\r\n|\r|\n/u);
    if (
      lines.length > 4096 ||
      lines.some((line) => unsafe.test(quote ? line.replace(/[%&_#${}^~]/gu, "") : line))
    )
      return false;
    if (quote) text = text.replace(/[%&_#${}^~]/gu, (char) => escapeText(char));
    const selected = selectedSource(left, from, to, unit);
    if (unit !== undefined && !selected) return false;
    if (unit === "block") {
      return paste(version, from, to, { plain: text, markup: text || "\\par" }, unit);
    }
    if (!quote && isPlainRange(from, to)) {
      const prefix = left.source.slice(0, from.caret),
        suffix = right.source.slice(to.caret);
      // A clipboard paragraph separator is one break. Keep extra blank lines.
      const values = text.replace(/\r\n?/gu, "\n").split(/\n\n?/u);
      values[0] = prefix + values[0]!;
      const last = values.length - 1,
        caret = values[last]!.length;
      values[last] += suffix;
      const items: Entry[] = [];
      for (const [i, value] of values.entries()) {
        const item = compile(
          left,
          value,
          true,
          i === last ? right.gap : edit.lineEnd(from.block).repeat(2),
        );
        if (!item?.view.tree) return false;
        items.push(item);
      }
      return commit(
        {
          at: from.block,
          selection: { prefix: prefix.length, suffix: suffix.length },
          before: { point: { ...from }, items: blocks.slice(from.block, to.block + 1) },
          after: { items, point: { block: from.block + last, field: 0, caret } },
        },
        undefined,
        from.block === to.block && items.length === 1 ? typingGroup : undefined,
      );
    }
    if (
      !text &&
      unit === undefined &&
      blocks.length === 1 &&
      left.block.node.type === "latexDisplayMath" &&
      from.field === 0 &&
      from.caret === 0 &&
      to.field === left.view.fields.length - 1 &&
      to.caret === left.view.fields[to.field]?.text.length
    ) {
      const empty = compileFresh("\\par", left.gap, "clear");
      if (!empty) return false;
      return commit({
        at: 0,
        before: { point: from, items: [left] },
        after: { point: from, items: [empty] },
      });
    }
    if (
      (text === "\n" || text === "\n\n") &&
      unit === undefined &&
      from.block === to.block &&
      from.field === to.field &&
      from.caret === to.caret &&
      canSplitRawProse(left, from)
    )
      return edit.splitRawProse(from);
    if (
      unit === undefined &&
      (left.view.table ||
        left.view.slide ||
        left.view.statement ||
        left.block.node.type === "latexRawBlock")
    ) {
      const result = literalEdit(left, from, to, text, typingGroup);
      if (result !== undefined) return result;
    }
    // A paragraph break in a literal run needs a separate compiled entry
    // per paragraph. Neither edge may consume a neighboring command or split
    // a group. Leave an unsafe draft to the editor's recovery path.
    if (
      from.block === to.block &&
      lines.length > 1 &&
      !unit &&
      left.block.node.type === "paragraph" &&
      !left.view.fields[from.field]?.math &&
      !left.view.fields[to.field]?.math
    ) {
      const a = pointByteOffset(left, from.field, from.caret);
      const z = pointByteOffset(left, to.field, to.caret);
      if (a === null || z === null || a > z) return false;
      const prefix = left.source.slice(0, a);
      const suffix = left.source.slice(z);
      if (!isBalancedLatexSlice(prefix) || !isBalancedLatexSlice(suffix)) return false;
      return spliceParagraphs(from, to, text, prefix, suffix, right.gap);
    }
    // Rich single-block multi-field replacement (e.g. across bold/italic/math in one paragraph)
    if (from.block === to.block) {
      const a = edgeOffset(from, to, true);
      const z = edgeOffset(to, from, false);
      if (a === null || z === null || a > z) return false;
      const expanded = splitRange(left.source, selected?.from ?? a, selected?.to ?? z);
      const inMath = insideMath(left, from, to, expanded.from, expanded.to);
      if (inMath && createsBlankLine(left.source, expanded.from, expanded.to, text)) return false;
      const cell = left.owners[from.field];
      const group =
        from.field === to.field
          ? groupArgument(left, from.field, expanded.from, expanded.to, text)
          : undefined;
      const before = group ? left.source.slice(0, group.from) : expanded.prefix;
      const after = group ? left.source.slice(group.to) : expanded.suffix;
      // Pasted paragraphs become one line in a heading or caption, as they do
      // in the title. A break with no words has nothing to keep.
      if (
        !inMath &&
        !left.view.listing &&
        createsBlankLine(left.source, expanded.from, expanded.to, text) &&
        inSingleParagraphArgument(before)
      ) {
        if (!text.trim()) return false;
        text = joinLines(text);
      }
      // Selecting across a whole fraction can remove every token between
      // the delimiters. Keep a writable slot instead of creating "$$".
      const emptyMath =
        !text &&
        left.view.fields[from.field]?.math &&
        ((before.endsWith("$") && after.startsWith("$")) ||
          (before.endsWith("\\(") && after.startsWith("\\)")));
      if (!group && inMath) text = mathReplacement(before, text, after);
      else if (
        !group &&
        !unit &&
        (acrossRuns || left.block.node.type === "paragraph") &&
        !left.view.fields[from.field]?.math &&
        !left.view.fields[to.field]?.math
      )
        text = proseReplacement(before, text, after);
      else if (
        !group &&
        !left.view.fields[from.field]?.math &&
        !left.view.listing &&
        latexNeedsArgumentSeparator(before, text, after)
      )
        text = "{}" + text;
      const replacement = group?.text ?? (emptyMath ? "{}" : text);
      const range = group ?? expanded;
      if (!allowsCellEdit(cell, left.source, range.from, range.to, replacement)) return false;
      const value = before + replacement + after;
      if (!isBalancedSource(value)) return false;
      let next = compile(left, value, false, left.gap, !cell);
      // The source around a raw paragraph can be what makes it raw. Keep its
      // type when it does not survive being compiled alone.
      if (
        next &&
        acrossRuns &&
        left.block.node.type === "latexRawBlock" &&
        !compile(left, left.source)
      ) {
        next = compile(left, value, true);
        if (!next?.view.tree) return false;
      }
      if (
        !next ||
        ((left.view.list || left.view.slide || left.view.table?.annotations) &&
          !preservesContainer(left, next, group?.from ?? expanded.from, group?.to ?? expanded.to))
      )
        return false;
      if (acrossRuns) {
        const start = pointByteOffset(left, from.field, from.caret);
        const end = pointByteOffset(left, to.field, to.caret);
        if (
          start === null ||
          end === null ||
          !keepsUnselectedSource(left, start, end, [next], !!edit.context.setup?.beamer.enabled)
        )
          return false;
      }
      const targetOffset = group?.caret ?? before.length + (emptyMath ? 1 : text.length);
      let dest = caretAt(next, targetOffset);
      // A valid parse can still consume pasted text as an argument. Require
      // the literal at its new source position before accepting a plain edit.
      if (
        !unit &&
        !group &&
        !quote &&
        from.field === to.field &&
        lines.length === 1 &&
        !left.view.fields[from.field]?.math
      ) {
        const literal = lines[0]!.trim();
        const at = targetOffset - lines[0]!.trimStart().length;
        if (
          literal &&
          !next.view.fields.some((field, index) => {
            const start = next.ranges[index]!;
            return !field.math && at >= start && field.text.startsWith(literal, at - start);
          })
        )
          return false;
      }
      if (
        cell &&
        (next.owners[dest.field]?.row !== cell.row ||
          next.owners[dest.field]?.column !== cell.column)
      ) {
        // Removing all contents can leave padding before the compiler's
        // empty run. It still belongs to this exact cell, never its neighbor.
        const empty = next.owners.findIndex(
          (owner, i) =>
            owner?.row === cell.row &&
            owner.column === cell.column &&
            next.view.fields[i]?.text === "",
        );
        if (text || empty < 0) return false;
        dest = { field: empty, caret: 0 };
      }
      return commit(
        {
          at: from.block,
          selection: { prefix: before.length, suffix: after.length },
          before: { point: { ...from }, items: [left] },
          after: {
            items: [next],
            point: { block: from.block, ...dest },
          },
        },
        undefined,
        !left.view.fields[from.field]?.math && !left.view.fields[to.field]?.math
          ? typingGroup
          : undefined,
      );
    }
    // Rich cross-block replacement
    const startAtHead = from.field === 0 && from.caret === 0;
    const lastRightField = Math.max(0, right.view.fields.length - 1);
    const lastRightLen = right.view.fields[lastRightField]?.text.length ?? 0;
    const endAtTail =
      !right.view.fields.length || (to.field === lastRightField && to.caret === lastRightLen);
    let prefix = "";
    if (!startAtHead) {
      if (left.block.node.type !== "paragraph") return false;
      const a = edgeOffset(from, to, true);
      if (a === null) return false;
      prefix = splitRange(left.source, a, left.source.length).prefix;
      if (!isBalancedLatexSlice(prefix)) return false;
    }
    let suffix = "";
    if (!endAtTail) {
      if (right.block.node.type !== "paragraph") return false;
      const z = edgeOffset(to, from, false);
      if (z === null) return false;
      suffix = splitRange(right.source, 0, z).suffix;
      if (!isBalancedLatexSlice(suffix)) return false;
    }
    return spliceParagraphs(from, to, text, prefix, suffix, right.gap);
  }

  function spliceParagraphs(
    from: InkPoint,
    to: InkPoint,
    text: string,
    prefix: string,
    suffix: string,
    gap: string,
  ) {
    const eol = edit.lineEnd(from.block);
    const separator = eol + eol;
    const rawValues = text.replace(/\r\n?/gu, "\n").split(/\n\n?/u);
    rawValues[0] =
      prefix + proseReplacement(prefix, rawValues[0]!, rawValues.length === 1 ? suffix : "");
    const lastIdx = rawValues.length - 1;
    rawValues[lastIdx] = rawValues[lastIdx]! + suffix;
    // A break at either edge of one paragraph creates an empty editable
    // paragraph. Cross-block deletion still removes the selected blocks.
    const values = from.block === to.block ? rawValues : rawValues.filter((v) => v.length > 0);
    const items: Entry[] = [];
    if (!values.length) {
      if (from.block === 0 && to.block === blocks.length - 1) {
        const empty = compileFresh("\\par", gap, "clear");
        if (!empty) return false;
        items.push(empty);
      }
    } else {
      for (const [idx, val] of values.entries()) {
        const after = idx === values.length - 1 ? gap : separator;
        const compiled = val.trim()
          ? compileFresh(val, after, `sel-${idx}`)
          : compile(blocks[from.block]!, val, true, after);
        if (!compiled) return false;
        items.push(compiled);
      }
    }
    const left = blocks[from.block]!,
      right = blocks[to.block]!;
    if (left === right && from.field !== to.field) {
      const start = pointByteOffset(left, from.field, from.caret);
      const end = pointByteOffset(left, to.field, to.caret);
      if (
        start === null ||
        end === null ||
        !keepsUnselectedSource(left, start, end, items, !!edit.context.setup?.beamer.enabled)
      )
        return false;
    } else if (left.references?.length || right.references?.length) {
      const start = pointByteOffset(left, from.field, from.caret);
      const end = pointByteOffset(right, to.field, to.caret);
      if (
        start === null ||
        end === null ||
        !preservesUnselectedRanges(left, start, right, end, items, "references")
      )
        return false;
      // Enter inside a literal run preserves both halves verbatim. An
      // unrelated protected command may stay on either side, but must
      // reappear at the same source span after recompilation.
      if (left.hasOpaqueChip || items.some((item) => item.hasOpaqueChip)) {
        if (
          left !== right ||
          start !== end ||
          !left.protectedRanges?.length ||
          items.length !== 2 ||
          items[0]!.source !== left.source.slice(0, start) ||
          items[1]!.source !== left.source.slice(end) ||
          !preservesUnselectedRanges(left, start, right, end, items, "protectedRanges")
        )
          return false;
      }
    }
    const focusBlock = items.length
      ? from.block + items.length - 1
      : Math.max(0, Math.min(from.block, blocks.length - (to.block - from.block + 1) - 1));
    const focusEntry = items.at(-1);
    const focus = focusEntry
      ? caretAt(focusEntry, focusEntry.source.length - suffix.length)
      : { field: 0, caret: 0 };
    return commit({
      at: from.block,
      selection: { prefix: prefix.length, suffix: suffix.length },
      before: { point: { ...from }, items: blocks.slice(from.block, to.block + 1) },
      after: {
        items,
        point: { block: focusBlock, ...focus },
      },
    });
  }

  function paste(
    version: number,
    from: InkPoint,
    to: InkPoint,
    payload: InkClipboardPayload,
    unit?: InkSelection["unit"],
  ): boolean {
    if (unit !== "block" && blocks[from.block]?.view.fields[from.field]?.address)
      return !payload.localOnly && replaceSelection(version, from, to, payload.plain, unit);
    // API callers can hand a copied grid straight back without going
    // through the browser's custom clipboard format.
    let markup = payload.localOnly
      ? localCopies.get(payload)
      : (payload.markup ?? payload.tableMarkup);
    if (!markup)
      return !payload.localOnly && replaceSelection(version, from, to, payload.plain, unit);
    if (markup.length > 1000000 || !validRange(version, from, to, "write", unit)) return false;
    // Another window can still send part of a list or theorem. Its loose
    // \begin or \end would take the following text into the environment.
    if (!hasWholeEnvironments(markup))
      return !payload.localOnly && replaceSelection(version, from, to, payload.plain, unit);
    const left = blocks[from.block]!;
    const selected = selectedSource(left, from, to, unit);
    if (unit !== undefined && !selected) return false;
    const wholeBlock = unit === "block";
    // Copy adds math delimiters so a variable can travel into prose. Inside
    // the same mode, only unwrap an exact, literal match to the copied text.
    if (
      unit === undefined &&
      !payload.localOnly &&
      !payload.tableMarkup &&
      left.view.fields[from.field]?.math &&
      payload.plain.length > 0 &&
      !unsafe.test(payload.plain)
    ) {
      const inText = left.textArgumentRanges?.has(left.ranges[from.field]!);
      const body = inText ? "\\text{" + payload.plain + "}" : payload.plain;
      if (markup === "$" + body + "$" || markup === "\\(" + body + "\\)") {
        const result = literalEdit(left, from, to, payload.plain);
        if (result !== undefined) return result;
      }
    }
    // Compile the same line endings the destination file will store. Otherwise
    // the accepted edit immediately invalidates all subsequent offsets.
    markup = edit.normalizeInsertion(from.block, markup);
    const eol = edit.lineEnd(from.block);
    const right = blocks[to.block]!;
    const a = selected?.from ?? edgeOffset(from, to, true);
    const z = selected?.to ?? edgeOffset(to, from, false);
    if (a === null || z === null || (from.block === to.block && a > z)) return false;
    const inMath = !wholeBlock && from.block === to.block && insideMath(left, from, to, a, z);
    // Preserve display delimiters in prose. Within a formula or a cell
    // only insert the body, with a single inline wrapper if needed.
    if (!wholeBlock && from.block === to.block && (inMath || left.view.table)) {
      const displayBody = /^\\\[([\s\S]+)\\\]$/u.exec(markup)?.[1];
      if (displayBody && !/\\[[\]]|\$/u.test(displayBody))
        markup = inMath ? displayBody : "$" + displayBody + "$";
    }
    const isBlockMarkup =
      payload.block ||
      payload.localOnly ||
      wholeBlock ||
      /^\$\$[\s\S]+\$\$$/u.test(markup) ||
      /\r?\n\s*\r?\n/u.test(markup) ||
      /^\\(?:begin\{|section|subsection|subsubsection|paragraph|subparagraph|part|chapter|\[|tableofcontents|bibliography)/u.test(
        markup.trimStart(),
      );
    if (!wholeBlock && left.view.table && isBlockMarkup)
      return !payload.localOnly && replaceCells(version, from, to, payload.plain, markup);
    // Insert inline fragments at the actual run, retaining the enclosing
    // list, cell and adjacent fields. Never create structural separators.
    const container =
      left.view.list ||
      left.view.table ||
      left.view.statement ||
      left.view.heading ||
      left.view.callout ||
      left.view.slide ||
      left.view.alignment;
    const display = left.block.node.type === "latexDisplayMath";
    const spanning = from.block !== to.block;
    if (
      !isBlockMarkup &&
      (spanning
        ? left.block.node.type === "paragraph" && right.block.node.type === "paragraph"
        : left.block.node.type === "paragraph" || container || display)
    ) {
      if (
        container &&
        (/[\r\n%]|\\\\|\\(?:item|begin|end)\b/u.test(markup) ||
          ((left.view.table || left.view.slide) && /&/u.test(markup)))
      )
        return false;
      if (inMath) {
        if (createsBlankLine(left.source, a, z, markup)) return false;
        const mathBody =
          /^\$([^$]+)\$$/u.exec(markup)?.[1] ??
          /^\\\((?:(?!\\[()])[\s\S])+\\\)$/u.exec(markup)?.[0]?.slice(2, -2);
        if (mathBody) {
          const fieldStart = left.ranges[from.field]!;
          const textArgument =
            from.field === to.field && a >= fieldStart && left.textArgumentRanges?.has(fieldStart);
          markup =
            textArgument && mathBody.includes("\\") ? "\\ensuremath{" + mathBody + "}" : mathBody;
        }
        // Mixed prose and math must never close the destination formula.
        if (/\$|\\[()[\]]/u.test(markup)) return false;
      }
      // Inline paste replaces a paragraph break just like typing. Only
      // the surviving edges of the two paragraphs remain in the document.
      const expanded = spanning
        ? {
            from: a,
            to: z,
            prefix: splitRange(left.source, a, left.source.length).prefix,
            suffix: splitRange(right.source, 0, z).suffix,
          }
        : splitRange(left.source, a, z);
      if (
        spanning &&
        (!isBalancedLatexSlice(expanded.prefix) || !isBalancedLatexSlice(expanded.suffix))
      )
        return false;
      const group =
        !spanning && from.field === to.field
          ? groupArgument(left, from.field, expanded.from, expanded.to, markup)
          : undefined;
      if (group) markup = group.text;
      else if (inMath) markup = mathReplacement(expanded.prefix, markup, expanded.suffix);
      else if (
        !left.view.listing &&
        latexNeedsArgumentSeparator(expanded.prefix, markup, expanded.suffix)
      )
        markup = "{}" + markup;
      const range = group ?? expanded;
      if (!allowsCellEdit(left.owners[from.field], left.source, range.from, range.to, markup))
        return false;
      const value = group
        ? left.source.slice(0, group.from) + markup + left.source.slice(group.to)
        : expanded.prefix + markup + expanded.suffix;
      if (!isBalancedLatexSlice(value)) return false;
      const next = compile(left, value, false, right.gap, !container && !display && !spanning);
      if (
        !next ||
        // A complete paragraph brought into a different template may
        // contain unknown macros. Preserve them as protected chips only
        // when no surrounding source could be absorbed by the change.
        ((next.hasOpaqueChip || ((left.view.slide || left.view.list) && left.hasOpaqueChip)) &&
          !(
            !spanning &&
            preservesContainer(left, next, group?.from ?? expanded.from, group?.to ?? expanded.to)
          ) &&
          !(
            !spanning &&
            plain(left) &&
            expanded.from === 0 &&
            expanded.to === left.source.length &&
            next.block.node.type === "paragraph" &&
            next.source === markup &&
            next.view.fields.length > 0
          )) ||
        (left.view.table && !next.view.table) ||
        (left.view.slide && !next.view.slide) ||
        (left.view.list && !next.view.list)
      )
        return false;
      const targetOffset = group?.caret ?? expanded.prefix.length + markup.length;
      return commit({
        at: from.block,
        selection: { prefix: expanded.prefix.length, suffix: expanded.suffix.length },
        before: { point: { ...from }, items: blocks.slice(from.block, to.block + 1) },
        after: {
          items: [next],
          point: { block: from.block, ...caretAt(next, targetOffset) },
        },
      });
    }
    // A heading, statement or display has no paragraph seam inside its
    // delimiters. At an outer caret, place a structural paste beside the
    // intact object, including its label. A range is never a caret.
    const tail = right.view.fields.at(-1);
    const endsBlock = to.field === right.view.fields.length - 1 && to.caret === tail?.text.length;
    const adjacent =
      isBlockMarkup &&
      unit === undefined &&
      !spanning &&
      from.field === to.field &&
      from.caret === to.caret &&
      (left.block.node.type === "heading" || left.view.statement || display);
    const after = adjacent && endsBlock;
    const before = adjacent && !after && from.field === 0 && from.caret === 0;
    const templateLine =
      !before && !after && !wholeBlock && !spanning && left.block.node.type !== "paragraph";
    if (templateLine) {
      // A custom preamble or column layout can classify even a bare line as
      // a raw/scientific block. Only replace the complete, literal source.
      const fields = left.view.fields;
      if (
        blocks.length !== 1 ||
        (left.block.node.type !== "latexRawBlock" &&
          left.block.node.attrs?.layout?.kind !== "sourceColumns") ||
        fields.length !== 1 ||
        fields[0]!.math ||
        fields[0]!.text !== left.source ||
        from.caret !== 0 ||
        to.caret !== left.source.length ||
        left.hasProtectedChip ||
        left.view.listing ||
        left.view.protectedBlock ||
        left.view.table ||
        left.view.list ||
        left.view.statement
      )
        return false;
    }
    markup = latexEquationPasteSource(
      markup,
      edit.snapshot.source,
      edit.snapshot.setupSource,
      () => {
        // Block paste splits only paragraphs. Interior blocks are fully replaced.
        return blocks
          .slice(from.block + 1, to.block)
          .map((entry) => entry.source)
          .join(eol);
      },
    );
    // The document boundary determines whether the compiler groups a
    // two-column body. A standalone fragment would lose that wrapper.
    const offset = templateLine ? start(0) : 0;
    const source = templateLine
      ? edit.snapshot.source.slice(0, offset) +
        markup +
        edit.snapshot.source.slice(offset + left.source.length)
      : markup;
    const parsedDoc = compileScientex(source, 0, edit.doc.setup ?? source);
    const first = parsedDoc.blocks[0];
    if (!first || first.from !== offset || parsedDoc.blocks.at(-1)!.to !== offset + markup.length)
      return false;
    const items: Entry[] = [];
    let prefix = "";
    if (after) {
      items.push({ ...left, gap: eol + eol });
    } else if (!before && (from.field !== 0 || from.caret !== 0 || (!spanning && a > 0))) {
      if (left.block.node.type !== "paragraph") return false;
      prefix = splitRange(left.source, a, left.source.length).prefix;
      if (prefix) {
        if (!isBalancedLatexSlice(prefix)) return false;
        const preEntry = compileFresh(prefix, eol + eol, "paste-pre");
        if (!preEntry || preEntry.source !== prefix) return false;
        items.push(preEntry);
      }
    }
    let suffix = "";
    if (!before && !after && (!endsBlock || (!spanning && z < right.source.length))) {
      if (right.block.node.type !== "paragraph") return false;
      suffix = splitRange(right.source, 0, z).suffix;
      if (!isBalancedLatexSlice(suffix)) return false;
    }
    for (const [idx, sub] of parsedDoc.blocks.entries()) {
      const following = parsedDoc.blocks[idx + 1];
      const gap = following
        ? source.slice(sub.to, following.from)
        : before || suffix
          ? eol + eol
          : right.gap;
      if (sub.source !== source.slice(sub.from, sub.to)) return false;
      const entry = describe(
        { ...sub, id: `${sub.id}-paste-${edit.revision}-${idx}` },
        gap,
        edit.context,
      );
      items.push(entry);
    }
    const lastBlockIdx = from.block + items.length - 1;
    const lastEntry = items.at(-1)!;
    const lastField = Math.max(0, lastEntry.view.fields.length - 1);
    const lastCaret = lastEntry.view.fields[lastField]?.text.length ?? 0;
    if (before) items.push(right);
    if (suffix) {
      const sufEntry = compileFresh(suffix, right.gap, "paste-suf");
      if (!sufEntry || sufEntry.source !== suffix) return false;
      items.push(sufEntry);
    }
    return commit({
      at: from.block,
      ...(before || after ? {} : { selection: { prefix: prefix.length, suffix: suffix.length } }),
      before: { point: { ...from }, items: blocks.slice(from.block, to.block + 1) },
      after: {
        items,
        point: { block: lastBlockIdx, field: lastField, caret: lastCaret },
      },
    });
  }

  return {
    selectedRange,
    selectionSteps,
    selectionBounds,
    selection,
    clipboard,
    replaceCells,
    replaceSelection,
    paste,
  };
}
