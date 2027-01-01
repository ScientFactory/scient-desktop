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
  return {
    place,
    reset,
    get active() {
      return !!current;
    },
  };
}

// A replacement has no transaction map. Only resume at a uniquely surviving
// literal paragraph. An identical second occurrence makes that guess unsafe.
export function survivingParagraph(before: InkDocument, after: InkDocument, point: InkPoint) {
  const original = before.block(point.block);
  if (!literalParagraph(original)) return;
  const text = original.fields[0]!.text;
  if (!text) return;
  function unique(doc: InkDocument) {
    let hit: number | undefined;
    for (let i = 0; i < doc.length; i++) {
      const block = doc.block(i);
      if (!literalParagraph(block) || block.fields[0]!.text !== text) continue;
      if (hit !== undefined) return;
      hit = i;
    }
    return hit;
  }
  if (unique(before) !== point.block) return;
  const block = unique(after);
  if (block !== undefined) return { ...point, block };
}
