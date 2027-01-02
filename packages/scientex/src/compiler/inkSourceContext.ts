import { proseMarks } from "./inkProse";
import { latexSourceCommands } from "../latexSourceSyntax";
import { isLatexTikz } from "../latexTikz";
import { commandFullRange, type FieldRange } from "./fields";
import type { Entry } from "./inkProjection";

// These offsets are local to the physical source block. The editor chooses
// presentation and translates them to the current assembled document.
export function sourceContext(entry: Entry, field: number | undefined, artwork?: string) {
  const { source, block, view } = entry;
  const meta = block.node.attrs?.sourceMeta;
  const location = field === undefined ? undefined : entry.ranges[field];
  const verified = (range?: FieldRange | null) =>
    range && source.slice(range.from, range.to) === range.original ? range : undefined;
  const caption =
    location === undefined
      ? undefined
      : [meta?.captionRange, ...(meta?.panels?.map((panel) => panel.captionRange) ?? [])]
          .map(verified)
          .find((range) => range && range.from <= location && location <= range.to);
  const cell = field === undefined ? undefined : entry.owners[field]?.loc;
  const formula =
    field === undefined
      ? undefined
      : entry.scopes.find(({ first, last, from, to }) => {
          if (field < first || field > last) return false;
          return (
            (source[from] === "$" && source[to - 1] === "$") ||
            (source.startsWith("\\(", from) && source.endsWith("\\)", to)) ||
            (source.startsWith("\\[", from) && source.endsWith("\\]", to))
          );
        });
  const display = block.node.type === "latexDisplayMath";
  const nested =
    field === undefined
      ? undefined
      : entry.sourceCells?.find(
          ({ first, last, from, to }) =>
            first <= field &&
            field <= last &&
            /^\s*(?:\\\[|\$\$|\\begin\{(?:equation|align|eqnarray|gather|multline)\*?\})/u.test(
              source.slice(from, to),
            ),
        );
  // Anchor a style to the actual source field. Identical text can occur
  // multiple times and the active field can be nested in a longer group.
  function styledRanges() {
    if (field === undefined || location === undefined || artwork !== undefined) return [];
    const run = view.fields[field];
    if (!run?.styles?.length || run.math) return [];
    const ranges = [];
    for (const command of latexSourceCommands(source)) {
      if (command.from >= location) break;
      if (!proseMarks.has(command.name)) continue;
      const mark = commandFullRange(source, command.name, [command]);
      if (mark && mark.argument.from <= location && location + run.text.length <= mark.argument.to)
        ranges.push({ from: mark.from, to: mark.to });
    }
    return ranges.reverse();
  }
  function imageCommand() {
    if (artwork === undefined) return;
    const panel =
      artwork === "" ? undefined : meta?.panels?.[Number(/^p(\d+)$/u.exec(artwork)?.[1])];
    const body = verified(panel?.textRange ?? (artwork === "" ? meta?.pathRange : undefined));
    if (!body) return;
    if (panel?.tikz) return { from: body.from, to: body.to, kind: "drawing" as const };
    // Repeated paths in separate panels must resolve to separate commands.
    for (const command of latexSourceCommands(source)) {
      if (command.name !== "includegraphics") continue;
      const image = commandFullRange(source, command.name, [command]);
      if (image && image.argument.from <= body.from && body.to <= image.argument.to)
        return { from: image.from, to: image.to, kind: "image" as const };
    }
  }
  return {
    caption,
    styles: styledRanges(),
    cell,
    formula,
    nested,
    display,
    references: entry.references,
    artwork: imageCommand(),
    drawing: isLatexTikz(source),
    table: !!view.table || block.node.attrs?.kind === "table",
  };
}
