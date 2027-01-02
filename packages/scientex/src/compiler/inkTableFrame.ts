import { latexTableLayoutEnd, latexTableNoteItems } from "../latexTableAuthoring";
import {
  latexSourceArgument,
  latexSourceCommands,
  latexWithoutComments,
  type LatexSourceRange,
} from "../latexSourceSyntax";
import { isBalancedLatexSlice, matchingEnvironmentEnd } from "./syntax";
import { type InkNode } from "../display";
import { type BlockState, cell } from "./inkFields";

interface Annotation extends LatexSourceRange {
  /** Only a complete trailing paragraph can own editable fields. */
  prose: boolean;
  label?: string;
}

function notes(src: string, from: number, to: number): Annotation[] | undefined {
  const open = "\\begin{tablenotes}";
  const close = "\\end{tablenotes}";
  if (!src.startsWith(open, from) || !src.endsWith(close, to)) return;
  const after = from + open.length;
  const start = latexSourceArgument(src, after, "[", "]")?.end ?? after;
  const body = src.slice(start, to - close.length);
  if (/\\(?:begin|end)\s*\{/u.test(body)) return;
  const { before, items } = latexTableNoteItems(body);
  if (!items.length || latexTableLayoutEnd(before) !== before.length) return;
  return items.map((item) => ({
    from: start + item.from,
    to: start + item.to,
    label: item.label,
    prose: true,
  }));
}

/**
 * Prove that the grids own the block, and account for what prints outside
 * them. A tabular in an unrelated environment is never a projection of that
 * environment. In a table float a note can instead be kept next to its grid.
 */
export function tableFrame(src: string, grids: readonly (LatexSourceRange & { long: boolean })[]) {
  const masked = latexWithoutComments(src);
  const float =
    /^\s*\\begin\{(?:sidewaystable|wraptable|table|figure)\*?\}/u.test(masked) &&
    matchingEnvironmentEnd(masked, masked.length - masked.trimStart().length) ===
      masked.trimEnd().length;
  const captions = latexSourceCommands(src).filter((c) => c.name === "caption");
  let caption;
  if (captions.length) {
    const cmd = captions[0]!;
    const star = src[cmd.to] === "*";
    const start = cmd.to + Number(star);
    const opt = latexSourceArgument(src, start, "[", "]");
    const arg = latexSourceArgument(src, opt?.end ?? start);
    if (!arg || (captions.length > 1 && !grids[0]?.long)) return null;
    // A layout command can't take a grid as part of its caption. Longtable
    // itself is the one exception where a caption lives in the grid.
    if (grids.some((g) => !g.long && cmd.from < g.to && arg.end > g.from)) return null;
    caption = { from: cmd.from, arg, star };
  }
  const annotations = new Map<number, Annotation[]>();
  const only = grids.length === 1 && grids[0];
  if (
    only &&
    /^\s*\\\[\s*$/u.test(masked.slice(0, only.from)) &&
    /^\s*\\\]\s*$/u.test(masked.slice(only.to))
  )
    return { annotations, caption };
  for (let i = 0; i <= grids.length; i++) {
    const from = grids[i - 1]?.to ?? 0;
    const to = grids[i]?.from ?? src.length;
    let gap = masked.slice(from, to);
    const at = latexTableLayoutEnd(gap, float);
    if (at === gap.length) continue;
    const trailing = i === grids.length;
    const remainder = gap.slice(at);
    if (!trailing && (!isBalancedLatexSlice(remainder) || /\\begin(?![A-Za-z@])/u.test(remainder)))
      return null;
    // A hidden branch or macro argument can surround the grid itself.
    // A visible marker before or after it would not fix that ambiguity.
    if (
      /\\(?:if[A-Za-z@]*|else|fi|def|newcommand|newenvironment|includegraphics|input|include|endinput)(?![A-Za-z@])/u.test(
        remainder,
      )
    )
      return null;
    if (caption && caption.from >= from + at && caption.from < to) return null;
    // Keep enclosing environments outside the editable text. With an
    // unfamiliar suffix the fallback will show all remaining source.
    gap = gap
      .trimEnd()
      .replace(
        /(?:\\end\{(?:minipage|threeparttable|center|flushleft|flushright|table|sidewaystable|figure|wraptable)\*?\}\s*)+$/u,
        "",
      )
      .trimEnd();
    const items = trailing && notes(masked, from + at, from + gap.length);
    if (items) annotations.set(i, items);
    else if (!float || /\\item(?![a-zA-Z@])/u.test(gap.slice(at))) return null;
    else if (gap.length > at)
      annotations.set(i, [{ from: from + at, to: from + gap.length, prose: trailing }]);
  }
  return { annotations, caption };
}

export function tableAnnotation(
  state: BlockState,
  src: string,
  base: number,
  part: Annotation,
): InkNode {
  const text = src.slice(part.from, part.to);
  const from = base + part.from;
  const to = base + part.to;
  if (part.prose) {
    const restore = state.mark();
    const note = cell(state, text, from, true);
    if (!state.invalid) {
      if (!part.label) return note;
      return {
        kind: "row",
        items: [{ kind: "symbol", prose: true, text: part.label + " ", from, to: from }, note],
      };
    }
    restore();
  }
  // A rectangular copy is independent of this material. A spanning edit
  // must never remove it as a side effect of editing one of the grids.
  const value = (part.label ? part.label + " " : "") + latexWithoutComments(text).trim();
  const opaque = /[\\{}$&#^_~%]/u.test(value);
  if (opaque) state.protect(from, to);
  else (state.protectedRanges ??= []).push({ from, to });
  return {
    kind: "symbol",
    prose: true,
    text: value,
    from,
    to,
    ...(opaque ? { chip: true } : {}),
  };
}
