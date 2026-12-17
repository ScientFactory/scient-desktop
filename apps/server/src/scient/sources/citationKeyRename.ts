import { markdownProseTextSpans } from "@scientfactory/scient-markdown";
import { parse } from "@unified-latex/unified-latex-util-parse";

type LatexNode = {
  readonly type?: unknown;
  readonly content?: unknown;
  readonly args?: ReadonlyArray<{ readonly content: unknown }>;
  readonly position?: { readonly start: { readonly offset: number } };
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function renameInMarkdown(text: string, from: string, to: string): string {
  // A key follows the start, space, `[`, `;`, `(` or `-`; an e-mail address does not.
  const pattern = new RegExp(
    `(?<=^|[\\s\\[;(-])@${escapeRegExp(from)}(?![\\p{L}\\p{N}_]|[:.#-][\\p{L}\\p{N}_])`,
    "gu",
  );
  // Prose only: code, math, links, URLs, HTML and front matter keep their text.
  const spans = markdownProseTextSpans(text);
  const inProse = (start: number, end: number) =>
    spans.some((span) => span.start <= start && end <= span.end);
  return text.replace(pattern, (match, offset: number) =>
    inProse(offset, offset + match.length) ? `@${to}` : match,
  );
}

const LATEX_CITE_ARGUMENTS = /\\[A-Za-z]*cite[A-Za-z]*\*?(?:\s*\[[^\]]*\]){0,2}\s*\{([^{}]*)\}/uy;

/**
 * The text with each LaTeX comment (`%` to the end of its line, not `\%`) blanked by as many
 * spaces: offsets and line breaks stay where they were, so arguments read from it map back.
 */
export function maskLatexComments(text: string): string {
  let masked = "";
  let copied = 0;
  for (let at = text.indexOf("%"); at >= 0; at = text.indexOf("%", at + 1)) {
    if (at < copied) continue;
    let backslashes = 0;
    while (text[at - 1 - backslashes] === "\\") backslashes++;
    if (backslashes % 2 === 1) continue;
    const lineEnd = text.slice(at).search(/[\r\n]/u);
    const end = lineEnd < 0 ? text.length : at + lineEnd;
    masked += text.slice(copied, at) + " ".repeat(end - at);
    copied = end;
  }
  return copied === 0 ? text : masked + text.slice(copied);
}

/** Where the parser found `\cite`-family commands; comments and verbatim text have none. */
export function latexCiteOffsets(text: string): ReadonlyArray<number> {
  const offsets: number[] = [];
  const visit = (nodes: unknown) => {
    if (!Array.isArray(nodes)) return;
    for (const candidate of nodes as ReadonlyArray<unknown>) {
      if (typeof candidate !== "object" || candidate === null) continue;
      const node = candidate as LatexNode;
      if (
        node.type === "macro" &&
        typeof node.content === "string" &&
        /cite/iu.test(node.content) &&
        node.position
      ) {
        offsets.push(node.position.start.offset);
      }
      visit(node.content);
      for (const arg of node.args ?? []) visit(arg.content);
    }
  };
  visit(parse(text).content);
  return offsets.toSorted((left, right) => left - right);
}

// Definers, with the brace groups their definition takes after the defined name.
const LATEX_DEFINERS = new Map<string, number>([
  ...["newcommand", "renewcommand", "providecommand", "DeclareRobustCommand"].map(
    (name) => [name, 1] as const,
  ),
  ...["def", "gdef", "edef", "xdef"].map((name) => [name, 1] as const),
  ...["newenvironment", "renewenvironment"].map((name) => [name, 2] as const),
  ...["NewDocumentCommand", "RenewDocumentCommand", "ProvideDocumentCommand"].map(
    (name) => [name, 2] as const,
  ),
  ["DeclareDocumentCommand", 2],
  ...["NewDocumentEnvironment", "RenewDocumentEnvironment", "ProvideDocumentEnvironment"].map(
    (name) => [name, 3] as const,
  ),
  ["DeclareDocumentEnvironment", 3],
]);

