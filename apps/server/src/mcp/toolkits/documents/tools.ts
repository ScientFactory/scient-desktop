import { OrchestratorV2 } from "../../../orchestration-v2/Orchestrator.ts";
import { PdfSourceDescriptor } from "@scientfactory/document-artifacts";
import {
  ScientLatexBuildFailureClass,
  ScientLatexToolchainStatus,
} from "@t3tools/contracts/scientLatex";
import {
  ScientLatexPdfBuildDiagnostic,
  ScientLatexPdfBuildInput,
  ScientLatexPdfBuildResult,
} from "@t3tools/contracts/latexPdfBuild";
import {
  ScientDocumentExportInput,
  ScientDocumentExportResult,
} from "@t3tools/contracts/scientDocumentExport";
import { ScientPdfBuildInput, ScientPdfBuildResult } from "@t3tools/contracts/htmlPdfBuild";
import { FilePathString } from "@t3tools/contracts/baseSchemas";
import { ProjectFilePublicationOutcome } from "@t3tools/contracts/project";
import * as Schema from "effect/Schema";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import { ScientOperation, type OperationDefinition } from "../../ScientOperationTool.ts";

import * as ServerConfig from "../../../config.ts";
import * as ServerSecretStore from "../../../auth/ServerSecretStore.ts";
import * as ProjectFaviconResolver from "../../../project/ProjectFaviconResolver.ts";
import * as GeneratedDocumentStore from "../../../scient/documentArtifacts/GeneratedDocumentStore.ts";
import * as LatexBuildService from "../../../scient/latex/LatexBuildService.ts";
import * as WorkspaceBindingResolver from "../../../scient/projectScope/WorkspaceBindingResolver.ts";
import * as WorkspacePaths from "../../../workspace/WorkspacePaths.ts";
import * as WorkspaceFileSystem from "../../../workspace/WorkspaceFileSystem.ts";
import * as AgentInvocationContext from "../../../scient/operations/AgentInvocationContext.ts";
import * as DocumentHostBroker from "../../../scient/documents/DocumentHostBroker.ts";
import * as DocumentLabRuntime from "../../../scient/documents/DocumentLabRuntime.ts";

const NonEmptyMessage = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isNonEmpty(),
  Schema.isMaxLength(2_048),
);

export class ScientPdfBuildToolError extends Schema.TaggedError<ScientPdfBuildToolError>()(
  "ScientPdfBuildToolError",
  {
    code: Schema.Literals([
      "project-required",
      "project-changed",
      "invalid-source-path",
      "invalid-output-path",
      "source-not-found",
      "source-changed",
      "renderer-unavailable",
      "render-failed",
      "publication-failed",
      "output-write-failed",
      "partial-publication",
    ]),
    message: NonEmptyMessage,
    publishedSource: Schema.optional(PdfSourceDescriptor),
    outputPath: Schema.optional(ScientPdfBuildInput.fields.outputPath),
    publicationOutcome: Schema.optional(ProjectFilePublicationOutcome),
    recoveryId: Schema.optional(Schema.String),
    retainedPaths: Schema.optional(Schema.Array(Schema.String)),
    mutationId: Schema.optional(Schema.String),
  },
) {}

export class ScientDocumentExportToolError extends Schema.TaggedError<ScientDocumentExportToolError>()(
  "ScientDocumentExportToolError",
  {
    code: Schema.Literals([
      "project-required",
      "project-changed",
      "invalid-source-path",
      "invalid-output-path",
      "unsupported-format",
      "source-not-found",
      "source-changed",
      "renderer-unavailable",
      "render-failed",
      "too-large",
      "publication-failed",
      "output-write-failed",
      "partial-publication",
    ]),
    message: NonEmptyMessage,
    publishedSource: Schema.optional(PdfSourceDescriptor),
    outputPath: Schema.optional(ScientDocumentExportInput.fields.outputPath),
    publicationOutcome: Schema.optional(ProjectFilePublicationOutcome),
    recoveryId: Schema.optional(Schema.String),
    retainedPaths: Schema.optional(Schema.Array(Schema.String)),
    mutationId: Schema.optional(Schema.String),
  },
) {}

export class ScientLatexBuildToolError extends Schema.TaggedError<ScientLatexBuildToolError>()(
  "ScientLatexBuildToolError",
  {
    code: Schema.Literals([
      "project-required",
      "project-changed",
      "invalid-source-path",
      "invalid-output-path",
      "source-not-found",
      "toolchain-unavailable",
      "build-failed",
      "build-cancelled",
      "revision-unavailable",
      "output-write-failed",
      "partial-publication",
    ]),
    message: NonEmptyMessage,
    sourcePath: Schema.optional(ScientLatexPdfBuildInput.fields.sourcePath),
    rootSourcePath: Schema.optional(ScientLatexPdfBuildInput.fields.sourcePath),
    outputPath: Schema.optional(ScientLatexPdfBuildInput.fields.outputPath),
    diagnostics: Schema.optional(
      Schema.Array(ScientLatexPdfBuildDiagnostic).check(Schema.isMaxLength(64)),
    ),
    toolchain: Schema.optional(Schema.NullOr(ScientLatexToolchainStatus)),
    /** Why the build failed, for analytics. */
    failureClass: Schema.optional(ScientLatexBuildFailureClass),
    publishedSource: Schema.optional(PdfSourceDescriptor),
    publicationOutcome: Schema.optional(ProjectFilePublicationOutcome),
    recoveryId: Schema.optional(Schema.String),
    retainedPaths: Schema.optional(Schema.Array(Schema.String)),
    mutationId: Schema.optional(Schema.String),
  },
) {}

