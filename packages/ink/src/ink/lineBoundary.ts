// Chromium on macOS scrolls the page for Home/End, even in a textarea.
// Let the browser find the line boundary so wrapping, bidi and the selection
// anchor stay consistent in the writing field and in its source drawer.
export function moveToLineBoundary(event: KeyboardEvent) {
  if (
    (event.key !== "Home" && event.key !== "End") ||
    !navigator.platform.startsWith("Mac") ||
    event.isComposing ||
    event.defaultPrevented ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    !(
      event.target instanceof HTMLTextAreaElement ||
      (event.target instanceof HTMLElement && event.target.isContentEditable)
    )
  )
    return false;
  const doc = event.target.ownerDocument;
  if (doc.activeElement !== event.target) return false;
  const selection = doc.getSelection();
  if (!selection?.modify) return false;
  event.preventDefault();
  selection.modify(
    event.shiftKey ? "extend" : "move",
    event.key === "Home" ? "backward" : "forward",
    "lineboundary",
  );
  return true;
}
