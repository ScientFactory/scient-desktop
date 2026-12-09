/**
 * How far an element can still scroll toward its physical left and right edges. Right to left,
 * browsers start `scrollLeft` at 0 on the right and go negative toward the left.
 */
export function horizontalScrollRoom(element: Element): { left: number; right: number } {
  const max = Math.max(0, element.scrollWidth - element.clientWidth);
  if (!element.matches(":dir(rtl)")) {
    return { left: element.scrollLeft, right: max - element.scrollLeft };
  }
  return { left: max + element.scrollLeft, right: Math.abs(element.scrollLeft) };
}
