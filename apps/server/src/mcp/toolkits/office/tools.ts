import { WordPageResult } from "@t3tools/contracts/scientDocumentHost";
import { DocumentHostBroker } from "../../../scient/documents/DocumentHostBroker.ts";
import { WordContextResult } from "./context.ts";
import { isTrimmedUnadvertised } from "@t3tools/contracts/scientToolSchemas";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import { OfficeStore } from "../../../scient/office/OfficeStore.ts";
import * as AgentInvocationContext from "../../../scient/operations/AgentInvocationContext.ts";
import { WorkspaceBindingResolver } from "../../../scient/projectScope/WorkspaceBindingResolver.ts";
import { ScientOperation, type OperationDefinition } from "../../ScientOperationTool.ts";

const NonEmpty = Schema.String.check(isTrimmedUnadvertised(), Schema.isNonEmpty());
const DocxPath = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(4_096)).annotate({
  description: "Project-relative .docx path.",
});
const ParagraphId = NonEmpty.annotate({ description: "A paragraph id from scient_word_read." });
const dependencies = [
  AgentInvocationContext.AgentInvocationContext,
  WorkspaceBindingResolver,
  OfficeStore,
];
const operation = (id: string): OperationDefinition => ({
  id,
  scope: "workspace",
  requiredCapabilities: [],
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
const EditName = NonEmpty.annotate({ description: "The edit field of a scient_word_edit result." });

const ScientWordContextTool = Tool.make("scient_word_context", {
  description:
    "Find the Word documents in this conversation and the visible selection, if current. Use before resolving 'this document' or 'this selection'. When pending or selectionStale, check again. Read the target before editing.",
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
    "Inspect the current Word draft as page images in Scient. Requires a connected desktop. Request around a paragraph ID or up to four 1-based pages (default first). Pass the edit or read version for exact verification. Use on request and once after layout-sensitive edits. Check notices and actual pixels. This does not verify Microsoft Word layout.",
  parameters: Schema.Struct({
    path: DocxPath,
    version: Schema.optionalKey(NonEmpty),
    around: Schema.optionalKey(ParagraphId),
    pages: Schema.optionalKey(
      Schema.Array(Schema.Int.check(Schema.isGreaterThan(0))).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(4),
      ),
    ),
    mode: Schema.optionalKey(Schema.Literals(["proposed", "original", "all-markup"])),
    layoutOnly: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Return page locations and font notices without images.",
      }),
    ),
  }),
  success: Schema.Struct({
    ...WordPageResult.fields,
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
    "Read a project Word file as paragraphs with ids, as it is now, with edits people have not saved yet. Use query to locate text, ids to verify specific changes and compact for long reads. Text shows proposed wording. Pending inline suggestions include the original wording, author and revision id. Use it instead of reading the .docx. ￼ stands for a citation, image, note or other object.",
  parameters: Schema.Struct({
    path: DocxPath,
    view: Schema.optionalKey(
      Schema.Literals(["text", "outline", "tables", "comments", "changes"]).annotate({
        description:
          "Filter to headings, table cells (one-based), anchored comment threads or pending changes. Default text includes all paragraphs.",
      }),
    ),
    section: Schema.optionalKey(ParagraphId.annotate({ description: "Heading ID from outline." })),
    table: Schema.optionalKey(NonEmpty.annotate({ description: "Table ID from cell.table." })),
    around: Schema.optionalKey(
      ParagraphId.annotate({
        description:
          "Center the result on this paragraph, with nearby context. Defaults to five paragraphs.",
      }),
    ),
    query: Schema.optionalKey(
      Schema.Union([
        NonEmpty,
        Schema.Array(NonEmpty).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
      ]).annotate({
        description:
          "Case-insensitive literal search in text and comments. Pass a string or a JSON array of phrases (any match). A string is always literal.",
      }),
    ),
    ids: Schema.optionalKey(
      Schema.Array(ParagraphId).check(Schema.isMinLength(1), Schema.isMaxLength(100)).annotate({
        description:
          "Reread specific paragraphs in document order. Other filters still apply. Check that all intended IDs are present.",
      }),
    ),
    compact: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Return [id, text] rows with optional third object for style (Normal omitted), section, cell, comments, revisions or readOnlyPart. Text is literal.",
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
    description:
      "One-based occurrence of repeated text in this paragraph. Omit for a unique match.",
  }),
);
const Edit = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("replaceAcross"),
    paragraphs: Schema.Array(ParagraphId)
      .check(Schema.isMinLength(1), Schema.isMaxLength(100))
      .annotate({
        description:
          "Distinct paragraph IDs already read. Replace one exact match per paragraph. Each counts toward the 100-edit batch limit.",
      }),
    old: NonEmpty,
    new: Schema.String,
    occurrence: Occurrence,
  }),
  Schema.Struct({
    op: Schema.Literal("replyComment"),
    paragraph: ParagraphId,
    commentId: NonEmpty,
    text: NonEmpty,
  }),
  Schema.Struct({
    op: Schema.Literal("resolveComment"),
    paragraph: ParagraphId,
    commentId: NonEmpty,
    resolved: Schema.Boolean,
  }),
  Schema.Struct({ op: Schema.Literal("setStyle"), paragraph: ParagraphId, style: NonEmpty }),
  Schema.Struct({
    op: Schema.Literal("insertBlocks"),
    paragraph: ParagraphId,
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
    before: Schema.optionalKey(ParagraphId),
    after: Schema.optionalKey(ParagraphId),
    text: Schema.Array(Schema.String).annotate({ description: "One entry per new paragraph." }),
    style: Schema.optionalKey(NonEmpty),
  }),
  Schema.Struct({
    op: Schema.Literal("review"),
    paragraph: ParagraphId,
    revision: NonEmpty.annotate({
      description: "One revisions[].id with reviewable true from scient_word_read.",
    }),
    decision: Schema.Literals(["accept", "reject"]),
  }),
  Schema.Struct({
    op: Schema.Literal("replace"),
    occurrence: Occurrence,
    paragraph: ParagraphId,
    old: NonEmpty.annotate({ description: "Exact text now in the paragraph." }),
    new: Schema.String,
  }),
  Schema.Struct({ op: Schema.Literal("delete"), paragraph: ParagraphId }),
  Schema.Struct({
    op: Schema.Literal("format"),
    occurrence: Occurrence,
    paragraph: ParagraphId,
    text: NonEmpty,
    bold: Schema.optionalKey(Schema.Boolean),
    italic: Schema.optionalKey(Schema.Boolean),
    underline: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    op: Schema.Literal("comment"),
    occurrence: Occurrence,
    paragraph: ParagraphId,
    text: NonEmpty.annotate({ description: "The words to comment on." }),
    comment: NonEmpty,
  }),
]);

