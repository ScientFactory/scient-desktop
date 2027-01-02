// Follow the innermost fraction or script
// before crossing into another row of the same matrix.
export function verticalMathField(field: Element, up: boolean, x: number) {
  let branch = field;
  while (branch.parentElement) {
    const parent = branch.parentElement;
    const slot = Array.from(parent.children).indexOf(branch);
    let target: Element | null | undefined;
    switch (parent.getAttribute("data-ink-limits") ?? parent.localName) {
      case "mfrac":
        target = parent.children[slot + (up ? -1 : 1)];
        break;
      case "msub":
        target = parent.children[slot + (up ? -1 : 1)];
        break;
      case "msup":
        target = parent.children[slot + (up ? 1 : -1)];
        break;
      case "msubsup": {
        const order = [2, 0, 1];
        const next = order[order.indexOf(slot) + (up ? -1 : 1)];
        if (next !== undefined) target = parent.children[next];
        // The arrow or large operator between two limits may have no
        // editable characters. Cross it in one vertical move.
        if (
          next === 0 &&
          target &&
          !target.matches("[data-ink-field]") &&
          !target.querySelector("[data-ink-field]")
        )
          target = parent.children[up ? 2 : 1];
        break;
      }
      case "mmultiscripts":
        // Each subscript has its superscript on the same side of the operator.
        if (up && (slot === 1 || slot === 4)) target = parent.children[slot + 1];
        if (!up && (slot === 2 || slot === 5)) target = parent.children[slot - 1];
        break;
      case "mtr": {
        const row = up ? parent.previousElementSibling : parent.nextElementSibling;
        target = row?.children[slot];
        break;
      }
      case "math":
        return null;
    }
    if (target) {
      const candidates = target.hasAttribute("data-ink-field")
        ? [target]
        : Array.from(target.querySelectorAll("[data-ink-field]"));
      let best: Element | undefined;
      let distance = Infinity;
      for (const candidate of candidates) {
        if (candidate.hasAttribute("data-ink-boundary")) continue;
        const rect = candidate.getBoundingClientRect();
        const dx = Math.max(rect.left - x, 0, x - rect.right);
        if (dx < distance || (up && dx === distance)) {
          best = candidate;
          distance = dx;
        }
      }
      if (best) return Number(best.getAttribute("data-ink-field"));
    }
    branch = parent;
  }
  return null;
}
