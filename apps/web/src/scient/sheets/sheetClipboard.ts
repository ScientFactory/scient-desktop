import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";

/** Marks cells copied from an open workbook. Other programs, and text copied after them, do not carry it. */
const markType = "application/x-scient-sheet";

/** Cells that were copied: as text for any program, and with the mark their own workbook knows them by. */
export interface Clip {
  readonly text: string;
  readonly mark: string;
}

/** What is on its way to the clipboard, which until then still has what was copied before. */
let coming: Promise<Clip | undefined> | undefined;

/** Copies cells once they are known, unless others were copied since. */
export async function copyCells(within: Document, clip: Promise<Clip>): Promise<void> {
  const mine = clip.catch(() => undefined);
  coming = mine;
  try {
    const copied = await clip;
    if (coming === mine) await write(within, copied);
  } finally {
    if (coming === mine) coming = undefined;
  }
}

/** What a paste brings: the cells copied last, also when they are still on their way. Those can fail to come. */
export function pasted(data: DataTransfer): Clip | Promise<Clip | undefined> {
  return coming ?? { text: data.getData("text/plain"), mark: data.getData(markType) };
}

async function write(within: Document, { text, mark }: Clip): Promise<void> {
  if (mark === "") {
    await writeTextToClipboard(text);
    return;
  }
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
