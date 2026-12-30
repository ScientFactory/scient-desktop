import { WordPageResult } from "@t3tools/contracts/scientDocumentHost";
import { DocumentHostBroker } from "../../../scient/documents/DocumentHostBroker.ts";
import { WordContextResult } from "./context.ts";
import { isTrimmedUnadvertised } from "@t3tools/contracts/scientToolSchemas";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import { OfficeStore } from "../../../scient/office/OfficeStore.ts";
import { ServerSettingsService } from "../../../serverSettings.ts";
import * as AgentInvocationContext from "../../../scient/operations/AgentInvocationContext.ts";
import { WorkspaceBindingResolver } from "../../../scient/projectScope/WorkspaceBindingResolver.ts";
import { ScientOperation, type OperationDefinition } from "../../ScientOperationTool.ts";

// Exact document substrings may include whitespace on either side.
const LiteralText = Schema.String.check(Schema.isNonEmpty());
const NonEmpty = LiteralText.check(isTrimmedUnadvertised());
const DocxPath = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(4_096)).annotate({
  description: "Project-relative DOCX.",
});

const dependencies = [
  AgentInvocationContext.AgentInvocationContext,
  WorkspaceBindingResolver,
  OfficeStore,
];
/** Changing a document also depends on Settings → Labs → Word editing. */
const editDependencies = [...dependencies, ServerSettingsService];
const operation = (id: string): OperationDefinition => ({
  id,
  scope: "workspace",
  requiredCapabilities: ["documents:build"],
});

export class ScientOfficeToolError extends Schema.TaggedError<ScientOfficeToolError>()(
  "ScientOfficeToolError",
  { message: NonEmpty },
) {}

const Status = {
  version: Schema.String,
  saved: Schema.Boolean,
  saveProblem: Schema.optionalKey(Schema.String),
};
const ParagraphDetails = {
  headingLevel: Schema.optionalKey(Schema.Int),
  section: Schema.optionalKey(Schema.String),
  cell: Schema.optionalKey(
    Schema.Struct({
      table: Schema.String,
      row: Schema.Int,
      column: Schema.Int,
      columnSpan: Schema.Int,
    }),
  ),
  comments: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        author: Schema.String,
        text: Schema.String,
        resolved: Schema.Boolean,
        parentId: Schema.optionalKey(Schema.String),
        start: Schema.optionalKey(Schema.Int),
        end: Schema.optionalKey(Schema.Int),
      }),
    ),
  ),
  style: Schema.optionalKey(Schema.String),
  readOnlyPart: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "A header, footer or note outside the editable body. Do not target it with scient_word_edit.",
    }),
  ),
  revisions: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.String.annotate({
          description: "Use this id to review the whole suggestion when reviewable is true.",
        }),
        wordIds: Schema.Array(Schema.String),
        kind: Schema.String,
        detail: Schema.optionalKey(Schema.String),
        reviewable: Schema.Boolean.annotate({
          description: "False means this change must be reviewed in the editor.",
        }),
        author: Schema.String,
        original: Schema.String,
        proposed: Schema.String,
        start: Schema.Int.annotate({
          description: "Zero-based UTF-16 offset in the displayed text.",
        }),
      }),
    ),
  ),
};
const Paragraph = Schema.Struct({ id: Schema.String, text: Schema.String, ...ParagraphDetails });
const CompactParagraph = Schema.Union([
  Schema.Tuple([Schema.String, Schema.String]),
  Schema.Tuple([Schema.String, Schema.String, Schema.Struct(ParagraphDetails)]),
]);
const Done = {
  version: Schema.String,
  inspect: Schema.optionalKey(
    Schema.Struct({ reason: Schema.String, around: Schema.optionalKey(Schema.String) }),
  ).annotate({
    description:
      "Check layout once after the batch with scient_word_view. A recommendation does not mean the page was inspected.",
  }),
  changed: Schema.Array(Paragraph).annotate({
    description: "The paragraphs whose text or suggestions this changed, as it left them.",
  }),
  repeated: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: "You asked for this before. It was done once, and this is what came of it.",
    }),
  ),
  superseded: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: Schema.String, text: Schema.NullOr(Schema.String) })).annotate(
      {
        description:
          "Paragraphs changed again since, with their text now, or null when gone. Read them before you edit them.",
      },
    ),
  ),
  saved: Schema.Boolean.annotate({
    description:
      "The file held this as it is here. False with superseded: it went into the file only as changed since.",
  }),
  saveProblem: Status.saveProblem,
};

