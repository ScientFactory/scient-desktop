import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  DEFAULT_SERVER_SETTINGS,
  ORCHESTRATION_V2_WS_METHODS,
  EnvironmentFilePath,
  ThreadSectionId,
  VcsCheckpointUnavailableError,
  MessageId,
  ORCHESTRATION_WS_METHODS,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  RunId,
  WS_METHODS,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import { assertTrue } from "@effect/vitest/utils";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import {
  turnEvents as transferV2TurnEvents,
  THREAD_ID as transferV2ThreadId,
} from "../benchmarks/TransferBudgetV2Fixture.integration.ts";
import * as VcsProcess from "./vcs/VcsProcess.ts";
import { registerAnalysisRpcTests } from "./scient/analysis/AnalysisRpcServerTests.ts";
import { registerComputeRpcTests } from "./scient/compute/ComputeRpcServerTests.ts";
import { registerMarkdownTransportTests } from "./scient/markdown/MarkdownTransportServerTests.ts";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import { toThreadForkCommand } from "../testkit/ConversationForkCommand.ts";
import { readConversationFork } from "./orchestration-v2/scient-fork/ConversationForkRecords.ts";
import {
  NodeHttpServerTest,
  buildAppUnderTest,
  defaultModelSelection,
  exchangeAccessToken,
  fetchEffect,
  getHttpServerUrl,
  getWsServerUrl,
  seedV2StreamThread,
  withWsRpcClient,
} from "./server.testkit.ts";

