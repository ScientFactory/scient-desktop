import type { Slice } from "@tiptap/pm/model";
import type { EditorView } from "@tiptap/pm/view";
import { latexPastedLinksHtml } from "./latexClipboard";
import { latexPastedTableSlice } from "./latexPastedTables";

/** Written only by Visual's own copy: every other editor's HTML, ProseMirror's too, is foreign. */
const VISUAL_COPY = "data-scient-latex-visual";

/** Whether pasted HTML is Visual's own copy. */
export const latexVisualCopyHtml = (html: string) => html.includes(VISUAL_COPY);

/**
 * Pasted HTML as the document and every field read it: Visual's own copy as it is; any other
 * without another editor's slice data or item openers, which would place its blocks or grade
 * its items, and with each link Visual can keep as that link.
 */
export function latexAdmittedHtml(html: string): string {
  if (latexVisualCopyHtml(html)) return html;
  const foreign =
    /\sdata-(?:pm-slice|latex-exam-opening|latex-exam-correct)(?:=(?:"[^"]*"|'[^']*'))?/gu;
  return latexPastedLinksHtml(html.replace(foreign, ""));
}

/**
 * The selection written to `data` as ProseMirror writes it, marked as Visual's own copy. False
 * for an empty selection.
 */
export function latexWriteVisualCopy(view: EditorView, data: DataTransfer): boolean {
  if (view.state.selection.empty) return false;
  const { dom, text } = view.serializeForClipboard(view.state.selection.content());
  if (!dom.firstElementChild) dom.prepend(dom.ownerDocument.createElement("span"));
  dom.firstElementChild!.setAttribute(VISUAL_COPY, "");
  data.clearData();
  data.setData("text/html", dom.innerHTML);
  data.setData("text/plain", text);
  return true;
}

/**
 * Tables a paste from elsewhere brings, as the document reads them: a slice that writes them
 * where `tablePlace` lets a table stand, "refused" where it does not, null without a table.
 * LaTeX and Visual's own copies carry their tables themselves.
 */
export function latexPastedTables(
  view: EditorView,
  data: DataTransfer | null,
  tablePlace: boolean,
): Slice | "refused" | null {
  const html = data?.getData("text/html") ?? "";
  if (!data || data.getData("application/x-latex") || latexVisualCopyHtml(html)) return null;
  const parser = view.someProp("clipboardParser");
  const plain = data.getData("text/plain");
  return latexPastedTableSlice(html, plain, view.state.schema, parser, tablePlace);
}
