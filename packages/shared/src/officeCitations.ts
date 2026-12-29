import {
  OfficeCitation,
  type OfficeCellsCitation,
  type OfficeRowsCitation,
} from "@t3tools/contracts/fileCitations";
import * as Schema from "effect/Schema";
import { citationLinkCodec } from "./citationLink.ts";

/**
 * Office quotes in prompt text: `[Office quote](scient-office-citation://v1/?data=…)`.
 * Kept apart from file and PDF quotes so each kind owns its link format.
 */
export const OFFICE_CITATION_PROTOCOL = "scient-office-citation";
export const officeCitationLink = citationLinkCodec(
  OFFICE_CITATION_PROTOCOL,
  "Office",
  Schema.decodeUnknownOption(OfficeCitation),
);
export const {
  format: formatOfficeCitationHref,
  serialize: serializeOfficeCitation,
  parse: parseOfficeCitationHref,
} = officeCitationLink;

/** "B" for column 1, "AA" for column 26: a spreadsheet column's letters, from 0. */
function columnLetters(column: number): string {
  let letters = "";
  for (let rest = column + 1; rest > 0; rest = Math.floor((rest - 1) / 26))
    letters = String.fromCharCode(65 + ((rest - 1) % 26)) + letters;
  return letters;
}

/** "Outcomes!B4:E12", or "'Data 2024'!C7" for a sheet name a formula would quote. */
function cellsReference(citation: OfficeCellsCitation): string {
  const { top, left, bottom, right } = citation.range;
  const sheet = /^[A-Za-z_][A-Za-z0-9_.]*$/.test(citation.sheet)
    ? citation.sheet
    : `'${citation.sheet.replaceAll("'", "''")}'`;
  const start = `${columnLetters(left)}${top + 1}`;
  const end = `${columnLetters(right)}${bottom + 1}`;
  return `${sheet}!${start === end ? start : `${start}:${end}`}`;
}

/**
 * "Outcomes · rows 4–12 · Group–Mean", or "row 4 · Group" in a table without sheets. Sorted or
 * filtered, the table numbers rows by the file, not by their place, so the rows are counted.
 */
function rowsPlace(citation: OfficeRowsCitation): string {
  const { rows, columns } = citation;
  const count = rows.last - rows.first + 1;
  const rowsLabel = citation.view
    ? count === 1
      ? "1 row"
      : `${count} rows`
    : rows.first === rows.last
      ? `row ${rows.first}`
      : `rows ${rows.first}–${rows.last}`;
  const columnsLabel =
    columns.first.index === columns.last.index
      ? columns.first.name
      : `${columns.first.name}–${columns.last.name}`;
  return [citation.sheet, rowsLabel, columnsLabel].filter(Boolean).join(" · ");
}

/** How a table was ordered and filtered when its rows were quoted; null for its own order. */
function rowsView(citation: OfficeRowsCitation): string | null {
  const view = citation.view;
  if (!view) return null;
  const parts = [
    view.sort &&
      `sorted by ${view.sort.column.name}, ${view.sort.descending ? "descending" : "ascending"}`,
    view.search !== undefined && `only rows containing "${view.search}"`,
    view.minimum && `only rows where ${view.minimum.column.name} ≥ ${view.minimum.value}`,
  ].filter((part) => typeof part === "string");
  return parts.length === 0 ? null : parts.join("; ");
}

/** Where in its file a quote is: "Page 3", "Slide 3", "Outcomes!B4:E12" or "rows 4–12 · Group". */
export function officeQuotePlace(citation: OfficeCitation): string {
  switch (citation.unit) {
    case "cells":
      return cellsReference(citation);
    case "rows":
      return rowsPlace(citation);
    case "slide":
      return `Slide ${citation.page}`;
    case "page":
      return `Page ${citation.page}`;
  }
}

/** "report.docx · Page 3", "talk.pptx · Slide 3" or "results.xlsx · Outcomes!B4:E12". */
export function officeCitationPlaceLabel(citation: OfficeCitation): string {
  const name =
    "attachment" in citation
      ? citation.attachment.name
      : citation.path.slice(
          Math.max(citation.path.lastIndexOf("/"), citation.path.lastIndexOf("\\")) + 1,
        );
  return `${name} · ${officeQuotePlace(citation)}`;
}

export function officeCitationLabel(citation: OfficeCitation): string {
  const preview = (citation.comment?.trim() || citation.text).replace(/\s+/g, " ").trim();
  const excerpt = preview.length > 64 ? `${preview.slice(0, 64)}…` : preview;
  return `${officeCitationPlaceLabel(citation)} · ${excerpt}`;
}

function providerPlace(citation: OfficeCitation) {
  switch (citation.unit) {
    case "cells":
      return { cells: cellsReference(citation) };
    case "rows": {
      const view = rowsView(citation);
      return { table: rowsPlace(citation), ...(view === null ? {} : { shownAs: view }) };
    }
    case "slide":
      return { slide: citation.page };
    case "page":
      return {
        page: citation.page,
        ...("word" in citation && citation.word && { word: citation.word }),
      };
  }
}

/** What the agent sees: the file, where in it, and the text. */
export function officeCitationForProvider(citation: OfficeCitation) {
  return {
    kind: "office" as const,
    environmentId: citation.environmentId,
    ...("attachment" in citation
      ? { attachment: citation.attachment.name }
      : { workspaceRoot: citation.cwd, path: citation.path }),
    ...providerPlace(citation),
    text: citation.text,
    ...(citation.comment === undefined ? {} : { comment: citation.comment }),
  };
}

export const OFFICE_CITATION_PROVIDER_NOTE =
  "Office quotes give what Scient's reader showed: text from a Word page or a PowerPoint slide as it laid it out, a spreadsheet's cells as their values show, or rows of a data table under a first line of column names, each row led by the number the table showed for it, sorted or filtered as shownAs says. Rows and cells are one per line with columns separated by tabs; a page number is the reader's, which can differ from Word's. Check the current source before editing. For project Word documents use the live Word tools when available. A quote naming an attachment refers to a file attached to this conversation. The file may have changed since the quote was taken.";
