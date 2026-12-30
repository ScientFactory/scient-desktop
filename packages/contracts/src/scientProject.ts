import * as Multipart from "effect/http/Multipart";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as HttpServerRespondable from "effect/http/HttpServerRespondable";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { ProjectFileFailure, ProjectFilePublicationOutcome } from "./project.ts";
import * as Schema from "effect/Schema";

export const ScientProjectState = Schema.Literals([
  "ordinary",
  "initialized",
  "recoverable",
  "conflicting",
]);
export type ScientProjectState = typeof ScientProjectState.Type;

export const ScientProjectIssue = Schema.Struct({
  path: Schema.String,
  message: Schema.String,
});
export type ScientProjectIssue = typeof ScientProjectIssue.Type;

export const ScientProjectInspectRequest = Schema.Struct({
  root: Schema.Trimmed.check(Schema.isNonEmpty()),
});
export type ScientProjectInspectRequest = typeof ScientProjectInspectRequest.Type;

export const ScientProjectInspection = Schema.Struct({
  root: Schema.String,
  state: ScientProjectState,
  canInitialize: Schema.Boolean,
  issues: Schema.Array(ScientProjectIssue),
  existingFiles: Schema.Array(Schema.String),
});
export type ScientProjectInspection = typeof ScientProjectInspection.Type;

export const ScientProjectInitializeRequest = Schema.Struct({
  root: Schema.Trimmed.check(Schema.isNonEmpty()),
  title: Schema.optional(Schema.Trimmed.check(Schema.isNonEmpty())),
});
export type ScientProjectInitializeRequest = typeof ScientProjectInitializeRequest.Type;

export const ScientProjectInitializationResult = Schema.Struct({
  ...ScientProjectInspection.fields,
  created: Schema.Array(Schema.String),
  preserved: Schema.Array(Schema.String),
});
export type ScientProjectInitializationResult = typeof ScientProjectInitializationResult.Type;

export const OFFICE_SAVE_MAX_BYTES = 50 * 1024 * 1024;
const officeRevision = Schema.String.check(Schema.isPattern(/^sha256:[0-9a-f]{64}$/u));
const officeMutation = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9-]{1,128}$/u));

export const OfficeSaveRequest = Schema.Struct({
  cwd: Schema.String.check(Schema.isNonEmpty()),
  relativePath: Schema.String.check(Schema.isPattern(/\.(pptx|xlsx)$/iu)),
  expectedRevision: officeRevision,
  mutationId: officeMutation,
  file: Multipart.SingleFileSchema,
}).pipe(
  HttpApiSchema.asMultipart({
    maxParts: 5,
    maxFieldSize: 16 * 1024,
    maxFileSize: OFFICE_SAVE_MAX_BYTES,
    maxTotalSize: OFFICE_SAVE_MAX_BYTES + 64 * 1024,
  }),
);

export const OfficeSaveResult = Schema.Struct({
  revision: officeRevision,
  mutationId: officeMutation,
});

export class OfficeSaveError extends Schema.TaggedError<OfficeSaveError>()(
  "OfficeSaveError",
  {
    message: Schema.String,
    mutationId: Schema.String,
    failure: ProjectFileFailure,
    publicationOutcome: Schema.optional(ProjectFilePublicationOutcome),
    recoveryId: Schema.optional(Schema.String),
    retainedPaths: Schema.optional(Schema.Array(Schema.String)),
    currentRevision: Schema.optional(Schema.String),
  },
  { httpApiStatus: 409 },
) {
  [HttpServerRespondable.symbol]() {
    return HttpServerResponse.schemaJson(OfficeSaveError)(this, { status: 409 });
  }
}
