import type { InkNode } from "../display";

/** A printed expansion can consist entirely of fixed symbols. */
function hasRun(node: InkNode | null | undefined, includeBlank: boolean): boolean {
  if (!node || node.kind === "symbol") return false;
  if (node.kind === "run") return includeBlank || node.text.trim().length > 0;
  if (node.kind === "block") return hasRun(node.block.tree, includeBlank);
  if (node.kind === "row") {
    for (const item of node.items) if (hasRun(item, includeBlank)) return true;
    return hasRun(node.annotation, includeBlank);
  }
  if (node.kind === "grid") {
    for (const row of node.rows)
      for (const item of row) if (hasRun(item, includeBlank)) return true;
    return false;
  }
  if (node.kind === "frac")
    return hasRun(node.top, includeBlank) || hasRun(node.bottom, includeBlank);
  if (node.kind === "root")
    return hasRun(node.body, includeBlank) || hasRun(node.index, includeBlank);
  return (
    hasRun(node.base, includeBlank) ||
    hasRun(node.sup, includeBlank) ||
    hasRun(node.sub, includeBlank)
  );
}

export const hasEditableRun = (node: InkNode) => hasRun(node, false);
/** An empty insertion point can hold the caret even when it prints nothing. */
export const hasCaretStop = (node: InkNode) => hasRun(node, true);