/** Where a balanced group opening at `start` closes, or the text's end when it never does. */
function groupEnd(masked: string, start: number): number {
  let depth = 0;
  for (let at = start; at < masked.length; at++) {
    const char = masked[at];
    if (char === "\\") at++;
    else if (char === "{") depth++;
    else if (char === "}" && --depth === 0) return at + 1;
  }
  return masked.length;
}

/**
 * The ranges LaTeX definitions span, read from comment-blanked text. Text there is code read
 * under the definition's own grammar, so a key in it is renamed in Source, never here.
 */
function latexDefinitionRanges(masked: string): ReadonlyArray<readonly [number, number]> {
  const ranges: Array<readonly [number, number]> = [];
  const definer = /\\([A-Za-z]+)/gu;
  for (let match = definer.exec(masked); match; match = definer.exec(masked)) {
    const groups = LATEX_DEFINERS.get(match[1]!);
    if (groups === undefined || masked[match.index - 1] === "\\") continue;
    let at = definer.lastIndex;
    const skipSpaces = () => {
      while (/\s/u.test(masked[at] ?? "")) at++;
    };
    skipSpaces();
    if (masked[at] === "*") at++;
    skipSpaces();
    // The defined name: a control sequence or a braced name.
    if (masked[at] === "{") at = groupEnd(masked, at);
    else if (masked[at] === "\\")
      at += 1 + (/^[A-Za-z]+/u.exec(masked.slice(at + 1))?.[0].length || 1);
    for (let group = 0; group < groups && at < masked.length; group++) {
      // Parameter text, argument counts and defaults stand before the next group.
      while (at < masked.length && masked[at] !== "{") {
        if (masked[at] === "[") {
          // An optional default may hold braces: it ends at the first `]` outside them.
          for (let depth = 0; at < masked.length && !(masked[at] === "]" && depth === 0); at++) {
            if (masked[at] === "\\") at++;
            else if (masked[at] === "{") depth++;
            else if (masked[at] === "}") depth--;
          }
        }
        at += masked[at] === "\\" ? 2 : 1;
      }
      at = groupEnd(masked, at);
    }
    ranges.push([match.index, Math.min(at, masked.length)]);
    definer.lastIndex = Math.max(definer.lastIndex, match.index + 1);
  }
  return ranges;
}

function renameInLatex(text: string, from: string, to: string): string | null {
  // Arguments are read with comments blanked; only the key bytes are rewritten in `text`.
  const masked = maskLatexComments(text);
  const keyStarts: number[] = [];
  let scanned = 0;
  for (const offset of latexCiteOffsets(text)) {
    if (offset < scanned) continue;
    LATEX_CITE_ARGUMENTS.lastIndex = offset;
    const match = LATEX_CITE_ARGUMENTS.exec(masked);
    if (!match) continue;
    scanned = offset + match[0].length;
    let itemStart = scanned - 1 - match[1]!.length;
    for (const item of match[1]!.split(",")) {
      if (item.trim() === from) keyStarts.push(itemStart + item.length - item.trimStart().length);
      itemStart += item.length + 1;
    }
  }
  if (keyStarts.length === 0) return text;
  const definitions = latexDefinitionRanges(masked);
  if (keyStarts.some((key) => definitions.some(([start, end]) => start <= key && key < end))) {
    return null;
  }
  let next = "";
  let copied = 0;
  for (const start of keyStarts) {
    next += `${text.slice(copied, start)}${to}`;
    copied = start + from.length;
  }
  return copied === 0 ? text : next + text.slice(copied);
}

/**
 * Renames a citation key where a document cites it, using each format's
 * parser: `[@key]` and `@key` in Markdown prose, the key lists of
 * `\cite`-family commands in LaTeX. Every other byte stays as written.
 * Null when a LaTeX key to rename lies in a definition: that file is left as written.
 */
export function renameCitationKeyInDocument(
  kind: "markdown" | "latex",
  text: string,
  from: string,
  to: string,
): string | null {
  return kind === "latex" ? renameInLatex(text, from, to) : renameInMarkdown(text, from, to);
}
