import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderDriverKind,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { t3OrchestrationPrompt } from "@t3tools/provider-core/server/orchestrationInstructions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { cursorMcpServers, cursorTurnStartError, makeCursorAdapterV2 } from "./adapter.ts";
import * as CursorAgentSdk from "./CursorAgentSdk.ts";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

describe("CursorAdapterV2 host first-run copy", () => {
  it.effect("re-sends host copy when the session's grants change, and after compaction", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const workspace = yield* fileSystem.makeTempDirectoryScoped({ prefix: "cursor-v2-grants-" });
      const sentMessages: Array<string> = [];
      const instanceId = ProviderInstanceId.make("cursor");
      const threadId = ThreadId.make("cursor-grants-thread");
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      const grant = (capabilities: ReadonlyArray<string>) =>
        mcpSessions.set({
          environmentId: EnvironmentId.make("cursor-grants-environment"),
          threadId,
          providerSessionId: "cursor-grants-session",
          providerInstanceId: instanceId,
          endpoint: "http://127.0.0.1:43123/mcp",
          authorizationHeader: "Bearer synthetic-cursor-token",
          capabilities: new Set(capabilities),
          connectors: [],
        });
      const modelSelection = { instanceId, model: "composer-2.5" };
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: workspace,
      });
      const adapter = yield* makeCursorAdapterV2({
        instanceId,
        environment: { HOME: workspace },
        // A host composer whose text names the grants, as Scient's awareness does.
        orchestrationPromptForFirstRun: (input) =>
          t3OrchestrationPrompt({
            ...input,
            instructions: `grants:${[...(input.capabilities ?? [])].toSorted().join(",")}`,
          }),
      }).pipe(
        Effect.provideService(CursorAgentSdk.CursorAgentSdkRunner, {
          assertComplete: Effect.void,
          open: () =>
            Effect.succeed({
              agentId: "native-cursor-grants",
              listMessages: Effect.succeed([]),
              close: Effect.void,
              send: (input) =>
                Effect.sync(() => {
                  sentMessages.push(
                    typeof input.message === "string" ? input.message : input.message.text,
                  );
                  const runId = `native-cursor-run-${sentMessages.length}`;
                  return {
                    agentId: "native-cursor-grants",
                    runId,
                    wait: Effect.succeed({
                      id: runId,
                      requestId: `native-request-${sentMessages.length}`,
                      status: "finished" as const,
                      model: { id: "composer-2.5" },
                      durationMs: 1,
                    }),
                    cancel: Effect.void,
                  };
                }),
            }),
        }),
        Effect.provide(TestProviderHost.layer({ cwd: workspace })),
      );
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("cursor-grants-session"),
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      const appThread = {
        id: threadId,
        projectId: ProjectId.make("cursor-grants-project"),
        createdBy: "user" as const,
        creationSource: "web" as const,
        title: "Cursor grants",
        providerInstanceId: instanceId,
        modelSelection,
        runtimeMode: "full-access" as const,
        interactionMode: "default" as const,
        branch: null,
        worktreePath: null,
        activeProviderThreadId: providerThread.id,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      };
      let runOrdinal = 0;
      /** The grants named in what was sent, or null when no host copy went with it. */
      const send = Effect.fnUntraced(function* (compact = false) {
        runOrdinal += 1;
        const turnInput = {
          threadId,
          providerThread,
          modelSelection,
          runtimePolicy,
          runId: RunId.make(`cursor-grants-run-${runOrdinal}`),
          runOrdinal,
          providerTurnOrdinal: runOrdinal,
          attemptId: RunAttemptId.make(`cursor-grants-attempt-${runOrdinal}`),
          rootNodeId: NodeId.make(`cursor-grants-root-${runOrdinal}`),
          appThread,
          message: {
            messageId: MessageId.make(`cursor-grants-message-${runOrdinal}`),
            createdBy: "user" as const,
            creationSource: "web" as const,
            text: "Continue.",
            attachments: [],
          },
        };
        yield* compact ? runtime.compactThread!(turnInput) : runtime.startTurn(turnInput);
        yield* runtime.events.pipe(
          Stream.filter((event) => event.type === "turn.terminal"),
          Stream.runHead,
        );
        return /grants:([a-z:,-]*)/.exec(sentMessages.at(-1)!)?.[1] ?? null;
      });

      yield* grant(["accounts"]);
      assert.equal(yield* send(), "accounts");
      assert.equal(yield* send(), null);
      yield* grant(["accounts", "compute", "preview"]);
      assert.equal(yield* send(), "accounts,compute,preview", "widened grants");
      assert.equal(yield* send(), null);
      yield* send(true);
      assert.equal(yield* send(), "accounts,compute,preview", "compaction drops the host copy");
      assert.equal(yield* send(), null);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(NodeServices.layer, IdAllocator.layer, McpProviderSessions.layer).pipe(
          Layer.provide(NodeCrypto.layerSecureRandom),
        ),
      ),
    ),
  );
});

