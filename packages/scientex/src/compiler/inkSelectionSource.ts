import { maskLatexSource } from "../latexSourceSyntax";
import { inlineLatexLiteral } from "../latexLiteral";
import type { Entry } from "./inkProjection";
import { isBalancedLatexSlice, latexCommentRanges, matchingEnvironmentEnd } from "./syntax";

// An unresolved reference can be replaced only when the text selection
// includes the entire command. Check the original endpoints, before any
// expansion to style boundaries, and verify all other references byte for byte.
export function preservesUnselectedRanges(
  left: Entry,
  start: number,
  right: Entry,
  end: number,
  items: readonly Entry[],
  kind: "references" | "protectedRanges" | "comments",
) {
  if (left === right && start > end) return false;
  const ranges = (entry: Entry) =>
    (kind === "comments" ? latexCommentRanges(entry.source) : entry[kind]) ?? [];
  // The prefix stays at its original offset. Suffix offsets are relative to
  // the end of the last output paragraph, even when the two edges join.
  const first = items[0],
    last = items.at(-1);
  const expected = [];
  for (const ref of ranges(left)) {
    if (ref.from >= start) continue;
    if (ref.to > start) return false;
    expected.push({ item: first, from: ref.from, text: left.source.slice(ref.from, ref.to) });
  }
  for (const ref of ranges(right)) {
    if (ref.to <= end) continue;
    if (ref.from < end || !last) return false;
    expected.push({
      item: last,
      from: last.source.length - (right.source.length - ref.from),
      text: right.source.slice(ref.from, ref.to),
    });
  }
  let index = 0;
  for (const item of items) {
    for (const ref of ranges(item)) {
      const match = expected[index++];
      if (
        match?.item !== item ||
        match.from !== ref.from ||
        match.text !== item.source.slice(ref.from, ref.to)
      )
        return false;
    }
  }
  return index === expected.length;
}

// Keep the line-joining effect of a percent sign without putting private
// comments on the clipboard or fusing two control words across lines.
export function visibleSource(source: string) {
  if (!source.includes("%")) return source;
  let result = "",
    cursor = 0;
  for (const { from, to } of latexCommentRanges(source)) {
    result +=
      source.slice(cursor, from) + "%" + (/\r?\n$/u.exec(source.slice(from, to))?.[0] ?? "");
    cursor = to;
  }
  return result + source.slice(cursor);
}

function endsInComment(source: string) {
  const last = source.includes("%") ? latexCommentRanges(source).at(-1) : undefined;
  return !!last && !source.slice(last.to).trim();
}

// A brace or dollar inside a comment opens nothing.
export const isBalancedSource = (source: string) => isBalancedLatexSlice(visibleSource(source));

