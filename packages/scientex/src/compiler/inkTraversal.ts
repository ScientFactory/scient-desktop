import type { InkNode } from "../display";

/** The field order used for keyboard traversal, selection and clipboard text.
 * MathML encodes scripts to the right of an operator before those to its left.
 * The document visits the left pair first. */
export function visitInkChildren(node: InkNode, visit: (child: InkNode) => void) {
  switch (node.kind) {
    case "row":
      node.items.forEach(visit);
      if (node.annotation) visit(node.annotation);
      return;
    case "grid":
      for (const row of node.rows) row.forEach(visit);
      return;
    case "frac":
      visit(node.top);
      visit(node.bottom);
      return;
    case "script":
      if (node.placement !== "before") visit(node.base);
      if (node.sub) visit(node.sub);
      if (node.sup) visit(node.sup);
      if (node.placement === "before") visit(node.base);
      return;
    case "root":
      if (node.index) visit(node.index);
      visit(node.body);
      return;
    case "block":
      if (node.block.tree) visit(node.block.tree);
      return;
    case "symbol":
    case "run":
      return;
  }
}
