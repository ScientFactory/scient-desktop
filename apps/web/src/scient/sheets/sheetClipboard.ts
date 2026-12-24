import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";

/** Marks cells copied from an open workbook. Other programs, and text copied after them, do not carry it. */
const markType = "application/x-scient-sheet";

/** Copies cells as text for any program, with the mark their own workbook knows them by. */
export async function copyCells(within: Document, text: string, mark: string): Promise<void> {
  let copied = false;
  const add = (event: ClipboardEvent) => {
    if (!event.clipboardData) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    event.clipboardData.setData("text/plain", text);
    event.clipboardData.setData(markType, mark);
    copied = true;
  };
  // Only a copy event can carry a type of our own. It is not offered as HTML, which Excel would take over the text.
  within.addEventListener("copy", add, { capture: true });
  try {
    within.execCommand("copy");
  } finally {
    within.removeEventListener("copy", add, { capture: true });
  }
  // Without the mark, pasting takes the text for what it says, as from any other program.
  if (!copied) await writeTextToClipboard(text);
}

export function copiedMark(data: DataTransfer): string {
  return data.getData(markType);
}
