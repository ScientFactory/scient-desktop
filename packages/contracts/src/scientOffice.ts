import * as Schema from "effect/Schema";

import { FilePathString, NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** One open editor. It keeps this while its connection comes and goes. */
const clientId = TrimmedNonEmptyString;

export const OfficeConnectInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  path: FilePathString,
  clientId,
  /** The document this editor already shows, and how many of its answers it has. */
  documentId: Schema.optional(Schema.String),
  have: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
});
export type OfficeConnectInput = typeof OfficeConnectInput.Type;

/** What kind of trouble a file is in, for usage reports. The message beside it is for people. */
export const OfficeProblem = Schema.Literals([
  "unavailable",
  "unreadable",
  "moved",
  "changed",
  "read-only",
  "not-written",
  "check-failed",
  "draft-unreadable",
  "other",
]);
export type OfficeProblem = typeof OfficeProblem.Type;

export const OfficeStatus = Schema.Struct({
  saved: Schema.Boolean,
  /** Why the file could not be saved. The edits are kept and Scient tries again. */
  saveProblem: Schema.optional(Schema.String),
  problem: Schema.optionalKey(OfficeProblem),
  /** How long the last write of the file took. */
  saveMs: Schema.optionalKey(Schema.Int),
  /** Only a historical recovery warning may be dismissed in this view. */
  recoveryWarning: Schema.optionalKey(Schema.Boolean),
  /** How many changes made to the file outside Scient did not go in. */
  notAdded: Schema.Int,
});
export type OfficeStatus = typeof OfficeStatus.Type;

/**
 * The document's answers in their order, each as the office package writes it. `seq`: how many
 * the document gave, with these.
 */
const Answers = {
  entries: Schema.Array(Schema.String),
  seq: Schema.Int,
};

export const OfficeEvent = Schema.Union([
  /** Comes first on every connection, with what the editor does not have yet. */
  Schema.TaggedStruct("opened", {
    /** Another one than before when the file was replaced outside. */
    documentId: Schema.String,
    /** The file every answer builds on. Left out when the editor has it. */
    file: Schema.optional(Schema.String),
    /** Who edits here, for comments and suggestions. */
    author: Schema.String,
    /** What this editor is called in the document. */
    window: Schema.String,
    ...Answers,
  }),
  Schema.TaggedStruct("answers", Answers),
  /** Something about whose turn it is, for this editor alone. */
  Schema.TaggedStruct("turn", { word: Schema.String }),
  /** Where another editor's cursor is, or null when that one closed. */
  Schema.TaggedStruct("presence", { window: Schema.String, at: Schema.NullOr(Schema.String) }),
  Schema.TaggedStruct("status", { status: OfficeStatus }),
]);
export type OfficeEvent = typeof OfficeEvent.Type;

/** Offsets in the accepted text shown to the agent, in UTF-16 code units. */
export const WordPoint = Schema.Struct({
  paragraph: TrimmedNonEmptyString,
  offset: NonNegativeInt,
});
export const WordAnchor = Schema.Struct({
  version: TrimmedNonEmptyString,
  from: WordPoint,
  to: WordPoint,
});
export type WordAnchor = typeof WordAnchor.Type;

export const WordPanel = Schema.Struct({
  threadId: TrimmedNonEmptyString,
  visible: Schema.Boolean,
  waitingDrafts: NonNegativeInt,
  pending: Schema.Boolean,
  selection: Schema.optionalKey(
    Schema.Struct({
      ...WordAnchor.fields,
      text: Schema.String,
      // Original editor boundaries for a single paragraph. Older clients can quote only.
      model: Schema.optionalKey(Schema.Tuple([NonNegativeInt, NonNegativeInt])),
    }),
  ),
});
export type WordPanel = typeof WordPanel.Type;

export const OfficeSendInput = Schema.Struct({
  clientId,
  documentId: Schema.String,
  /** Changes and words about the turn, in their order. The answers come with the events. */
  said: Schema.optional(Schema.Array(Schema.String)),
  /** Where this editor's cursor is. */
  at: Schema.optional(Schema.String),
  /** Only for the conversation containing this view. Never relayed to peers. */
  panel: Schema.optionalKey(Schema.NullOr(WordPanel)),
  /** Write the file now. */
  save: Schema.optional(Schema.Boolean),
});
export type OfficeSendInput = typeof OfficeSendInput.Type;

export class OfficeError extends Schema.TaggedError<OfficeError>()("OfficeError", {
  message: Schema.String,
  /** One closed word for the message, an `OfficeProblem` or why an edit was refused. */
  code: Schema.optionalKey(Schema.String),
}) {}
