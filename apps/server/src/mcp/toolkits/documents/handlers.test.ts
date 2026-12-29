import * as Base64Url from "effect/encoding/Base64Url";
// oxlint-disable effecttsgo/node-builtin-import -- Tests exercise the real project filesystem boundary.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { BindingGeneration, type PdfSourceDescriptor } from "@scientfactory/document-artifacts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import type { OrchestrationThreadShell } from "@t3tools/contracts/scientOrchestrationSnapshot";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { vi } from "vite-plus/test";

import * as AssetSigner from "../../../assets/AssetSigner.ts";
import * as WorkspacePreviewRevisions from "../../../assets/WorkspacePreviewRevisions.ts";
import * as ServerSecretStore from "../../../auth/ServerSecretStore.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ServerConfig from "../../../config.ts";
import * as ProjectFaviconResolver from "../../../project/ProjectFaviconResolver.ts";
import * as T3ProjectFileLoader from "../../../project/T3ProjectFileLoader.ts";
import {
  GeneratedDocumentStore,
  GeneratedDocumentStoreError,
  type GeneratedDocumentProductionHandle,
} from "../../../scient/documentArtifacts/GeneratedDocumentStore.ts";
import {
  WorkspaceAuthorityGeneration,
  WorkspaceAuthorityScopeRevision,
  WorkspaceBindingId,
  type WorkspaceBindingRecordV1,
  WorkspaceBindingResolutionError,
  toSafeWorkspaceBindingDiagnostic,
} from "../../../scient/projectScope/WorkspaceBinding.ts";
import {
  WorkspaceBindingResolver,
  type WorkspaceBindingDiagnosticResolution,
} from "../../../scient/projectScope/WorkspaceBindingResolver.ts";
import { filePublicationTestHelper } from "../../../scient/workspace/fileExchange.testkit.ts";
import * as WorkspacePaths from "../../../workspace/WorkspacePaths.ts";
import * as WorkspaceFileSystem from "../../../workspace/WorkspaceFileSystem.ts";
import * as WorkspaceEntries from "../../../workspace/WorkspaceEntries.ts";
import * as VcsDriverRegistry from "../../../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../../../vcs/VcsProcess.ts";
import * as AgentInvocationContext from "../../../scient/operations/AgentInvocationContext.ts";
import * as DocumentHostBroker from "../../../scient/documents/DocumentHostBroker.ts";
import { buildScientPdfForInvocation, openProjectFileForInvocation } from "./handlers.ts";
import { layerKnownWorkspacesAllowAll } from "../../../scient/workspace/knownWorkspaces.testkit.ts";

const fixtures: string[] = [];
const now = "2026-08-29T08:00:00.000Z";
const environmentId = EnvironmentId.make("environment-html-pdf-test");
const providerInstanceId = ProviderInstanceId.make("codex");
const defaultBuildInput = {
  sourcePath: "documents/report.html",
  outputPath: "outputs/report.pdf",
} as const;

const publicationHelper = await filePublicationTestHelper();
const configLayer = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped({
      prefix: "scient-html-pdf-handler-test-",
    });
    return ServerConfig.layerTest(
      process.cwd(),
      yield* fs.realPath(directory),
      publicationHelper === undefined ? {} : { filePublicationHelperPath: publicationHelper },
    );
  }),
);
const assetLayer = Layer.mergeAll(
  configLayer,
  WorkspaceFileSystem.layer.pipe(
    Layer.provide(layerKnownWorkspacesAllowAll),
    Layer.provide(configLayer),
    Layer.provide(WorkspacePaths.layer),
    Layer.provide(WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer))),
    Layer.provide(VcsDriverRegistry.layer.pipe(Layer.provide(VcsProcess.layer))),
  ),
  WorkspacePaths.layer,
  ProjectFaviconResolver.layer.pipe(
    Layer.provide(WorkspacePaths.layer),
    Layer.provide(T3ProjectFileLoader.layer),
  ),
  WorkspacePreviewRevisions.layer,
  AssetSigner.layer.pipe(
    Layer.provideMerge(ServerSecretStore.layer.pipe(Layer.provide(configLayer))),
  ),
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

async function fixture(prefix: string): Promise<string> {
  const root = await NodeFSP.realpath(
    await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), prefix)),
  );
  fixtures.push(root);
  return root;
}

async function writeHtml(root: string, relativePath = "documents/report.html") {
  const filePath = NodePath.join(root, relativePath);
  await NodeFSP.mkdir(NodePath.dirname(filePath), { recursive: true });
  await NodeFSP.writeFile(filePath, "<!doctype html><title>Report</title><main>Body</main>");
  return filePath;
}

function minimalPdf(marker: string): Uint8Array {
  const stream = `% ${marker}\n`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> /Contents 4 0 R >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
  ];
  let source = "%PDF-1.4\n";
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(source.length);
    source += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = source.length;
  source += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) {
    source += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  source += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n`;
  source += `startxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(source);
}

const source = {
  _tag: "generated-pdf",
  authority: "environment-html-pdf-test",
  logicalDocumentKey: "html-pdf:fixture",
  title: "Rendered report",
  fileName: "Rendered report.pdf",
  capabilities: { canSaveCopy: true, canRevealSource: false },
  artifactId: "artifact-1",
  revisionId: "revision-1",
  bindingGeneration: 1,
  bindingStatus: "current",
  staleReason: null,
  pageCount: 1,
} as PdfSourceDescriptor;

