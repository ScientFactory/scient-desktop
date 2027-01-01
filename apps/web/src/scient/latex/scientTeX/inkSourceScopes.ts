import type { useInkDocument } from "./useInkDocument";

type Document = ReturnType<typeof useInkDocument>;
type View = ReturnType<NonNullable<Document["bindingRef"]["current"]>["snapshot"]>;

export type InkSourceScope = {
  from: number;
  to: number;
  kind:
    | "math"
    | "table"
    | "cell"
    | "image"
    | "drawing"
    | "selection"
    | "caption"
    | "reference"
    | "text"
    | "code"
    | "heading"
    | "source";
  preview: "auto" | "manual" | "none";
  wrap?: "inline" | "display";
};

// Innermost to outermost, in current assembled-source coordinates. A
// selection's displayed text may occur more than once or be generated, so
// never search for a substring to recover an address.
export function inkSourceScopes(
  session: Document["session"],
  block: number,
  view: Pick<View, "active" | "multiBlock" | "selectionStart" | "selectionEnd" | "selectionRange">,
  artwork?: HTMLElement,
): readonly InkSourceScope[] {
  const info = session.blockSource(block);
  if (!info || session.current().source.slice(info.from, info.to) !== info.source) return [];
  const { from: base, to: limit } = info;
  const active = !artwork && view.active?.block === block ? view.active : null;
  const selected =
    active && view.multiBlock && view.selectionRange
      ? session.selectedRange(view.selectionRange)
      : null;
  if (active && view.multiBlock) {
    if (!selected) return [];
    if (selected.from < info.from || selected.to > info.to)
      return [{ ...selected, kind: "selection", preview: "manual" }];
  }
  const scopes: InkSourceScope[] = [];
  function add(scope: InkSourceScope) {
    const child = scopes.at(-1);
    if (scope.from < base || scope.to > limit || scope.from > scope.to) return;
    if (
      child &&
      (child.from < scope.from ||
        child.to > scope.to ||
        (child.from === scope.from && child.to === scope.to))
    )
      return;
    scopes.push(scope);
  }
  function local(
    range: { from: number; to: number },
    kind: InkSourceScope["kind"],
    preview: InkSourceScope["preview"],
    wrap?: InkSourceScope["wrap"],
  ) {
    add({
      from: base + range.from,
      to: base + range.to,
      kind,
      preview,
      ...(wrap ? { wrap } : {}),
    });
  }
  const object = session.paper.block(block);
  const context = session.sourceContext(
    block,
    active?.field,
    artwork ? (artwork.dataset.inkArtwork ?? "") : undefined,
  );
  const range =
    selected ??
    (active && !view.multiBlock
      ? session.offsetOfPoint({ ...active, caret: view.selectionStart }, view.selectionEnd)
      : null);
  const formula = context?.formula;
  const display = context?.display || context?.nested;
  if (
    range &&
    context &&
    range.from < range.to &&
    (range.from !== info.from || range.to !== info.to)
  ) {
    const inside = formula
      ? range.from > info.from + formula.from && range.to < info.from + formula.to
      : !!display;
    add({
      ...range,
      kind: "selection",
      preview: inside ? "auto" : "manual",
      ...(inside ? { wrap: display ? ("display" as const) : ("inline" as const) } : {}),
    });
  }
  if (range && range.from === range.to && context?.references) {
    const at = range.from - info.from;
    const adjacent = context.references.filter((ref) => ref.to === at || ref.from === at);
    if (adjacent.length === 1) local(adjacent[0]!, "reference", "none");
  }
  if (context?.artwork) local(context.artwork, context.artwork.kind, "auto");
  if (formula && !display) {
    const { from, to } = formula;
    const source = info.source;
    const inline =
      source.startsWith("\\(", from) ||
      (source[from] === "$" && (to - from === 2 || source[from + 1] !== "$"));
    if (inline) {
      const delimiter = source[from] === "$" ? 1 : 2;
      local({ from: from + delimiter, to: to - delimiter }, "math", "auto", "inline");
    }
    local(formula, "math", "auto");
  }
  if (context?.nested) local(context.nested, "math", "auto");
  for (const style of context?.styles ?? []) local(style, "text", "manual");
  if (context?.cell) local(context.cell, "cell", "manual");
  if (context?.caption) local(context.caption, "caption", "manual");
  const kind = context?.display
    ? "math"
    : context?.drawing
      ? "drawing"
      : context?.table
        ? "table"
        : object.listing
          ? "code"
          : object.heading
            ? "heading"
            : object.paragraph
              ? "text"
              : "source";
  const automatic =
    kind === "math" || kind === "drawing" || (kind === "table" && !object.protectedBlock);
  add({
    from: info.from,
    to: info.to,
    kind,
    preview: automatic
      ? "auto"
      : object.protectedBlock || object.generatedInvocation || kind === "code"
        ? "none"
        : "manual",
  });
  return scopes;
}
