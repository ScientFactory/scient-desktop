import {
  type EditableTableCell,
  latexTableInlineContent,
  metadataText,
  literalArgumentCell,
  MAX_INLINE_DEPTH,
  wrappedInlineNode,
  inlinePiece,
  type InlinePiece,
  LATEX_CONTROL_WORD,
} from "./inline";
import {
  trimSourceRange,
  latexCommentRanges,
  closingBrace,
  type OptionalArgumentRange,
  hasLatexComment,
} from "./syntax";
import { latexTableHasLiteral } from "../latexTableAuthoring";
import { latexSourceCommands, latexSourceArgument } from "../latexSourceSyntax";
import { type JSONContent } from "../nodes";
import { type LatexWrapperRuns, latexInlineWrapper, latexInlineWrapperMark } from "../latexBeamer";
import { withLatexTextMark, LATEX_INLINE_MARKS } from "../latexTextFormatting";
import { latexVisualNodeSignature } from "./compare";
import { type InlineGroup, textGraphemes } from "./tokens";

/** Source offsets and the value shown before editing a cell, caption or other field. */
export type FieldRange = { from: number; to: number; original: string };

export function fieldRange({ from, to, display }: EditableTableCell): FieldRange {
  return { from, to, original: display };
}

const TABLE_CELL_WRAPPER = /^(?:\\(?:textbf|textit|emph|texttt|textsc|underline|mbox))\s*\{/u;

export const TABLE_RULE_PREFIX = /^(?:\\(?:toprule|midrule|bottomrule|hline)\b\s*)+/u;

export const TABLE_RULE_SUFFIX = /(?:\s*\\(?:toprule|midrule|bottomrule|hline)\b)+\s*$/u;

/**
 * Comments at a field's edges stay outside its editable range, so editing the
 * field leaves them in place. A comment inside the range is rejected by the
 * field's content check: a one-line field cannot hold it.
 */
function trimFieldComments(source: string, from: number, to: number): [number, number] {
  [from, to] = trimSourceRange(source, from, to);
  if (!source.includes("%")) return [from, to];
  const comments = latexCommentRanges(source);
  for (let changed = true; changed;) {
    changed = false;
    for (const comment of comments) {
      if (comment.from === from && from < source.length) {
        from = comment.to;
        to = Math.max(from, to);
      } else if (comment.from > from && comment.from < to && comment.to >= to) {
        to = comment.from;
      } else continue;
      [from, to] = trimSourceRange(source, from, to);
      changed = true;
    }
  }
  return [from, to];
}

// An entire table cell with paired empty delimiters can be edited in
// place. Do not extend this interpretation to display openers in prose.
export function emptyTableMath(source: string) {
  return source === "$$" || source === "\\(\\)";
}

export function editableTableCell(
  source: string,
  offset: number,
  allowMath = false,
  previous?: { source: string; display: string } | null,
): EditableTableCell | null {
  let [from, to] = trimFieldComments(source, 0, source.length);
  // Retain whitespace after a rule when the first cell is empty. Trimming the
  // right edge before consuming it puts the insertion point inside the TeX
  // control word: typing "a" would turn \hline into \hlinea.
  const prefix = TABLE_RULE_PREFIX.exec(source.slice(from));
  if (prefix) {
    const start = from + prefix[0].length;
    [from, to] = trimFieldComments(source, start, Math.max(start, to));
  }
  const suffix = TABLE_RULE_SUFFIX.exec(source.slice(from, to));
  if (suffix) [from, to] = trimSourceRange(source, from, from + suffix.index);

  for (let depth = 0; depth < 8; depth++) {
    if (allowMath) break;
    const wrapper = TABLE_CELL_WRAPPER.exec(source.slice(from, to));
    if (!wrapper) break;
    const opening = from + wrapper[0].lastIndexOf("{");
    const close = closingBrace(source, opening);
    if (close === null || close !== to - 1) return null;
    [from, to] = trimSourceRange(source, opening + 1, close);
  }

  const core = source.slice(from, to);
  if (allowMath && emptyTableMath(core))
    return { display: core, from: offset + from, to: offset + to };
  // Literal code keeps its exact bytes: it is shown, never edited as text.
  if (latexTableHasLiteral(core)) return null;
  const display = allowMath
    ? previous?.source === core
      ? previous.display
      : latexTableInlineContent(core)
        ? foldedInlineSource(core)
        : null
    : metadataText(core);
  if (display === null || (!allowMath && display.includes("\n"))) return null;
  return {
    // Collapse source whitespace only. The range is already trimmed, so a
    // space left at an edge is decoded content (\quad, \,, ~, a control
    // space) that an edit must keep.
    display: allowMath ? display : display.replace(/[\t\n\v\f\r ]+/gu, " "),
    from: offset + from,
    to: offset + to,
  };
}

/**
 * Inline source for a nested rich field: runs of ordinary whitespace become
 * one space, as they display. Literal text, commands' own arguments and
 * everything else keep their exact bytes.
 */
function foldedInlineSource(source: string): string | null {
  const units = inlineSourceUnits(source);
  if (!units) return null;
  let result = "";
  let cursor = 0;
  for (const unit of units) {
    const raw = source.slice(unit.from, unit.to);
    if (unit.node.type !== "text" || unit.node.text !== " " || raw === " ") continue;
    if (!/^[\t\n\v\f\r ]+$/u.test(raw)) continue;
    result += source.slice(cursor, unit.from) + " ";
    cursor = unit.to;
  }
  return result + source.slice(cursor);
}

/**
 * A key with TeX in it (`fig:\_a`, an edge comment) keeps its text reading, as before: the
 * figure stays editable and the key keeps its bytes until it is renamed.
 */
export function labelKeyCell(source: string, offset: number): EditableTableCell | null {
  return literalArgumentCell(source, offset) ?? editableTableCell(source, offset);
}

/**
 * The first live `\command{…}`, or `\command[short]{…}`: a short caption keeps
 * its bytes outside the argument range. Starred and longer names never match.
 * Null when the first live command cannot be read; see `hasLiveCommand`.
 */
export function commandFullRange(
  source: string,
  command: string,
  commands = latexSourceCommands(source),
): { source: string; from: number; to: number; argument: OptionalArgumentRange } | null {
  const found = commands.find((item) => item.name === command);
  if (!found || source[found.to] === "*") return null;
  const short = /^[\t ]*\[/u.test(source.slice(found.to))
    ? latexSourceArgument(source, found.to, "[", "]")
    : null;
  if (short && hasLatexComment(short.value)) return null;
  const argument = latexSourceArgument(source, short?.end ?? found.to);
  if (!argument || hasLatexComment(source.slice(short?.end ?? found.to, argument.open)))
    return null;
  return {
    source: source.slice(found.from, argument.end),
    from: found.from,
    to: argument.end,
    argument: { source: argument.value, from: argument.from, to: argument.to, end: argument.end },
  };
}

export interface InlineSourceUnit {
  key: string;
  node: JSONContent;
  from: number;
  to: number;
  marks: readonly string[];
  wrappers: readonly string[];
  /** The one source span shared by every grapheme a command prints, such as `\qquad`. */
  command?: { readonly from: number; readonly to: number };
}

export interface LatexInlineEditingScope {
  readonly from: number;
  readonly to: number;
  readonly mark: string;
  readonly attrs?: Record<string, unknown>;
  readonly depth: number;
}

/** Walk nested groups once. Scopes count editor positions. Source units count physical
 * bytes and retain each enclosing wrapper, including empty wrappers at zero width. */
export function inlineSourceUnits(
  source: string,
  {
    offset = 0,
    literalSpaces = false,
    retainedAtoms = new Map(),
    scopes,
  }: {
    offset?: number;
    literalSpaces?: boolean;
    retainedAtoms?: ReadonlyMap<string, readonly JSONContent[]>;
    scopes?: LatexInlineEditingScope[];
  } = {},
): InlineSourceUnit[] | null {
  const runs: LatexWrapperRuns = new Map();
  const units: InlineSourceUnit[] = [];
  const outer: NonNullable<JSONContent["marks"]> = [];
  let position = 0;

  const read = (
    text: string,
    base: number,
    marks: readonly string[],
    wrappers: readonly string[],
    scoped: boolean,
  ): boolean => {
    const depth = wrappers.length;
    if (depth > MAX_INLINE_DEPTH) return false;
    const append = (
      node: JSONContent,
      from: number,
      to: number,
      command?: InlineSourceUnit["command"],
    ) => {
      if (outer.length) node = { ...node, marks: [...outer, ...(node.marks ?? [])] };
      units.push({
        key: latexVisualNodeSignature(node),
        node,
        from: base + from,
        to: base + to,
        marks: outer.length ? [...outer.map((mark) => mark.type), ...marks] : marks,
        wrappers,
        ...(command ? { command } : {}),
      });
    };
    const nested = (group: InlineGroup, mark?: string, attrs?: Record<string, unknown>) => {
      // Open scopes before their children, even when all are empty.
      const scope =
        scopes && mark
          ? { from: position, to: position, mark, ...(attrs ? { attrs } : {}), depth }
          : null;
      if (scope) scopes!.push(scope);
      if (attrs) outer.push({ type: mark!, attrs });
      const ok = read(
        text.slice(group.from, group.to),
        base + group.from,
        group.marks,
        [...wrappers, group.prefix],
        attrs ? scoped : true,
      );
      if (attrs) outer.pop();
      if (scope) scope.to = position;
      return ok;
    };
    for (let at = 0; at < text.length;) {
      const wrapper = latexInlineWrapper(text, at, runs);
      if (wrapper) {
        const { body, attrs } = wrapper;
        const type = latexInlineWrapperMark(attrs);
        const prefix = text.slice(at, body.from);
        if (!body.value && !scopes) {
          const node = wrappedInlineNode(wrapper, marks);
          const place = base + body.from;
          const wrapped = outer.length ? { ...node, marks: [...outer, ...node.marks!] } : node;
          units.push({
            key: latexVisualNodeSignature(wrapped),
            node: wrapped,
            from: place,
            to: place,
            marks: [...outer.map((mark) => mark.type), type, ...marks],
            wrappers: [...wrappers, prefix],
          });
        } else if (!nested({ ...body, marks, prefix }, type, attrs)) return false;
        at = body.end;
        continue;
      }
      const piece =
        retainedPiece(text, at, marks, retainedAtoms) ??
        inlinePiece(text, at, marks, scoped, depth);
      if (!piece) return false;
      if (piece.declaration) {
        marks = withLatexTextMark(marks, piece.declaration);
        wrappers = [...wrappers.slice(0, -1), wrappers.at(-1)! + text.slice(at, piece.end)];
      } else if (piece.group) {
        const group = piece.group;
        const command = scopes && /^\\([A-Za-z]+)/u.exec(group.prefix)?.[1];
        const mark =
          scopes &&
          (command
            ? LATEX_INLINE_MARKS[command]
            : group.marks.find((name) => !marks.includes(name)));
        if (!nested(group, mark)) return false;
      } else if (piece.node) {
        const node = piece.node;
        if (scopes) position += node.type === "text" ? (node.text?.length ?? 0) : 1;
        else {
          const raw = text.slice(at, piece.end);
          // ASCII runs map directly. One command printing several graphemes shares a
          // single span: only the first grapheme owns the bytes.
          if (
            node.type === "text" &&
            raw.length > 1 &&
            (raw === node.text || (literalSpaces && node.text === " " && /^ +$/u.test(raw))) &&
            /^\p{ASCII}+$/u.test(raw)
          ) {
            for (let i = 0; i < raw.length; i++)
              append({ ...node, text: raw[i]! }, at + i, at + i + 1);
          } else {
            const graphemes =
              node.type === "text"
                ? Array.from(textGraphemes.segment(node.text ?? ""), (item) => item.segment)
                : [];
            if (graphemes.length > 1) {
              const command = { from: base + at, to: base + piece.end };
              graphemes.forEach((text, i) =>
                append({ ...node, text }, i ? piece.end : at, piece.end, command),
              );
            } else append(node, at, piece.end);
          }
        }
      }
      at = piece.end;
    }
    return true;
  };
  return read(source, offset, [], [], false) ? units : null;
}

/** The longest retained call, including its arguments, takes precedence over native syntax. */
function retainedPiece(
  source: string,
  at: number,
  marks: readonly string[],
  atoms: ReadonlyMap<string, readonly JSONContent[]>,
): InlinePiece | null {
  if (!atoms.size) return null;
  const token = LATEX_CONTROL_WORD.exec(source.slice(at))?.[0];
  let node = token ? retainedAtom(atoms.get(token), marks) : undefined;
  let length = token?.length ?? 0;
  for (const [raw, nodes] of atoms)
    if (
      raw.length > length &&
      /^(?:\\[A-Za-z@/-]|\$|\\\()/u.test(raw) &&
      source.startsWith(raw, at)
    ) {
      node = retainedAtom(nodes, marks);
      length = raw.length;
    }
  return node ? { end: at + length, node } : null;
}

/** The same source can be retained with different marks, as `\/` inside and after `{\it …}`. */
function retainedAtom(nodes: readonly JSONContent[] | undefined, marks: readonly string[]) {
  return (
    nodes?.find((node) => {
      const types = (node.marks ?? []).map((mark) => mark.type);
      return types.length === marks.length && types.every((type, index) => type === marks[index]);
    }) ?? nodes?.at(-1)
  );
}
