import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";

/** Marks cells copied from an open workbook. Other programs, and text copied after them, do not carry it. */
const markType = "application/x-scient-sheet";

/** Cells that were copied: as text for any program, and with the mark their own workbook knows them by. */
export interface Clip {
  readonly text: string;
  readonly mark: string;
  /** The same with everything in it, while that is still being read. */
  readonly coming?: Promise<Clip>;
}

/** The copy that is still being read. */
let last: Clip | undefined;

/**
 * Copies cells. Their mark is on the clipboard at once, so that it is always the clipboard that tells what was copied
 * last, and the rest follows unless something else was copied since.
 */
export async function copyCells(within: Document, clip: Clip): Promise<void> {
  write(within, clip);
  last = clip;
  const [since, replaced] = [new AbortController(), new AbortController()];
  for (const kind of ["copy", "cut"])
    within.addEventListener(kind, () => replaced.abort(), { capture: true, signal: since.signal });
  try {
    const whole = await clip.coming;
    since.abort();
    if (!whole || replaced.signal.aborted) return;
    // Without the mark, pasting takes the text for what it says, as from any other program.
    if (!write(within, whole)) await writeTextToClipboard(whole.text);
  } finally {
    since.abort();
    if (last === clip) last = undefined;
  }
}

/** What a paste brings. */
export function pasted(data: DataTransfer): Clip {
  const mark = data.getData(markType);
  return last && last.mark === mark ? last : { text: data.getData("text/plain"), mark };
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
