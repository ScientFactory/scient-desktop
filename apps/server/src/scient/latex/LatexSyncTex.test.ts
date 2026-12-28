// oxlint-disable effecttsgo/node-builtin-import -- The navigation boundary is filesystem-backed.
import * as NodeCrypto from "node:crypto";
import * as NodeZlib from "node:zlib";
import { ArtifactId, ArtifactRevisionId } from "@scientfactory/document-artifacts";
import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import { processOutput } from "./latexProcess.testkit.ts";
import * as ProcessRunner from "../../processRunner.ts";
import * as WorkspaceFileSystem from "../../workspace/WorkspaceFileSystem.ts";
import * as WorkspaceEntries from "../../workspace/WorkspaceEntries.ts";
import * as WorkspacePaths from "../../workspace/WorkspacePaths.ts";
import {
  GeneratedDocumentStore,
  GeneratedDocumentStoreError,
  type ResolvedGeneratedDocumentRevision,
} from "../documentArtifacts/GeneratedDocumentStore.ts";
import { LatexSyncTex, make as makeSyncTex } from "./LatexSyncTex.ts";
import * as SyncTexRuntime from "./SyncTexRuntime.ts";
import {
  collectLatexBuildEvidence,
  decodePublishedLatexBuildEvidence,
  encodePublishedLatexBuildEvidence,
} from "./latexBuildEvidence.ts";
import { filePublicationTestHelper } from "../workspace/fileExchange.testkit.ts";
import { layerKnownWorkspacesAllowAll } from "../workspace/knownWorkspaces.testkit.ts";

const publicationHelper = await filePublicationTestHelper();

const LegacyNavigationMetadataJson = Schema.fromJsonString(
  Schema.Struct({
    schemaVersion: Schema.Literal(1),
    workspaceRoot: Schema.String,
    rootRelativePath: Schema.String,
    compileDirectory: Schema.String,
    outputFileName: Schema.String,
    command: Schema.String,
    binDirectory: Schema.NullOr(Schema.String),
  }),
);
const encodeLegacyNavigationMetadata = Schema.encodeSync(LegacyNavigationMetadataJson);

const environmentId = EnvironmentId.make("environment-latex-synctex-test");
const artifactId = ArtifactId.make("artifact-latex-synctex-test");
const firstRevisionId = ArtifactRevisionId.make("revision-latex-synctex-first");
const secondRevisionId = ArtifactRevisionId.make("revision-latex-synctex-second");
const rootSource = "\\input{chapters/body}";
const sourceRevision = `sha256:${NodeCrypto.createHash("sha256").update("Body").digest("hex")}`;
const rootRevision = `sha256:${NodeCrypto.createHash("sha256").update(rootSource).digest("hex")}`;

const revisionKey = (revisionId: ArtifactRevisionId) => `${artifactId}/${revisionId}`;