const ScientWordEditTool = Tool.make("scient_word_edit", {
  description:
    "Edit a project Word file directly, in the same document people may have open. Read every paragraph you name first, including insertion anchors. Use paragraph for a single target, replaceAcross with paragraphs for a shared old/new pair, insert with either before or after and a text array, insertBlocks with paragraph, at and blocks for tables or styled paragraphs. Use text for format or comment targets and root comment IDs to reply or resolve. All edits apply, or none. It waits until whoever is typing pauses. When a paragraph changed since you read it, nothing is done: read it again. When no answer came, call it again with the same edits: they are not done twice. Saving is automatic. You can revise your own suggestions with suggest enabled. Leave others intact or comment on them. Only if asked to accept or reject one, send a single review operation without suggest, then edit separately. Set suggest only when the user asks for tracked changes. Never write the .docx with a script while it is open.",
  parameters: Schema.Struct({
    path: DocxPath,
    edits: Schema.Array(Edit).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
    suggest: Schema.optionalKey(Schema.Boolean),
  }),
  success: Schema.Struct({
    edit: Schema.optionalKey(
      Schema.String.annotate({ description: "For scient_word_undo. Absent if nothing changed." }),
    ),
    ...Done,
  }),
  failure: ScientOfficeToolError,
  dependencies,
})
  .annotate(Tool.Title, "Edit a Word document")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(ScientOperation, operation("office.word.edit"));

const ScientWordUndoTool = Tool.make("scient_word_undo", {
  description:
    "Undo your scient_word_edit by its edit ID. Unrelated edits can survive. If a conflict blocks Undo, reread the affected paragraphs before proposing a reversal.",
  parameters: Schema.Struct({ path: DocxPath, edit: EditName }),
  success: Schema.Struct(Done),
  failure: ScientOfficeToolError,
  dependencies,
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