const renderResult = {
  title: "Rendered report",
  sourceUrl: "https://environment.test/api/assets/internal/report.html",
  profile: "document-layout" as const,
  media: "print" as const,
  warnings: ["broken-images"],
  sourceSignals: {
    bodyTextLength: 100,
    imageCount: 1,
    brokenImageCount: 1,
    canvasCount: 0,
    videoCount: 0,
    iframeCount: 0,
    scrollWidth: 900,
    scrollHeight: 1_200,
  },
  blockedRequestCount: 2,
  bytesBase64: Base64Url.encode(minimalPdf("controlled-render")),
};

function makeStore(options?: {
  readonly onPublish?: () => Promise<void>;
  readonly publishError?: GeneratedDocumentStoreError;
}) {
  const handle = {
    logicalDocumentKey: "html-pdf:fixture",
    operationId: "html-pdf-operation",
    producerId: "scient.html-pdf",
    generation: BindingGeneration.make(1),
  } as GeneratedDocumentProductionHandle;
  const beginProduction = vi.fn(() => Effect.succeed(handle));
  const publishPdf = vi.fn(() => {
    if (options?.publishError !== undefined) return Effect.fail(options.publishError);
    if (options?.onPublish !== undefined) {
      return Effect.promise(async () => {
        await options.onPublish?.();
        return source;
      });
    }
    return Effect.succeed(source);
  });
  const abandonProduction = vi.fn(() => Effect.succeed({} as never));
  const failProduction = vi.fn(() => Effect.succeed({} as never));
  const store = GeneratedDocumentStore.of({
    beginProduction,
    publishPdf,
    abandonProduction,
    failProduction,
  } as unknown as GeneratedDocumentStore["Service"]);
  return { store, beginProduction, publishPdf, abandonProduction, failProduction };
}

function makeBroker(options?: {
  readonly onRender?: () => Promise<void>;
  readonly renderResult?: unknown;
  readonly duringRender?: Effect.Effect<
    void,
    WorkspaceFileSystem.WorkspaceFileSystemError | WorkspacePaths.WorkspacePathOutsideRootError,
    WorkspaceFileSystem.WorkspaceFileSystem
  >;
}) {
  const invoke = vi.fn((request: DocumentHostBroker.DocumentHostInvokeInput) =>
    request.operation === "documentPdfRender"
      ? (options?.duringRender ?? Effect.void).pipe(
          Effect.andThen(
            Effect.promise(async () => {
              await options?.onRender?.();
              return options?.renderResult ?? renderResult;
            }),
          ),
        )
      : Effect.succeed({}),
  );
  const broker = DocumentHostBroker.DocumentHostBroker.of({
    invoke,
  } as unknown as DocumentHostBroker.DocumentHostBroker["Service"]);
  return { broker, invoke };
}

const makeProject = (projectId: ProjectId, workspaceRoot: string): OrchestrationProjectShell => ({
  id: projectId,
  title: "PDF project",
  workspaceRoot,
  repositoryIdentity: null,
  defaultModelSelection: null,
  scripts: [],
  createdAt: now,
  updatedAt: now,
});

const makeThread = (input: {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId | null;
  readonly worktreePath?: string | null;
}): OrchestrationThreadShell => ({
  id: input.threadId,
  projectId: input.projectId,
  title: "PDF thread",
  modelSelection: { instanceId: providerInstanceId, model: "gpt-5.6" },
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: input.worktreePath ?? null,
  latestTurn: null,
  createdAt: now,
  updatedAt: now,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  session: null,
  latestUserMessageAt: now,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  hasActionableProposedPlan: false,
  pullRequests: [],
});

const makeQuery = (input: {
  readonly thread: OrchestrationThreadShell | null;
  readonly project: OrchestrationProjectShell | null;
}) => ({
  getThreadShellById: () =>
    Effect.succeed(input.thread === null ? Option.none() : Option.some(input.thread)),
  getProjectShellById: () =>
    Effect.succeed(input.project === null ? Option.none() : Option.some(input.project)),
});

const makeDynamicQuery = (input: {
  readonly thread: (threadId: ThreadId) => OrchestrationThreadShell | null;
  readonly project: (projectId: ProjectId) => OrchestrationProjectShell | null;
}) => ({
  getThreadShellById: (threadId: ThreadId) => {
    const thread = input.thread(threadId);
    return Effect.succeed(thread === null ? Option.none() : Option.some(thread));
  },
  getProjectShellById: (projectId: ProjectId) => {
    const project = input.project(projectId);
    return Effect.succeed(project === null ? Option.none() : Option.some(project));
  },
});

const makeBinding = (input: {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly root: string;
}): WorkspaceBindingRecordV1 => ({
  schemaVersion: 1,
  bindingId: WorkspaceBindingId.make(`binding:${input.threadId}:${input.root}`),
  environmentId,
  hostProjectId: input.projectId,
  canonicalRoot: input.root,
  rootFileSystemIdentity: null,
  scientProjectId: "scient-project-fixture",
  repositoryIdentity: null,
  worktreeIdentity: null,
  lineageBindingId: null,
  trustState: "verified",
  authorityGeneration: WorkspaceAuthorityGeneration.make(1),
  createdAt: now,
  lastVerifiedAt: now,
  supersededBy: null,
});