const makeHarness = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspaceRoot = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "scient-latex-synctex-workspace-" }),
  );
  const baseDir = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "scient-latex-synctex-state-" }),
  );
  const compileDirectory = workspaceRoot;
  const buildDirectory = path.join(baseDir, "compile");
  yield* fileSystem.makeDirectory(path.join(workspaceRoot, "chapters"), { recursive: true });
  yield* fileSystem.makeDirectory(buildDirectory, { recursive: true });
  const bodyPath = path.join(workspaceRoot, "chapters", "body.tex");
  yield* fileSystem.writeFileString(path.join(workspaceRoot, "main.tex"), rootSource);
  yield* fileSystem.writeFileString(bodyPath, "Body");

  const liveRevisions = yield* Ref.make(new Set<string>([revisionKey(firstRevisionId)]));
  const invocations = yield* Ref.make<ReadonlyArray<ProcessRunner.ProcessRunInput>>([]);
  const navigationOutput = yield* Ref.make<ProcessRunner.ProcessRunOutput | "spawn-error" | null>(
    null,
  );
  const runtimeError = yield* Ref.make<SyncTexRuntime.SyncTexRuntimeError | null>(null);
  const inversePerResultInput = yield* Ref.make(true);
  const mutationEpoch = yield* Ref.make("compiled-epoch");
  const mutationEpochError =
    yield* Ref.make<WorkspaceFileSystem.WorkspaceFileSystemOperationError | null>(null);
  const duringQuery = yield* Ref.make<Effect.Effect<void> | null>(null);
  const inverseInputPath = yield* Ref.make(bodyPath);
  const resolvedRevision = {
    artifact: {},
    path: path.join(baseDir, "unused.pdf"),
    fileName: "main.pdf",
    title: "main.tex",
    revision: { size: 1, mtimeMs: 1 },
  } as ResolvedGeneratedDocumentRevision;

  const revisionIsLive = (revisionId: ArtifactRevisionId) =>
    Ref.get(liveRevisions).pipe(Effect.map((live) => live.has(revisionKey(revisionId))));
  const missingRevision = () =>
    new GeneratedDocumentStoreError({
      operation: "resolve",
      reason: "missing-revision",
      detail: "The revision is gone.",
    });
  const store = GeneratedDocumentStore.of({
    beginProduction: () => Effect.die("unused"),
    publishPdf: () => Effect.die("unused"),
    failProduction: () => Effect.die("unused"),
    abandonProduction: () => Effect.die("unused"),
    getDescriptor: () => Effect.die("unused"),
    resolveRevision: (input) =>
      revisionIsLive(input.revisionId).pipe(
        Effect.flatMap((live) =>
          live ? Effect.succeed(resolvedRevision) : Effect.fail(missingRevision()),
        ),
      ),
    revisionExists: (input) => revisionIsLive(input.revisionId),
    resolveRevisionForAsset: () => Effect.die("unused"),
    retainRevision: () => Effect.void,
    changes: Stream.empty,
  });
  const runner = ProcessRunner.ProcessRunner.of({
    run: (input) =>
      Effect.gen(function* () {
        yield* Ref.update(invocations, (previous) => [...previous, input]);
        const overridden = yield* Ref.get(navigationOutput);
        const mutation = yield* Ref.get(duringQuery);
        if (mutation !== null) yield* mutation;
        if (overridden === "spawn-error") {
          return yield* new ProcessRunner.ProcessSpawnError({
            command: input.command,
            argumentCount: input.args.length,
            cause: new Error("spawn failed"),
          });
        }
        if (overridden !== null) return overridden;
        return input.args[0] === "view"
          ? processOutput(`SyncTeX result begin
Page:2
h:18
v:72
W:9
H:12
SyncTeX result end`)
          : processOutput(`SyncTeX result begin
Input:${yield* Ref.get(inverseInputPath)}
Line:17
Column:4
SyncTeX result end`);
      }),
  });
  const serverEnvironment = ServerEnvironment.ServerEnvironment.of({
    getEnvironmentId: Effect.succeed(environmentId),
    getDescriptor: Effect.die("unused"),
  });
  const runtime = SyncTexRuntime.SyncTexRuntime.of({
    resolve: Ref.get(runtimeError).pipe(
      Effect.flatMap((error) =>
        error === null
          ? Ref.get(inversePerResultInput).pipe(
              Effect.map((supported) => ({
                command: "/bundled/synctex",
                source: "bundled" as const,
                inversePerResultInput: supported,
              })),
            )
          : Effect.fail(error),
      ),
    ),
  });
  const serviceLayer = Layer.effect(LatexSyncTex, makeSyncTex).pipe(
    Layer.provide(Layer.succeed(ProcessRunner.ProcessRunner, runner)),
    Layer.provide(Layer.succeed(SyncTexRuntime.SyncTexRuntime, runtime)),
    Layer.provide(Layer.succeed(GeneratedDocumentStore, store)),
    Layer.provide(Layer.succeed(ServerEnvironment.ServerEnvironment, serverEnvironment)),
    Layer.provideMerge(
      Layer.effect(
        WorkspaceFileSystem.WorkspaceFileSystem,
        Effect.gen(function* () {
          const underlying = yield* WorkspaceFileSystem.WorkspaceFileSystem;
          return WorkspaceFileSystem.WorkspaceFileSystem.of({
            ...underlying,
            getMutationEpoch: () =>
              Ref.get(mutationEpochError).pipe(
                Effect.flatMap((error) =>
                  error === null ? Ref.get(mutationEpoch) : Effect.fail(error),
                ),
              ),
          });
        }),
      ).pipe(
        Layer.provide(
          WorkspaceFileSystem.layer.pipe(
            Layer.provide(layerKnownWorkspacesAllowAll),
            Layer.provide(WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer))),
            Layer.provide(WorkspacePaths.layer),
          ),
        ),
      ),
    ),
    Layer.provideMerge(
      ServerConfig.layerTest(
        workspaceRoot,
        baseDir,
        publicationHelper === undefined ? {} : { filePublicationHelperPath: publicationHelper },
      ),
    ),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer)),
  );

  const publish = (revisionId: ArtifactRevisionId) =>
    Effect.gen(function* () {
      const syncTexPath = path.join(buildDirectory, `main-${revisionId}.synctex.gz`);
      yield* fileSystem.writeFileString(syncTexPath, `index for ${revisionId}`);
      const { evidence } = yield* collectLatexBuildEvidence({
        workspaceRoot,
        rootRelativePath: "main.tex",
        dependencies: ["chapters/body.tex"],
        truncated: false,
        nowEpochMs: 1,
      });
      const evidenceDirectory = path.join(baseDir, "userdata", "latex", "evidence");
      yield* fileSystem.makeDirectory(evidenceDirectory, { recursive: true });
      yield* fileSystem.writeFileString(
        path.join(evidenceDirectory, "fixture.json"),
        encodePublishedLatexBuildEvidence({
          schemaVersion: 1,
          artifactId,
          revisionId,
          evidence,
          mutationEpoch: yield* Ref.get(mutationEpoch),
          sourceRevisions: { "main.tex": rootRevision, "chapters/body.tex": sourceRevision },
        }),
      );
      const service = yield* LatexSyncTex;
      yield* service.publishIndex({
        artifactId,
        revisionId,
        workspaceRoot,
        rootRelativePath: "main.tex",
        compileDirectory,
        syncTexPath,
        evidenceFileName: "fixture.json",
      });
    }).pipe(Effect.provide(serviceLayer));

  const navigationDirectory = (revisionId: ArtifactRevisionId) =>
    path.join(baseDir, "userdata", "latex", "synctex", artifactId, revisionId);

  yield* publish(firstRevisionId);
  const identity = {
    workspaceRoot,
    rootRelativePath: "main.tex",
    artifactId,
    revisionId: firstRevisionId,
  };
  return {
    identity,
    forwardRequest: {
      ...identity,
      sourceRelativePath: "chapters/body.tex",
      sourceRevision,
      line: 17,
    },
    inverseRequest: { ...identity, page: 2, x: 18, y: 72 },
    navigator: LatexSyncTex.pipe(Effect.provide(serviceLayer)),
    fileSystem,
    path,
    workspaceRoot,
    bodyPath,
    compileDirectory,
    baseDir,
    liveRevisions,
    invocations,
    navigationOutput,
    runtimeError,
    inversePerResultInput,
    inverseInputPath,
    mutationEpoch,
    mutationEpochError,
    duringQuery,
    evidencePath: path.join(baseDir, "userdata", "latex", "evidence", "fixture.json"),
    publish,
    navigationDirectory,
    indexExists: (revision: ArtifactRevisionId) => fileSystem.exists(navigationDirectory(revision)),
  };
});