describe("Cursor turn start receipts", () => {
  it("maps native start failures to a standard receipt and preserves existing receipts", () => {
    const turnIdentity = {
      threadId: ThreadId.make("cursor-start-error-thread"),
      runId: RunId.make("cursor-start-error-run"),
      providerThread: {
        id: ProviderThreadId.make("cursor-start-error-provider-thread"),
      },
    };
    const cause = new Error("native start failed");
    const mapped = cursorTurnStartError(turnIdentity, cause);
    assert.instanceOf(mapped, ProviderAdapter.ProviderAdapterTurnStartError);
    assert.deepEqual(
      {
        driver: mapped.driver,
        threadId: mapped.threadId,
        runId: mapped.runId,
        providerThreadId: mapped.providerThreadId,
        cause: mapped.cause,
      },
      {
        driver: ProviderDriverKind.make("cursor"),
        threadId: turnIdentity.threadId,
        runId: turnIdentity.runId,
        providerThreadId: turnIdentity.providerThread.id,
        cause,
      },
    );
    const existing = new ProviderAdapter.ProviderAdapterTurnStartError({
      driver: ProviderDriverKind.make("cursor"),
      threadId: turnIdentity.threadId,
      runId: turnIdentity.runId,
      providerThreadId: turnIdentity.providerThread.id,
      cause,
    });
    assert.strictEqual(cursorTurnStartError(turnIdentity, existing), existing);
  });
});

