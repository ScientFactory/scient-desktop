import { type LatexSourceRange, latexSourceArgument } from "../latexSourceSyntax";
import {
  projectMathNumbering,
  subequationAlignment,
  patchNumberedMathSource,
  fixedMathGrid,
  singleMathReferenceLabel,
  withMathReferenceLabel,
} from "../latexMathNumbering";
import { isEditableLatexDisplayEnvironment, isFixedMathGrid } from "../latexDisplayMathKinds";
import { findDelimiter, matchingEnvironmentEnd, latexCommentRanges, closingBrace } from "./syntax";
import { commutativeDiagram } from "../latexCommutativeDiagram";
import { type JSONContent } from "../nodes";

const STRUCTURED_MATH_ENVIRONMENTS = [
  "matrix",
  "bmatrix",
  "pmatrix",
  "vmatrix",
  "Vmatrix",
  "cases",
  "aligned",
] as const;

export const STRUCTURED_MATH_ENVIRONMENT = new RegExp(
  `^(?:${STRUCTURED_MATH_ENVIRONMENTS.join("|")})$`,
  "u",
);

export type FieldPatch = LatexSourceRange & { value: string };

export function replaceField({ from, to }: LatexSourceRange, value: string): FieldPatch {
  return { from, to, value };
}

export function renameEnvironment(
  before: string,
  value: string,
  end: number,
  start = 0,
): FieldPatch[] {
  const name = (from: number) => ({ from, to: from + before.length, value });
  return [name(start + "\\begin{".length), name(end + "\\end{".length)];
}

/** Applies non-overlapping patches from the end, so earlier offsets stay valid. */
export function applyPatches(
  source: string,
  patches: FieldPatch[],
  order = (a: FieldPatch, b: FieldPatch) => b.from - a.from,
) {
  let result = source;
  for (const { from, to, value } of patches.sort(order))
    result = result.slice(0, from) + value + result.slice(to);
  return result;
}

export interface LatexVisualMathAttributes {
  readonly tex: string;
  readonly environment?: string | null;
  readonly wrapper?: "paren" | "dollar" | "bracket" | "double-dollar";
  readonly numbering?: readonly (readonly string[])[] | null;
  readonly numberingSource?: string | null;
  /** Exact source of a display the math field draws but cannot edit; it is saved unchanged. */
  readonly lockedSource?: string | null;
  /** The shared label of a `subequations` group, read when the group was parsed. */
  readonly groupLabel?: string | null;
}

export function latexVisualMathSource(
  attributes: LatexVisualMathAttributes,
  display: boolean,
): string {
  if (display && attributes.lockedSource) return attributes.lockedSource;
  if (display && attributes.numberingSource)
    return (
      patchDisplaySource(attributes.numberingSource, attributes.tex) ?? attributes.numberingSource
    );
  const tex = attributes.tex;
  // An empty body is one line break: a blank line inside a display does not build.
  const body = tex.trim() ? `\n${tex}\n` : "\n";
  if (display && attributes.environment)
    return `\\begin{${attributes.environment}}${body}\\end{${attributes.environment}}`;
  if (display && attributes.wrapper === "double-dollar") return `$$${body}$$`;
  if (display) return `\\[${body}\\]`;
  if (attributes.wrapper === "dollar") return `$${tex}$`;
  return `\\(${tex}\\)`;
}