const makeResolverForQuery = (
  query: ReturnType<typeof makeDynamicQuery>,
): WorkspaceBindingResolver["Service"] => {
  const resolveThread: WorkspaceBindingResolver["Service"]["resolveThread"] = Effect.fn(
    "TestWorkspaceBindingResolver.resolveThread",
  )(function* (threadId) {
    const thread = yield* query.getThreadShellById(threadId).pipe(Effect.orDie);
    if (Option.isNone(thread)) {
      return yield* new WorkspaceBindingResolutionError({
        operation: "resolve-thread",
        kind: "thread-not-found",
      });
    }
    if (thread.value.projectId === null) {
      return yield* new WorkspaceBindingResolutionError({
        operation: "resolve-thread",
        kind: "project-required",
      });
    }
    const project = yield* query.getProjectShellById(thread.value.projectId).pipe(Effect.orDie);
    if (Option.isNone(project)) {
      return yield* new WorkspaceBindingResolutionError({
        operation: "resolve-project",
        kind: "project-not-found",
      });
    }
    return {
      binding: makeBinding({
        threadId,
        projectId: thread.value.projectId,
        root: thread.value.worktreePath ?? project.value.workspaceRoot,
      }),
      relation: "only-binding",
      relatedBindingCount: 0,
      scopeRevision: WorkspaceAuthorityScopeRevision.make(1),
    };
  });

  const assertCurrentThreadScope: WorkspaceBindingResolver["Service"]["assertCurrentThreadScope"] =
    Effect.fn("TestWorkspaceBindingResolver.assertCurrentThreadScope")(function* (input) {
      const current = yield* resolveThread(input.threadId);
      if (
        current.binding.bindingId !== input.bindingId ||
        current.binding.authorityGeneration !== input.authorityGeneration ||
        current.scopeRevision !== input.scopeRevision
      ) {
        return yield* new WorkspaceBindingResolutionError({
          operation: "assert-current-thread-scope",
          kind: "stale-authority",
        });
      }
      return current.binding;
    });

  const diagnosticsForThread: WorkspaceBindingResolver["Service"]["diagnosticsForThread"] = (
    threadId,
  ) =>
    resolveThread(threadId).pipe(
      Effect.map((current): WorkspaceBindingDiagnosticResolution => ({
        binding: toSafeWorkspaceBindingDiagnostic(current.binding),
        relation: current.relation,
        relatedBindingCount: current.relatedBindingCount,
      })),
    );

  return WorkspaceBindingResolver.of({
    resolveWorkspaceRoot: () =>
      Effect.die("UI root resolution is not used by agent document tools"),
    assertCurrentWorkspaceScope: () =>
      Effect.die("UI root revalidation is not used by agent document tools"),
    resolveThread,
    resolveTrustedChild: ({ childThreadId }) => resolveThread(childThreadId),
    assertCurrentThreadScope,
    diagnosticsForThread,
  });
};

const makeInvocation = (
  threadId: ThreadId,
  capabilities: ReadonlySet<AgentInvocationContext.OperationCapability> = new Set([
    "documents:build",
  ]),
) =>
  AgentInvocationContext.AgentInvocationContext.of({
    environmentId,
    threadId,
    providerSessionId: "session-html-pdf-test",
    providerInstanceId,
    capabilities,
    issuedAt: 1,
  });

function runBuild(
  effect: ReturnType<typeof buildScientPdfForInvocation>,
  input: {
    readonly invocation: AgentInvocationContext.AgentInvocationScope;
    readonly query: ReturnType<typeof makeDynamicQuery>;
    readonly resolver?: WorkspaceBindingResolver["Service"];
    readonly store: GeneratedDocumentStore["Service"];
    readonly broker: DocumentHostBroker.DocumentHostBroker["Service"];
  },
) {
  return effect.pipe(
    Effect.provideService(AgentInvocationContext.AgentInvocationContext, input.invocation),
    Effect.provideService(
      WorkspaceBindingResolver,
      input.resolver ?? makeResolverForQuery(input.query),
    ),
    Effect.provideService(GeneratedDocumentStore, input.store),
    Effect.provideService(DocumentHostBroker.DocumentHostBroker, input.broker),
    Effect.provide(
      assetLayer.pipe(
        Layer.provideMerge(
          Layer.mock(Orchestrator.OrchestratorV2)({
            dispatch: () => Effect.succeed({ sequence: 1, storedEvents: [] }),
          }),
        ),
      ),
    ),
  );
}

afterEach(async () => {
  await Promise.all(
    fixtures.splice(0).map((root) => NodeFSP.rm(root, { recursive: true, force: true })),
  );
});

