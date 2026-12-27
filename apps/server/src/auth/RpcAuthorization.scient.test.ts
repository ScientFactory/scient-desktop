import {
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  type AuthEnvironmentScope,
} from "@t3tools/contracts/auth";
import { CommandId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { EnvironmentFilePath } from "@t3tools/contracts/fileOpening";
import { ProjectMutationError, ProjectWriteFileError } from "@t3tools/contracts/project";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as RpcTest from "effect/rpc/RpcTest";

import * as RpcAuthorization from "./RpcAuthorization.ts";
import { RPC_REQUIRED_SCOPES, requiredScopeForRpcMethod } from "./RpcAuthorization.ts";

describe("Scient RPC authorization scopes", () => {
  it("requires settings permission to manage Words", () => {
    expect(RPC_REQUIRED_SCOPES[WS_METHODS.voiceManageWords]).toBe(AuthSettingsWriteScope);
  });

  it("requires dictation permission to read a project's Words", () => {
    expect(RPC_REQUIRED_SCOPES[WS_METHODS.voiceReadWords]).toBe(AuthOrchestrationOperateScope);
  });

  it("requires settings permission for custom-model setup, removal and paid tests", () => {
    for (const method of [
      WS_METHODS.serverSaveCustomModel,
      WS_METHODS.serverRemoveCustomModel,
      WS_METHODS.serverTestCustomModel,
    ])
      expect(requiredScopeForRpcMethod(method)).toBe(AuthSettingsWriteScope);
  });

  it.effect("authorizes filter option reads without granting source-control writes", () =>
    Effect.gen(function* () {
      const tag = WS_METHODS.pullRequestsFilterOptions;
      const group = WsRpcGroup.omit(
        ...[...WsRpcGroup.requests.keys()].filter(
          (method): method is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof tag> =>
            method !== tag,
        ),
      );
      const accesses: string[] = [];
      const handler = group.toLayerHandler(tag, ({ kind }) =>
        Effect.sync(() => {
          accesses.push(kind);
          return {
            labels: [{ name: "bug", color: null }],
            authors: [],
            references: [],
            truncated: false,
          };
        }),
      );
      const clientWith = (scopes: ReadonlyArray<AuthEnvironmentScope>) =>
        RpcTest.makeClient(group).pipe(
          Effect.provide(Layer.merge(handler, RpcAuthorization.layer(scopes))),
        );
      const input = {
        projectIds: [ProjectId.make("filter-options-project")],
        kind: "labels" as const,
        query: "bug",
      };
      const writer = yield* clientWith([AuthSourceControlWriteScope]);
      expect(yield* writer[tag](input).pipe(Effect.flip)).toMatchObject({
        _tag: "EnvironmentAuthorizationError",
        requiredPermission: AuthOrchestrationReadScope,
      });
      expect(accesses).toEqual([]);

      const reader = yield* clientWith([AuthOrchestrationReadScope]);
      yield* reader[tag](input);
      expect(accesses).toEqual(["labels"]);
    }).pipe(Effect.scoped),
  );

  it("treats file preparation and observation as read-only environment operations", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.filesystemPrepareFileOpen)).toBe(
      AuthFilesystemReadScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.filesystemSubscribeFileChanges)).toBe(
      AuthFilesystemReadScope,
    );
  });

  it("keeps compute inspection and history read-only while lifecycle changes require operate", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.subscribeNotebookFreshRun)).toBe(
      AuthFilesystemReadScope,
    );
    for (const method of [
      WS_METHODS.computeInspectRuntimes,
      WS_METHODS.computeRuntimeInventory,
      WS_METHODS.computeListSessions,
      WS_METHODS.computeGetSession,
      WS_METHODS.computeListExecutions,
      WS_METHODS.computeListOutputs,
      WS_METHODS.subscribeComputeSessions,
    ]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationReadScope);
    }
    for (const method of [
      WS_METHODS.computeVerifyRuntime,
      WS_METHODS.computeStartSession,
      WS_METHODS.computeSubmitExecution,
      WS_METHODS.computeCancelExecution,
      WS_METHODS.computeInterruptSession,
      WS_METHODS.computeRestartSession,
      WS_METHODS.computeStopSession,
      WS_METHODS.computeInspectVariables,
    ]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationOperateScope);
    }
  });

  it("lets readers observe extensions while every extensions change needs settings write", () => {
    for (const method of [
      WS_METHODS.extensionsBrandIcon,
      WS_METHODS.extensionsList,
      WS_METHODS.extensionsSubscribeChanges,
      WS_METHODS.extensionsDiscoverSearch,
      WS_METHODS.extensionsDiscoverCatalog,
      WS_METHODS.extensionsDiscoverEntry,
      WS_METHODS.extensionsProviderStoreSearch,
      WS_METHODS.extensionsProviderStoreEntry,
      WS_METHODS.extensionsDeliveryReceipt,
      WS_METHODS.threadMcpStatusSubscribe,
    ]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationReadScope);
    }
    for (const method of [
      WS_METHODS.extensionsConnectorAdd,
      WS_METHODS.extensionsConnectorStartSignIn,
      WS_METHODS.extensionsConnectorUpdate,
      WS_METHODS.extensionsConnectorRemove,
      WS_METHODS.extensionsConnectorTest,
      WS_METHODS.extensionsPluginInstall,
      WS_METHODS.extensionsPluginRemove,
      WS_METHODS.extensionsPluginSetEnabled,
      WS_METHODS.providerPluginsAct,
    ]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthSettingsWriteScope);
    }
  });
});