export function parseLatexVisualMathSource(
  source: string,
  display: boolean,
): LatexVisualMathAttributes | null {
  const trimmed = source.trim();
  if (/\\(?:newcommand|renewcommand|def|catcode)\b/u.test(trimmed)) return null;
  if (!display) {
    if (/\\(?:label|tag|notag|nonumber)\b/u.test(trimmed)) return null;
    if (
      trimmed.startsWith("\\(") &&
      findDelimiter(trimmed, "\\)", 2) === trimmed.length - 2 &&
      trimmed.length >= 4
    )
      return { tex: trimmed.slice(2, -2), wrapper: "paren" };
    if (
      trimmed.startsWith("$") &&
      !trimmed.startsWith("$$") &&
      trimmed.length >= 2 &&
      findDelimiter(trimmed, "$", 1) === trimmed.length - 1 &&
      !trimmed.endsWith("$$")
    )
      return { tex: trimmed.slice(1, -1), wrapper: "dollar" };
    return null;
  }
  const project = (attributes: LatexVisualMathAttributes): LatexVisualMathAttributes | null => {
    if (!/\\(?:label|tag|notag|nonumber|qedhere)\b/u.test(attributes.tex)) return attributes;
    const numbered = projectMathNumbering(attributes.tex);
    if (!numbered) return null;
    if (!numbered.commands.some((row) => row.length > 0)) return attributes;
    return {
      ...attributes,
      tex: numbered.tex,
      numbering: numbered.commands,
      numberingSource: trimmed,
    };
  };
  if (
    trimmed.startsWith("\\[") &&
    trimmed.length >= 4 &&
    findDelimiter(trimmed, "\\]", 2) === trimmed.length - 2
  ) {
    return project({ tex: trimmed.slice(2, -2).trim(), wrapper: "bracket" });
  }
  if (
    trimmed.startsWith("$$") &&
    trimmed.length >= 4 &&
    findDelimiter(trimmed, "$$", 2) === trimmed.length - 2
  ) {
    return project({ tex: trimmed.slice(2, -2).trim(), wrapper: "double-dollar" });
  }
  const environment = /^\\begin\{([^}]+)\}([\s\S]*)\\end\{\1\}$/u.exec(trimmed);
  if (!environment || !isEditableLatexDisplayEnvironment(environment[1]!)) return null;
  // `\begin{equation}a\end{equation}\begin{equation}b\end{equation}` is two displays.
  if (matchingEnvironmentEnd(trimmed, 0) !== trimmed.length) return null;
  return project({
    tex: environment[2]!.trim(),
    environment: environment[1]!,
  });
}

/**
 * Some displays have a wrapper or hidden material outside the field's editable rows.
 * Reuse the numbered-row patcher on their drawing, then map back to physical text.
 */
const WRAPPED_DISPLAY_MATH = /^\\begin\{([A-Za-z]+\*?)\}/u;

interface DrawingGap {
  from: number;
  to: number;
  originalLength: number;
}

/**
 * A display with its comments removed as TeX reads it: a comment also ends its line and the next
 * line's indentation, and a control word before it stays apart from the next letter.
 */
function mathDrawingSource(source: string, gaps?: DrawingGap[]): string {
  let result = "";
  let cursor = 0;
  for (const range of latexCommentRanges(source)) {
    result += source.slice(cursor, range.from);
    cursor = range.to;
    while (source[cursor] === " " || source[cursor] === "\t") cursor++;
    const from = result.length;
    if (/\\[A-Za-z]+$/u.test(result)) result += " ";
    gaps?.push({ from, to: result.length, originalLength: cursor - range.from });
  }
  return result + source.slice(cursor);
}

/**
 * amsmath's `\intertext{…}` ends a row and sets its prose between rows. The drawing gives the
 * prose its own unnumbered row, so the rows around it keep their numbers. Null: none present.
 */
function interjectedRowsSource(source: string, gaps?: DrawingGap[]): string | null {
  if (!/\\(?:short)?intertext\b/u.test(source)) return null;
  let result = "";
  let cursor = 0;
  let depth = 0;
  let environments = 0;
  const outer = subequationAlignment(source) ? 2 : 1;
  for (let at = 0; at < source.length; at++) {
    const char = source[at];
    if (char === "{") depth++;
    else if (char === "}") depth--;
    if (char !== "\\") continue;
    const rest = source.slice(at);
    const environment = /^\\(begin|end)\s*\{[^{}]*\}/u.exec(rest);
    if (environment) {
      environments += environment[1] === "begin" ? 1 : -1;
      at += environment[0].length - 1;
      continue;
    }
    const command = /^\\(?:short)?intertext\b\s*/u.exec(rest);
    if (!command) {
      at++;
      continue;
    }
    if (depth !== 0 || environments !== outer) return null;
    const argument = at + command[0].length;
    const end = source[argument] === "{" ? closingBrace(source, argument) : null;
    if (end === null) return null;
    const before = source.slice(cursor, at);
    const start = cursor + before.trimEnd().length;
    const from = result.length + before.trimEnd().length;
    const broken = /\\\\\*?(?:\s*\[[^[\]]*\])?\s*$/u.test(before);
    result += `${before.trimEnd()}${broken ? "" : " \\\\"}\n\\text${source.slice(argument, end + 1)}\\notag \\\\\n`;
    cursor = end + 1;
    while (/\s/u.test(source[cursor] ?? "")) cursor++;
    gaps?.push({ from, to: result.length, originalLength: cursor - start });
    at = cursor - 1;
  }
  return result + source.slice(cursor);
}