it.layer(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer))(
  "server router seam: workspace",
  (it) => {
    // These cases only touch their own temporary folders, so they share one app.
    it.layer(Layer.effectDiscard(buildAppUnderTest()).pipe(Layer.provideMerge(NodeHttpServerTest)))(
      "default app",
      (it) => {
        it.effect.skipIf(!symlinksSupported)("preserves structured workspace rpc failures", () =>
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const workspaceDir = yield* fs.makeTempDirectoryScoped({
              prefix: "t3-ws-workspace-errors-",
            });
            const outsideDir = yield* fs.makeTempDirectoryScoped({
              prefix: "t3-ws-workspace-errors-outside-",
            });
            const outsideFile = path.join(outsideDir, "outside.txt");
            yield* fs.writeFileString(outsideFile, "outside\n");
            yield* fs.symlink(outsideFile, path.join(workspaceDir, "linked-outside.txt"));
            yield* fs.symlink(
              path.join(workspaceDir, "missing-referent.txt"),
              path.join(workspaceDir, "dangling.txt"),
            );

            const invalidWorkspace = path.join(workspaceDir, "missing-workspace");
            const missingBrowseParent = path.join(workspaceDir, "missing-browse");
            const sensitiveQuery = "authorization: Bearer secret-token";
            const wsUrl = yield* getWsServerUrl("/ws");
            const results = yield* Effect.scoped(
              withWsRpcClient(wsUrl, (client) =>
                Effect.all({
                  search: client[WS_METHODS.projectsSearchEntries]({
                    cwd: invalidWorkspace,
                    query: sensitiveQuery,
                    limit: 10,
                  }).pipe(Effect.result),
                  list: client[WS_METHODS.projectsListEntries]({ cwd: invalidWorkspace }).pipe(
                    Effect.result,
                  ),
                  directory: client[WS_METHODS.projectsListDirectory]({
                    cwd: invalidWorkspace,
                    relativeDirectory: "",
                    view: "ordinary",
                  }).pipe(Effect.result),
                  read: client[WS_METHODS.projectsReadFile]({
                    cwd: workspaceDir,
                    relativePath: "missing.txt",
                  }).pipe(Effect.result),
                  missingRootRead: client[WS_METHODS.projectsReadFile]({
                    cwd: invalidWorkspace,
                    relativePath: "missing.txt",
                  }).pipe(Effect.result),
                  nonDirectoryRootRead: client[WS_METHODS.projectsReadFile]({
                    cwd: outsideFile,
                    relativePath: "missing.txt",
                  }).pipe(Effect.result),
                  linkedRead: client[WS_METHODS.projectsReadFile]({
                    cwd: workspaceDir,
                    relativePath: "linked-outside.txt",
                  }).pipe(Effect.result),
                  danglingRead: client[WS_METHODS.projectsReadFile]({
                    cwd: workspaceDir,
                    relativePath: "dangling.txt",
                  }).pipe(Effect.result),
                  browse: client[WS_METHODS.filesystemBrowse]({
                    cwd: workspaceDir,
                    partialPath: "./missing-browse/child",
                  }).pipe(Effect.result),
                }),
              ),
            );

            if (
              results.search._tag !== "Failure" ||
              results.search.failure._tag !== "ProjectSearchEntriesError"
            ) {
              assert.fail("Expected a ProjectSearchEntriesError");
            }
            const searchError = results.search.failure;
            assert.equal(
              searchError.message,
              `Failed to search workspace entries in '${invalidWorkspace}'.`,
            );
            assert.equal(searchError.cwd, invalidWorkspace);
            assert.equal(searchError.queryLength, sensitiveQuery.length);
            assert.notProperty(searchError, "query");
            assert.notInclude(searchError.message, "Bearer");
            assert.notInclude(searchError.message, "secret-token");
            assert.equal(searchError.limit, 10);
            assert.equal(searchError.failure, "workspace_root_not_found");
            assert.equal(searchError.normalizedCwd, invalidWorkspace);
            assert.isDefined(searchError.cause);

            if (
              results.list._tag !== "Failure" ||
              results.list.failure._tag !== "ProjectListEntriesError"
            ) {
              assert.fail("Expected a ProjectListEntriesError");
            }
            const listError = results.list.failure;
            assert.equal(
              listError.message,
              `Failed to list workspace entries in '${invalidWorkspace}'.`,
            );
            assert.equal(listError.cwd, invalidWorkspace);
            assert.equal(listError.failure, "workspace_root_not_found");
            assert.equal(listError.normalizedCwd, invalidWorkspace);
            assert.isDefined(listError.cause);

            if (
              results.directory._tag !== "Failure" ||
              results.directory.failure._tag !== "ProjectListDirectoryError"
            ) {
              assert.fail("Expected a ProjectListDirectoryError");
            }
            const directoryError = results.directory.failure;
            assert.equal(
              directoryError.message,
              `Failed to list workspace directory '' in '${invalidWorkspace}'.`,
            );
            assert.equal(directoryError.failure, "workspace_root_not_found");
            assert.equal(directoryError.resolvedPath, invalidWorkspace);
            assert.isDefined(directoryError.cause);

            if (
              results.read._tag !== "Failure" ||
              results.read.failure._tag !== "ProjectReadFileError"
            ) {
              assert.fail("Expected a ProjectReadFileError");
            }
            const readError = results.read.failure;
            assert.equal(
              readError.message,
              `Failed to read workspace file 'missing.txt' in '${workspaceDir}'.`,
            );
            assert.equal(readError.cwd, workspaceDir);
            assert.equal(readError.relativePath, "missing.txt");
            assert.equal(readError.failure, "operation_failed");
            assert.equal(readError.reason, "not_found");
            assert.equal(readError.currentMissing, true);
            assert.isDefined(readError.cause);

            if (
              results.danglingRead._tag !== "Failure" ||
              results.danglingRead.failure._tag !== "ProjectReadFileError"
            ) {
              assert.fail("Expected a typed dangling-referent read failure");
            }
            assert.equal(results.danglingRead.failure.cwd, workspaceDir);
            assert.equal(results.danglingRead.failure.relativePath, "dangling.txt");
            assert.equal(results.danglingRead.failure.reason, "not_found");
            assert.isUndefined(results.danglingRead.failure.currentMissing);

            if (
              results.missingRootRead._tag !== "Failure" ||
              results.missingRootRead.failure._tag !== "ProjectReadFileError"
            ) {
              assert.fail("Expected a typed missing-root read failure");
            }
            assert.equal(results.missingRootRead.failure.failure, "operation_failed");
            assert.equal(results.missingRootRead.failure.operation, "realpath-workspace-root");
            assert.equal(results.missingRootRead.failure.operationPath, invalidWorkspace);
            assert.equal(results.missingRootRead.failure.reason, "not_found");
            assert.equal(results.missingRootRead.failure.osErrorCode, "ENOENT");
            assert.isUndefined(results.missingRootRead.failure.currentMissing);
            assert.isDefined(results.missingRootRead.failure.cause);

            if (
              results.nonDirectoryRootRead._tag !== "Failure" ||
              results.nonDirectoryRootRead.failure._tag !== "ProjectReadFileError"
            ) {
              assert.fail("Expected a typed non-directory-root read failure");
            }
            assert.equal(results.nonDirectoryRootRead.failure.failure, "operation_failed");
            assert.equal(results.nonDirectoryRootRead.failure.operation, "stat");
            assert.equal(results.nonDirectoryRootRead.failure.operationPath, outsideFile);
            assert.equal(results.nonDirectoryRootRead.failure.osErrorCode, "ENOTDIR");
            assert.isUndefined(results.nonDirectoryRootRead.failure.currentMissing);
            assert.isDefined(results.nonDirectoryRootRead.failure.cause);

            // A symlink leading out of the project is viewable, never editable.
            if (results.linkedRead._tag !== "Success") {
              assert.fail("Expected the symlinked outside file to be readable");
            }
            assert.equal(results.linkedRead.success.relativePath, "linked-outside.txt");
            assert.equal(results.linkedRead.success.contents, "outside\n");
            assert.equal(results.linkedRead.success.readOnly, true);

            if (
              results.browse._tag !== "Failure" ||
              results.browse.failure._tag !== "FilesystemBrowseError"
            ) {
              assert.fail("Expected a FilesystemBrowseError");
            }
            const browseError = results.browse.failure;
            assert.equal(
              browseError.message,
              `Failed to browse filesystem path './missing-browse/child' from '${workspaceDir}'.`,
            );
            assert.equal(browseError.cwd, workspaceDir);
            assert.equal(browseError.partialPath, "./missing-browse/child");
            assert.equal(browseError.failure, "read_directory_failed");
            assert.equal(browseError.parentPath, missingBrowseParent);
            assert.isDefined(browseError.cause);
          }),
        );

        it.effect.skipIf(!symlinksSupported)(
          "opens the file a chat link means over the wire, wherever it lives",
          () =>
            Effect.gen(function* () {
              const fs = yield* FileSystem.FileSystem;
              const path = yield* Path.Path;
              const baseDir = yield* fs.realPath(
                yield* fs.makeTempDirectoryScoped({ prefix: "t3-ws-file-links-" }),
              );
              const workspaceDir = path.join(baseDir, "workspace");
              const outsideDir = path.join(baseDir, "outside");
              yield* fs.makeDirectory(path.join(workspaceDir, "reports/2026"), { recursive: true });
              yield* fs.makeDirectory(path.join(workspaceDir, "data"), { recursive: true });
              yield* fs.makeDirectory(outsideDir, { recursive: true });
              yield* fs.writeFileString(
                path.join(workspaceDir, "reports/2026/summary.md"),
                "inside\n",
              );
              yield* fs.writeFileString(path.join(outsideDir, "notes.md"), "outside\n");
              yield* fs.symlink(
                path.join(outsideDir, "notes.md"),
                path.join(workspaceDir, "data/shared-notes.md"),
              );

              const wsUrl = yield* getWsServerUrl("/ws");
              const link = (linkPath: string) => ({
                workspaceRoot: EnvironmentFilePath.make(workspaceDir),
                path: EnvironmentFilePath.make(linkPath),
              });
              const results = yield* Effect.scoped(
                withWsRpcClient(wsUrl, (client) =>
                  Effect.all({
                    outside: client[WS_METHODS.filesystemResolveFileLink](
                      link("../outside/notes.md"),
                    ),
                    wrongFolder: client[WS_METHODS.filesystemResolveFileLink](
                      link("2026/summary.md"),
                    ),
                    symlinkOnly: client[WS_METHODS.filesystemResolveFileLink](
                      link("shared-notes.md"),
                    ),
                    nothing: client[WS_METHODS.filesystemResolveFileLink](link("reports/none.md")),
                    // The outside file reads the same through every spelling.
                    readClimbing: client[WS_METHODS.projectsReadFile]({
                      cwd: workspaceDir,
                      relativePath: "../outside/notes.md",
                    }),
                    readSymlink: client[WS_METHODS.projectsReadFile]({
                      cwd: workspaceDir,
                      relativePath: "data/shared-notes.md",
                    }),
                    // Writing through the same spellings is still refused.
                    writeClimbing: client[WS_METHODS.projectsWriteFile]({
                      cwd: workspaceDir,
                      relativePath: "../outside/notes.md",
                      contents: "overwritten\n",
                    }).pipe(Effect.result),
                    writeSymlink: client[WS_METHODS.projectsWriteFile]({
                      cwd: workspaceDir,
                      relativePath: "data/shared-notes.md",
                      contents: "overwritten\n",
                    }).pipe(Effect.result),
                  }),
                ),
              );

              const filePath = EnvironmentFilePath.make;
              assert.deepEqual(results.outside, {
                _tag: "literal",
                path: filePath(path.join(outsideDir, "notes.md")),
              });
              assert.deepEqual(results.wrongFolder, {
                _tag: "recovered",
                path: filePath("reports/2026/summary.md"),
                missingPath: filePath(path.join(workspaceDir, "2026/summary.md")),
              });
              assert.deepEqual(results.symlinkOnly, {
                _tag: "recovered",
                path: filePath("data/shared-notes.md"),
                missingPath: filePath(path.join(workspaceDir, "shared-notes.md")),
              });
              assert.equal(results.nothing._tag, "none");
              for (const read of [results.readClimbing, results.readSymlink]) {
                assert.equal(read.contents, "outside\n");
                assert.equal(read.readOnly, true);
              }
              assert.equal(results.readClimbing.revision, results.readSymlink.revision);
              assert.equal(results.writeClimbing._tag, "Failure");
              assert.equal(results.writeSymlink._tag, "Failure");
              assert.equal(
                yield* fs.readFileString(path.join(outsideDir, "notes.md")),
                "outside\n",
              );
            }),
        );

        it.effect(
          "preserves websocket file mutation ownership, file history, and recovery refusal",
          () =>
            Effect.gen(function* () {
              const fs = yield* FileSystem.FileSystem;
              const path = yield* Path.Path;
              const workspaceDir = yield* fs.makeTempDirectoryScoped({
                prefix: "t3-ws-project-write-",
              });

              const wsUrl = yield* getWsServerUrl("/ws");
              yield* Effect.scoped(
                withWsRpcClient(wsUrl, (client) =>
                  Effect.gen(function* () {
                    const input = {
                      cwd: workspaceDir,
                      relativePath: "nested/created.txt",
                      contents: "written-by-rpc",
                      createOnly: true as const,
                      mutationId: "rpc-create",
                    };
                    const created = yield* client[WS_METHODS.projectsWriteFile](input);
                    assert.equal(created.mutationId, input.mutationId);
                    assert.deepEqual(yield* client[WS_METHODS.projectsWriteFile](input), created);
                    const conflict = yield* client[WS_METHODS.projectsWriteFile]({
                      ...input,
                      contents: "must-not-publish",
                    }).pipe(Effect.flip);
                    assert.equal(conflict._tag, "ProjectWriteFileError");
                    if (conflict._tag !== "ProjectWriteFileError")
                      return assert.fail("Expected mutation intent failure");
                    assert.equal(conflict.failure, "mutation_intent_conflict");
                    assert.equal(conflict.mutationId, input.mutationId);
                    assert.equal(
                      yield* fs.readFileString(path.join(workspaceDir, input.relativePath)),
                      input.contents,
                    );

                    const updated = yield* client[WS_METHODS.projectsWriteFile]({
                      cwd: input.cwd,
                      relativePath: input.relativePath,
                      contents: "updated-by-rpc",
                      expectedRevision: created.revision,
                      mutationId: "rpc-update",
                    });
                    const history = yield* client[WS_METHODS.projectsListFileVersions](input);
                    const retained = history.versions.find(
                      (version) => version.revision === created.revision,
                    );
                    assert.isDefined(retained);
                    if (!retained)
                      return assert.fail("Expected the replaced revision in the history");
                    assert.isNull(history.attention);
                    const discarded = yield* client[WS_METHODS.projectsDiscardFileVersion]({
                      ...input,
                      versionId: retained.versionId,
                    });
                    assert.equal(discarded.versionId, retained.versionId);
                    const afterDiscard = yield* client[WS_METHODS.projectsListFileVersions](input);
                    assert.isFalse(
                      afterDiscard.versions.some(
                        (version) => version.versionId === retained.versionId,
                      ),
                    );
                    assert.isNull(afterDiscard.attention);

                    for (const currentRevision of [updated.revision, null]) {
                      const refused = yield* client[WS_METHODS.projectsResolveFileMutation]({
                        ...input,
                        recoveryId: "no-durable-attention",
                        currentRevision,
                        choice: "accept-current",
                      }).pipe(Effect.flip);
                      assert.equal(refused._tag, "ProjectWriteFileError");
                      if (refused._tag !== "ProjectWriteFileError")
                        return assert.fail("Expected typed recovery refusal");
                      // Without the native helper there are no older records to resolve at all.
                      assert.include(
                        ["mutation_intent_conflict", "mutation_unavailable"],
                        refused.failure,
                      );
                      assert.equal(refused.cwd, input.cwd);
                      assert.equal(refused.relativePath, input.relativePath);
                      assert.equal(refused.recoveryId, "no-durable-attention");
                      assert.isUndefined(refused.currentRevision);
                    }
                    assert.equal(
                      yield* fs.readFileString(path.join(workspaceDir, input.relativePath)),
                      "updated-by-rpc",
                    );

                    const renameInput = {
                      cwd: input.cwd,
                      relativePath: input.relativePath,
                      destinationRelativePath: "nested/renamed.txt",
                      expectedRevision: updated.revision,
                      mutationId: "rpc-rename",
                    };
                    const renamed = yield* client[WS_METHODS.projectsRenameFile](renameInput);
                    assert.equal(renamed.mutationId, renameInput.mutationId);
                    assert.deepEqual(
                      yield* client[WS_METHODS.projectsRenameFile](renameInput),
                      renamed,
                    );
                    assert.isFalse(yield* fs.exists(path.join(workspaceDir, input.relativePath)));
                    const absentRefused = yield* client[WS_METHODS.projectsResolveFileMutation]({
                      cwd: input.cwd,
                      relativePath: input.relativePath,
                      recoveryId: "no-durable-attention",
                      currentRevision: null,
                      choice: "accept-current",
                    }).pipe(Effect.flip);
                    assert.equal(absentRefused._tag, "ProjectWriteFileError");
                    if (absentRefused._tag !== "ProjectWriteFileError")
                      return assert.fail("Expected typed absent-path refusal");
                    assert.include(
                      ["mutation_intent_conflict", "mutation_unavailable"],
                      absentRefused.failure,
                    );
                    assert.isUndefined(absentRefused.currentRevision);
                    assert.isFalse(yield* fs.exists(path.join(workspaceDir, input.relativePath)));
                    assert.equal(
                      yield* fs.readFileString(
                        path.join(workspaceDir, renameInput.destinationRelativePath),
                      ),
                      "updated-by-rpc",
                    );
                    const deleteInput = {
                      cwd: input.cwd,
                      relativePath: renameInput.destinationRelativePath,
                      expectedRevision: renamed.revision,
                      mutationId: "rpc-delete",
                    };
                    const deleted = yield* client[WS_METHODS.projectsDeleteFile](deleteInput);
                    assert.equal(deleted.mutationId, deleteInput.mutationId);
                    assert.deepEqual(
                      yield* client[WS_METHODS.projectsDeleteFile](deleteInput),
                      deleted,
                    );
                    assert.isFalse(
                      yield* fs.exists(path.join(workspaceDir, deleteInput.relativePath)),
                    );
                  }),
                ),
              );
            }),
        );

        it.effect("rejects generic Files writes to owner-managed project paths", () =>
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const workspaceDir = yield* fs.makeTempDirectoryScoped({
              prefix: "scient-ws-project-managed-write-",
            });
            const projectFile = path.join(workspaceDir, ".scient", "project.json");
            const aliasFile = path.join(workspaceDir, "managed-alias.json");
            const sourcesDirectory = path.join(workspaceDir, ".scient", "sources");
            const sourcesAlias = path.join(workspaceDir, "managed-directory-alias");
            yield* fs.makeDirectory(path.dirname(projectFile), { recursive: true });
            yield* fs.makeDirectory(sourcesDirectory, { recursive: true });
            yield* fs.writeFileString(projectFile, '{"id":"original"}\n');
            yield* fs.symlink(projectFile, aliasFile);
            yield* fs.symlink(sourcesDirectory, sourcesAlias);

            const wsUrl = yield* getWsServerUrl("/ws");
            const result = yield* Effect.scoped(
              withWsRpcClient(wsUrl, (client) =>
                client[WS_METHODS.projectsWriteFile]({
                  cwd: workspaceDir,
                  relativePath: ".scient/project.json",
                  contents: '{"id":"changed"}\n',
                }),
              ).pipe(Effect.result),
            );

            if (result._tag !== "Failure" || result.failure._tag !== "ProjectWriteFileError") {
              assert.fail("Expected a ProjectWriteFileError");
            }
            assert.equal(result.failure.failure, "read_only_in_files");
            assert.equal(
              result.failure.message,
              "Workspace file '.scient/project.json' is read-only in Files.",
            );
            assert.equal(yield* fs.readFileString(projectFile), '{"id":"original"}\n');

            const aliasRead = yield* Effect.scoped(
              withWsRpcClient(wsUrl, (client) =>
                client[WS_METHODS.projectsReadFile]({
                  cwd: workspaceDir,
                  relativePath: "managed-alias.json",
                }),
              ),
            );
            const aliasWrite = yield* Effect.scoped(
              withWsRpcClient(wsUrl, (client) =>
                client[WS_METHODS.projectsWriteFile]({
                  cwd: workspaceDir,
                  relativePath: "managed-alias.json",
                  contents: '{"id":"changed-through-alias"}\n',
                  expectedRevision: aliasRead.revision,
                }),
              ).pipe(Effect.result),
            );
            if (
              aliasWrite._tag !== "Failure" ||
              aliasWrite.failure._tag !== "ProjectWriteFileError"
            ) {
              assert.fail("Expected a ProjectWriteFileError for a symlink path");
            }
            assert.equal(aliasWrite.failure.failure, "read_only_in_files");
            assert.equal(yield* fs.readFileString(projectFile), '{"id":"original"}\n');

            const aliasCreate = yield* Effect.scoped(
              withWsRpcClient(wsUrl, (client) =>
                client[WS_METHODS.projectsWriteFile]({
                  cwd: workspaceDir,
                  relativePath: "managed-directory-alias/created.json",
                  contents: "{}\n",
                }),
              ).pipe(Effect.result),
            );
            if (
              aliasCreate._tag !== "Failure" ||
              aliasCreate.failure._tag !== "ProjectWriteFileError"
            ) {
              assert.fail("Expected a ProjectWriteFileError for a symlinked directory");
            }
            assert.equal(aliasCreate.failure.failure, "read_only_in_files");
            assert.isTrue(
              Option.isNone(
                yield* fs.stat(path.join(sourcesDirectory, "created.json")).pipe(Effect.option),
              ),
            );
          }),
        );
      },
    );

    const scientRpcHarness = {
      buildAppUnderTest,
      exchangeAccessToken,
      fetchEffect,
      getHttpServerUrl,
      getWsServerUrl,
      withWsRpcClient,
    };
    registerAnalysisRpcTests(it, scientRpcHarness);
    registerComputeRpcTests(it, scientRpcHarness);
    registerMarkdownTransportTests(it, scientRpcHarness);

    it.effect("starts a project clone in the background and blocks threads until it lands", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const parentDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-ws-project-clone-" });
        const destinationPath = path.join(parentDir, "t3code");
        const projectId = ProjectId.make("project-clone-1");
        const cloneGate = yield* Deferred.make<void>();

        const app = yield* buildAppUnderTest({
          layers: {
            sourceControlRepositoryService: {
              prepareClone: (input) =>
                Effect.succeed({
                  destinationPath: input.destinationPath,
                  remoteUrl: input.remoteUrl ?? "",
                  cloneUrl: input.remoteUrl ?? "",
                  repository: null,
                }),
              cloneRepository: (input) =>
                Deferred.await(cloneGate).pipe(
                  Effect.as({
                    cwd: input.destinationPath,
                    remoteUrl: input.remoteUrl ?? "",
                    repository: null,
                  }),
                ),
            },
          },
        });

        const projectEvents = yield* app.v2.events
          .streamApplicationEvents({ afterSequence: 0 })
          .pipe(
            Stream.filter((event) => !("event" in event) && event.aggregateId === projectId),
            Stream.takeUntil(
              (event) =>
                !("event" in event) &&
                event.type === "project.meta-updated" &&
                event.commandId === CommandId.make(`project-clone-done:${projectId}`),
            ),
            Stream.runCollect,
            Effect.forkScoped,
          );
        const wsUrl = yield* getWsServerUrl("/ws");
        yield* Effect.scoped(
          withWsRpcClient(wsUrl, (client) =>
            Effect.gen(function* () {
              const started = yield* client[WS_METHODS.projectCloneStart]({
                projectId,
                title: "t3code",
                createdAt: "2026-01-01T00:00:00.000Z",
                remoteUrl: "git@github.com:octocat/t3code.git",
                destinationPath,
              });
              assert.equal(started.cwd, destinationPath);
              const registered = yield* app.v2.projects.getById(projectId);
              assertTrue(Option.isSome(registered));
              assert.equal(registered.value.workspaceRoot, destinationPath);
              const creation = yield* app.v2.events
                .readApplicationEvents({
                  afterSequence: 0,
                  throughSequence: yield* app.v2.events.latestApplicationSequence,
                })
                .pipe(Stream.runCollect);
              assert.deepEqual(
                creation.flatMap((event) => ("event" in event ? [] : [event.type])),
                ["project.created"],
              );

              const blocked = yield* Effect.flip(
                client[ORCHESTRATION_WS_METHODS.dispatchCommand]({
                  type: "thread.create",
                  commandId: CommandId.make("cmd-thread-create-while-cloning"),
                  threadId: ThreadId.make("thread-while-cloning"),
                  projectId,
                  title: "Draft",
                  modelSelection: {
                    instanceId: ProviderInstanceId.make("codex"),
                    model: "gpt-5-codex",
                  },
                  runtimeMode: "full-access",
                  interactionMode: "default",
                  branch: null,
                  worktreePath: null,
                  createdBy: "user",
                  creationSource: "web",
                }),
              );
              assert.include(String(blocked.message), "still being cloned");

              const snapshots = yield* client[WS_METHODS.subscribeProjectClones]({}).pipe(
                Stream.takeUntil((clones) => clones[0]?.phase === "done"),
                Stream.runCollect,
                Effect.forkChild,
              );
              yield* Effect.yieldNow;
              yield* Deferred.succeed(cloneGate, undefined);
              const lists = yield* Fiber.join(snapshots);
              assert.equal(lists.at(-1)?.[0]?.phase, "done");
              const committed = yield* Fiber.join(projectEvents);
              assert.deepEqual(
                committed.flatMap((event) => ("event" in event ? [] : [event.type])),
                ["project.created", "project.meta-updated"],
              );
              assert.isNull(
                yield* app.v2.threads.getThreadShell(ThreadId.make("thread-while-cloning")),
              );
            }),
          ),
        );
      }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect(
      "dispatches V2 creation, section assignment and exact-boundary forks through the real shared websocket RPC",
      () =>
        Effect.gen(function* () {
          const sectionId = ThreadSectionId.make("section:ws-native");
          const app = yield* buildAppUnderTest({
            layers: {
              serverSettings: {
                withThreadSectionCatalog: (use) =>
                  use({
                    read: Effect.succeed({
                      ...DEFAULT_SERVER_SETTINGS,
                      threadSections: [{ id: sectionId, name: "Native", order: 0 }],
                    }),
                    write: () => Effect.die("Filing must not write the catalog"),
                  }),
              },
            },
          });
          const fs = yield* FileSystem.FileSystem;
          const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "scient-ws-v2-fork-" });
          const projectId = ProjectId.make("transfer-project");
          yield* app.v2.projects.create({
            commandId: CommandId.make("ws-native-fork-project"),
            projectId,
            title: "Native fork project",
            workspaceRoot: cwd,
          });
          const wsUrl = yield* getWsServerUrl("/ws");
          yield* withWsRpcClient(wsUrl, (client) =>
            Effect.gen(function* () {
              yield* client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
                type: "thread.create",
                commandId: CommandId.make("ws-native-create"),
                threadId: transferV2ThreadId,
                projectId,
                title: "Native conversation",
                modelSelection: defaultModelSelection,
                runtimeMode: "full-access",
                interactionMode: "default",
                branch: null,
                worktreePath: null,
                createdBy: "user",
                creationSource: "web",
              });
              yield* client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
                type: "thread.section.set",
                commandId: CommandId.make("ws-native-section"),
                threadId: transferV2ThreadId,
                sectionId,
              });
              assert.equal(
                (yield* app.v2.threads.getThreadProjection(transferV2ThreadId)).thread.sectionId,
                sectionId,
              );
              const events = transferV2TurnEvents(
                ProviderDriverKind.make("codex"),
                0,
                false,
              ).filter(
                (event) =>
                  event.type !== "turn-item.updated" ||
                  event.payload.type === "user_message" ||
                  event.payload.type === "assistant_message",
              );
              yield* app.v2.eventSink.write({ events });
              const options = yield* client[ORCHESTRATION_WS_METHODS.getForkOptions]({
                originThreadId: transferV2ThreadId,
                sourceAssistantMessageId: MessageId.make("assistant-0"),
              });
              assert.isTrue(options.localAvailable);
              const target = ThreadId.make("ws-native-frozen-fork");
              const command = {
                type: "thread.fork" as const,
                commandId: CommandId.make("ws-native-fork"),
                originThreadId: transferV2ThreadId,
                newThreadId: target,
                sourceAssistantMessageId: MessageId.make("assistant-0"),
                workspaceMode: "local" as const,
              };
              const provisioningCursor = yield* app.v2.eventSink.latestSequence();
              const provisioning = yield* app.v2.eventSink
                .stream({
                  threadId: target,
                  afterSequence: provisioningCursor,
                })
                .pipe(
                  Stream.filter((stored) => stored.event.type === "thread.created"),
                  Stream.take(1),
                  Stream.runDrain,
                  Effect.andThen(app.v2.worker.drain()),
                  Effect.forkScoped,
                );
              const accepted = yield* client[ORCHESTRATION_WS_METHODS.dispatchCommand](
                toThreadForkCommand(command),
              );
              yield* Fiber.join(provisioning);
              const fork = yield* app.v2.threads.getThreadProjection(target);
              assert.equal(
                (yield* readConversationFork(app.v2.sql, fork.thread.id))?.status,
                "ready",
              );
              assert.equal(fork.thread.sectionId, sectionId);
              assert.equal(fork.thread.activeProviderThreadId, null);
              assert.equal(fork.thread.historyOrigin, "scient_fork");
              assert.deepEqual(fork.providerSessions, []);
              assert.deepEqual(fork.runtimeRequests, []);
              assert.deepEqual(fork.runs, []);
              assert.deepEqual(
                fork.messages.map((message) => message.role),
                ["user", "assistant"],
              );
              assert.isTrue(
                fork.turnItems.every((item) => item.providerTurnId === null && item.runId === null),
              );
              yield* client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
                type: "thread.delete",
                commandId: CommandId.make("ws-native-delete-source"),
                threadId: transferV2ThreadId,
              });
              const repeated = yield* client[ORCHESTRATION_WS_METHODS.dispatchCommand](
                toThreadForkCommand(command),
              );
              assert.equal(repeated.sequence, accepted.sequence);
              assert.deepEqual(
                (yield* app.v2.threads.getThreadProjection(target)).messages,
                fork.messages,
              );
              const rejected = yield* client[ORCHESTRATION_WS_METHODS.dispatchCommand](
                toThreadForkCommand({
                  ...command,
                  commandId: CommandId.make("ws-native-rejected-fork"),
                  newThreadId: ThreadId.make("ws-native-rejected"),
                }),
              ).pipe(Effect.flip);
              assert.equal(rejected._tag, "OrchestrationV2DispatchCommandError");
              if (rejected._tag === "OrchestrationV2DispatchCommandError")
                assert.equal(rejected.commandDisposition, "rejected");
            }),
          );
        }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect(
      "rejects exact-boundary fork reuse of a deleted identity and preserves its history",
      () =>
        Effect.gen(function* () {
          const app = yield* buildAppUnderTest();
          const fs = yield* FileSystem.FileSystem;
          const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "scient-fork-immutable-id-" });
          yield* app.v2.projects.create({
            commandId: CommandId.make("immutable-fork-project"),
            projectId: ProjectId.make("transfer-project"),
            title: "Immutable fork project",
            workspaceRoot: cwd,
          });
          yield* seedV2StreamThread(app);
          yield* app.v2.eventSink.write({
            events: transferV2TurnEvents(ProviderDriverKind.make("codex"), 0, false).filter(
              (event) =>
                event.type !== "turn-item.updated" ||
                event.payload.type === "user_message" ||
                event.payload.type === "assistant_message",
            ),
          });
          const wsUrl = yield* getWsServerUrl("/ws");
          yield* withWsRpcClient(wsUrl, (client) =>
            Effect.gen(function* () {
              const deletedId = ThreadId.make("immutable-fork-deleted");
              const freshId = ThreadId.make("immutable-fork-fresh");
              const command = {
                type: "thread.fork" as const,
                commandId: CommandId.make("immutable-fork-original"),
                originThreadId: transferV2ThreadId,
                newThreadId: deletedId,
                sourceAssistantMessageId: MessageId.make("assistant-0"),
                workspaceMode: "local" as const,
              };
              const firstProvisionCursor = yield* app.v2.eventSink.latestSequence();
              const firstProvision = yield* app.v2.eventSink
                .stream({
                  threadId: deletedId,
                  afterSequence: firstProvisionCursor,
                })
                .pipe(
                  Stream.filter((stored) => stored.event.type === "thread.created"),
                  Stream.take(1),
                  Stream.runDrain,
                  Effect.andThen(app.v2.worker.drain()),
                  Effect.forkScoped,
                );
              yield* client[ORCHESTRATION_WS_METHODS.dispatchCommand](toThreadForkCommand(command));
              yield* Fiber.join(firstProvision);
              yield* client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
                type: "thread.delete",
                commandId: CommandId.make("immutable-fork-delete"),
                threadId: deletedId,
              });
              const tombstone = yield* app.v2.threads.getThreadProjection(deletedId);
              assert.isNotNull(tombstone.thread.deletedAt);
              assert.lengthOf(tombstone.messages, 2);
              const rejected = yield* client[ORCHESTRATION_WS_METHODS.dispatchCommand](
                toThreadForkCommand({
                  ...command,
                  commandId: CommandId.make("immutable-fork-reuse-rejected"),
                }),
              ).pipe(Effect.flip);
              assert.equal(rejected._tag, "OrchestrationV2DispatchCommandError");
              if (rejected._tag === "OrchestrationV2DispatchCommandError")
                assert.equal(rejected.commandDisposition, "rejected");
              assert.deepEqual(yield* app.v2.threads.getThreadProjection(deletedId), tombstone);
              yield* app.v2.worker.drain();
              const freshProvisionCursor = yield* app.v2.eventSink.latestSequence();
              const freshProvision = yield* app.v2.eventSink
                .stream({
                  threadId: freshId,
                  afterSequence: freshProvisionCursor,
                })
                .pipe(
                  Stream.filter((stored) => stored.event.type === "thread.created"),
                  Stream.take(1),
                  Stream.runDrain,
                  Effect.andThen(app.v2.worker.drain()),
                  Effect.forkScoped,
                );
              yield* client[ORCHESTRATION_WS_METHODS.dispatchCommand](
                toThreadForkCommand({
                  ...command,
                  commandId: CommandId.make("immutable-fork-fresh"),
                  newThreadId: freshId,
                }),
              );
              yield* Fiber.join(freshProvision);
              const fresh = yield* app.v2.threads.getThreadProjection(freshId);
              assert.equal(
                (yield* readConversationFork(app.v2.sql, fresh.thread.id))?.status,
                "ready",
              );
              assert.isNull(fresh.thread.deletedAt);
              assert.deepEqual(
                fresh.messages.map((message) => [message.role, message.text]),
                tombstone.messages.map((message) => [message.role, message.text]),
              );
              // The fresh fork shows the source's history by reference, frozen.
              assert.isTrue(
                fresh.messages.every((message) => message.threadId === transferV2ThreadId),
              );
              assert.isTrue(fresh.turnItems.every((item) => item.threadId === freshId));
              assert.isTrue(
                fresh.visibleTurnItems.every(
                  ({ item }) => item.runId === null && item.providerTurnId === null,
                ),
              );
              assert.deepEqual(fresh.runs, []);
              assert.deepEqual(fresh.providerSessions, []);
              assert.deepEqual(fresh.runtimeRequests, []);
              assert.deepEqual(yield* app.v2.threads.getThreadProjection(deletedId), tombstone);
            }),
          );
        }).pipe(Effect.provide(NodeHttpServerTest)),
    );

    it.effect("real V2 running fork with failing workspace capture, mode=new-worktree", () =>
      Effect.gen(function* () {
        const captures: Array<{ readonly cwd: string; readonly checkpointRef: string }> = [];
        const app = yield* buildAppUnderTest({
          layers: {
            vcsDriver: {
              checkpoints: {
                captureCheckpoint: (input) =>
                  Effect.sync(() => captures.push(input)).pipe(
                    Effect.andThen(
                      Effect.fail(
                        new VcsCheckpointUnavailableError({
                          operation: "fixture.capture",
                          cwd: input.cwd,
                          reason: "path-limit",
                          detail: "Private diagnostic: oversized Git listing",
                        }),
                      ),
                    ),
                  ),
                hasCheckpointRef: () => Effect.die("A running fork must capture its own baseline"),
                // Nothing to copy from, so the capture runs and fails.
                copyCheckpointRefIfUnchanged: () => Effect.succeed(false),
                restoreCheckpoint: () => Effect.die("Rejected capture must not restore a checkout"),
                saveIndex: () => Effect.die("Rejected capture must not save an index"),
                diffCheckpoints: () => Effect.die("Rejected capture must not read a diff"),
                deleteCheckpointRefs: () => Effect.die("Rejected capture must not publish cleanup"),
                listAuthoredPaths: () =>
                  Effect.die("Rejected capture must not list authored paths"),
                // No clean HEAD, so the baseline takes the full capture that fails.
                resolveCleanHead: () => Effect.succeed(null),
                captureHeadCheckpoint: () =>
                  Effect.die("Rejected capture must not record a HEAD checkpoint"),
              },
            },
          },
        });
        const fs = yield* FileSystem.FileSystem;
        const cwd = yield* fs.makeTempDirectoryScoped({
          prefix: "scient-native-capture-failure-",
        });
        const process = yield* VcsProcess.VcsProcess.pipe(Effect.provide(VcsProcess.layer));
        yield* process.run({
          operation: "fixture.git-init",
          command: "git",
          args: ["init", "--quiet"],
          cwd,
        });
        yield* app.v2.projects.create({
          commandId: CommandId.make("capture-project"),
          projectId: ProjectId.make("transfer-project"),
          title: "Capture source",
          workspaceRoot: cwd,
        });
        yield* seedV2StreamThread(app);
        yield* app.v2.eventSink.write({
          events: transferV2TurnEvents(ProviderDriverKind.make("codex"), 0, false).filter(
            (event) => event.type !== "run.updated",
          ),
        });
        const before = yield* app.v2.eventSink.latestSequence();
        const target = ThreadId.make("native-failed-capture-target");
        const dispatch = withWsRpcClient(yield* getWsServerUrl("/ws"), (client) =>
          client[ORCHESTRATION_WS_METHODS.dispatchCommand](
            toThreadForkCommand({
              commandId: CommandId.make("native-failed-capture"),
              originThreadId: transferV2ThreadId,
              newThreadId: target,
              sourceRunningRunId: RunId.make("run-0"),
              workspaceMode: "new-worktree",
            }),
          ),
        );
        const failure = yield* dispatch.pipe(Effect.flip);
        assert.equal(failure._tag, "OrchestrationV2DispatchCommandError");
        if (failure._tag === "OrchestrationV2DispatchCommandError") {
          assert.include(failure.message, "This workspace exceeds the snapshot limits");
          // Git output and workspace paths stay in the server log.
          assert.notInclude(JSON.stringify(failure), "Private diagnostic");
          assert.equal(failure.commandDisposition, "rejected");
        }
        assert.equal(captures.length, 1);
        assert.equal(captures[0]?.cwd, cwd);
        assert.equal(yield* app.v2.eventSink.latestSequence(), before);
        assert.isNull(yield* app.v2.threads.getThreadShell(target));
        assert.equal(
          (yield* app.v2.threads.getThreadProjection(transferV2ThreadId)).runs[0]?.status,
          "running",
        );
      }).pipe(Effect.provide(NodeHttpServerTest)),
    );
  },
);
