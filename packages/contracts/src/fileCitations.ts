import { PdfTarget } from "@scientfactory/document-artifacts";
import * as Schema from "effect/Schema";
import { AssistantCitation } from "./assistantCitations.ts";
import { EnvironmentId, ThreadId, NonNegativeInt } from "./baseSchemas.ts";
import { WordAnchor } from "./scientOffice.ts";
import { ChatAttachmentId } from "./chatAttachment.ts";

const Offset = NonNegativeInt.check(Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER));
const Path = Schema.String.check(
  Schema.isNonEmpty(),
  Schema.isMaxLength(4_096),
  Schema.makeFilter((value) => [...value].every((character) => character.charCodeAt(0) >= 32)),
);
const WorkspaceRoot = Path.check(
  Schema.makeFilter(
    (value) => value.startsWith("/") || /^[A-Za-z]:[/\\]/.test(value) || value.startsWith("\\\\"),
  ),
);
const ComputeId = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(256));

/** A captured document quote, not a request to read a file or an assistant message. */
export const FileCitation = Schema.Struct({
  kind: Schema.Literal("file"),
  version: Schema.Literal(1),
  environmentId: EnvironmentId.check(Schema.isMaxLength(512)),
  threadId: ThreadId.check(Schema.isMaxLength(512)),
  cwd: WorkspaceRoot,
  path: Path,
  revision: Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/)),
  origin: Schema.Literals(["saved", "draft"]),
  /** Exact UTF-16 source selections, distinct from rendered Markdown positions. */
  sourceSelection: Schema.optional(Schema.Literal(true)),
  /** Absent on existing Markdown citations. Math model positions are never source offsets. */
  latex: Schema.optional(
    Schema.Struct({
      rootRelativePath: Path,
      sourceHash: Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/)),
    }),
  ),
  // Source anchors in UTF-16 units. Unsupported fine mappings use enclosing
  // blocks; these are never MathLive positions or rendered-character offsets.
  sourceStart: Offset,
  sourceEnd: Offset,
  startLine: Offset.check(Schema.isGreaterThan(0)),
  endLine: Offset.check(Schema.isGreaterThan(0)),
  // Source selections: raw offsets. Rendered Markdown: ProseMirror positions.
  // Rendered LaTeX: offsets in the captured quote, never MathLive positions.
  from: Offset,
  to: Offset,
  text: AssistantCitation.fields.text,
  comment: AssistantCitation.fields.comment,
  prefix: AssistantCitation.fields.prefix,
  suffix: AssistantCitation.fields.suffix,
}).check(
  Schema.makeFilter(
    (value) =>
      value.sourceEnd > value.sourceStart &&
      value.to > value.from &&
      value.endLine >= value.startLine &&
      value.text.trim().length > 0,
  ),
);
export type FileCitation = typeof FileCitation.Type;

/**
 * A quote from a PDF: where it is (the shared PDF target, which a saved
 * annotation will reuse) and the user's optional comment. The quoted text is
 * the target's own; it is not copied a second time.
 */
export const PdfCitation = Schema.Struct({
  kind: Schema.Literal("pdf"),
  version: Schema.Literal(1),
  environmentId: EnvironmentId.check(Schema.isMaxLength(512)),
  threadId: ThreadId.check(Schema.isMaxLength(512)),
  target: PdfTarget,
  comment: AssistantCitation.fields.comment,
});
export type PdfCitation = typeof PdfCitation.Type;

/**
 * Text quoted from a run or a notebook cell, or the run or cell itself. Its place is what lets the
 * agent read the rest and a click return to it; positions are in the rendered text, as for an
 * assistant quote, and go only as far as finding the quote again.
 */
export const ComputeCitation = Schema.Struct({
  kind: Schema.Literal("compute"),
  version: Schema.Literal(1),
  environmentId: EnvironmentId.check(Schema.isMaxLength(512)),
  threadId: ThreadId.check(Schema.isMaxLength(512)),
  cwd: WorkspaceRoot,
  place: Schema.Union([
    Schema.TaggedStruct("run", {
      sessionId: ComputeId,
      executionId: ComputeId,
      /** The script or notebook it ran from; a Console's runs have none. */
      path: Schema.NullOr(Path),
    }),
    Schema.TaggedStruct("cell", {
      path: Path,
      cellId: ComputeId,
      number: Offset.check(Schema.isGreaterThan(0)),
    }),
    /** A file run with no session, such as C or Java. */
    Schema.TaggedStruct("file-run", { runId: ComputeId, path: Path }),
    /** A session's own messages, such as a kernel's start-up error, which belong to no run. */
    Schema.TaggedStruct("session", { sessionId: ComputeId }),
  ]),
  text: AssistantCitation.fields.text,
  comment: AssistantCitation.fields.comment,
  start: AssistantCitation.fields.start,
  end: AssistantCitation.fields.end,
  prefix: AssistantCitation.fields.prefix,
  suffix: AssistantCitation.fields.suffix,
}).check(Schema.makeFilter((value) => value.end > value.start && value.text.trim().length > 0));
export type ComputeCitation = typeof ComputeCitation.Type;

const officeQuoteFields = {
  kind: Schema.Literal("office"),
  version: Schema.Literal(1),
  environmentId: EnvironmentId.check(Schema.isMaxLength(512)),
  threadId: ThreadId.check(Schema.isMaxLength(512)),
  text: AssistantCitation.fields.text,
  comment: AssistantCitation.fields.comment,
};

