import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ArtifactAuthority,
  ArtifactId,
  ArtifactProducerId,
  ArtifactRevisionId,
  ContentSha256,
  LogicalDocumentKey,
  ProducingOperationId,
} from "@scientfactory/document-artifacts";
import { ComputeProjectId, ComputeSessionId } from "@scientfactory/compute";
import { AssetPreviewTypeValidationError } from "@t3tools/contracts/assets";
import { EnvironmentFilePath } from "@t3tools/contracts/fileOpening";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as AssetSigner from "./AssetSigner.ts";
import * as WorkspacePreviewRevisions from "./WorkspacePreviewRevisions.ts";
import * as NativeAppIconResolver from "./NativeAppIconResolver.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectFaviconResolver from "../project/ProjectFaviconResolver.ts";
import * as T3ProjectFileLoader from "../project/T3ProjectFileLoader.ts";
import * as BuiltInDrivers from "../sourceControl/builtInDrivers.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import { assetFileResponse } from "../http.ts";
import { ASSET_ROUTE_PREFIX, issueAssetUrl, resolveAsset } from "./AssetAccess.ts";

// Scient's asset grants: compute outputs, generated documents, environment files and
// rooted workspace locators.
const layerConfig = ServerConfig.ServerConfig.layerTest(process.cwd(), {
  prefix: "scient-asset-access-test-",
});

