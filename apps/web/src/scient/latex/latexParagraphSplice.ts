interface SpliceUnit {
  readonly key: string;
  readonly from: number;
  readonly to: number;
  readonly wrappers: readonly string[];
  readonly node: { readonly type?: string; readonly text?: string };
}

const blank = (unit: SpliceUnit | undefined) =>
  unit?.node.type === "text" && /^\s+$/u.test(unit.node.text ?? "");

/**
 * Enter splitting a paragraph in two, as a splice at the mapped source place: every byte
 * stays but a space Enter took, a line comment stays on its line, and only a group the
 * split runs through is closed and reopened. The caller writes the blank line between the parts; a line end
 * already there becomes its first. Null when the parts are not the source's units in order.
 */
export function latexParagraphSplice(
  source: string,
  units: readonly SpliceUnit[],
  parts: readonly (readonly string[])[],
): [string, string] | null {
  if (parts.length !== 2 || !parts[0]!.length || !parts[1]!.length) return null;
  const [first, second] = parts as [readonly string[], readonly string[]];
  if (first.some((key, index) => units[index]?.key !== key)) return null;
  let start = first.length;
  while (units[start]?.key !== second[0] && blank(units[start])) start++;
  if (second.some((key, index) => units[start + index]?.key !== key)) return null;
  if (units.slice(start + second.length).some((unit) => !blank(unit))) return null;
  const last = units[first.length - 1]!;
  const next = units[start]!;
  const gap = source.slice(last.to, next.from);
  // Closing braces, then spaces and comments, then the next unit's own openings.
  const shape = /^(\}*)((?:[\t ]|\r?\n|%[^\r\n]*)*)([^]*)$/u.exec(gap)!;
  const open = last.wrappers.length - shape[1]!.length;
  if (
    // Enter at a space takes the space, as the editor does.
    /^[\t ]+$/u.test(shape[2]!) ||
    open < 0 ||
    last.wrappers.slice(0, open).some((wrapper, index) => next.wrappers[index] !== wrapper) ||
    shape[3] !== next.wrappers.slice(open).join("")
  )
    return null;
  const at = last.to + shape[1]!.length + shape[2]!.length;
  const lineEnd = open ? null : /\r?\n$/u.exec(source.slice(0, at));
  return [
    source.slice(0, at - (lineEnd?.[0].length ?? 0)) + "}".repeat(open),
    next.wrappers.slice(0, open).join("") + source.slice(at),
  ];
}

/**
 * Where blocks inserted after another go: after its closing line, comment included, as a blank
 * line and the text, so the gap before the next block and its indentation stay as they were.
 * Only a following paragraph, which would otherwise join the text, takes a blank line after it.
 */
export function latexBlockInsertion(
  source: string,
  from: number,
  removed: number,
  before: { readonly to: number } | undefined,
  after: { readonly from: number; readonly node?: { readonly type?: string } } | undefined,
  eol: string,
): { at: number; before: string; after: string } | null {
  if (removed || !before || (after && after.from !== from) || (!after && before.to !== from))
    return null;
  const at = before.to + (/^[\t ]*%[^\r\n]*/u.exec(source.slice(before.to))?.[0].length ?? 0);
  const gap = after ? source.slice(at, after.from) : "";
  if (!/^\s*$/u.test(gap)) return null;
  const joins = after?.node?.type === "paragraph" && !/\r?\n[\t ]*\r?\n/u.test(gap);
  return {
    at,
    before: eol + eol,
    after: !joins ? "" : /^\r?\n/u.test(gap) ? eol : eol + eol,
  };
}