const sharedDocumentDependencies = [
  OrchestratorV2,
  AgentInvocationContext.AgentInvocationContext,
  DocumentHostBroker.DocumentHostBroker,
  GeneratedDocumentStore.GeneratedDocumentStore,
  WorkspaceBindingResolver.WorkspaceBindingResolver,
  WorkspaceFileSystem.WorkspaceFileSystem,
  FileSystem.FileSystem,
  Path.Path,
];

const htmlDocumentDependencies = [
  ...sharedDocumentDependencies,
  Digest.Digest,
  SecureRandom.SecureRandom,
  ProjectFaviconResolver.ProjectFaviconResolver,
  ServerConfig.ServerConfig,
  ServerSecretStore.ServerSecretStore,
  WorkspacePaths.WorkspacePaths,
  // Asset links map a Windows drive path under WSL with wslpath.
  ChildProcessSpawner.ChildProcessSpawner,
];

const latexDependencies = [...sharedDocumentDependencies, LatexBuildService.LatexBuildService];

const documentOperation = (id: string): OperationDefinition => ({
  id,
  scope: "workspace",
  requiredCapabilities: ["documents:build"],
});

export class ScientFileOpenError extends Schema.TaggedError<ScientFileOpenError>()(
  "ScientFileOpenError",
  { message: Schema.String },
) {}

const ScientFileOpenTool = Tool.make("scient_file_open", {
  description:
    "Show an existing project file in this conversation’s Scient side panel. Use when asked to open or show a file, including Word documents. Reuses an open tab. Confirms tab selection only. If unconfirmed, link the returned path. Skip for reading or editing alone.",
  parameters: Schema.Struct({
    path: FilePathString.check(Schema.isMaxLength(4096)).annotate({
      description: "Path to a file in this project, relative or absolute.",
    }),
  }),
  success: Schema.Struct({
    path: Schema.String,
    panel: Schema.Literals(["selected", "unconfirmed"]),
  }),
  failure: ScientFileOpenError,
  dependencies: [
    AgentInvocationContext.AgentInvocationContext,
    WorkspaceBindingResolver.WorkspaceBindingResolver,
    DocumentHostBroker.DocumentHostBroker,
    FileSystem.FileSystem,
    Path.Path,
  ],
})
  .annotate(Tool.Title, "Open a project file in Scient")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(ScientOperation, documentOperation("documents.file.open"));

const ScientPdfBuildTool = Tool.make("scient_pdf_build", {
  description:
    "Build a project HTML file into a PDF at the project path you give, and open it in Scient. Needs a connected Scient desktop. It does not check how the pages look.",
  parameters: ScientPdfBuildInput,
  success: ScientPdfBuildResult,
  failure: ScientPdfBuildToolError,
  dependencies: htmlDocumentDependencies,
})
  .annotate(Tool.Title, "Build a project HTML document as PDF")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(ScientOperation, documentOperation("documents.html.build"));

const ScientLatexBuildTool = Tool.make("scient_latex_build", {
  description:
    "Build a project LaTeX file into a PDF at the project path you give, and open it in Scient's Split view. Scient finds the main document; pass rootSourcePath when the file belongs to several. Returns compiler diagnostics, and may download missing TeX packages. If the result is in-progress, wait retryAfterMs, then call again with the same paths. It does not check how the pages look.",
  parameters: ScientLatexPdfBuildInput,
  success: ScientLatexPdfBuildResult,
  failure: ScientLatexBuildToolError,
  dependencies: latexDependencies,
})
  .annotate(Tool.Title, "Build a project LaTeX document as PDF")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(ScientOperation, documentOperation("documents.latex.build"));

const ScientDocumentExportTool = Tool.make("scient_document_export", {
  description:
    "Export a project Markdown file to a PDF at the project path you give, and open it in Scient. Missing images become placeholders listed in warnings. Needs a connected Scient desktop. It does not check how the pages look.",
  parameters: ScientDocumentExportInput,
  success: ScientDocumentExportResult,
  failure: ScientDocumentExportToolError,
  dependencies: htmlDocumentDependencies,
})
  .annotate(Tool.Title, "Export a project Markdown document")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(ScientOperation, documentOperation("documents.export"));

const ScientDocumentRuntimeTool = Tool.make("scient_document_runtime", {
  description:
    "Find Python, document helpers and native tool paths when using a Document Lab preview skill. The runtime is available in opted-in development apps for trusted fixtures.",
  parameters: Schema.Record(Schema.String, Schema.Never),
  success: DocumentLabRuntime.DocumentLabRuntimeStatus,
  dependencies: [DocumentLabRuntime.DocumentLabRuntime],
})
  .annotate(Tool.Title, "Find the Document Lab preview runtime")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(ScientOperation, documentOperation("documents.runtime"));

export const ScientDocumentsToolkit = Toolkit.make(
  ScientFileOpenTool,
  ScientPdfBuildTool,
  ScientLatexBuildTool,
  ScientDocumentExportTool,
);

export const ScientDocumentRuntimeToolkit = Toolkit.make(ScientDocumentRuntimeTool);
