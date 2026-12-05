/**
 * How far an ordered list's widest marker reaches past the list's start padding, in pixels; zero
 * or less means every marker fits. Markers are measured as drawn, in their own font and counter
 * style: a copy of the list keeps its attributes and ancestors' classes but holds only text, so
 * moving its markers inside the line pushes that text by exactly their width.
 */
export function orderedListMarkerOverhang(list: HTMLOListElement): number {
  const copy = list.cloneNode(false) as HTMLOListElement;
  for (const item of list.children) {
    const copiedItem = item.cloneNode(false);
    copiedItem.textContent = "0";
    copy.append(copiedItem);
  }
  let top: Element = copy;
  for (let node = list.parentElement; node && node !== document.body; node = node.parentElement) {
    const parent = node.cloneNode(false) as Element;
    parent.append(top);
    top = parent;
  }
  document.body.append(top);
  try {
    const rtl = getComputedStyle(copy).direction === "rtl";
    const textEdges = () =>
      [...copy.children].map((item) => {
        const range = document.createRange();
        range.selectNodeContents(item);
        const rect = range.getBoundingClientRect();
        return rtl ? -rect.right : rect.left;
      });
    const outside = textEdges();
    copy.style.listStylePosition = "inside";
    const inside = textEdges();
    const widest = Math.max(0, ...inside.map((edge, index) => edge - outside[index]!));
    return widest - Number.parseFloat(getComputedStyle(list).paddingInlineStart);
  } finally {
    top.remove();
  }
}