const officeWorkspaceFile = { cwd: WorkspaceRoot, path: Path };
const officeAttachmentFile = {
  attachment: Schema.Struct({
    id: ChatAttachmentId,
    name: Path.check(Schema.isMaxLength(255)),
    mimeType: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(100)),
    /** Lets a quote reopen the attachment with its real size. */
    sizeBytes: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
  }),
};

const officePage = {
  unit: Schema.Literals(["page", "slide"]),
  page: Offset.check(Schema.isGreaterThan(0)),
  prefix: AssistantCitation.fields.prefix,
  suffix: AssistantCitation.fields.suffix,
};
const SheetName = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(255));
const SheetRow = Offset.check(Schema.isLessThanOrEqualTo(1_048_575));
const SheetColumn = Offset.check(Schema.isLessThanOrEqualTo(16_383));
/** Cells of one sheet, from 0; `text` holds their values as the sheet displays them. */
const officeCells = {
  unit: Schema.Literal("cells"),
  sheet: SheetName,
  range: Schema.Struct({
    top: SheetRow,
    left: SheetColumn,
    bottom: SheetRow,
    right: SheetColumn,
  }).check(Schema.makeFilter((range) => range.bottom >= range.top && range.right >= range.left)),
};

/** A column of a data table: its place, from 0, and its name, which finds it if columns moved. */
const TableColumn = Schema.Struct({
  index: Offset.check(Schema.isLessThan(1_024)),
  name: Schema.String.check(Schema.isMaxLength(4_096)),
});
const TableRow = Offset.check(Schema.isGreaterThan(0));
/**
 * Rows of a data table by their place in the order it showed them, from 1: `view` gives the sort,
 * search and filter that order came from, and reopening restores it. `text` holds a header line,
 * then each row led by the number the table showed for it, such as its row in the file.
 */
const officeRows = {
  unit: Schema.Literal("rows"),
  /** A workbook's sheet; a single table, such as a CSV file, has none. */
  sheet: Schema.optional(SheetName),
  rows: Schema.Struct({ first: TableRow, last: TableRow }).check(
    Schema.makeFilter((rows) => rows.last >= rows.first),
  ),
  columns: Schema.Struct({ first: TableColumn, last: TableColumn }).check(
    Schema.makeFilter((columns) => columns.last.index >= columns.first.index),
  ),
  view: Schema.optional(
    Schema.Struct({
      sort: Schema.optional(Schema.Struct({ column: TableColumn, descending: Schema.Boolean })),
      search: Schema.optional(Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(256))),
      minimum: Schema.optional(Schema.Struct({ column: TableColumn, value: Schema.Finite })),
    }),
  ),
};

/**
 * A quote from a file as Scient's reader shows it: text from a Word page or a PowerPoint slide,
 * with what surrounds it there, a range of a spreadsheet's cells, or rows of a data table such as
 * a workbook or CSV file in the data grid. Its positions are the reader's, not the file's. The
 * file is a workspace file, or a chat attachment sent to the quote's thread.
 */
export const OfficeCitation = Schema.Union([
  Schema.Struct({
    ...officeQuoteFields,
    ...officeWorkspaceFile,
    ...officePage,
    word: Schema.optionalKey(WordAnchor),
  }),
  Schema.Struct({ ...officeQuoteFields, ...officeAttachmentFile, ...officePage }),
  Schema.Struct({ ...officeQuoteFields, ...officeWorkspaceFile, ...officeCells }),
  Schema.Struct({ ...officeQuoteFields, ...officeAttachmentFile, ...officeCells }),
  Schema.Struct({ ...officeQuoteFields, ...officeWorkspaceFile, ...officeRows }),
]).check(Schema.makeFilter((value) => value.text.trim().length > 0));
export type OfficeCitation = typeof OfficeCitation.Type;
export type OfficeAttachmentCitation = Extract<OfficeCitation, { readonly attachment: unknown }>;
export type OfficeCellsCitation = Extract<OfficeCitation, { readonly unit: "cells" }>;
export type OfficeRowsCitation = Extract<OfficeCitation, { readonly unit: "rows" }>;

/** The visible passage is a snapshot. A tab may navigate and a local preview URL may expire. */
export const BrowserCitation = Schema.Struct({
  kind: Schema.Literal("browser"),
  version: Schema.Literal(1),
  environmentId: AssistantCitation.fields.environmentId,
  threadId: AssistantCitation.fields.threadId,
  tabId: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(512)),
  title: Schema.String.check(Schema.isMaxLength(512)),
  source: Path,
  text: AssistantCitation.fields.text,
  comment: AssistantCitation.fields.comment,
}).check(Schema.makeFilter((value) => value.text.trim().length > 0));
export type BrowserCitation = typeof BrowserCitation.Type;

export function isBrowserCitation(citation: ComposerCitation): citation is BrowserCitation {
  return "kind" in citation && citation.kind === "browser";
}

export type ComposerCitation =
  | BrowserCitation
  | AssistantCitation
  | FileCitation
  | PdfCitation
  | ComputeCitation
  | OfficeCitation;

export function isFileCitation(citation: ComposerCitation): citation is FileCitation {
  return "kind" in citation && citation.kind === "file";
}

export function isPdfCitation(citation: ComposerCitation): citation is PdfCitation {
  return "kind" in citation && citation.kind === "pdf";
}

export function isComputeCitation(citation: ComposerCitation): citation is ComputeCitation {
  return "kind" in citation && citation.kind === "compute";
}

export function isOfficeCitation(citation: ComposerCitation): citation is OfficeCitation {
  return "kind" in citation && citation.kind === "office";
}

/** The quoted text of a PDF citation, across its pages. */
export function pdfCitationText(citation: PdfCitation): string {
  return citation.target.selector.pages.map((page) => page.quote).join("");
}