const navigationTest =
  <E, R>(test: () => Effect.gen.Return<void, E, R>) =>
  () =>
    Effect.gen(test).pipe(
      Effect.provide(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer)),
      Effect.scoped,
    );

describe("LatexSyncTex", () => {
  it.effect(
    "publishes an exact-revision index and runs forward and inverse navigation",
    navigationTest(function* () {
      const harness = yield* makeHarness;
      const service = yield* harness.navigator;

      const pdf = harness.path.join(
        harness.navigationDirectory(firstRevisionId),
        "main-revision-latex-synctex-first.pdf",
      );
      expect(yield* harness.fileSystem.exists(pdf)).toBe(true);
      expect((yield* harness.fileSystem.stat(pdf)).size).toBe(0n);

      const forward = yield* service.forward({ ...harness.forwardRequest, column: 4 });
      expect(forward).toEqual({ _tag: "found", page: 2, x: 18, y: 72 });

      const inverse = yield* service.inverse(harness.inverseRequest);
      expect(inverse).toEqual({
        _tag: "found",
        relativePath: "chapters/body.tex",
        sourceRevision,
        line: 17,
        column: 4,
      });

      const invocations = yield* Ref.get(harness.invocations);
      expect(invocations.map((invocation) => invocation.args[0])).toEqual(["view", "edit"]);
      expect(invocations[0]?.args).toEqual([
        "view",
        "-i",
        `17:4:${harness.bodyPath}`,
        "-o",
        expect.stringMatching(/main-revision-latex-synctex-first\.pdf$/u),
        "-d",
        expect.stringMatching(/revision-latex-synctex-first$/u),
      ]);
    }),
  );

  it.effect(
    "maps each page of the build to the source file and line it begins in",
    navigationTest(function* () {
      const harness = yield* makeHarness;
      // A three-page index: one sheet record per page.
      yield* harness.fileSystem.writeFile(
        harness.path.join(
          harness.navigationDirectory(firstRevisionId),
          "main-revision-latex-synctex-first.synctex.gz",
        ),
        NodeZlib.gzipSync("SyncTeX Version:1\n{1\n}1\n{2\n}2\n{3\n}3\n"),
      );
      const request = harness.identity;
      const service = yield* harness.navigator;
      expect(yield* service.pageAnchors(request)).toEqual({
        _tag: "found",
        pageCount: 3,
        anchors: [1, 2, 3].map((page) => ({
          page,
          relativePath: "chapters/body.tex",
          line: 17,
          column: 4,
        })),
        sourceRevisions: { "main.tex": rootRevision, "chapters/body.tex": sourceRevision },
      });
      const invocations = yield* Ref.get(harness.invocations);
      expect(invocations.map((invocation) => invocation.args[2])).toEqual(
        [1, 2, 3].map((page) =>
          expect.stringMatching(new RegExp(`^${page}:300:110:.*first\\.pdf$`, "u")),
        ),
      );

      // Requests that arrive together share one batch.
      yield* Ref.set(harness.invocations, []);
      const together = yield* harness.navigator;
      const [first, second] = yield* Effect.all(
        [together.pageAnchors(request), together.pageAnchors(request)],
        { concurrency: 2 },
      );
      expect(first).toEqual(second);
      expect(yield* Ref.get(harness.invocations)).toHaveLength(3);

      // A build's anchors never change: asking again runs no queries.
      yield* Ref.set(harness.invocations, []);
      expect(yield* service.pageAnchors(request)).toMatchObject({ _tag: "found" });
      expect(yield* Ref.get(harness.invocations)).toEqual([]);

      // Pages beginning in another workspace file carry that file and the
      // revision the build compiled.
      yield* Ref.set(
        harness.inverseInputPath,
        harness.path.join(harness.workspaceRoot, "main.tex"),
      );
      const fresh = yield* harness.navigator;
      expect(yield* fresh.pageAnchors(request)).toMatchObject({
        _tag: "found",
        anchors: [1, 2, 3].map((page) => ({ page, relativePath: "main.tex" })),
      });

      // A failed query never reads as a document without anchors.
      yield* Ref.set(harness.navigationOutput, "spawn-error");
      const failing = yield* harness.navigator;
      expect(yield* failing.pageAnchors(request)).toMatchObject({
        _tag: "unavailable",
        reason: "navigator-failed",
      });
    }),
  );

  it.effect(
    "refuses stale revisions and removes their orphaned index",
    navigationTest(function* () {
      const harness = yield* makeHarness;
      yield* Ref.set(harness.liveRevisions, new Set());
      const service = yield* harness.navigator;

      const result = yield* service.forward({
        ...harness.identity,
        sourceRelativePath: "main.tex",
        sourceRevision: rootRevision,
        line: 1,
      });
      expect(result).toMatchObject({ _tag: "unavailable", reason: "revision-unavailable" });
      expect(yield* harness.indexExists(firstRevisionId)).toBe(false);
    }),
  );

  it.effect(
    "confines forward and inverse source paths to the workspace",
    navigationTest(function* () {
      const harness = yield* makeHarness;
      const service = yield* harness.navigator;

      const forward = yield* service.forward({
        ...harness.identity,
        sourceRelativePath: "../outside.tex",
        sourceRevision,
        line: 1,
      });
      expect(forward).toMatchObject({ _tag: "unavailable", reason: "invalid-source" });
      expect(yield* Ref.get(harness.invocations)).toHaveLength(0);

      yield* Ref.set(harness.inverseInputPath, harness.path.join(harness.baseDir, "outside.tex"));
      const inverse = yield* service.inverse(harness.inverseRequest);
      expect(inverse).toMatchObject({ _tag: "unavailable", reason: "invalid-source" });
    }),
  );

  it.effect(
    "uses the first workspace-contained inverse candidate in helper order",
    navigationTest(function* () {
      const harness = yield* makeHarness;
      const service = yield* harness.navigator;

      yield* Ref.set(
        harness.navigationOutput,
        processOutput(`SyncTeX result begin
Output:main.pdf
Input:${harness.path.join(harness.baseDir, "texmf", "article.cls")}
Line:900
Column:-1
Output:main.pdf
Input:${harness.bodyPath}
Line:51
Column:-1
Output:main.pdf
Input:${harness.bodyPath}
Line:52
Column:-1
SyncTeX result end`),
      );
      expect(
        yield* service.inverse({
          ...harness.identity,
          page: 1,
          x: 100,
          y: 600,
        }),
      ).toEqual({
        _tag: "found",
        relativePath: "chapters/body.tex",
        sourceRevision,
        line: 51,
        column: null,
      });
    }),
  );

  it.effect(
    "refuses an inverse position shared by two compiled source files",
    navigationTest(function* () {
      const harness = yield* makeHarness;
      const service = yield* harness.navigator;
      yield* Ref.set(
        harness.navigationOutput,
        processOutput(`SyncTeX result begin
Output:main.pdf
Input:${harness.bodyPath}
Line:51
Column:-1
Output:main.pdf
Input:${harness.path.join(harness.workspaceRoot, "main.tex")}
Line:20
Column:-1
SyncTeX result end`),
      );
      expect(
        yield* service.inverse({
          ...harness.identity,
          page: 1,
          x: 100,
          y: 600,
        }),
      ).toMatchObject({ _tag: "unavailable", reason: "position-unmapped" });
    }),
  );

  it.effect(
    "keeps single results and refuses multiple results from a legacy helper",
    navigationTest(function* () {
      const harness = yield* makeHarness;
      const service = yield* harness.navigator;
      yield* Ref.set(harness.inversePerResultInput, false);
      expect(yield* service.inverse(harness.inverseRequest)).toMatchObject({
        _tag: "found",
        relativePath: "chapters/body.tex",
      });
      yield* Ref.set(
        harness.navigationOutput,
        processOutput(`SyncTeX result begin
Output:main.pdf
Input:${harness.bodyPath}
Line:51
Column:-1
Output:main.pdf
Input:${harness.bodyPath}
Line:51
Column:-1
SyncTeX result end`),
      );
      expect(yield* service.inverse(harness.inverseRequest)).toMatchObject({
        _tag: "unavailable",
        reason: "position-unmapped",
      });
    }),
  );

  it.effect(
    "declines workspace-local style file matches without asking for a rebuild",
    navigationTest(function* () {
      const harness = yield* makeHarness;
      const service = yield* harness.navigator;
      const style = harness.path.join(harness.workspaceRoot, "local.sty");
      yield* harness.fileSystem.writeFileString(style, "% fixture");
      for (const candidates of [[harness.bodyPath, style], [style, harness.bodyPath], [style]]) {
        const records = candidates.map(
          (path) => `Output:main.pdf\nInput:${path}\nLine:1\nColumn:-1`,
        );
        yield* Ref.set(
          harness.navigationOutput,
          processOutput(["SyncTeX result begin", ...records, "SyncTeX result end"].join("\n")),
        );
        expect(yield* service.inverse(harness.inverseRequest)).toMatchObject({
          _tag: "unavailable",
          reason: "position-unmapped",
        });
      }
    }),
  );

  it.effect(
    "uses the bundled runtime and ignores legacy persisted command paths",
    navigationTest(function* () {
      const harness = yield* makeHarness;
      const service = yield* harness.navigator;

      yield* service.forward(harness.forwardRequest);
      expect((yield* Ref.get(harness.invocations)).at(-1)?.command).toBe("/bundled/synctex");

      // Old indexes cannot prove any compiled source revision, even with a current PDF.
      const navigationDirectory = harness.navigationDirectory(firstRevisionId);
      const outputFileName = "main-revision-latex-synctex-first.pdf";
      yield* harness.fileSystem.writeFileString(
        harness.path.join(navigationDirectory, "navigation.json"),
        `${encodeLegacyNavigationMetadata({
          schemaVersion: 1,
          workspaceRoot: harness.workspaceRoot,
          rootRelativePath: "main.tex",
          compileDirectory: harness.compileDirectory,
          outputFileName,
          command: harness.path.join(harness.baseDir, "outside", "synctex"),
          binDirectory: harness.path.join(harness.baseDir, "outside"),
        })}\n`,
      );
      const legacyResult = yield* service.forward(harness.forwardRequest);
      expect(legacyResult).toMatchObject({ _tag: "unavailable", reason: "index-invalid" });
      expect(yield* Ref.get(harness.invocations)).toHaveLength(1);
    }),
  );

  it.effect(
    "sweeps indexes after the PDF store evicts their revision",
    navigationTest(function* () {
      const harness = yield* makeHarness;
      yield* Ref.set(harness.liveRevisions, new Set([revisionKey(secondRevisionId)]));
      yield* harness.publish(secondRevisionId);

      expect(yield* harness.indexExists(firstRevisionId)).toBe(false);
      expect(yield* harness.indexExists(secondRevisionId)).toBe(true);
    }),
  );

  it.effect(
    "reports each native navigation failure without collapsing its cause",
    navigationTest(function* () {
      const harness = yield* makeHarness;
      const service = yield* harness.navigator;
      const request = harness.forwardRequest;

      for (const [scenario, output, reason] of [
        ["timeout", processOutput({ code: null, timedOut: true }), "query-timed-out"],
        ["exit 2", processOutput({ code: ChildProcessSpawner.ExitCode(2) }), "navigator-failed"],
        ["malformed output", processOutput("not a SyncTeX result"), "position-unmapped"],
        ["spawn error", "spawn-error", "navigator-failed"],
      ] as const) {
        yield* Ref.set(harness.navigationOutput, output);
        expect(yield* service.forward(request), scenario).toMatchObject({
          _tag: "unavailable",
          reason,
        });
      }

      yield* Ref.set(harness.navigationOutput, null);
      yield* Ref.set(
        harness.runtimeError,
        new SyncTexRuntime.SyncTexRuntimeError({
          reason: "damaged",
          detail: "Scient's source-navigation helper failed its integrity check.",
        }),
      );
      expect(yield* service.forward(request)).toMatchObject({
        _tag: "unavailable",
        reason: "navigator-unavailable",
        message: expect.stringContaining("integrity check"),
      });
    }),
  );
  it.effect(
    "rejects externally saved source changes despite a still-live PDF",
    navigationTest(function* () {
      const harness = yield* makeHarness;
      yield* harness.fileSystem.writeFileString(harness.bodyPath, "Inserted line\nBody");
      const service = yield* harness.navigator;
      expect(yield* service.inverse(harness.inverseRequest)).toMatchObject({
        _tag: "unavailable",
        reason: "source-stale",
      });
      expect(yield* Ref.get(harness.invocations)).toEqual([]);
    }),
  );

  it.effect(
    "drops forward and inverse results when their source changes during the query",
    navigationTest(function* () {
      for (const direction of ["forward", "inverse"] as const) {
        const harness = yield* makeHarness;
        yield* Ref.set(
          harness.duringQuery,
          harness.fileSystem.writeFileString(harness.bodyPath, "Inserted\nBody").pipe(Effect.orDie),
        );
        const service = yield* harness.navigator;
        const result =
          direction === "forward"
            ? yield* service.forward(harness.forwardRequest)
            : yield* service.inverse(harness.inverseRequest);
        expect(result, direction).toMatchObject({ _tag: "unavailable", reason: "source-stale" });
        expect((yield* Ref.get(harness.invocations)).map((call) => call.args[0])).toEqual([
          direction === "forward" ? "view" : "edit",
        ]);
      }
    }),
  );

  it.effect(
    "rejects source ABA and replacement receipts even when source bytes match again",
    navigationTest(function* () {
      for (const replacement of ["epoch", "receipt"] as const) {
        const harness = yield* makeHarness;
        const duringQuery =
          replacement === "epoch"
            ? Ref.set(harness.mutationEpoch, "another-source-publication")
            : Effect.gen(function* () {
                const receipt = decodePublishedLatexBuildEvidence(
                  yield* harness.fileSystem.readFileString(harness.evidencePath),
                );
                if (receipt === null) return yield* Effect.die("Missing fixture receipt");
                yield* harness.fileSystem.writeFileString(
                  harness.evidencePath,
                  encodePublishedLatexBuildEvidence({
                    ...receipt,
                    revisionId: secondRevisionId,
                  }),
                );
              }).pipe(Effect.orDie);
        yield* Ref.set(harness.duringQuery, duringQuery);
        const service = yield* harness.navigator;
        expect(yield* service.forward(harness.forwardRequest), replacement).toMatchObject({
          _tag: "unavailable",
          reason: "source-stale",
        });
      }
    }),
  );

  it.effect(
    "does not grant navigation from legacy hash-only evidence",
    navigationTest(function* () {
      const harness = yield* makeHarness;
      const receipt = decodePublishedLatexBuildEvidence(
        yield* harness.fileSystem.readFileString(harness.evidencePath),
      );
      if (receipt === null) return yield* Effect.die("Missing fixture receipt");
      const { sourceRevisions: _unqualified, ...legacy } = receipt;
      yield* harness.fileSystem.writeFileString(
        harness.evidencePath,
        encodePublishedLatexBuildEvidence(legacy),
      );
      const service = yield* harness.navigator;
      expect(yield* service.inverse(harness.inverseRequest)).toMatchObject({
        _tag: "unavailable",
        reason: "source-stale",
      });
      expect(yield* Ref.get(harness.invocations)).toEqual([]);
    }),
  );

  it.effect(
    "refuses navigation when publication proof fails before or during the query",
    navigationTest(function* () {
      for (const phase of ["before", "during"] as const) {
        const harness = yield* makeHarness;
        const failure = Ref.set(
          harness.mutationEpochError,
          new WorkspaceFileSystem.WorkspaceFileSystemOperationError({
            workspaceRoot: harness.workspaceRoot,
            relativePath: ".",
            resolvedPath: harness.workspaceRoot,
            operationPath: harness.workspaceRoot,
            operation: "read",
            cause: new Error("Publication epoch could not be read"),
          }),
        );
        if (phase === "before") yield* failure;
        else yield* Ref.set(harness.duringQuery, failure);
        const service = yield* harness.navigator;
        expect(yield* service.forward(harness.forwardRequest), phase).toMatchObject({
          _tag: "unavailable",
          reason: "source-stale",
        });
        expect((yield* Ref.get(harness.invocations)).map((call) => call.args[0])).toEqual(
          phase === "before" ? [] : ["view"],
        );
      }
    }),
  );
});