describe("scient_file_open", () => {
  it.effect(
    "presents the workspace file in the requesting thread and verifies the tab receipt",
    () =>
      Effect.gen(function* () {
        const root = yield* Effect.promise(() => fixture("scient-panel-worktree-"));
        const workspace = yield* Effect.promise(() => fixture("scient-panel-project-"));
        const projectId = ProjectId.make("project-panel");
        const threadId = ThreadId.make("thread-panel");
        const query = makeQuery({
          project: makeProject(projectId, workspace),
          thread: makeThread({ threadId, projectId, worktreePath: root }),
        });
        const invocation = makeInvocation(threadId);
        const relativePath = "papers/עברית manuscript.docx";
        const path = NodePath.join(root, relativePath);
        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(NodePath.dirname(path));
          await NodeFSP.writeFile(path, "draft");
          await NodeFSP.symlink(workspace, NodePath.join(root, "outside"), "junction");
          await NodeFSP.writeFile(NodePath.join(workspace, "report.docx"), "other");
        });
        const { broker, invoke } = makeBroker();
        const open = (name: string, host = broker) =>
          openProjectFileForInvocation({ path: name }).pipe(
            Effect.provideService(AgentInvocationContext.AgentInvocationContext, invocation),
            Effect.provideService(WorkspaceBindingResolver, makeResolverForQuery(query)),
            Effect.provideService(DocumentHostBroker.DocumentHostBroker, host),
            Effect.provide(NodeServices.layer),
          );
        for (const invalid of [
          "missing",
          "papers",
          "outside/report.docx",
          "../file",
          NodePath.join(workspace, "report.docx"),
        ]) {
          expect(yield* open(invalid).pipe(Effect.flip)).toMatchObject({
            _tag: "ScientFileOpenError",
          });
        }
        expect(invoke).not.toHaveBeenCalled();
        invoke.mockReturnValueOnce(Effect.succeed({ relativePath }));
        expect(yield* open(path)).toEqual({ path, panel: "selected" });
        expect(invoke).toHaveBeenCalledWith(
          expect.objectContaining({
            scope: invocation,
            operation: "documentFilePresent",
            input: { relativePath },
          }),
        );
        expect(yield* open(relativePath)).toEqual({ path, panel: "unconfirmed" });
        const disconnected = yield* DocumentHostBroker.DocumentHostBroker.pipe(
          Effect.provide(
            DocumentHostBroker.layer.pipe(
              Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
            ),
          ),
        );
        expect(yield* open(relativePath, disconnected)).toEqual({ path, panel: "unconfirmed" });
        expect(yield* Effect.promise(() => NodeFSP.readFile(path, "utf8"))).toBe("draft");
      }),
  );
});