export function hasDisplayDrawingEdits(source: string) {
  return (
    source.includes("%") ||
    /\\(?:short)?intertext\b/u.test(source) ||
    (source.includes("\\substack") && source.includes("\\vspace"))
  );
}

// A literal row-spacing adjustment in a substack affects print layout only.
// Keep it in the source map, never consume general lengths or other uses of \vspace.
function stackDrawingSource(source: string, gaps?: DrawingGap[]) {
  if (!source.includes("\\vspace") || !source.includes("\\substack")) return source;
  let cursor = 0;
  let result = "";
  let end = -1;
  for (const match of source.matchAll(/\\(?:[A-Za-z]+|[^\r\n])/gu)) {
    const at = match.index;
    if (match[0] === "\\substack" && at >= end) {
      end = latexSourceArgument(source, at + match[0].length)?.to ?? -1;
    } else if (match[0] === "\\vspace" && at < end) {
      const length = /^\\vspace\s*\{[+-]?\d+(?:\.\d+)?(?:pt|em|ex)\}(?=\s*\\\\)/u.exec(
        source.slice(at, end),
      );
      if (!length) continue;
      result += source.slice(cursor, at);
      gaps?.push({ from: result.length, to: result.length, originalLength: length[0].length });
      cursor = at + length[0].length;
    }
  }
  return result + source.slice(cursor);
}

// Only an edit within a continuous, authored slice can pass hidden layout,
// comments or interjected prose. Never write synthetic commands.
export function patchDisplaySource(source: string, tex: string): string | null {
  if (source.includes("\\begin{tikzcd}")) return commutativeDiagram(source)?.patch(tex) ?? null;
  if (!hasDisplayDrawingEdits(source)) return patchNumberedMathSource(source, tex);
  const comments: DrawingGap[] = [];
  const spacing: DrawingGap[] = [];
  const prose: DrawingGap[] = [];
  const clean = stackDrawingSource(mathDrawingSource(source, comments), spacing);
  const plain = interjectedRowsSource(clean, prose) ?? clean;
  const edited = patchNumberedMathSource(plain, tex);
  if (edited === null || edited === plain) return edited === null ? null : source;
  let from = 0;
  while (from < plain.length && plain[from] === edited[from]) from++;
  let to = plain.length;
  let end = edited.length;
  while (to > from && end > from && plain[to - 1] === edited[end - 1]) {
    to--;
    end--;
  }
  const insert = edited.slice(from, end);
  for (const gaps of [prose, spacing, comments]) {
    let shift = 0;
    for (const gap of gaps) {
      if (to <= gap.from) break;
      if (from < gap.to) return null;
      shift += gap.originalLength - (gap.to - gap.from);
    }
    from += shift;
    to += shift;
  }
  const result = source.slice(0, from) + insert + source.slice(to);
  const check = stackDrawingSource(mathDrawingSource(result));
  return (interjectedRowsSource(check) ?? check) === edited ? result : null;
}

/** Any display maths source: editable when Visual can keep its bytes, locked otherwise. */
export function parseLatexVisualDisplayMath(source: string): LatexVisualMathAttributes | null {
  if (source.includes("\\begin{tikzcd}")) {
    const raw = source.trim();
    if (latexCommentRanges(raw).length) return parseWrappedDisplayMath(raw);
    const display = parseLatexVisualMathSource(raw, true);
    if (!display) return parseWrappedDisplayMath(raw);
    const diagram = commutativeDiagram(raw);
    return diagram
      ? { ...display, tex: diagram.tex, numberingSource: raw }
      : { ...display, lockedSource: raw };
  }
  if (
    latexCommentRanges(source).length ||
    /\\(?:short)?intertext\b/u.test(source) ||
    stackDrawingSource(source) !== source
  )
    return parseWrappedDisplayMath(source);
  return parseLatexVisualMathSource(source, true) ?? parseWrappedDisplayMath(source);
}

