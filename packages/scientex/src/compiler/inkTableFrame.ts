import { latexFrontMatterText } from "../latexFrontMatter";
import {
  latexTableLayoutEnd,
  latexTableLayoutTokenEnd,
  latexTableNoteItems,
} from "../latexTableAuthoring";
import {
  latexSourceArgument,
  latexSourceCommands,
  latexWithoutComments,
  type LatexSourceArgument,
  type LatexSourceRange,
} from "../latexSourceSyntax";
import { findDelimiter, matchingEnvironmentEnd } from "./syntax";
import { proseDefinition } from "./inkProseExpansion";
import { proseMarks } from "./inkProse";
import { TEXT_SYMBOLS } from "./tokens";
import { type InkNode } from "../display";
import { type BlockState, cell } from "./inkFields";

interface Annotation extends LatexSourceRange {
  /** Captions and complete notes can own fields. Loose separators cannot. */
  prose: boolean;
  label?: string;
}

function noteLabel(label: string) {
  if (/^\$\s*\^/u.test(label)) return latexFrontMatterText(label);
  const name = /^\\([A-Za-z]+)(?:\{\})?$/u.exec(label)?.[1];
  return name && Object.hasOwn(TEXT_SYMBOLS, name) ? TEXT_SYMBOLS[name]! : label;
}

function notes(src: string, from: number, to: number, env: string): Annotation[] | undefined {
  const open = "\\begin{" + env + "}";
  const close = "\\end{" + env + "}";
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
    label: noteLabel(item.label),
    prose: true,
  }));
}

interface Caption {
  arg: LatexSourceArgument;
  star: boolean;
  panel: boolean;
}

function captionAt(source: string, from: number): Caption | null {
  const token = /^\\(captionof|caption|subcaption|tbl|TABLE)(?![A-Za-z@])(\*)?/u.exec(
    source.slice(from),
  );
  if (!token) return null;
  let start = from + token[0].length;
  if (token[1] === "captionof") {
    const type = latexSourceArgument(source, start);
    if (type?.value.trim() !== "table") return null;
    start = type.end;
  }
  const opt = latexSourceArgument(source, start, "[", "]");
  const arg = latexSourceArgument(source, opt?.end ?? start);
  return arg ? { arg, star: !!token[2], panel: token[1] === "subcaption" } : null;
}

/** A branch may contain separators or rows that never print. Don't offer an
 * editable grid (including through the structured reader) for those. */
export function uncertainTable(source: string): boolean {
  if (!/\\(?:if|else|fi|endinput)/u.test(source)) return false;
  return latexSourceCommands(source).some(
    ({ name }) => name !== "iff" && /^(?:if[A-Za-z@]*|else|fi|endinput)$/u.test(name),
  );
}

function mathCloser(source: string, at: number): string | undefined {
  if (source[at] === "$") return source[at + 1] === "$" ? "$$" : "$";
  if (source.startsWith("\\(", at)) return "\\)";
  if (source.startsWith("\\[", at)) return "\\]";
}

const DISPLAY_ENVIRONMENT = /^\\begin\{(?:equation|align|gather)\*?\}/u;

/** Stop a text run at its enclosing layout token. Always consume groups within
 * the gap: if a command argument continues into the next grid we cannot show it. */
function textEnd(gap: string, start: number): number | null {
  let at = start;
  let option = false;
  while (at < gap.length) {
    const char = gap[at]!;
    if (char === "}") break;
    const end = mathCloser(gap, at);
    if (end) {
      const close = findDelimiter(gap, end, at + end.length);
      if (close < 0) return null;
      at = close + end.length;
      option = false;
    } else if (char === "{" || (option && char === "[")) {
      // A bracket in ordinary prose (for example [0,1)) is not a group.
      const arg = latexSourceArgument(gap, at, char, char === "{" ? "}" : "]");
      if (!arg) return null;
      at = arg.end;
    } else if (char === "\\") {
      if (DISPLAY_ENVIRONMENT.test(gap.slice(at))) {
        const end = matchingEnvironmentEnd(gap, at);
        if (!end) return null;
        at = end;
        option = false;
        continue;
      }
      const cmd = /^\\([A-Za-z@]+|[^])/u.exec(gap.slice(at));
      if (!cmd) return null;
      // Inline spacing and labels are part of the same sentence.
      if (at > start && /^(?:\s|quad|qquad|hspace|hfill|label)$/u.test(cmd[1]!)) {
        at += cmd[0].length;
        option = false;
        continue;
      }
      if (
        /^(?:begin|end|caption|captionof|subcaption)$/u.test(cmd[1]!) ||
        latexTableLayoutTokenEnd(gap, at, true) !== at
      )
        break;
      if (/^(?:def|newcommand|newenvironment|includegraphics|input|include|item)$/u.test(cmd[1]!))
        return null;
      at += cmd[0].length;
      option = /^[A-Za-z@]/u.test(cmd[1]!) && !proseMarks.has(cmd[1]!);
    } else {
      if (!/[\s*]/u.test(char)) option = false;
      at++;
    }
  }
  return at > start ? at : null;
}