describe("retained file recovery authorization", () => {
  const tested = [
    WS_METHODS.projectsListFileVersions,
    WS_METHODS.projectsDiscardFileVersion,
    WS_METHODS.projectsResolveFileMutation,
  ] as const;
  const group = WsRpcGroup.omit(
    ...[...WsRpcGroup.requests.keys()].filter(
      (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, (typeof tested)[number]> =>
        !(tested as ReadonlyArray<string>).includes(tag),
    ),
  );

  it.effect.each(
    [false, true].flatMap((canWrite) =>
      ["current-revision", null].map((currentRevision) => ({ canWrite, currentRevision })),
    ),
  )(
    "preserves evidence until write authority is granted: write=$canWrite, current=$currentRevision",
    ({ canWrite, currentRevision }) =>
      Effect.gen(function* () {
        const input = { cwd: "/workspace", relativePath: "notes.md" };
        const attention = {
          recoveryId: "recovery-1",
          mutationId: "mutation-1",
          retainedPaths: ["/workspace/.scient/retained/one"],
          message: "Review retained publication.",
        };
        let retained = true;
        let unresolved = true;
        const client = yield* RpcTest.makeClient(group).pipe(
          Effect.provide(
            Layer.mergeAll(
              group.toLayerHandler(WS_METHODS.projectsListFileVersions, () =>
                Effect.sync(() => ({
                  versions: retained
                    ? [
                        {
                          versionId: "version-1",
                          mutationId: "mutation-1",
                          retainedPath: attention.retainedPaths[0]!,
                          revision: "retained-revision",
                          byteLength: 7,
                          retainedAt: 123,
                        },
                      ]
                    : [],
                  retainedBytes: retained ? 7 : 0,
                  limitBytes: null,
                  attention: unresolved ? attention : null,
                })),
              ),
              group.toLayerHandler(WS_METHODS.projectsDiscardFileVersion, (request) =>
                Effect.sync(() => {
                  retained = false;
                  return { versionId: request.versionId };
                }),
              ),
              group.toLayerHandler(WS_METHODS.projectsResolveFileMutation, (request) =>
                request.currentRevision !== currentRevision
                  ? Effect.fail(
                      new ProjectWriteFileError({
                        ...input,
                        failure: currentRevision === null ? "target_changed" : "revision_conflict",
                        ...(currentRevision === null ? {} : { currentRevision }),
                        mutationId: "mutation-1",
                        publicationOutcome: "retained-attention",
                        recoveryId: "recovery-1",
                        retainedPaths: attention.retainedPaths,
                      }),
                    )
                  : Effect.sync(() => {
                      unresolved = false;
                      return { recoveryId: request.recoveryId, revision: currentRevision };
                    }),
              ),
              RpcAuthorization.layer(
                canWrite
                  ? [AuthFilesystemReadScope, AuthFilesystemWriteScope]
                  : [AuthFilesystemReadScope],
              ),
            ),
          ),
        );
        expect((yield* client[WS_METHODS.projectsListFileVersions](input)).attention).toEqual(
          attention,
        );
        const discard = yield* client[WS_METHODS.projectsDiscardFileVersion]({
          ...input,
          versionId: "version-1",
        }).pipe(Effect.result);
        const staleResolution = yield* client[WS_METHODS.projectsResolveFileMutation]({
          ...input,
          recoveryId: "recovery-1",
          currentRevision: currentRevision === null ? "reviewed-revision" : null,
          choice: "accept-current",
        }).pipe(Effect.flip);
        if (!canWrite) {
          expect(discard).toMatchObject({
            _tag: "Failure",
            failure: {
              _tag: "EnvironmentAuthorizationError",
              requiredPermission: AuthFilesystemWriteScope,
            },
          });
          expect(staleResolution).toMatchObject({
            _tag: "EnvironmentAuthorizationError",
            requiredPermission: AuthFilesystemWriteScope,
          });
          expect(
            yield* client[WS_METHODS.projectsResolveFileMutation]({
              ...input,
              recoveryId: "recovery-1",
              currentRevision,
              choice: "accept-current",
            }).pipe(Effect.flip),
          ).toMatchObject({
            _tag: "EnvironmentAuthorizationError",
            requiredPermission: AuthFilesystemWriteScope,
          });
          expect(retained).toBe(true);
          expect(unresolved).toBe(true);
        } else {
          expect(discard).toMatchObject({ _tag: "Success", success: { versionId: "version-1" } });
          expect(staleResolution).toMatchObject({
            _tag: "ProjectWriteFileError",
            failure: currentRevision === null ? "target_changed" : "revision_conflict",
            ...(currentRevision === null ? {} : { currentRevision }),
            mutationId: "mutation-1",
            publicationOutcome: "retained-attention",
            recoveryId: "recovery-1",
            retainedPaths: attention.retainedPaths,
          });
          if (currentRevision === null)
            expect(staleResolution).not.toHaveProperty("currentRevision");
          expect((yield* client[WS_METHODS.projectsListFileVersions](input)).attention).toEqual(
            attention,
          );
          expect(
            yield* client[WS_METHODS.projectsResolveFileMutation]({
              ...input,
              recoveryId: "recovery-1",
              currentRevision,
              choice: "accept-current",
            }),
          ).toEqual({ recoveryId: "recovery-1", revision: currentRevision });
          expect((yield* client[WS_METHODS.projectsListFileVersions](input)).attention).toBeNull();
        }
      }).pipe(Effect.scoped),
  );
});

it.effect(
  "does not expand broad orchestration grants into settings, host, file or provider authority",
  () =>
    Effect.gen(function* () {
      const tested = [
        WS_METHODS.serverTestCustomModel,
        WS_METHODS.filesystemPrepareFileOpen,
        WS_METHODS.serverUninstallAcpRegistryManagedBinary,
      ] as const;
      const group = WsRpcGroup.omit(
        ...[...WsRpcGroup.requests.keys()].filter(
          (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, (typeof tested)[number]> =>
            !(tested as ReadonlyArray<string>).includes(tag),
        ),
      );
      const handled: string[] = [];
      const filePath = EnvironmentFilePath.make("/tmp/scient-rpc-scope-fixture.txt");
      const fileResult = {
        canonicalPath: filePath,
        fileName: "scient-rpc-scope-fixture.txt",
        byteLength: 0,
        mtimeMs: null,
        presentation: { kind: "text" as const, mediaType: "text/plain" },
      };
      const handlers = Layer.mergeAll(
        group.toLayerHandler(WS_METHODS.serverTestCustomModel, () =>
          Effect.sync(() => {
            handled.push("paid-model");
            return { revision: 1 };
          }),
        ),
        group.toLayerHandler(WS_METHODS.filesystemPrepareFileOpen, () =>
          Effect.sync(() => {
            handled.push("host-file");
            return fileResult;
          }),
        ),
        group.toLayerHandler(WS_METHODS.serverUninstallAcpRegistryManagedBinary, () =>
          Effect.sync(() => {
            handled.push("provider-remove");
            return { agentId: "fixture-agent", removed: true };
          }),
        ),
      );
      const clientFor = (scopes: readonly AuthEnvironmentScope[]) =>
        RpcTest.makeClient(group).pipe(
          Effect.provide(Layer.mergeAll(handlers, RpcAuthorization.layer(scopes))),
        );
      const modelInput = {
        connectionId: "fixture-connection",
        modelId: "fixture-model",
        instanceId: ProviderInstanceId.make("pi"),
        revision: 1,
      };
      const broad = yield* clientFor([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]);
      const refused = [
        [
          yield* broad[WS_METHODS.serverTestCustomModel](modelInput).pipe(Effect.flip),
          AuthSettingsWriteScope,
          AuthOrchestrationOperateScope,
        ],
        [
          yield* broad[WS_METHODS.filesystemPrepareFileOpen]({ path: filePath }).pipe(Effect.flip),
          AuthFilesystemReadScope,
          AuthOrchestrationReadScope,
        ],
        [
          yield* broad[WS_METHODS.serverUninstallAcpRegistryManagedBinary]({
            agentId: "fixture-agent",
          }).pipe(Effect.flip),
          AuthProvidersManageScope,
          AuthOrchestrationOperateScope,
        ],
      ] as const;
      for (const [error, permission, legacyScope] of refused)
        expect(error).toMatchObject({
          _tag: "EnvironmentAuthorizationError",
          requiredPermission: permission,
          requiredScope: legacyScope,
        });
      expect(handled).toEqual([]);
      const exact = yield* clientFor([
        AuthSettingsWriteScope,
        AuthFilesystemReadScope,
        AuthProvidersManageScope,
      ]);
      expect(yield* exact[WS_METHODS.serverTestCustomModel](modelInput)).toEqual({ revision: 1 });
      expect(yield* exact[WS_METHODS.filesystemPrepareFileOpen]({ path: filePath })).toEqual(
        fileResult,
      );
      expect(
        yield* exact[WS_METHODS.serverUninstallAcpRegistryManagedBinary]({
          agentId: "fixture-agent",
        }),
      ).toEqual({ agentId: "fixture-agent", removed: true });
      expect(handled).toEqual(["paid-model", "host-file", "provider-remove"]);
    }).pipe(Effect.scoped),
);

it.effect("requires filesystem read authority before inspecting host metadata", () =>
  Effect.gen(function* () {
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (
          tag,
        ): tag is Exclude<
          keyof typeof RPC_REQUIRED_SCOPES,
          typeof WS_METHODS.filesystemGetMetadata
        > => tag !== WS_METHODS.filesystemGetMetadata,
      ),
    );
    const inspected: string[][] = [];
    const handlers = group.toLayerHandler(WS_METHODS.filesystemGetMetadata, (input) =>
      Effect.sync(() => {
        inspected.push([...input.paths]);
        return { entries: [{ kind: "directory" as const }] };
      }),
    );
    const clientWith = (scopes: ReadonlyArray<AuthEnvironmentScope>) =>
      RpcTest.makeClient(group).pipe(
        Effect.provide(Layer.mergeAll(handlers, RpcAuthorization.layer(scopes))),
      );
    const operator = yield* clientWith([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]);
    expect(
      yield* operator[WS_METHODS.filesystemGetMetadata]({ paths: ["/tmp/metadata-fixture"] }).pipe(
        Effect.flip,
      ),
    ).toMatchObject({ requiredPermission: AuthFilesystemReadScope });
    expect(inspected).toEqual([]);
    const reader = yield* clientWith([AuthFilesystemReadScope]);
    expect(
      yield* reader[WS_METHODS.filesystemGetMetadata]({ paths: ["/tmp/metadata-fixture"] }),
    ).toEqual({ entries: [{ kind: "directory" }] });
    expect(inspected).toEqual([["/tmp/metadata-fixture"]]);
  }).pipe(Effect.scoped),
);