const layerTest = Layer.mergeAll(
  NodeHttpPlatform.layer,
  Layer.mock(BuiltInDrivers.SourceControlDrivers)({ kinds: [], loaded: () => [] }),
  Layer.mock(Orchestrator.OrchestratorV2)({ getTurnItem: () => Effect.succeed(null) }),
  layerConfig,
  WorkspacePaths.layer,
  ProjectFaviconResolver.layer.pipe(
    Layer.provide(WorkspacePaths.layer),
    Layer.provide(T3ProjectFileLoader.layer),
  ),
  NativeAppIconResolver.layer.pipe(Layer.provide(layerConfig)),
  AssetSigner.layer.pipe(
    Layer.provideMerge(ServerSecretStore.layer.pipe(Layer.provide(layerConfig))),
  ),
  WorkspacePreviewRevisions.layer,
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

describe("AssetAccess (Scient)", () => {
  it.effect("refuses to sign a compute output it was not asked for", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const outputPath = path.join(config.computeDir, "sessions", "project-1", "held.png");
      yield* fileSystem.makeDirectory(path.dirname(outputPath), { recursive: true });
      yield* fileSystem.writeFileString(outputPath, "PNG");
      const outside = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-asset-compute-outside-",
      });
      const outsidePath = path.join(outside, "elsewhere.png");
      yield* fileSystem.writeFileString(outsidePath, "PNG");
      const resource = {
        _tag: "compute-output" as const,
        projectId: ComputeProjectId.make("project-1"),
        sessionId: ComputeSessionId.make("session-1"),
        executionId: null,
        contentHash: `sha256:${"b".repeat(64)}`,
      };
      const resolved = {
        path: outputPath,
        fileName: "held.png",
        mediaType: "image/png" as const,
        contentHash: resource.contentHash,
        byteLength: 3,
        revision: { size: 3, mtimeMs: null },
      };

      // A resolution for a different image is the wrong image, however well it
      // resolved.
      const mismatched = yield* Effect.flip(
        issueAssetUrl({
          resource,
          computeOutput: { ...resolved, contentHash: `sha256:${"c".repeat(64)}` },
        }),
      );
      expect(mismatched._tag).toBe("AssetComputeOutputNotFoundError");

      // Containment is re-established here, so a caller that resolved a path
      // outside the compute directory cannot borrow this signature for it.
      const escaped = yield* Effect.flip(
        issueAssetUrl({
          resource,
          computeOutput: { ...resolved, path: outsidePath, fileName: "elsewhere.png" },
        }),
      );
      expect(escaped._tag).toBe("AssetComputeOutputNotFoundError");

      // Nothing was signed, so nothing is missing: the same resolution issued
      // honestly still works.
      const issued = yield* issueAssetUrl({ resource, computeOutput: resolved });
      expect(issued.relativeUrl).toContain(ASSET_ROUTE_PREFIX);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.skipIf(!symlinksSupported)(
    "grants draft media symlinks only their supported canonical target",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-draft-symlink-" });
        const root = path.join(directory, "workspace");
        yield* fs.makeDirectory(root);
        const outside = path.join(directory, "outside.mp4");
        const sibling = path.join(directory, "sibling.mp4");
        const secret = path.join(root, "secret.txt");
        const alias = path.join(root, "escape.mp4");
        yield* fs.writeFileString(outside, "outside bytes");
        yield* fs.writeFileString(sibling, "private sibling");
        yield* fs.writeFileString(secret, "private bytes");
        yield* fs.symlink(outside, alias);
        const result = yield* issueAssetUrl({
          resource: { _tag: "draft-workspace-file", cwd: root, path: "escape.mp4" },
          workspaceRoot: root,
        });
        expect(result.sourcePath).toBe("escape.mp4");
        expect(result.fileRevision).toEqual(expect.any(String));
        const suffix = result.relativeUrl.slice(`${ASSET_ROUTE_PREFIX}/`.length);
        const separator = suffix.indexOf("/");
        const token = suffix.slice(0, separator);
        const name = suffix.slice(separator + 1);
        expect(name).toBe("outside.mp4");
        const expected = {
          kind: "file",
          path: yield* fs.realPath(outside),
          mimeType: "video/mp4",
        };
        expect(yield* resolveAsset(token, name)).toMatchObject(expected);
        for (const requestedPath of ["sibling.mp4", "escape.mp4", "../outside.mp4"]) {
          expect(yield* resolveAsset(token, requestedPath)).toBeNull();
        }
        yield* fs.remove(alias);
        yield* fs.symlink(sibling, alias);
        const asset = yield* resolveAsset(token, name);
        expect(asset).toMatchObject(expected);
        if (asset?.kind !== "file") throw new Error("Expected canonical draft media file");
        const response = HttpServerResponse.toWeb(yield* assetFileResponse(asset));
        expect(yield* Effect.promise(() => response.text())).toBe("outside bytes");
        yield* fs.rename(sibling, outside);
        expect(yield* resolveAsset(token, name)).toBeNull();

        yield* fs.symlink(secret, path.join(root, "disguised.wav"));
        const error = yield* issueAssetUrl({
          resource: { _tag: "draft-workspace-file", cwd: root, path: "disguised.wav" },
          workspaceRoot: root,
        }).pipe(Effect.flip);
        expect(error._tag).toBe("AssetPreviewTypeValidationError");
      }).pipe(Effect.provide(layerTest)),
  );

  it.effect("issues a rooted Unicode PDF URL without any thread context", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "scient-rooted-asset-",
      });
      const relativePath = "ילדים/מבואות ילדים/סיכום גיל בעריכת שחר.pdf";
      const pdfPath = path.join(root, relativePath);
      yield* fileSystem.makeDirectory(path.dirname(pdfPath), { recursive: true });
      yield* fileSystem.writeFile(pdfPath, new TextEncoder().encode("%PDF-1.7\n"));

      const result = yield* issueAssetUrl({
        resource: { _tag: "workspace-file", cwd: root, relativePath },
      });
      const suffix = result.relativeUrl.slice(`${ASSET_ROUTE_PREFIX}/`.length);
      const separatorIndex = suffix.indexOf("/");

      expect(result.sourcePath).toBe(relativePath);
      expect(
        yield* resolveAsset(suffix.slice(0, separatorIndex), suffix.slice(separatorIndex + 1)),
      ).toMatchObject({
        kind: "file",
        path: yield* fileSystem.realPath(pdfPath),
        revision: { size: 9 },
      });
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("rejects malformed rooted workspace locators and serves escaping symlinks alone", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "scient-rooted-root-" });
      const outside = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "scient-rooted-outside-",
      });
      const outsidePdf = path.join(outside, "outside.pdf");
      yield* fileSystem.writeFile(outsidePdf, new TextEncoder().encode("%PDF-1.7\n"));
      yield* fileSystem.symlink(outsidePdf, path.join(root, "linked.pdf"));

      const absolutePathError = yield* issueAssetUrl({
        resource: { _tag: "workspace-file", cwd: root, relativePath: outsidePdf },
      }).pipe(Effect.flip);
      const traversalError = yield* issueAssetUrl({
        resource: { _tag: "workspace-file", cwd: root, relativePath: "../outside.pdf" },
      }).pipe(Effect.flip);
      // A symlink leading out of the workspace is viewable, but only as its
      // own exact target: the same capability an absolute media path grants.
      const linked = yield* issueAssetUrl({
        resource: { _tag: "workspace-file", cwd: root, relativePath: "linked.pdf" },
      });

      expect(absolutePathError._tag).toBe("AssetWorkspacePathValidationError");
      expect(traversalError._tag).toBe("AssetWorkspacePathValidationError");
      expect(linked.sourcePath).toBe("linked.pdf");
      expect(linked.relativeUrl.endsWith("/outside.pdf")).toBe(true);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("issues exact renewable URLs for immutable generated PDF revisions", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* ServerConfig.ServerConfig;
      const artifactId = ArtifactId.make("artifact-generated-pdf");
      const revisionId = ArtifactRevisionId.make("revision-generated-pdf");
      const generatedPath = path.join(
        config.documentArtifactsDir,
        "revisions",
        artifactId,
        `${revisionId}.pdf`,
      );
      const bytes = new TextEncoder().encode("%PDF-1.7\ngenerated");
      yield* fileSystem.makeDirectory(path.dirname(generatedPath), { recursive: true });
      yield* fileSystem.writeFile(generatedPath, bytes);
      const info = yield* fileSystem.stat(generatedPath);
      const generatedDocument = {
        artifact: {
          schemaVersion: 1 as const,
          authority: ArtifactAuthority.make("environment-generated-pdf"),
          logicalDocumentKey: LogicalDocumentKey.make("browser-export:generated-pdf"),
          artifactId,
          revisionId,
          contentHash: ContentSha256.make("0".repeat(64)),
          mediaType: "application/pdf" as const,
          byteLength: bytes.byteLength,
          createdAtEpochMs: 1,
          provenance: {
            kind: "browser-export" as const,
            producerId: ArtifactProducerId.make("browser"),
            operationId: ProducingOperationId.make("export-1"),
          },
        },
        path: generatedPath,
        fileName: "Generated report.pdf",
        title: "Generated report",
        revision: {
          size: Number(info.size),
          mtimeMs: Option.match(info.mtime, {
            onNone: () => null,
            onSome: (mtime) => mtime.getTime(),
          }),
        },
      };

      const result = yield* issueAssetUrl({
        resource: {
          _tag: "generated-document",
          authority: generatedDocument.artifact.authority,
          artifactId,
          revisionId,
        },
        generatedDocument,
        generatedDocumentExpiresAtEpochMs: 10_000,
      });
      const suffix = result.relativeUrl.slice(`${ASSET_ROUTE_PREFIX}/`.length);
      const separatorIndex = suffix.indexOf("/");
      const token = suffix.slice(0, separatorIndex);
      const canonicalGeneratedPath = yield* fileSystem.realPath(generatedPath);

      expect(result.expiresAt).toBe(10_000);
      expect(yield* resolveAsset(token, suffix.slice(separatorIndex + 1))).toEqual({
        kind: "file",
        path: canonicalGeneratedPath,
        revision: generatedDocument.revision,
      });
      expect(yield* resolveAsset(token, "another.pdf")).toBeNull();

      const mismatched = yield* issueAssetUrl({
        resource: {
          _tag: "generated-document",
          authority: generatedDocument.artifact.authority,
          artifactId,
          revisionId: ArtifactRevisionId.make("another-revision"),
        },
        generatedDocument,
      }).pipe(Effect.flip);
      expect(mismatched._tag).toBe("AssetGeneratedDocumentNotFoundError");

      const outsidePath = path.join(path.dirname(config.documentArtifactsDir), "outside.pdf");
      yield* fileSystem.writeFile(outsidePath, bytes);
      const outside = yield* issueAssetUrl({
        resource: {
          _tag: "generated-document",
          authority: generatedDocument.artifact.authority,
          artifactId,
          revisionId,
        },
        generatedDocument: { ...generatedDocument, path: outsidePath },
      }).pipe(Effect.flip);
      expect(outside._tag).toBe("AssetGeneratedDocumentNotFoundError");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("issues revision-pinned exact capabilities for arbitrary environment files", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "scient-exact-file-" });
      const filePath = path.join(root, "outside workspace", "figure.png");
      yield* fileSystem.makeDirectory(path.dirname(filePath), { recursive: true });
      yield* fileSystem.writeFile(filePath, new Uint8Array([137, 80, 78, 71]));

      const issued = yield* issueAssetUrl({
        resource: {
          _tag: "environment-file",
          path: EnvironmentFilePath.make(filePath),
          access: "exact",
        },
      });
      const suffix = issued.relativeUrl.slice(`${ASSET_ROUTE_PREFIX}/`.length);
      const separatorIndex = suffix.indexOf("/");
      const resolved = yield* resolveAsset(
        suffix.slice(0, separatorIndex),
        suffix.slice(separatorIndex + 1),
      );

      expect(issued.sourcePath).toBe(yield* fileSystem.realPath(filePath));
      expect(resolved).toMatchObject({
        kind: "file",
        path: yield* fileSystem.realPath(filePath),
        revision: { size: 4 },
      });
      expect(yield* resolveAsset(suffix.slice(0, separatorIndex), "sibling.png")).toBeNull();
      expect(issued.fileRevision).toEqual(expect.any(String));

      const replacementPath = path.join(root, "replacement.png");
      yield* fileSystem.writeFile(replacementPath, new Uint8Array([137, 80, 78, 71]));
      yield* fileSystem.remove(filePath);
      yield* fileSystem.symlink(replacementPath, filePath);
      expect(
        yield* resolveAsset(suffix.slice(0, separatorIndex), suffix.slice(separatorIndex + 1)),
      ).toBeNull();
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("serves an HTML entry and non-hidden local assets without escaping its directory", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "scient-html-file-" });
      const outside = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "scient-html-outside-",
      });
      const htmlPath = path.join(root, "interactive.html");
      const scriptPath = path.join(root, "assets", "interactive.js");
      const dataPath = path.join(root, "data", "measurements.json");
      yield* fileSystem.makeDirectory(path.dirname(scriptPath), { recursive: true });
      yield* fileSystem.makeDirectory(path.dirname(dataPath), { recursive: true });
      yield* fileSystem.writeFileString(htmlPath, '<script src="assets/interactive.js"></script>');
      yield* fileSystem.writeFileString(scriptPath, "document.body.dataset.ready = 'true';");
      yield* fileSystem.writeFileString(dataPath, '{"value":42}');
      yield* fileSystem.writeFileString(path.join(root, ".env"), "SECRET=value");
      const outsidePath = path.join(outside, "secret.txt");
      yield* fileSystem.writeFileString(outsidePath, "secret");
      yield* fileSystem.symlink(outsidePath, path.join(root, "linked-secret.txt"));

      const issued = yield* issueAssetUrl({
        resource: {
          _tag: "environment-file",
          path: EnvironmentFilePath.make(htmlPath),
          access: "html-document",
        },
      });
      const suffix = issued.relativeUrl.slice(`${ASSET_ROUTE_PREFIX}/`.length);
      const separatorIndex = suffix.indexOf("/");
      const token = suffix.slice(0, separatorIndex);

      expect(yield* resolveAsset(token, "interactive.html")).toMatchObject({
        path: yield* fileSystem.realPath(htmlPath),
        cacheControl: "no-store",
      });
      expect(yield* resolveAsset(token, "assets/interactive.js")).toMatchObject({
        path: yield* fileSystem.realPath(scriptPath),
      });
      expect(yield* resolveAsset(token, "data/measurements.json")).toMatchObject({
        path: yield* fileSystem.realPath(dataPath),
      });
      expect(yield* resolveAsset(token, ".env")).toBeNull();
      expect(yield* resolveAsset(token, "../secret.txt")).toBeNull();
      expect(yield* resolveAsset(token, "linked-secret.txt")).toBeNull();
      expect(yield* resolveAsset(`${token}tampered`, "interactive.html")).toBeNull();

      yield* TestClock.adjust("2 hours");
      expect(yield* resolveAsset(token, "interactive.html")).not.toBeNull();
      yield* TestClock.adjust("23 hours");
      expect(yield* resolveAsset(token, "interactive.html")).toBeNull();
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect.skipIf(!symlinksSupported)(
    "rejects HTML document aliases whose canonical target is hidden",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "scient-html-alias-" });
        const htmlPath = path.join(root, "report.html");
        yield* fileSystem.writeFileString(htmlPath, "<!doctype html>");
        yield* fileSystem.writeFileString(path.join(root, "theme.css"), "body {}");
        yield* fileSystem.writeFileString(path.join(root, ".env"), "SECRET=value");
        yield* fileSystem.makeDirectory(path.join(root, ".git"));
        yield* fileSystem.writeFileString(path.join(root, ".git", "config"), "[core]");
        yield* fileSystem.symlink(path.join(root, "theme.css"), path.join(root, "linked.css"));
        yield* fileSystem.symlink(path.join(root, ".env"), path.join(root, "public.css"));
        yield* fileSystem.symlink(path.join(root, ".git"), path.join(root, "vcs"));

        const issued = yield* issueAssetUrl({
          resource: {
            _tag: "environment-file",
            path: EnvironmentFilePath.make(htmlPath),
            access: "html-document",
          },
        });
        const suffix = issued.relativeUrl.slice(`${ASSET_ROUTE_PREFIX}/`.length);
        const token = suffix.slice(0, suffix.indexOf("/"));

        expect(yield* resolveAsset(token, "linked.css")).toMatchObject({
          path: yield* fileSystem.realPath(path.join(root, "theme.css")),
        });
        expect(yield* resolveAsset(token, "public.css")).toBeNull();
        expect(yield* resolveAsset(token, "vcs/config")).toBeNull();
        if (path.sep === "/") {
          yield* fileSystem.writeFileString(path.join(root, "styles\\.min.css"), "body {}");
          yield* fileSystem.symlink(
            path.join(root, "styles\\.min.css"),
            path.join(root, "min.css"),
          );
          expect(yield* resolveAsset(token, "min.css")).not.toBeNull();
        }

        const hiddenEntryPath = path.join(root, ".draft.html");
        yield* fileSystem.writeFileString(hiddenEntryPath, "<!doctype html>");
        const hiddenEntry = yield* issueAssetUrl({
          resource: {
            _tag: "environment-file",
            path: EnvironmentFilePath.make(hiddenEntryPath),
            access: "html-document",
          },
        });
        const hiddenSuffix = hiddenEntry.relativeUrl.slice(`${ASSET_ROUTE_PREFIX}/`.length);
        const hiddenToken = hiddenSuffix.slice(0, hiddenSuffix.indexOf("/"));
        expect(yield* resolveAsset(hiddenToken, ".draft.html")).toMatchObject({
          path: yield* fileSystem.realPath(hiddenEntryPath),
        });
        expect(yield* resolveAsset(hiddenToken, "public.css")).toBeNull();
      }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("honors a shorter internal lifetime for controlled HTML rendering", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "scient-controlled-html-file-",
      });
      const htmlPath = path.join(root, "report.html");
      yield* fileSystem.writeFileString(htmlPath, "<main>Report</main>");

      const issued = yield* issueAssetUrl({
        resource: {
          _tag: "environment-file",
          path: EnvironmentFilePath.make(htmlPath),
          access: "html-document",
        },
        expiresInMs: 2 * 60_000,
      });
      const suffix = issued.relativeUrl.slice(`${ASSET_ROUTE_PREFIX}/`.length);
      const separatorIndex = suffix.indexOf("/");
      const token = suffix.slice(0, separatorIndex);

      expect(yield* resolveAsset(token, "report.html")).not.toBeNull();
      yield* TestClock.adjust("119 seconds");
      expect(yield* resolveAsset(token, "report.html")).not.toBeNull();
      yield* TestClock.adjust("2 seconds");
      expect(yield* resolveAsset(token, "report.html")).toBeNull();
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect("rejects relative paths and non-HTML document grants", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "scient-invalid-file-" });
      const textPath = path.join(root, "notes.txt");
      yield* fileSystem.writeFileString(textPath, "notes");

      const relative = yield* Effect.flip(
        issueAssetUrl({
          resource: {
            _tag: "environment-file",
            path: EnvironmentFilePath.make("notes.txt"),
            access: "exact",
          },
        }),
      );
      expect(relative._tag).toBe("AssetEnvironmentFilePathValidationError");

      const wrongDocumentType = yield* Effect.flip(
        issueAssetUrl({
          resource: {
            _tag: "environment-file",
            path: EnvironmentFilePath.make(textPath),
            access: "html-document",
          },
        }),
      );
      expect(wrongDocumentType._tag).toBe("AssetEnvironmentFilePathValidationError");
    }).pipe(Effect.provide(layerTest), Effect.scoped),
  );

  it.effect(
    "previews Scient document, notebook, font and image files, fragment characters included",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-preview-literal-" });
        const directory = path.join(root, "assets#archive");
        yield* fileSystem.makeDirectory(directory);

        for (const name of [
          "icon#v2.png",
          "report#draft.pdf",
          "report.docx",
          "book.epub",
          "analysis.ipynb",
          "specimen.woff2",
          "image.heic",
        ]) {
          const filePath = path.join(directory, name);
          yield* fileSystem.writeFileString(filePath, "preview fixture");
          const canonicalFile = yield* fileSystem.realPath(filePath);
          const result = yield* issueAssetUrl({
            resource: {
              _tag: "workspace-file",
              threadId: ThreadId.make("thread-1"),
              path: filePath,
            },
            workspaceRoot: root,
          });
          const suffix = result.relativeUrl.slice(`${ASSET_ROUTE_PREFIX}/`.length);
          const token = suffix.slice(0, suffix.indexOf("/"));

          const info = yield* fileSystem.stat(canonicalFile);
          expect(yield* resolveAsset(token, name)).toEqual({
            kind: "file",
            path: canonicalFile,
            ...(name.endsWith(".pdf")
              ? {
                  revision: {
                    size: Number(info.size),
                    mtimeMs: Option.match(info.mtime, {
                      onNone: () => null,
                      onSome: (mtime) => mtime.getTime(),
                    }),
                  },
                }
              : {}),
          });
          if (name.endsWith(".png")) {
            expect(yield* resolveAsset(token, "other.png")).toBeNull();
          }
        }

        const disguisedPath = path.join(root, "image.png#notes.txt");
        yield* fileSystem.writeFileString(disguisedPath, "not an image");
        const error = yield* issueAssetUrl({
          resource: {
            _tag: "workspace-file",
            threadId: ThreadId.make("thread-1"),
            path: disguisedPath,
          },
          workspaceRoot: root,
        }).pipe(Effect.flip);
        expect(error).toBeInstanceOf(AssetPreviewTypeValidationError);
      }).pipe(Effect.provide(layerTest)),
  );
});
