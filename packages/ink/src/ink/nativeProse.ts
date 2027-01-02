import type { InkBlock, InkDocument, InkPoint } from "@scientfactory/scientex/display";

// The browser may own the whole paragraph only when every visible character
// belongs to one literal field. A generated prefix must never become editable.
export function literalParagraph(block: InkBlock) {
  const field = block.fields[0];
  const tree = block.tree;
  if (
    !block.paragraph ||
    block.rich ||
    !field ||
    field.math ||
    block.fields.length !== 1 ||
    !tree ||
    tree.kind !== "row" ||
    tree.presentation ||
    tree.items.length !== 1
  )
    return false;
  const run = tree.items[0];
  return run?.kind === "run" && !run.style && run.text === field.text && !run.math;
}

// Only compiler-owned prose can be a native text host. The mounted field
// must additionally have an exact, single text node (checked at activation).
export function proseField(block: InkBlock, index: number) {
  const field = block.fields[index];
  return !!(
    (block.paragraph || block.richParagraph) &&
    !block.generatedInvocation &&
    field &&
    !block.placeholder &&
    !field.math &&
    !field.cell
  );
}

// Keep the same native editing host through IME composition, line wrapping
// and viewport recycling. The row remains the geometry and pointer target.
export function nativeProse(input: HTMLTextAreaElement, parked: string) {
  let current: HTMLElement | undefined;
  function reset() {
    if (!current) return;
    current.style.opacity = "";
    current.removeAttribute("aria-hidden");
    current = undefined;
    input.wrap = "off";
    input.style.cssText = parked;
    delete input.dataset.nativeProse;
  }
  function place(row: HTMLElement) {
    if (current !== row) {
      reset();
      current = row;
      input.wrap = "soft";
      input.dataset.nativeProse = "";
      input.style.cssText = row.style.cssText;
      Object.assign(input.style, {
        background: "transparent",
        color: "inherit",
        border: "0",
        margin: "0",
        outline: "none",
        pointerEvents: "none",
        resize: "none",
        overflow: "hidden",
        zIndex: "1",
        display: "block",
        appearance: "none",
        fieldSizing: "content",
        minHeight: "1lh",
      });
      row.style.opacity = "0";
      row.setAttribute("aria-hidden", "true");
    }
    input.style.top = row.style.top;
    input.style.left = row.style.left;
    input.style.height = row.offsetHeight + "px";
  }
  function fitComposition() {
    if (!current) return;
    input.style.height = Math.max(current.offsetHeight, input.scrollHeight) + "px";
    input.scrollTop = 0;
  }
  return {
    fitComposition,
    place,
    reset,
    get active() {
      return !!current;
    },
  };
}

// A replacement has no transaction map. Match the complete owned block,
// including markup, then verify the selected field. Repeats are ambiguous.
export function survivingParagraph(before: InkDocument, after: InkDocument, point: InkPoint) {
  const key = before.blockIdentity?.(point.block);
  const old = before.block(point.block).fields[point.field];
  if (!old || !key) return;
  function unique(doc: InkDocument) {
    let hit: number | undefined;
    if (!doc.blockIdentity) return;
    for (let i = 0; i < doc.length; i++) {
      if (doc.blockIdentity(i) !== key) continue;
      if (hit !== undefined) return;
      hit = i;
    }
    return hit;
  }
  if (unique(before) !== point.block) return;
  const block = unique(after);
  if (block === undefined) return;
  const field = after.block(block).fields[point.field];
  if (field && field.text === old.text && field.math === old.math && field.from === old.from)
    return { ...point, block };
}
