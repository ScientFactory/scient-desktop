/**
 * Copying and pasting with a clipboard of this page alone. Test files that run at the same time share the browser's,
 * so what one copies can be pasted by another.
 */
export function ownClipboard(): Disposable {
  let held = new DataTransfer();
  const send = (kind: "copy" | "paste", clipboardData: DataTransfer) => {
    const event = new ClipboardEvent(kind, { clipboardData, bubbles: true, cancelable: true });
    return (document.activeElement ?? document.body).dispatchEvent(event);
  };
  const copy = () => {
    const data = new DataTransfer();
    const field = document.activeElement;
    if (send("copy", data) && field instanceof HTMLTextAreaElement)
      data.setData("text/plain", field.value.slice(field.selectionStart, field.selectionEnd));
    held = data;
    return true;
  };
  const press = (event: KeyboardEvent) => {
    if (event.defaultPrevented || !(event.ctrlKey || event.metaKey)) return;
    if (event.key !== "c" && event.key !== "v") return;
    event.preventDefault();
    if (event.key === "c") copy();
    else send("paste", held);
  };
  window.addEventListener("keydown", press);
  document.execCommand = (command) => command === "copy" && copy();
  return {
    [Symbol.dispose]: () => {
      window.removeEventListener("keydown", press);
      Reflect.deleteProperty(document, "execCommand");
    },
  };
}