describe("CursorAdapterV2 Scient MCP", () => {
  // The SDK opens and sends only this thread's own Scient MCP credential.
  it.effect.each(
    (["present", "missing", "disabled"] as const).map((mode) => ({
      caseTitle: `preserves owned Scient MCP at actual SDK open and send: ${mode}`,
      mode,
    })),
  )("$caseTitle", ({ mode }) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const workspace = yield* fileSystem.makeTempDirectoryScoped({ prefix: "cursor-v2-mcp-" });
      const instanceId = ProviderInstanceId.make("cursor");
      const threadId = ThreadId.make(`cursor-mcp-${mode}`);
      const peerThreadId = ThreadId.make(`cursor-mcp-foreign-${mode}`);
      const providerSessionId = ProviderSessionId.make(`cursor-mcp-session-${mode}`);
      const modelSelection = { instanceId, model: "composer-2.5" };
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: workspace,
      });
      const credential = {
        environmentId: EnvironmentId.make(`cursor-mcp-environment-${mode}`),
        threadId,
        providerSessionId,
        providerInstanceId: instanceId,
        endpoint: "http://127.0.0.1:43123/mcp",
        authorizationHeader: "Bearer synthetic-cursor-open",
        capabilities: new Set(["preview"] as const),
        connectors: [],
      };
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      yield* Effect.acquireRelease(
        Effect.gen(function* () {
          yield* mcpSessions.set({
            ...credential,
            threadId: peerThreadId,
            providerSessionId: "foreign-cursor-session",
            endpoint: "http://127.0.0.1:43124/mcp",
            authorizationHeader: "Bearer synthetic-cursor-foreign",
          });
          if (mode !== "missing") yield* mcpSessions.set(credential);
        }),
        () => Effect.all([mcpSessions.clear(threadId), mcpSessions.clear(peerThreadId)]),
      );
      const opened: Array<CursorAgentSdk.CursorAgentSdkOpenInput> = [];
      const sent: Array<Omit<CursorAgentSdk.CursorAgentSdkSendInput<unknown>, "onDelta">> = [];
      const nativeAgentId = `native-cursor-mcp-${mode}`;
      const nativeRunId = `native-cursor-mcp-run-${mode}`;
      const adapter = yield* makeCursorAdapterV2({
        instanceId,
        environment: { HOME: workspace, CURSOR_API_KEY: "synthetic-cursor-api-key" },
      }).pipe(
        Effect.provideService(CursorAgentSdk.CursorAgentSdkRunner, {
          assertComplete: Effect.void,
          open: (input) =>
            Effect.sync(() => {
              opened.push(input);
              return {
                agentId: nativeAgentId,
                listMessages: Effect.succeed([]),
                close: Effect.void,
                send: (input) =>
                  Effect.sync(() => {
                    sent.push({
                      message: input.message,
                      ...(input.options === undefined ? {} : { options: input.options }),
                    });
                    return {
                      agentId: nativeAgentId,
                      runId: nativeRunId,
                      wait: Effect.succeed({
                        id: nativeRunId,
                        requestId: `native-cursor-mcp-request-${mode}`,
                        status: "finished" as const,
                        model: { id: modelSelection.model },
                        durationMs: 1,
                      }),
                      cancel: Effect.void,
                    };
                  }),
              };
            }),
        }),
        Effect.provide(TestProviderHost.layer({ cwd: workspace })),
      );
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
        ...(mode === "disabled" ? { configureMcp: false } : {}),
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      assert.lengthOf(opened, 1);
      assert.equal(opened[0]?.operation, "create");
      assert.equal(opened[0]?.threadId, threadId);
      assert.equal(opened[0]?.providerSessionId, providerSessionId);
      // Cursor checks an agent's own servers against team policy, so none go at create.
      assert.isUndefined(opened[0]?.options.mcpServers);
      const sendCredential = {
        ...credential,
        endpoint: "http://127.0.0.1:43125/mcp",
        authorizationHeader: "Bearer synthetic-cursor-send",
      };
      if (mode !== "missing") {
        yield* mcpSessions.set(sendCredential);
      }
      const now = yield* DateTime.now;
      yield* runtime.startTurn({
        threadId,
        providerThread,
        modelSelection,
        runtimePolicy,
        runId: RunId.make(`cursor-mcp-run-${mode}`),
        runOrdinal: 1,
        providerTurnOrdinal: 1,
        attemptId: RunAttemptId.make(`cursor-mcp-attempt-${mode}`),
        rootNodeId: NodeId.make(`cursor-mcp-root-${mode}`),
        appThread: {
          id: threadId,
          projectId: ProjectId.make(`cursor-mcp-project-${mode}`),
          createdBy: "user",
          creationSource: "web",
          title: "Cursor MCP ownership",
          providerInstanceId: instanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: providerThread.id,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
        message: {
          messageId: MessageId.make(`cursor-mcp-message-${mode}`),
          createdBy: "user",
          creationSource: "web",
          text: "Check the current workspace.",
          attachments: [],
        },
      });
      const terminal = yield* runtime.events.pipe(
        Stream.filter((event) => event.type === "turn.terminal"),
        Stream.runHead,
      );
      assert.isTrue(Option.isSome(terminal));
      if (Option.isSome(terminal)) assert.equal(terminal.value.status, "completed");
      assert.lengthOf(opened, 1);
      assert.lengthOf(sent, 1);
      // The current owned credential rides on each send.
      if (mode === "present")
        assert.deepEqual(sent[0]?.options?.mcpServers, {
          scient: {
            type: "http",
            url: sendCredential.endpoint,
            headers: { Authorization: sendCredential.authorizationHeader },
          },
        });
      else assert.notProperty(sent[0]?.options ?? {}, "mcpServers");
      assert.equal(
        (yield* mcpSessions.read(threadId))?.authorizationHeader,
        mode === "missing" ? undefined : sendCredential.authorizationHeader,
      );
      const logged = yield* encodeJson({
        open: CursorAgentSdk.loggedCursorAgentOptions(opened[0]!.options),
        send: CursorAgentSdk.loggedCursorSendOptions(sent[0]!.options),
      });
      for (const secret of [
        "synthetic-cursor-open",
        "synthetic-cursor-send",
        "synthetic-cursor-foreign",
        "synthetic-cursor-api-key",
      ]) {
        assert.notInclude(logged, secret);
      }
      assert.equal(
        (yield* mcpSessions.read(peerThreadId))?.authorizationHeader,
        "Bearer synthetic-cursor-foreign",
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(NodeServices.layer, IdAllocator.layer, McpProviderSessions.layer).pipe(
          Layer.provide(NodeCrypto.layerSecureRandom),
        ),
      ),
    ),
  );

  // Scient Extensions connectors beside the thread's own server.
  it("adds one http server per delivered connector without logging the bearer", () => {
    const threadId = ThreadId.make("thread-cursor-connectors");
    const mcpSession = {
      environmentId: EnvironmentId.make("environment-cursor-connectors"),
      threadId,
      providerSessionId: "mcp-session-cursor-connectors",
      providerInstanceId: ProviderInstanceId.make("cursor"),
      endpoint: "http://127.0.0.1:43123/mcp",
      authorizationHeader: "Bearer secret-cursor-mcp-token",
      capabilities: new Set(["preview"] as const),
      connectors: [
        {
          connectorId: "con_linear0001",
          serverName: "linear",
          displayName: "Linear",
          url: "http://127.0.0.1:43123/mcp/connectors/con_linear0001",
        },
      ],
    };

    assert.deepEqual(cursorMcpServers(mcpSession), {
      scient: {
        type: "http",
        url: "http://127.0.0.1:43123/mcp",
        headers: { Authorization: "Bearer secret-cursor-mcp-token" },
      },
      linear: {
        type: "http",
        url: "http://127.0.0.1:43123/mcp/connectors/con_linear0001",
        headers: { Authorization: "Bearer secret-cursor-mcp-token" },
      },
    });
    assert.notInclude(
      JSON.stringify(
        CursorAgentSdk.loggedCursorSendOptions({ mcpServers: cursorMcpServers(mcpSession)! }),
      ),
      "secret-cursor-mcp-token",
    );
  });
});
