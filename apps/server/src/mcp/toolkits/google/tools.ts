import { PreviewTabId } from "@t3tools/contracts/preview";
import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import { AccountSessionFiles } from "../../../scient/accounts/agent/sessionFiles.ts";
import { AgentInvocationContext } from "../../../scient/operations/AgentInvocationContext.ts";
import { McpInvocationContext } from "../../McpInvocationContext.ts";
import { PreviewAutomationBroker } from "../../PreviewAutomationBroker.ts";
import { ScientOperation } from "../../ScientOperationTool.ts";
import { GoogleToolError } from "./GoogleToolError.ts";

/**
 * Google Docs and Sheets tools that work in the person's signed-in Scient browser tab, through
 * the same checked page operations as preview tools: exports for reading, editor input for
 * writing, a read-back after every write.
 */
export { GoogleToolError };

const dependencies = [
  McpInvocationContext,
  AgentInvocationContext,
  PreviewAutomationBroker,
  AccountSessionFiles,
];
const operation = (id: string) => ({
  id,
  scope: "thread" as const,
  requiredCapabilities: ["preview" as const],
});
const tab = Schema.optional(PreviewTabId).annotate({
  description:
    "The tab showing the file. Default: your current tab. Open it with preview_open first.",
});
const Shown = Schema.Union([
  Schema.String,
  Schema.Number,
  Schema.Boolean,
  Schema.Null,
  Schema.Struct({ formula: Schema.String }),
]);
const Result = Schema.Record(Schema.String, Schema.Unknown);

const GoogleSheetReadTool = Tool.make("google_sheet_read", {
  description:
    "Read a Google Sheet open in a browser tab, live from the person's session: every tab, hidden rows and columns, formulas, ignoring filters. Values are rows from A1; dates read as ISO text. A large sheet is saved to a JSON file.",
  parameters: Schema.Struct({
    tabId: tab,
    sheets: Schema.optional(Schema.Array(TrimmedNonEmptyString)).annotate({
      description: "Tab names to include. Default: all.",
    }),
  }),
  success: Result,
  failure: GoogleToolError,
  dependencies,
})
  .annotate(Tool.Title, "Read a Google Sheet")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(ScientOperation, operation("google.sheet.read"));

const GoogleSheetWriteTool = Tool.make("google_sheet_write", {
  description:
    "Write cells of a Google Sheet tab open in a browser tab, by key column value and column header, never row numbers. Text stays exact, numbers and booleans keep their type, null clears, {formula} writes a formula; cell formatting stays. dryRun lists each change. A write handles filters and hidden columns, reads the sheet back and reports mismatches and any change outside the target.",
  parameters: Schema.Struct({
    tabId: tab,
    sheet: Schema.optional(TrimmedNonEmptyString).annotate({
      description: "Sheet tab name. Default: the open one.",
    }),
    keyColumn: TrimmedNonEmptyString.annotate({
      description: "Header of the column that identifies rows.",
    }),
    headerRow: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))).annotate({
      description: "Default: the first row with a keyColumn header.",
    }),
    rows: Schema.Array(
      Schema.Struct({
        key: Schema.String,
        values: Schema.Record(Schema.String, Shown).annotate({ description: "Header → value." }),
      }),
    ).check(Schema.isMinLength(1)),
    addMissing: Schema.optional(Schema.Boolean).annotate({
      description: "Add rows for missing keys below the table, formatted like its last row.",
    }),
    dryRun: Schema.optional(Schema.Boolean),
  }),
  success: Result,
  failure: GoogleToolError,
  dependencies,
})
  .annotate(Tool.Title, "Write Google Sheet cells")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(ScientOperation, operation("google.sheet.write"));

const GoogleDocReadTool = Tool.make("google_doc_read", {
  description:
    "Read a Google Doc open in a browser tab: the body as Markdown, plus comments with replies and pending suggestions, which exports alone merge or drop. A long body is saved to a file.",
  parameters: Schema.Struct({ tabId: tab }),
  success: Result,
  failure: GoogleToolError,
  dependencies,
})
  .annotate(Tool.Title, "Read a Google Doc")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(ScientOperation, operation("google.doc.read"));

const GoogleDocEditTool = Tool.make("google_doc_edit", {
  description:
    "Edit a Google Doc open in a browser tab, found by text: insert HTML after the paragraph containing `find`, replace `find` with `text`, comment on `find`, or reply to the comment reading `find`. suggest makes an insert or replace a suggestion. Checks the result by reading the doc back.",
  parameters: Schema.Struct({
    tabId: tab,
    action: Schema.Literals(["insert", "replace", "comment", "reply"]),
    find: TrimmedNonEmptyString,
    occurrence: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))).annotate({
      description: "Which match of find. Default 1.",
    }),
    html: Schema.optional(Schema.String).annotate({
      description: "insert: headings, lists, tables, bold…",
    }),
    text: Schema.optional(Schema.String).annotate({ description: "replace, comment, reply." }),
    suggest: Schema.optional(Schema.Boolean),
    all: Schema.optional(Schema.Boolean).annotate({ description: "replace every match." }),
  }),
  success: Result,
  failure: GoogleToolError,
  dependencies,
})
  .annotate(Tool.Title, "Edit a Google Doc")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(ScientOperation, operation("google.doc.edit"));

const GoogleMenuTool = Tool.make("google_menu", {
  description:
    "Run a Google Docs, Sheets or Slides menu command by its exact name through the toolbar's Menus search, such as 'Sort sheet A to Z' or 'Insert chart'. select first: an A1 range in Sheets, text in Docs. Without an exact match it lists close names.",
  parameters: Schema.Struct({
    tabId: tab,
    command: TrimmedNonEmptyString,
    select: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Result,
  failure: GoogleToolError,
  dependencies,
})
  .annotate(Tool.Title, "Run a Google editor command")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(ScientOperation, operation("google.menu"));

const GoogleCheckpointTool = Tool.make("google_checkpoint", {
  description:
    "Name the current version of a Google file open in a browser tab, such as 'Before Scient agent: …', so the person can restore it from version history. Do this before a large edit.",
  parameters: Schema.Struct({
    tabId: tab,
    name: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  }),
  success: Result,
  failure: GoogleToolError,
  dependencies,
})
  .annotate(Tool.Title, "Name a Google file version")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(ScientOperation, operation("google.checkpoint"));

export const ScientGoogleToolkit = Toolkit.make(
  GoogleSheetReadTool,
  GoogleSheetWriteTool,
  GoogleDocReadTool,
  GoogleDocEditTool,
  GoogleMenuTool,
  GoogleCheckpointTool,
);