/** A formatting macro must print its argument once. Unknown commands may hide it. */
function wrapsContent(context: BlockState["context"], name: string): boolean {
  const macros = context.setup?.math.macros;
  const macro = macros && Object.hasOwn(macros, name) && macros[name];
  if (!macro || macro.args !== 1) return false;
  let body = proseDefinition(macro)?.trim();
  for (let depth = 0; body?.startsWith("\\") && depth < 8; depth++) {
    const mark = /^\\(?:textbf|textit|textsf|emph|textrm|textnormal)\b/u.exec(body);
    const arg = mark && latexSourceArgument(body, mark[0].length);
    if (!arg || arg.end !== body.length) return false;
    body = arg.value.trim();
  }
  return body === "#1" || body === "#1\\xspace";
}

/**
 * A gap is bounded by two grids (or the block edges). Parse layout, captions,
 * notes and other printed material separately. No closing-tag guessing, and
 * no reading through a grid to satisfy a missing command argument.
 */
export function tableFrame(
  src: string,
  grids: readonly (LatexSourceRange & { long: boolean })[],
  context: BlockState["context"],
) {
  if (uncertainTable(src)) return null;
  const masked = latexWithoutComments(src);
  const afterPage = /^\s*\\afterpage(?![A-Za-z@])/u.exec(masked);
  const argument = afterPage && latexSourceArgument(masked, afterPage[0].length);
  const deferred = argument?.end === masked.trimEnd().length ? argument : undefined;
  const float =
    !!deferred ||
    (/^\s*\\begin\{(?:sidewaystable|wraptable|table|figure|landscape|widetext|singlespace|center|flushleft|flushright|small)\*?\}/u.test(
      masked,
    ) &&
      matchingEnvironmentEnd(masked, masked.length - masked.trimStart().length) ===
        masked.trimEnd().length);
  const annotations = new Map<number, Annotation[]>();
  const only = grids.length === 1 && grids[0];
  if (
    only &&
    /^\s*\\\[\s*$/u.test(masked.slice(0, only.from)) &&
    /^\s*\\\]\s*$/u.test(masked.slice(only.to))
  )
    return { annotations };
  let caption: Caption | undefined;
  let panel = false;
  for (let i = 0; i <= grids.length; i++) {
    const from = grids[i - 1]?.to ?? deferred?.from ?? 0;
    const to = grids[i]?.from ?? deferred?.to ?? src.length;
    if (from > to) return null;
    const gap = masked.slice(from, to);
    const parts: Annotation[] = [];
    for (let at = 0; at < gap.length;) {
      const noteEnv =
        gap[at] === "\\" &&
        /^\\begin\{(tablenotes|TableNotes|description|comment)\}/u.exec(gap.slice(at))?.[1];
      if (noteEnv) {
        const end = matchingEnvironmentEnd(gap, at);
        if (!end) return null;
        if (noteEnv !== "comment") {
          const items = notes(masked, from + at, from + end, noteEnv);
          if (items) parts.push(...items);
          else parts.push({ from: from + at, to: from + end, prose: false });
        }
        at = end;
        continue;
      }
      const cap = gap[at] === "\\" && captionAt(src, from + at);
      if (cap) {
        if (cap.arg.end > to) return null;
        if (panel || cap.panel || grids.length > 1 || caption) {
          parts.push({ from: cap.arg.from, to: cap.arg.to, prose: true });
        } else caption = cap;
        at = cap.arg.end - from;
        continue;
      }
      if (deferred && gap[at] === "\\" && /^\\clearpage(?![A-Za-z@])/u.test(gap.slice(at))) {
        at += "\\clearpage".length;
        continue;
      }
      const next = latexTableLayoutTokenEnd(gap, at, float);
      if (next !== at) {
        if (gap.startsWith("\\begin{subtable}", at)) panel = true;
        if (gap.startsWith("\\end{subtable}", at)) panel = false;
        at = next;
        continue;
      }
      if (!float) return null;
      const wrapper = gap[at] === "\\" && /^\\([A-Za-z@]+)\s*(?=\{)/u.exec(gap.slice(at));
      if (wrapper && wrapsContent(context, wrapper[1]!)) {
        at += wrapper[0].length;
        continue;
      }
      // An unrelated, balanced environment confined to one gap can be
      // preserved verbatim. A wrapper spanning a grid must still be proved.
      if (gap.startsWith("\\begin{", at) && !DISPLAY_ENVIRONMENT.test(gap.slice(at))) {
        const end = matchingEnvironmentEnd(gap, at);
        if (!end) return null;
        parts.push({ from: from + at, to: from + end, prose: false });
        at = end;
        continue;
      }
      const end = textEnd(gap, at);
      if (end === null) return null;
      parts.push({
        from: from + at,
        to: from + at + gap.slice(at, end).trimEnd().length,
        prose: i === grids.length,
      });
      at = end;
    }
    if (parts.length) annotations.set(i, parts);
    // A longtable can place a caption in its first head and repeat it in later heads.
    const grid = grids[i];
    if (grid?.long && !caption) {
      const cmd = latexSourceCommands(src.slice(grid.from, grid.to)).find(
        (c) => c.name === "caption",
      );
      if (cmd) {
        const cap = captionAt(src, grid.from + cmd.from);
        if (!cap || cap.arg.end > grid.to) return null;
        caption = cap;
      }
    }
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
    const note = cell(state, text, from, true, false, true);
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