// Braces can balance around half a list. Source that leaves the document needs both ends of
// every environment. Names inside comments and literal text open nothing.
export function hasWholeEnvironments(source: string) {
  if (!/\\(?:begin|end)\{/u.test(source)) return true;
  for (let at = 0; at < source.length; at++) {
    if (source[at] === "%") {
      const newline = source.indexOf("\n", at);
      if (newline < 0) return true;
      at = newline;
    } else if (source[at] === "\\") {
      if (source.startsWith("\\end{", at)) return false;
      const end = source.startsWith("\\begin{", at)
        ? matchingEnvironmentEnd(source, at)
        : (inlineLatexLiteral(source, at)?.end ?? at + 2);
      if (end === null) return false;
      at = end - 1;
    }
  }
  return true;
}

// Commands from LaTeX itself whose argument can hold several paragraphs.
const paragraphArguments = /^\\(?:footnote|footnotetext|marginpar|parbox|multicolumn)$/u;

// A blank line inside a heading, caption, style or optional argument stops LaTeX with an error.
// Read which arguments are still open after `before`. An unknown command counts as
// one that takes a single paragraph, which is safe for every command.
export function inSingleParagraphArgument(before: string) {
  const open: { close: string; command: string }[] = [];
  // The command whose next argument can start here.
  let command = "";
  // A half-open interval such as $x\in[0,1)$ cannot open a command
  // argument in the surrounding prose. Keep any enclosing title intact.
  let mathClose = "";
  const source = maskLatexSource(before, { literals: true });
  for (const [token] of source.matchAll(/\\(?:[A-Za-z@]+\*?|[\s\S])|\$\$|\s+|[\s\S]/gu)) {
    if (mathClose) {
      if (token === mathClose) mathClose = "";
      continue;
    }
    if (token === "$" || token === "$$" || token === "\\(" || token === "\\[") {
      command = "";
      mathClose = token === "\\(" ? "\\)" : token === "\\[" ? "\\]" : token;
      continue;
    }
    if (token[0] === "\\") command = token;
    else if (token === "{" || (token === "[" && command)) {
      open.push({ close: token === "{" ? "}" : "]", command });
      command = "";
    } else if (token === open.at(-1)?.close) command = open.pop()!.command;
    else if (token.trim()) command = "";
  }
  return open.some((argument) => argument.command && !paragraphArguments.test(argument.command));
}

// A paragraph with an unknown command is a raw block, shown as the same running text.
export const isProse = ({ block: { node }, view }: Entry) =>
  (node.type === "paragraph" || (node.type === "latexRawBlock" && !!view.richParagraph)) &&
  !view.slide &&
  !view.table &&
  !view.listing;

// Beamer hides overlays without drawing a chip, so only there can an opaque
// command have no recorded position.
export function locatesChips(entry: Entry, beamer: boolean) {
  return !entry.hasOpaqueChip || (!!entry.protectedRanges?.length && !beamer);
}

// Everything the page does not show as text must survive an edit at its
// original place, and the edit must not turn other text into more of it.
export function keepsUnselectedSource(
  entry: Entry,
  start: number,
  end: number,
  items: readonly Entry[],
  beamer: boolean,
) {
  return (
    items.every((item) => locatesChips(item, beamer)) &&
    // A paragraph left ending in a comment reopens as locked source.
    (endsInComment(entry.source) || !items.some((item) => endsInComment(item.source))) &&
    (["references", "protectedRanges", "comments"] as const).every((kind) =>
      preservesUnselectedRanges(entry, start, entry, end, items, kind),
    )
  );
}

// A range can start and end in different style groups. Close the prefix
// and reopen the suffix independently, or their text will silently inherit
// one another's formatting. A fully selected edge carries its own wrapper.
export function splitRange(src: string, from: number, to: number) {
  let openLeft = "",
    closeLeft = "",
    openRight = "",
    closeRight = "";
  if (from < to && !isBalancedLatexSlice(src.slice(from, to))) {
    const stack: { at: number; body: number; command: string }[] = [];
    const tokens =
      /\\(?:textbf|textit|emph|underline|texttt|sout|textsf|textrm|textup|textsc)\s*\{|\\[\s\S]|%[^\n]*|[{}]/gu;
    for (const match of src.matchAll(tokens)) {
      const token = match[0],
        at = match.index;
      if (token === "{" || (token.length > 2 && token.endsWith("{") && token.startsWith("\\"))) {
        stack.push({ at, body: at + token.length, command: token });
      } else if (token === "}") {
        const group = stack.pop();
        if (!group || group.command === "{") continue;
        if (group.body <= from && from <= at && at < to) {
          if (group.body === from) from = group.at;
          else if (from === at) from = at + 1;
          else {
            openLeft = group.command + openLeft;
            closeLeft += "}";
          }
        } else if (from <= group.at && group.body <= to && to <= at) {
          if (to === at) to = at + 1;
          else if (to === group.body) to = group.at;
          else {
            openRight = group.command + openRight;
            closeRight += "}";
          }
        }
      }
    }
  }
  return {
    from,
    to,
    prefix: src.slice(0, from) + closeLeft,
    fragment: openLeft + src.slice(from, to) + closeRight,
    suffix: openRight + src.slice(to),
  };
}