function parseWrappedDisplayMath(source: string): LatexVisualMathAttributes | null {
  const trimmed = source.trim();
  const uncommented = stackDrawingSource(mathDrawingSource(trimmed));
  const plain = interjectedRowsSource(uncommented) ?? uncommented;
  if (plain !== trimmed) {
    const display = parseLatexVisualMathSource(plain, true) ?? parseWrappedDisplayMath(plain);
    if (display && !display.lockedSource && patchDisplaySource(trimmed, display.tex) === trimmed)
      return { ...display, numberingSource: trimmed };
    return display && { ...display, numberingSource: null, lockedSource: trimmed };
  }
  const opening = WRAPPED_DISPLAY_MATH.exec(trimmed);
  const name = opening?.[1];
  if (
    !opening ||
    !name ||
    (name !== "subequations" && !isFixedMathGrid(name)) ||
    /\\(?:newcommand|renewcommand|def|catcode)\b/u.test(trimmed)
  )
    return null;
  if (matchingEnvironmentEnd(trimmed, 0) !== trimmed.length) return null;
  const grid = fixedMathGrid(trimmed);
  if (name !== "subequations" && !grid) return null;
  const body = trimmed.slice(grid?.head.length ?? opening[0].length, -`\\end{${name}}`.length);
  if (name === "subequations") {
    const group = subequationAlignment(trimmed);
    if (group && !/\\(?:short)?intertext\b/u.test(group.inner)) {
      // Require one complete, independently editable display. Keep the outer
      // wrapper in the same lossless source path used for individual row labels.
      const aligned = fixedMathGrid(group.inner)
        ? parseWrappedDisplayMath(group.inner)
        : parseLatexVisualMathSource(group.inner, true);
      if (
        aligned &&
        !aligned.lockedSource &&
        patchNumberedMathSource(group.inner, aligned.tex) === group.inner
      )
        return { ...aligned, numberingSource: trimmed, groupLabel: group.label };
    }
    // One labelled display; its rows take the letters of the shared number.
    const label = /^\s*(?:\\label\{([^{}\\%\s]+)\}\s*)?/u.exec(body)!;
    const inner = body.slice(label[0].length).trim();
    // The inner display is read as a display of its own, `\intertext` rows included.
    const display = /^\\begin\{subequations\}/u.test(inner)
      ? null
      : parseLatexVisualDisplayMath(inner);
    if (!display?.environment) return null;
    return {
      ...display,
      numberingSource: null,
      lockedSource: trimmed,
      groupLabel: label[1] ?? null,
    };
  }
  const tex = body.trim();
  const commands = /\\(?:label|tag|notag|nonumber|qedhere)\b/u.test(tex);
  const numbered = commands ? projectMathNumbering(tex) : null;
  if (commands && numbered === null) return null;
  return {
    tex: numbered?.tex ?? tex,
    environment: name,
    ...(numbered ? { numbering: numbered.commands } : {}),
    ...(patchNumberedMathSource(trimmed, numbered?.tex ?? tex) === trimmed
      ? { numberingSource: trimmed }
      : { lockedSource: trimmed }),
  };
}

/**
 * Where a display's body sits between its own opening and closing delimiters, and `inner`,
 * everything between them with the spacing around the body.
 */
export function displayMathBodyRange(
  source: string,
): { from: number; to: number; inner: { from: number; to: number } } | null {
  const lead = source.length - source.trimStart().length;
  const raw = source.trim();
  const environment = /^\\begin\{([^{}]+)\}/u.exec(raw);
  const head =
    environment?.[0] ?? (raw.startsWith("\\[") ? "\\[" : raw.startsWith("$$") ? "$$" : null);
  const tail = environment ? `\\end{${environment[1]}}` : head === "\\[" ? "\\]" : "$$";
  if (!head || raw.length < head.length + tail.length || !raw.endsWith(tail)) return null;
  const inner = raw.slice(head.length, raw.length - tail.length);
  const start = lead + head.length;
  const from = start + (inner.length - inner.trimStart().length);
  return {
    from,
    to: Math.max(from, start + inner.trimEnd().length),
    inner: { from: start, to: start + inner.length },
  };
}

