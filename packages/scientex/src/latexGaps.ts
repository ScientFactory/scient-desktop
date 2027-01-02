import { latexCommentRanges } from "./latexSourceSyntax";

/**
 * The source between two blocks of a container, in one model for every container: the upper
 * block's own bytes run to its line end (a comment on that line is its own), then comes the
 * separator (line ends, blank lines, `\par`), then what belongs to the lower block: the comment
 * lines directly above it and its indentation. Comments are parsed: `\%` is text.
 */
export interface LatexGapNeighbour {
  readonly from: number;
  readonly to: number;
  readonly node?: { readonly type?: string };
}

type Comments = readonly { readonly from: number; readonly to: number }[];

const lineStart = (source: string, at: number) =>
  at <= 0 ? 0 : source.lastIndexOf("\n", at - 1) + 1;
const lineEnd = (source: string, at: number) => {
  const end = source.indexOf("\n", at);
  return end < 0 ? source.length : end - (source[end - 1] === "\r" ? 1 : 0);
};
const spaces = (text: string) => /^[\t ]*$/u.test(text);
const separates = (gap: string) => /\r?\n[\t ]*\r?\n/u.test(gap) || /\\par(?![A-Za-z@])/u.test(gap);

/** Where a block ending at `to` ends with its own bytes: a comment after it on its line is its own. */
function latexBlockOwnEnd(source: string, to: number, comments: Comments): number {
  const comment = comments.find((range) => range.from >= to && range.from <= lineEnd(source, to));
  return comment && spaces(source.slice(to, comment.from)) ? comment.to : to;
}

/**
 * Where the block at `from` starts with its own bytes: its indentation and the comment lines
 * directly above it, never before `floor`.
 */
function latexBlockOwnStart(
  source: string,
  from: number,
  floor: number,
  comments: Comments,
): number {
  let start = lineStart(source, from);
  if (start < floor || !spaces(source.slice(start, from))) return from;
  while (start > floor) {
    const above = lineStart(source, start - 1);
    const end = lineEnd(source, above);
    const comment = comments.find((range) => range.from >= above && range.from < end);
    if (
      above < floor ||
      !comment ||
      comment.to !== end ||
      !spaces(source.slice(above, comment.from))
    )
      break;
    start = above;
  }
  return start;
}

/**
 * Where blocks inserted between `upper` and `lower` go: after the upper block's own bytes with
 * a separator of their own, or before the lower one's own bytes with one after. The gap there
 * stays; only a paragraph below that would join the text gets a separator too.
 */
export function latexGapInsertion(
  source: string,
  upper: LatexGapNeighbour | undefined,
  lower: LatexGapNeighbour | undefined,
  eol: string,
  floor = 0,
): { at: number; before: string; after: string } | null {
  const comments = latexCommentRanges(source);
  if (!upper) {
    if (!lower) return null;
    return {
      at: latexBlockOwnStart(source, lower.from, floor, comments),
      before: "",
      after: eol + eol,
    };
  }
  const at = latexBlockOwnEnd(source, upper.to, comments);
  const gap = lower ? source.slice(at, lower.from) : "";
  const joins = lower?.node?.type === "paragraph" && !separates(gap);
  return {
    at,
    before: eol + eol,
    after: !joins ? "" : /^[\t ]*\r?\n/u.test(gap) ? eol : eol + eol,
  };
}

/**
 * Deleting the blocks at `from`–`to`: their indentation and bytes go with one separator, the
 * one after them (before them when last); everything else stays. A comment with words stays on
 * a line of its own, and then no separator goes. Null for a container's only blocks, or when
 * the neighbours would join.
 */
export function latexGapDeletion(
  source: string,
  from: number,
  to: number,
  upper: LatexGapNeighbour | undefined,
  lower: LatexGapNeighbour | undefined,
  eol: string,
): { from: number; to: number; replacement: string } | null {
  if (!upper && !lower) return null;
  const comments = latexCommentRanges(source);
  const line = lineStart(source, from);
  const own = line >= (upper?.to ?? 0) && spaces(source.slice(line, from)) ? line : from;
  const end = latexBlockOwnEnd(source, to, comments);
  const kept = comments
    .filter((range) => range.from >= from && range.to <= end)
    .map((range) => source.slice(range.from, range.to))
    .filter((comment) => comment.slice(1).trim());
  const paragraphs = upper?.node?.type === "paragraph" && lower?.node?.type === "paragraph";
  const result = (removeFrom: number, removeTo: number, replacement = "") => {
    const written = source.slice(0, removeFrom) + replacement + source.slice(removeTo);
    const shift = replacement.length - (removeTo - removeFrom);
    if (paragraphs && !separates(written.slice(upper!.to, lower!.from + shift))) return null;
    return { from: removeFrom, to: removeTo, replacement };
  };
  if (kept.length) return result(own, end, kept.join(eol));
  if (lower) {
    const after = source.slice(end, lower.from);
    const separator =
      /^\r?\n[\t ]*\r?\n/u.exec(after) ??
      /^[\t ]*\\par(?![A-Za-z@])[\t ]*(?:\r?\n)?/u.exec(after) ??
      /^[\t ]*(?:\r?\n)?/u.exec(after)!;
    return result(own, end + separator[0].length) ?? result(own, end);
  }
  const before = source.slice(upper!.to, own);
  const separator =
    /\r?\n[\t ]*\r?\n$/u.exec(before) ??
    /[\t ]*\\par(?![A-Za-z@])[\t ]*(?:\r?\n)?$/u.exec(before) ??
    /[\t ]*(?:\r?\n)?$/u.exec(before)!;
  return result(own - separator[0].length, end);
}

/**
 * The bodies the parts of a split container keep, from the part's child counts, and each one's
 * first whole block: each its blocks with the gaps they had, cut after a block's own bytes. A part after the first starts with the
 * rest of the block before it, or, when no block was cut, at its first block's own bytes. Null
 * when the counts are not a split's.
 */
export function latexSplitBodies(
  body: string,
  blocks: readonly { readonly from: number; readonly to: number }[],
  counts: readonly number[],
): { body: string; first: number }[] | null {
  const comments = latexCommentRanges(body);
  const cut = counts.reduce((sum, count) => sum + count, 0) - blocks.length;
  if (cut !== 0 && cut !== counts.length - 1) return null;
  const bodies: { body: string; first: number }[] = [];
  let start = 0;
  let next = 0;
  for (const [index, count] of counts.entries()) {
    const owned = cut && index ? count - 1 : count;
    if (owned < 0 || (!owned && !(cut && index)) || next + owned > blocks.length) return null;
    if (!cut && index) {
      const first = blocks[next]!;
      const own = latexBlockOwnStart(body, first.from, start, comments);
      start = spaces(body.slice(own, first.from)) ? first.from : own;
    }
    const first = next;
    next += owned;
    const end =
      index === counts.length - 1
        ? body.length
        : latexBlockOwnEnd(body, blocks[next - 1]!.to, comments);
    bodies.push({ body: body.slice(start, end), first });
    start = end;
  }
  return next === blocks.length ? bodies : null;
}