describe("Scient PDF build handler", () => {
  it.effect("builds from the active worktree, publishes controlled evidence, and presents it", () =>
    Effect.gen(function* () {
      const workspaceRoot = yield* Effect.promise(() => fixture("scient-pdf-workspace-"));
      const worktreeRoot = yield* Effect.promise(() => fixture("scient-pdf-worktree-"));
      yield* Effect.promise(() => writeHtml(worktreeRoot));
      const projectId = ProjectId.make("project-html-pdf");
      const threadId = ThreadId.make("thread-html-pdf");
      const query = makeQuery({
        project: makeProject(projectId, workspaceRoot),
        thread: makeThread({ threadId, projectId, worktreePath: worktreeRoot }),
      });
      const store = makeStore();
      const broker = makeBroker();

      const result = yield* runBuild(buildScientPdfForInvocation(defaultBuildInput), {
        invocation: makeInvocation(threadId),
        query,
        store: store.store,
        broker: broker.broker,
      });

      expect(result).toMatchObject({
        sourcePath: "documents/report.html",
        outputPath: "outputs/report.pdf",
        source,
        title: "Rendered report",
        pageCount: 1,
        warnings: ["broken-images", "blocked-external-resources"],
        validation: "structural",
        visualReviewPerformed: false,
      });
      expect(store.beginProduction).toHaveBeenCalledWith(
        expect.objectContaining({ producerId: "scient.html-pdf" }),
      );
      expect(store.publishPdf).toHaveBeenCalledWith(
        expect.objectContaining({
          provenanceKind: "controlled-render",
          validationProfile: "browser-export",
        }),
      );
      expect(broker.invoke).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          operation: "documentPdfRender",
          input: { assetRelativeUrl: expect.stringMatching(/^\/api\/assets\//u) },
        }),
      );
      const renderRequest = broker.invoke.mock.calls[0]?.[0];
      expect(renderRequest?.input).toMatchObject({
        assetRelativeUrl: expect.not.stringContaining(worktreeRoot),
      });
      expect(broker.invoke).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ operation: "documentPdfPresent", input: { source } }),
      );
      expect(store.abandonProduction).not.toHaveBeenCalled();
      expect(store.failProduction).not.toHaveBeenCalled();
      const writtenPdf = yield* Effect.promise(() =>
        NodeFSP.readFile(NodePath.join(worktreeRoot, defaultBuildInput.outputPath)),
      );
      expect(writtenPdf).toEqual(Buffer.from(minimalPdf("controlled-render")));
    }),
  );

  it.effect.each([false, true])(
    "publishes an observed existing PDF and preserves a competing edit during render, changed=%s",
    (changedDuringRender) =>
      Effect.gen(function* () {
        const root = yield* Effect.promise(() => fixture("scient-pdf-native-refusal-"));
        yield* Effect.promise(() => writeHtml(root));
        const outputPath = NodePath.join(root, defaultBuildInput.outputPath);
        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(NodePath.dirname(outputPath), { recursive: true });
          await NodeFSP.writeFile(outputPath, "original PDF");
        });
        const projectId = ProjectId.make("project-pdf-native-refusal");
        const threadId = ThreadId.make("thread-pdf-native-refusal");
        const store = makeStore();
        const result = yield* runBuild(buildScientPdfForInvocation(defaultBuildInput), {
          invocation: makeInvocation(threadId),
          query: makeQuery({
            project: makeProject(projectId, root),
            thread: makeThread({ threadId, projectId }),
          }),
          store: store.store,
          broker: makeBroker(
            changedDuringRender
              ? { onRender: () => NodeFSP.writeFile(outputPath, "outside D") }
              : {},
          ).broker,
        }).pipe(Effect.result);
        if (!changedDuringRender) {
          expect(result._tag).toBe("Success");
          expect(yield* Effect.promise(() => NodeFSP.readFile(outputPath))).toEqual(
            Buffer.from(minimalPdf("controlled-render")),
          );
          return;
        }
        expect(result).toMatchObject({
          _tag: "Failure",
          failure: {
            code: "partial-publication",
            publicationOutcome: "unchanged",
            publishedSource: source,
            outputPath: defaultBuildInput.outputPath,
            mutationId: expect.any(String),
          },
        });
        const current = yield* Effect.promise(() => NodeFSP.readFile(outputPath, "utf8"));
        expect(current).toBe("outside D");
      }),
  );

  it.effect("rejects projectless invocations before rendering", () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() => fixture("scient-pdf-authority-"));
      yield* Effect.promise(() => writeHtml(root));
      const threadId = ThreadId.make("thread-pdf-authority");
      const thread = makeThread({ threadId, projectId: null });
      const query = makeQuery({ project: null, thread });
      const store = makeStore();
      const broker = makeBroker();

      const projectless = yield* runBuild(buildScientPdfForInvocation(defaultBuildInput), {
        invocation: makeInvocation(threadId),
        query,
        store: store.store,
        broker: broker.broker,
      }).pipe(Effect.result);
      expect(projectless).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "ScientPdfBuildToolError", code: "project-required" },
      });
      expect(broker.invoke).not.toHaveBeenCalled();
      expect(store.beginProduction).not.toHaveBeenCalled();
    }),
  );

  it.effect("rejects absolute, traversing, non-HTML, and symlink-escaping sources", () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() => fixture("scient-pdf-paths-"));
      const outside = yield* Effect.promise(() => fixture("scient-pdf-outside-"));
      const outsideHtml = yield* Effect.promise(() => writeHtml(outside, "outside.html"));
      yield* Effect.promise(() => NodeFSP.writeFile(NodePath.join(root, "notes.txt"), "notes"));
      yield* Effect.promise(() => NodeFSP.symlink(outsideHtml, NodePath.join(root, "linked.html")));
      const projectId = ProjectId.make("project-pdf-paths");
      const threadId = ThreadId.make("thread-pdf-paths");
      const query = makeQuery({
        project: makeProject(projectId, root),
        thread: makeThread({ threadId, projectId }),
      });
      const store = makeStore();
      const broker = makeBroker();
      const context = {
        invocation: makeInvocation(threadId),
        query,
        store: store.store,
        broker: broker.broker,
      };

      for (const sourcePath of [
        outsideHtml,
        "../outside.html",
        "notes.txt",
        "linked.html",
        "bad\0report.html",
      ]) {
        const result = yield* runBuild(
          buildScientPdfForInvocation({ ...defaultBuildInput, sourcePath }),
          context,
        ).pipe(Effect.result);
        expect(result).toMatchObject({
          _tag: "Failure",
          failure: { _tag: "ScientPdfBuildToolError", code: "invalid-source-path" },
        });
      }
      expect(broker.invoke).not.toHaveBeenCalled();
      expect(store.beginProduction).not.toHaveBeenCalled();
    }),
  );

  it.effect("accepts absolute paths inside the project and names a missing source's root", () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() => fixture("scient-pdf-absolute-"));
      yield* Effect.promise(() => writeHtml(root));
      // macOS temp folders are /var/… or /tmp/… as agents see them, /private/… once resolved.
      const spelled = root.replace(/^\/private(?=\/(?:var|tmp)\/)/u, "");
      const projectId = ProjectId.make("project-pdf-absolute");
      const threadId = ThreadId.make("thread-pdf-absolute");
      const query = makeQuery({
        project: makeProject(projectId, root),
        thread: makeThread({ threadId, projectId }),
      });
      const store = makeStore();
      const broker = makeBroker();
      const context = {
        invocation: makeInvocation(threadId),
        query,
        store: store.store,
        broker: broker.broker,
      };

      const built = yield* runBuild(
        buildScientPdfForInvocation({
          sourcePath: NodePath.join(spelled, defaultBuildInput.sourcePath),
          outputPath: NodePath.join(spelled, defaultBuildInput.outputPath),
        }),
        context,
      );
      expect(built).toMatchObject(defaultBuildInput);

      const missing = yield* runBuild(
        buildScientPdfForInvocation({ ...defaultBuildInput, sourcePath: "documents/missing.html" }),
        context,
      ).pipe(Effect.flip);
      expect(missing).toMatchObject({ _tag: "ScientPdfBuildToolError", code: "source-not-found" });
      expect(missing.message).toContain(
        `No file at documents/missing.html in this project (${root})`,
      );
    }),
  );

  it.effect("rejects output paths outside the project before rendering", () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() => fixture("scient-pdf-output-paths-"));
      const outside = yield* Effect.promise(() => fixture("scient-pdf-output-outside-"));
      yield* Effect.promise(() => writeHtml(root));
      yield* Effect.promise(() => NodeFSP.symlink(outside, NodePath.join(root, "linked-output")));
      const projectId = ProjectId.make("project-pdf-output-paths");
      const threadId = ThreadId.make("thread-pdf-output-paths");
      const query = makeQuery({
        project: makeProject(projectId, root),
        thread: makeThread({ threadId, projectId }),
      });
      const store = makeStore();
      const broker = makeBroker();
      const context = {
        invocation: makeInvocation(threadId),
        query,
        store: store.store,
        broker: broker.broker,
      };

      for (const outputPath of [
        NodePath.join(outside, "report.pdf"),
        "../report.pdf",
        "outputs/report.html",
        "linked-output/report.pdf",
      ]) {
        const result = yield* runBuild(
          buildScientPdfForInvocation({ ...defaultBuildInput, outputPath }),
          context,
        ).pipe(Effect.result);
        expect(result).toMatchObject({
          _tag: "Failure",
          failure: { _tag: "ScientPdfBuildToolError", code: "invalid-output-path" },
        });
      }
      expect(broker.invoke).not.toHaveBeenCalled();
      expect(store.beginProduction).not.toHaveBeenCalled();
    }),
  );

  it.effect("abandons the attempt if the HTML changes while Chromium is rendering", () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() => fixture("scient-pdf-race-"));
      const htmlPath = yield* Effect.promise(() => writeHtml(root));
      const projectId = ProjectId.make("project-pdf-race");
      const threadId = ThreadId.make("thread-pdf-race");
      const query = makeQuery({
        project: makeProject(projectId, root),
        thread: makeThread({ threadId, projectId }),
      });
      const store = makeStore();
      const broker = makeBroker({
        onRender: () => NodeFSP.appendFile(htmlPath, "<footer>changed</footer>"),
      });

      const result = yield* runBuild(buildScientPdfForInvocation(defaultBuildInput), {
        invocation: makeInvocation(threadId),
        query,
        store: store.store,
        broker: broker.broker,
      }).pipe(Effect.result);

      expect(result).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "ScientPdfBuildToolError", code: "source-changed" },
      });
      expect(store.abandonProduction).toHaveBeenCalledOnce();
      expect(store.publishPdf).not.toHaveBeenCalled();
      expect(broker.invoke).toHaveBeenCalledOnce();
      yield* Effect.promise(async () => {
        await expect(
          NodeFSP.access(NodePath.join(root, defaultBuildInput.outputPath)),
        ).rejects.toBeDefined();
      });
    }),
  );

  it.effect.each(["documents/report.html", "documents/figure.png"])(
    "refuses a PDF after first-party A→B→A mutations of %s",
    (relativePath) =>
      Effect.gen(function* () {
        const root = yield* Effect.promise(() => fixture("scient-pdf-epoch-aba-"));
        yield* Effect.promise(() => writeHtml(root));
        if (relativePath !== defaultBuildInput.sourcePath) {
          yield* Effect.promise(() =>
            NodeFSP.writeFile(NodePath.join(root, relativePath), "asset A"),
          );
        }
        const original = yield* Effect.promise(() =>
          NodeFSP.readFile(NodePath.join(root, relativePath)),
        );
        const projectId = ProjectId.make("project-pdf-epoch-aba");
        const threadId = ThreadId.make("thread-pdf-epoch-aba");
        const store = makeStore();
        const broker = makeBroker({
          duringRender: Effect.gen(function* () {
            const workspace = yield* WorkspaceFileSystem.WorkspaceFileSystem;
            const before = yield* workspace.readFile({ cwd: root, relativePath });
            yield* workspace.deleteFile({
              cwd: root,
              relativePath,
              expectedRevision: before.revision,
              mutationId: "aba-remove-A",
            });
            const changed = yield* workspace.createBinaryFile({
              cwd: root,
              relativePath,
              bytes: new TextEncoder().encode("B"),
              mutationId: "aba-create-B",
            });
            yield* workspace.deleteFile({
              cwd: root,
              relativePath,
              expectedRevision: changed.revision,
              mutationId: "aba-remove-B",
            });
            yield* workspace.createBinaryFile({
              cwd: root,
              relativePath,
              bytes: original,
              mutationId: "aba-restore-A",
            });
          }),
        });
        const result = yield* runBuild(buildScientPdfForInvocation(defaultBuildInput), {
          invocation: makeInvocation(threadId),
          query: makeQuery({
            project: makeProject(projectId, root),
            thread: makeThread({ threadId, projectId }),
          }),
          store: store.store,
          broker: broker.broker,
        }).pipe(Effect.result);
        expect(result).toMatchObject({
          _tag: "Failure",
          failure: { code: "source-changed" },
        });
        expect(store.publishPdf).not.toHaveBeenCalled();
        const restored = yield* Effect.promise(() =>
          NodeFSP.readFile(NodePath.join(root, relativePath)),
        );
        expect(restored).toEqual(original);
        yield* Effect.promise(async () => {
          await expect(
            NodeFSP.access(NodePath.join(root, defaultBuildInput.outputPath)),
          ).rejects.toBeDefined();
        });
      }),
  );

  it.effect("abandons malformed renderer output and marks publication failures", () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() => fixture("scient-pdf-failures-"));
      yield* Effect.promise(() => writeHtml(root));
      const projectId = ProjectId.make("project-pdf-failures");
      const threadId = ThreadId.make("thread-pdf-failures");
      const query = makeQuery({
        project: makeProject(projectId, root),
        thread: makeThread({ threadId, projectId }),
      });

      const malformedStore = makeStore();
      const malformedBroker = makeBroker({ renderResult: { bytesBase64: "%%%" } });
      const malformed = yield* runBuild(buildScientPdfForInvocation(defaultBuildInput), {
        invocation: makeInvocation(threadId),
        query,
        store: malformedStore.store,
        broker: malformedBroker.broker,
      }).pipe(Effect.result);
      expect(malformed).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "ScientPdfBuildToolError", code: "render-failed" },
      });
      expect(malformedStore.abandonProduction).toHaveBeenCalledOnce();

      const publishError = new GeneratedDocumentStoreError({
        operation: "write-revision",
        reason: "filesystem",
        detail: "fixture publication failure",
      });
      const failedStore = makeStore({ publishError });
      const outputPath = NodePath.join(root, defaultBuildInput.outputPath);
      yield* Effect.promise(() => NodeFSP.mkdir(NodePath.dirname(outputPath), { recursive: true }));
      yield* Effect.promise(() => NodeFSP.writeFile(outputPath, "existing output"));
      const publication = yield* runBuild(buildScientPdfForInvocation(defaultBuildInput), {
        invocation: makeInvocation(threadId),
        query,
        store: failedStore.store,
        broker: makeBroker().broker,
      }).pipe(Effect.result);
      expect(publication).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "ScientPdfBuildToolError", code: "publication-failed" },
      });
      expect(failedStore.failProduction).toHaveBeenCalledOnce();
      const unchangedOutput = yield* Effect.promise(() => NodeFSP.readFile(outputPath, "utf8"));
      expect(unchangedOutput).toBe("existing output");
    }),
  );

  it.effect("returns a partial-publication receipt if the project output cannot be accepted", () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() => fixture("scient-pdf-output-race-"));
      yield* Effect.promise(() => writeHtml(root));
      const outputPath = NodePath.join(root, defaultBuildInput.outputPath);
      const projectId = ProjectId.make("project-pdf-output-race");
      const threadId = ThreadId.make("thread-pdf-output-race");
      const query = makeQuery({
        project: makeProject(projectId, root),
        thread: makeThread({ threadId, projectId }),
      });
      const store = makeStore({
        onPublish: async () => {
          await NodeFSP.mkdir(outputPath, { recursive: true });
        },
      });
      const broker = makeBroker();

      const result = yield* runBuild(buildScientPdfForInvocation(defaultBuildInput), {
        invocation: makeInvocation(threadId),
        query,
        store: store.store,
        broker: broker.broker,
      }).pipe(Effect.result);

      expect(result).toMatchObject({
        _tag: "Failure",
        failure: {
          _tag: "ScientPdfBuildToolError",
          code: "partial-publication",
          outputPath: defaultBuildInput.outputPath,
          publishedSource: source,
        },
      });
      expect(store.publishPdf).toHaveBeenCalledOnce();
      expect(store.abandonProduction).not.toHaveBeenCalled();
      expect(store.failProduction).not.toHaveBeenCalled();
      expect(broker.invoke).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ operation: "documentPdfPresent", input: { source } }),
      );
      const outputInfo = yield* Effect.promise(() => NodeFSP.stat(outputPath));
      expect(outputInfo.isDirectory()).toBe(true);
      const outputEntries = yield* Effect.promise(() =>
        NodeFSP.readdir(NodePath.dirname(outputPath)),
      );
      expect(outputEntries).toEqual([NodePath.basename(outputPath)]);
    }),
  );

  it.effect("refuses to follow an output-directory symlink introduced after output planning", () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() => fixture("scient-pdf-output-symlink-root-"));
      const outside = yield* Effect.promise(() => fixture("scient-pdf-output-symlink-outside-"));
      yield* Effect.promise(() => writeHtml(root));
      const outputDirectory = NodePath.join(root, "outputs");
      const displacedDirectory = NodePath.join(root, "outputs-displaced");
      yield* Effect.promise(() => NodeFSP.mkdir(outputDirectory, { recursive: true }));
      const projectId = ProjectId.make("project-pdf-output-symlink-race");
      const threadId = ThreadId.make("thread-pdf-output-symlink-race");
      const query = makeQuery({
        project: makeProject(projectId, root),
        thread: makeThread({ threadId, projectId }),
      });
      const store = makeStore({
        onPublish: async () => {
          await NodeFSP.rename(outputDirectory, displacedDirectory);
          await NodeFSP.symlink(outside, outputDirectory, "dir");
        },
      });
      const broker = makeBroker();

      const result = yield* runBuild(buildScientPdfForInvocation(defaultBuildInput), {
        invocation: makeInvocation(threadId),
        query,
        store: store.store,
        broker: broker.broker,
      }).pipe(Effect.result);

      expect(result).toMatchObject({
        _tag: "Failure",
        failure: {
          _tag: "ScientPdfBuildToolError",
          code: "partial-publication",
          outputPath: defaultBuildInput.outputPath,
          publishedSource: source,
        },
      });
      expect(store.publishPdf).toHaveBeenCalledOnce();
      expect(broker.invoke).toHaveBeenCalledTimes(2);
      yield* Effect.promise(async () => {
        await expect(
          NodeFSP.access(NodePath.join(outside, NodePath.basename(defaultBuildInput.outputPath))),
        ).rejects.toBeDefined();
        await expect(
          NodeFSP.access(
            NodePath.join(displacedDirectory, NodePath.basename(defaultBuildInput.outputPath)),
          ),
        ).rejects.toBeDefined();
      });
    }),
  );

  it.effect("abandons the build when the active worktree changes during rendering", () =>
    Effect.gen(function* () {
      const firstRoot = yield* Effect.promise(() => fixture("scient-pdf-authority-first-"));
      const secondRoot = yield* Effect.promise(() => fixture("scient-pdf-authority-second-"));
      yield* Effect.promise(() => Promise.all([writeHtml(firstRoot), writeHtml(secondRoot)]));
      const projectId = ProjectId.make("project-pdf-authority-switch");
      const threadId = ThreadId.make("thread-pdf-authority-switch");
      let activeThread = makeThread({ threadId, projectId, worktreePath: firstRoot });
      const project = makeProject(projectId, firstRoot);
      const query = makeDynamicQuery({
        thread: (candidate) => (candidate === threadId ? activeThread : null),
        project: (candidate) => (candidate === projectId ? project : null),
      });
      const store = makeStore();
      const broker = makeBroker({
        onRender: async () => {
          activeThread = makeThread({ threadId, projectId, worktreePath: secondRoot });
        },
      });

      const result = yield* runBuild(buildScientPdfForInvocation(defaultBuildInput), {
        invocation: makeInvocation(threadId),
        query,
        store: store.store,
        broker: broker.broker,
      }).pipe(Effect.result);

      expect(result).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "ScientPdfBuildToolError", code: "project-changed" },
      });
      expect(store.beginProduction).toHaveBeenCalledOnce();
      expect(store.abandonProduction).toHaveBeenCalledOnce();
      expect(store.publishPdf).not.toHaveBeenCalled();
      yield* Effect.promise(async () => {
        await expect(
          NodeFSP.access(NodePath.join(firstRoot, defaultBuildInput.outputPath)),
        ).rejects.toBeDefined();
        await expect(
          NodeFSP.access(NodePath.join(secondRoot, defaultBuildInput.outputPath)),
        ).rejects.toBeDefined();
      });
    }),
  );

  it.effect(
    "keeps a published revision but refuses the project write after authority changes",
    () =>
      Effect.gen(function* () {
        const firstRoot = yield* Effect.promise(() => fixture("scient-pdf-publish-first-"));
        const secondRoot = yield* Effect.promise(() => fixture("scient-pdf-publish-second-"));
        yield* Effect.promise(() => Promise.all([writeHtml(firstRoot), writeHtml(secondRoot)]));
        const projectId = ProjectId.make("project-pdf-publish-switch");
        const threadId = ThreadId.make("thread-pdf-publish-switch");
        let activeThread = makeThread({ threadId, projectId, worktreePath: firstRoot });
        const project = makeProject(projectId, firstRoot);
        const query = makeDynamicQuery({
          thread: (candidate) => (candidate === threadId ? activeThread : null),
          project: (candidate) => (candidate === projectId ? project : null),
        });
        const store = makeStore({
          onPublish: async () => {
            activeThread = makeThread({ threadId, projectId, worktreePath: secondRoot });
          },
        });
        const broker = makeBroker();

        const result = yield* runBuild(buildScientPdfForInvocation(defaultBuildInput), {
          invocation: makeInvocation(threadId),
          query,
          store: store.store,
          broker: broker.broker,
        }).pipe(Effect.result);

        expect(result).toMatchObject({
          _tag: "Failure",
          failure: {
            _tag: "ScientPdfBuildToolError",
            code: "partial-publication",
            outputPath: defaultBuildInput.outputPath,
            publishedSource: source,
          },
        });
        expect(store.publishPdf).toHaveBeenCalledOnce();
        expect(store.abandonProduction).not.toHaveBeenCalled();
        expect(store.failProduction).not.toHaveBeenCalled();
        expect(broker.invoke).toHaveBeenCalledTimes(1);
        yield* Effect.promise(async () => {
          await expect(
            NodeFSP.access(NodePath.join(firstRoot, defaultBuildInput.outputPath)),
          ).rejects.toBeDefined();
          await expect(
            NodeFSP.access(NodePath.join(secondRoot, defaultBuildInput.outputPath)),
          ).rejects.toBeDefined();
        });
      }),
  );

  it.effect("keeps two worktrees of one host project on separate write authorities", () =>
    Effect.gen(function* () {
      const firstRoot = yield* Effect.promise(() => fixture("scient-pdf-worktree-one-"));
      const secondRoot = yield* Effect.promise(() => fixture("scient-pdf-worktree-two-"));
      yield* Effect.promise(() => Promise.all([writeHtml(firstRoot), writeHtml(secondRoot)]));
      const projectId = ProjectId.make("project-pdf-two-worktrees");
      const firstThreadId = ThreadId.make("thread-pdf-worktree-one");
      const secondThreadId = ThreadId.make("thread-pdf-worktree-two");
      const project = makeProject(projectId, firstRoot);
      const threads = new Map<ThreadId, OrchestrationThreadShell>([
        [
          firstThreadId,
          makeThread({ threadId: firstThreadId, projectId, worktreePath: firstRoot }),
        ],
        [
          secondThreadId,
          makeThread({ threadId: secondThreadId, projectId, worktreePath: secondRoot }),
        ],
      ]);
      const query = makeDynamicQuery({
        thread: (threadId) => threads.get(threadId) ?? null,
        project: (candidate) => (candidate === projectId ? project : null),
      });
      const firstStore = makeStore();
      const secondStore = makeStore();
      const firstOutput = "outputs/first.pdf";
      const secondOutput = "outputs/second.pdf";

      yield* runBuild(
        buildScientPdfForInvocation({ ...defaultBuildInput, outputPath: firstOutput }),
        {
          invocation: makeInvocation(firstThreadId),
          query,
          store: firstStore.store,
          broker: makeBroker().broker,
        },
      );
      yield* runBuild(
        buildScientPdfForInvocation({ ...defaultBuildInput, outputPath: secondOutput }),
        {
          invocation: makeInvocation(secondThreadId),
          query,
          store: secondStore.store,
          broker: makeBroker().broker,
        },
      );

      yield* Effect.promise(async () => {
        await expect(
          NodeFSP.access(NodePath.join(firstRoot, firstOutput)),
        ).resolves.toBeUndefined();
        await expect(
          NodeFSP.access(NodePath.join(secondRoot, secondOutput)),
        ).resolves.toBeUndefined();
        await expect(NodeFSP.access(NodePath.join(firstRoot, secondOutput))).rejects.toBeDefined();
        await expect(NodeFSP.access(NodePath.join(secondRoot, firstOutput))).rejects.toBeDefined();
      });
    }),
  );
});