/** An environment is its own wrapper; editor nodes carry the schema's default otherwise. */
export function displayMathWrapper(node: JSONContent): string {
  return node.attrs?.environment
    ? `environment:${node.attrs.environment}`
    : String(node.attrs?.wrapper ?? "bracket");
}

/**
 * An edited display with the same wrapper keeps every byte outside its body, or outside the two
 * stars that toggle its numbering, and a first label goes into it as written. Numbered and locked
 * displays have their own writers. Undefined: not this kind of change.
 */
export function patchedDisplayMathBody(
  previous: { readonly node: JSONContent; readonly source: string },
  node: JSONContent,
): string | null | undefined {
  if (previous.node.type !== "latexDisplayMath" || node.type !== "latexDisplayMath")
    return undefined;
  const { numberingSource } = node.attrs ?? {};
  if (typeof numberingSource === "string" && !previous.node.attrs?.numberingSource) {
    if (typeof node.attrs?.tex !== "string") return null;
    const attrs = {
      ...node.attrs,
      tex: node.attrs.tex,
      numbering: null,
      numberingSource: null,
    };
    const label = singleMathReferenceLabel(numberingSource);
    // Only the Label field's own writing; an equation put in place of this one is kept as it is.
    if (
      !label ||
      withMathReferenceLabel(latexVisualMathSource(attrs, true), label) !== numberingSource
    )
      return undefined;
    const plain = patchedDisplayMathBody(previous, { ...node, attrs });
    return (plain && withMathReferenceLabel(plain, label)) ?? undefined;
  }
  const before = String(previous.node.attrs?.environment ?? "");
  const after = String(node.attrs?.environment ?? "");
  const star = before !== after && before.replace(/\*$/u, "") === after.replace(/\*$/u, "");
  if (
    previous.node.attrs?.numberingSource ||
    previous.node.attrs?.lockedSource ||
    node.attrs?.numberingSource ||
    (displayMathWrapper(previous.node) !== displayMathWrapper(node) && !star) ||
    typeof node.attrs?.tex !== "string"
  )
    return undefined;
  const range = displayMathBodyRange(previous.source);
  if (
    !range ||
    previous.source.slice(range.from, range.to) !== String(previous.node.attrs?.tex ?? "")
  )
    return undefined;
  // A body that was or becomes empty has no spacing of its own to keep. Written between the
  // line breaks of an empty display it would leave a blank line, which does not build.
  const emptied = !String(previous.node.attrs?.tex ?? "").trim() || !node.attrs.tex.trim();
  const eol = /\r?\n/u.exec(previous.source.slice(range.inner.from, range.inner.to))?.[0] ?? "";
  const body = emptied
    ? replaceField(range.inner, node.attrs.tex.trim() ? eol + node.attrs.tex + eol : eol)
    : replaceField(range, node.attrs.tex);
  if (!star) return applyPatches(previous.source, [body]);
  const open = previous.source.slice(0, range.from).indexOf(`\\begin{${before}}`);
  const close = previous.source.slice(range.to).lastIndexOf(`\\end{${before}}`);
  return open < 0 || close < 0
    ? null
    : applyPatches(previous.source, [
        body,
        ...renameEnvironment(before, after, range.to + close, open),
      ]);
}

export function parseDisplayMath(source: string): JSONContent | null {
  const attributes = parseLatexVisualDisplayMath(source);
  return attributes === null ? null : { type: "latexDisplayMath", attrs: { ...attributes } };
}

export function parseStructuredMathEnvironment(source: string): string | null {
  const trimmed = source.trim();
  const environment = /^\\begin\{([^}]+)\}([\s\S]*)\\end\{\1\}$/u.exec(trimmed);
  if (
    !environment ||
    !STRUCTURED_MATH_ENVIRONMENT.test(environment[1]!) ||
    matchingEnvironmentEnd(trimmed, 0) !== trimmed.length
  )
    return null;
  if (/\\(?:label|tag|newcommand|renewcommand|def|catcode)\b/u.test(trimmed)) return null;
  return trimmed;
}