it.effect("requires settings authority as well as project authority for script mutations", () =>
  Effect.gen(function* () {
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof WS_METHODS.projectsMutate> =>
          tag !== WS_METHODS.projectsMutate,
      ),
    );
    let handled = 0;
    const handlers = group.toLayerHandler(WS_METHODS.projectsMutate, (mutation) =>
      Effect.sync(() => {
        handled++;
      }).pipe(
        Effect.andThen(
          Effect.fail(
            new ProjectMutationError({
              commandId: mutation.commandId,
              message: "Synthetic project-store failure after authorization.",
            }),
          ),
        ),
      ),
    );
    const clientWith = (scopes: ReadonlyArray<AuthEnvironmentScope>) =>
      RpcTest.makeClient(group).pipe(
        Effect.provide(Layer.mergeAll(handlers, RpcAuthorization.layer(scopes))),
      );
    const mutation = {
      type: "project.update" as const,
      commandId: CommandId.make("command:script-scope"),
      projectId: ProjectId.make("project:script-scope"),
      scripts: [],
    };
    const operator = yield* clientWith([AuthOrchestrationOperateScope]);
    expect(yield* operator[WS_METHODS.projectsMutate](mutation).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthSettingsWriteScope,
    });
    const settingsWriter = yield* clientWith([AuthSettingsWriteScope]);
    expect(
      yield* settingsWriter[WS_METHODS.projectsMutate](mutation).pipe(Effect.flip),
    ).toMatchObject({
      requiredPermission: AuthOrchestrationOperateScope,
    });
    expect(handled).toBe(0);
    const authorized = yield* clientWith([AuthOrchestrationOperateScope, AuthSettingsWriteScope]);
    expect(yield* authorized[WS_METHODS.projectsMutate](mutation).pipe(Effect.flip)).toMatchObject({
      _tag: "ProjectMutationError",
    });
    expect(handled).toBe(1);
    const ordinary = { ...mutation, scripts: undefined, title: "Renamed" };
    expect(yield* operator[WS_METHODS.projectsMutate](ordinary).pipe(Effect.flip)).toMatchObject({
      _tag: "ProjectMutationError",
    });
    expect(handled).toBe(2);
  }).pipe(Effect.scoped),
);