const ScientWordContextTool = Tool.make("scient_word_context", {
  description: "Find open DOCX files and the visible selection.handle. Recheck pending or stale.",
  parameters: Schema.Struct({ path: Schema.optionalKey(DocxPath) }),
  success: WordContextResult,
  failure: ScientOfficeToolError,
  dependencies,
})
  .annotate(Tool.Title, "Find open Word documents")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(ScientOperation, operation("office.word.context"));

const ScientWordViewTool = Tool.make("scient_word_view", {
  description:
    "Inspect DOCX layout in Scient desktop. Pass version and around (paragraph ID) or pages (1-based). Check images and notices.",
  parameters: Schema.Struct({
    path: DocxPath,
    version: Schema.optionalKey(NonEmpty),
    around: Schema.optionalKey(NonEmpty),
    pages: Schema.optionalKey(
      Schema.Array(Schema.Int.check(Schema.isGreaterThan(0))).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(4),
      ),
    ),
    mode: Schema.optionalKey(Schema.Literals(["proposed", "original", "all-markup"])),
    layoutOnly: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Locations and font notices only.",
      }),
    ),
  }),
  success: Schema.Struct({
    ...WordPageResult.fields,
    // The host always returns images. MCP moves them from the JSON into image blocks.
    images: Schema.optionalKey(WordPageResult.fields.images),
    ...Status,
    mode: Schema.String,
    cached: Schema.Boolean,
    elapsedMs: Schema.Number,
  }),
  failure: ScientOfficeToolError,
  dependencies: [...dependencies, DocumentHostBroker],
})
  .annotate(Tool.Title, "Inspect Word pages")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(ScientOperation, operation("office.word.view"));

const ScientWordReadTool = Tool.make("scient_word_read", {
  description:
    "Live DOCX paragraph IDs and proposed text, including unsaved edits (￼ = object). Check targets.",
  parameters: Schema.Struct({
    path: DocxPath,
    view: Schema.optionalKey(Schema.Literals(["text", "outline", "tables", "comments", "changes"])),
    section: Schema.optionalKey(NonEmpty.annotate({ description: "Outline heading ID." })),
    table: Schema.optionalKey(NonEmpty.annotate({ description: "cell.table ID." })),
    around: Schema.optionalKey(
      NonEmpty.annotate({
        description: "Paragraph ID for nearby context.",
      }),
    ),
    query: Schema.optionalKey(
      Schema.Union([
        LiteralText,
        Schema.Array(LiteralText).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
      ]).annotate({
        description: "Literal text or comment search. Any phrase, ignoring case.",
      }),
    ),
    ids: Schema.optionalKey(
      Schema.Array(NonEmpty).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
    ),
    compact: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "[id, text, metadata?] rows.",
      }),
    ),
    offset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))),
  }),
  success: Schema.Struct({
    paragraphs: Schema.Union([Schema.Array(Paragraph), Schema.Array(CompactParagraph)]),
    total: Schema.Int,
    offset: Schema.Int,
    truncated: Schema.Boolean,
    notAdded: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          kind: Schema.String,
          paragraph: Schema.optionalKey(Schema.String),
          before: Schema.String,
          now: Schema.String,
          theirs: Schema.String,
        }),
      ).annotate({
        description:
          "Changes that are not in the document, such as ones made to the file outside Scient while others edited here. The latest 50.",
      }),
    ),
    ...Status,
  }),
  failure: ScientOfficeToolError,
  dependencies,
})
  .annotate(Tool.Title, "Read a Word document")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(ScientOperation, operation("office.word.read"));

