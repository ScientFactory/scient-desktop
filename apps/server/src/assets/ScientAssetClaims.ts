/**
 * Signed-claim shapes for Scient's asset kinds: generated documents, analysis
 * artifacts, compute outputs, environment files and kept chat images. AssetAccess decodes them
 * as part of its claims union, in this order.
 */
import {
  ArtifactAuthority,
  ArtifactId,
  ArtifactRevisionId,
} from "@scientfactory/document-artifacts";
import { AnalysisArtifactResourceRef } from "@scientfactory/analysis";
import { ComputeOutputResourceRef } from "@scientfactory/compute";
import * as Schema from "effect/Schema";

/** The one file a claim grants and the revision it was issued for. */
const FileClaimFields = {
  path: Schema.String,
  fileName: Schema.String,
  expiresAt: Schema.Number,
  revisionSize: Schema.Number,
  revisionMtimeMs: Schema.NullOr(Schema.Number),
};

export const ScientAssetClaimsSchemas = [
  Schema.Struct({
    version: Schema.Literal(1),
    kind: Schema.Literal("generated-document"),
    authority: ArtifactAuthority,
    artifactId: ArtifactId,
    revisionId: ArtifactRevisionId,
    ...FileClaimFields,
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    kind: Schema.Literal("analysis-artifact"),
    ...AnalysisArtifactResourceRef.fields,
    ...FileClaimFields,
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    kind: Schema.Literal("compute-output"),
    ...ComputeOutputResourceRef.fields,
    ...FileClaimFields,
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    kind: Schema.Literal("environment-file-exact"),
    ...FileClaimFields,
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    kind: Schema.Literal("environment-html-document"),
    baseDirectory: Schema.String,
    entryFileName: Schema.String,
    expiresAt: Schema.Number,
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    kind: Schema.Literal("chat-image"),
    chatImageId: Schema.String,
    fileName: Schema.String,
    download: Schema.optionalKey(Schema.Boolean),
    expiresAt: Schema.Number,
  }),
] as const;

export type ScientAssetClaims = (typeof ScientAssetClaimsSchemas)[number]["Type"];
