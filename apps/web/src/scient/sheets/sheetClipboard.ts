import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { focusedClipboard } from "~/threadPopoutStore";

/** Marks cells copied from an open workbook. Other programs, and text copied after them, do not carry it. */
const markType = "application/x-scient-sheet";

/** Cells that were copied: as text for any program, and with the mark their own workbook knows them by. */
export interface Clip {
  readonly text: string;
  readonly mark: string;
  /** Whether they are still being read. Then there is no text yet, and only their own workbook has them. */
  readonly coming?: boolean;
}

/** The copy that is still being read. The clipboard has what was copied before it. */
let last: { readonly mark: string; away: boolean } | undefined;

/** Copies cells once they are read, unless something else was copied since. */
export async function copyCells(
  within: Document,
  mark: string,
  whole: Promise<Clip>,
): Promise<void> {
  const mine = { mark, away: false };
  last = mine;
  const reading = new AbortController();
  const during = { capture: true, signal: reading.signal };
  let writing = false;
  const replaced = () => {
    if (last === mine && !writing) last = undefined;
  };
  within.addEventListener("copy", replaced, during);
  within.addEventListener("cut", replaced, during);
  // Another program can have copied something meanwhile, which nothing tells.
  within.defaultView?.addEventListener("blur", () => (mine.away = true), during);
  try {
    const clip = await whole;
    if (last !== mine) return;
    writing = true;
    const written = write(within, clip);
    writing = false;
    // Without the mark, pasting takes the text for what it says, as from any other program.
    if (!written) await writeText(clip.text);
  } catch (cause) {
    // Something else is on the clipboard now, as it should be.
    if (last === mine) throw cause;
  } finally {
    writing = false;
    reading.abort();
    replaced();
  }
}

async function writeText(text: string): Promise<void> {
  if (text === "") throw new Error("Nothing to write");
  const clipboard = focusedClipboard();
  // Tried once: by the time that this fails, something else can have been copied.
  if (clipboard) await clipboard.writeText(text);
  else await writeTextToClipboard(text);
}

/** What a paste brings. */
export function pasted(data: DataTransfer): Clip {
  if (last) return { text: "", mark: last.away ? "" : last.mark, coming: true };
  return { text: data.getData("text/plain"), mark: data.getData(markType) };
}

/** Whether it could be written. Only a copy event can carry a type of our own. */
function write(within: Document, { text, mark }: Clip): boolean {
  let copied = false;
  const add = (event: ClipboardEvent) => {
    if (!event.clipboardData) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    // It is not offered as HTML, which Excel would take over the text.
    event.clipboardData.setData("text/plain", text);
    event.clipboardData.setData(markType, mark);
    copied = true;
  };
  within.addEventListener("copy", add, { capture: true });
  try {
    within.execCommand("copy");
  } finally {
    within.removeEventListener("copy", add, { capture: true });
  }
  return copied;
}
