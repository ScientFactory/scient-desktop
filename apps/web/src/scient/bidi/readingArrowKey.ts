/**
 * Left and Right arrows read along the element's line: in a right-to-left element ArrowLeft
 * moves forward, as ArrowRight does left to right. Returns the key a left-to-right handler expects,
 * so a handler written for left to right works in both directions.
 */
export function readingArrowKey(key: string, element: Element | null): string {
  if (key !== "ArrowLeft" && key !== "ArrowRight") return key;
  if (!element?.matches(":dir(rtl)")) return key;
  return key === "ArrowLeft" ? "ArrowRight" : "ArrowLeft";
}
