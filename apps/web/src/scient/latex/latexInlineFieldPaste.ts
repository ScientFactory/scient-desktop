import type { EditorView } from "@tiptap/pm/view";
import { latexPastedLinksHtml } from "./latexClipboard";
import { latexPastedTableSlice } from "./latexPastedTables";

/** Pasted HTML as a text field reads it: another app's links keep their addresses. */
export const latexFieldPastedHtml = (html: string) =>
  html.includes("data-pm-slice") ? html : latexPastedLinksHtml(html);

/**
 * Whether a paste into a cell or caption holds a table, as the document reads one: no table
 * stands there, so nothing is written. Other pastes go in as typed.
 */
export function latexFieldPasteHoldsTable(view: EditorView, data: DataTransfer | null): boolean {
  const html = data?.getData("text/html") ?? "";
  if (!data || data.getData("application/x-latex")) return false;
  if (html.includes("data-pm-slice") && !/<table[\s>]/iu.test(html)) return false;
  const parser = view.someProp("clipboardParser");
  const plain = data.getData("text/plain");
  return latexPastedTableSlice(html, plain, view.state.schema, parser, false) !== null;
}