const Occurrence = Schema.optionalKey(
  Schema.Int.check(Schema.isGreaterThan(0)).annotate({
    description: "1-based for repeated matches.",
  }),
);
const Edit = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("replaceAcross"),
    paragraphs: Schema.Array(NonEmpty)
      .check(Schema.isMinLength(1), Schema.isMaxLength(100))
      .annotate({
        description: "One match per distinct ID, up to 100 edits total.",
      }),
    old: LiteralText,
    new: Schema.String,
    occurrence: Occurrence,
  }),
  Schema.Struct({
    op: Schema.Literal("replyComment"),
    paragraph: NonEmpty,
    commentId: NonEmpty,
    text: NonEmpty,
  }),
  Schema.Struct({
    op: Schema.Literal("resolveComment"),
    paragraph: NonEmpty,
    commentId: NonEmpty,
    resolved: Schema.Boolean,
  }),
  Schema.Struct({ op: Schema.Literal("setStyle"), paragraph: NonEmpty, style: NonEmpty }),
  Schema.Struct({
    op: Schema.Literal("insertBlocks"),
    paragraph: NonEmpty,
    at: Schema.Literals(["before", "after"]),
    blocks: Schema.Array(
      Schema.Union([
        Schema.Struct({
          kind: Schema.Literal("paragraph"),
          text: Schema.String,
          style: Schema.optionalKey(NonEmpty),
        }),
        Schema.Struct({
          kind: Schema.Literal("table"),
          rows: Schema.Array(Schema.Array(Schema.String)),
        }),
      ]),
    ).check(Schema.isMinLength(1)),
  }),
  Schema.Struct({
    op: Schema.Literal("insert"),
    before: Schema.optionalKey(NonEmpty),
    after: Schema.optionalKey(NonEmpty),
    text: Schema.Array(Schema.String),
    style: Schema.optionalKey(NonEmpty),
  }),
  Schema.Struct({
    op: Schema.Literal("review"),
    paragraph: NonEmpty,
    revision: NonEmpty.annotate({
      description: "Reviewable revisions[].id.",
    }),
    decision: Schema.Literals(["accept", "reject"]),
  }),
  Schema.Struct({
    op: Schema.Literal("replace"),
    occurrence: Occurrence,
    paragraph: NonEmpty,
    old: LiteralText,
    new: Schema.String,
  }),
  Schema.Struct({ op: Schema.Literal("delete"), paragraph: NonEmpty }),
  Schema.Struct({
    op: Schema.Literal("format"),
    occurrence: Occurrence,
    paragraph: NonEmpty,
    text: LiteralText,
    bold: Schema.optionalKey(Schema.Boolean),
    italic: Schema.optionalKey(Schema.Boolean),
    underline: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    op: Schema.Literal("comment"),
    occurrence: Occurrence,
    paragraph: NonEmpty,
    text: LiteralText,
    comment: NonEmpty,
  }),
]);

const ScientWordEditTool = Tool.make("scient_word_edit", {
  description:
    "To replace selected text, prefer just selection (scient_word_context handle) and new. Otherwise read IDs first, send path with paragraph, old, new or atomic edits. Guard sources via dependsOn. Reread stale IDs. Retry identically. Check saved. Never script open drafts. Suggest or review only on request. Review alone.",
  parameters: Schema.Struct({
    selection: Schema.optionalKey(NonEmpty),
    path: Schema.optionalKey(DocxPath),
    paragraph: Schema.optionalKey(NonEmpty),
    old: Schema.optionalKey(LiteralText),
    new: Schema.optionalKey(Schema.String),
    occurrence: Occurrence,
    edits: Schema.optionalKey(
      Schema.Array(Edit).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
    ),
    dependsOn: Schema.optionalKey(Schema.Array(NonEmpty).check(Schema.isMinLength(1))),
    suggest: Schema.optionalKey(Schema.Boolean),
  }),
  success: Schema.Struct({
    path: Schema.optionalKey(Schema.String),
    edit: Schema.optionalKey(
      Schema.String.annotate({ description: "For scient_word_undo. Absent if nothing changed." }),
    ),
    ...Done,
  }),
  failure: ScientOfficeToolError,
  dependencies: editDependencies,
})
  .annotate(Tool.Title, "Edit a Word document")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(ScientOperation, operation("office.word.edit"));

const ScientWordUndoTool = Tool.make("scient_word_undo", {
  description: "Undo your scient_word_edit ID. Reread on conflict.",
  parameters: Schema.Struct({ path: DocxPath, edit: NonEmpty }),
  success: Schema.Struct(Done),
  failure: ScientOfficeToolError,
  dependencies: editDependencies,
})
  .annotate(Tool.Title, "Undo edits to a Word document")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(ScientOperation, operation("office.word.undo"));

export const ScientOfficeToolkit = Toolkit.make(
  ScientWordContextTool,
  ScientWordViewTool,
  ScientWordReadTool,
  ScientWordEditTool,
  ScientWordUndoTool,
);
