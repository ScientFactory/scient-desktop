import * as ServerSettings from "../../serverSettings.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProviderThreadId, RunAttemptId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type * as CodexReplay from "effect-codex-app-server/replay";

import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { CODEX_THREAD_CONFIG } from "./CodexAdapter.ts";
import * as ThreadMcpStatusRegistry from "../../mcpApps/ThreadMcpStatusRegistry.ts";
import {
  CODEX_TEST_MODEL_SELECTION,
  CODEX_TEST_RUNTIME_POLICY,
  codexReplayPreamble,
  makeCodexReplayHarness,
  makeCodexReplayTranscript,
  makeCodexReplayTurn,
  makeCodexTestTurnInput,
} from "./CodexAdapter.replay.testkit.ts";

const nativeThreadId = "mcp-status-thread";
const nativeTurnId = "mcp-status-turn";

const startupStatus = (
  label: string,
  name: string,
  status: "starting" | "ready" | "failed",
  error: string | null = null,
  threadId = nativeThreadId,
): CodexReplay.CodexAppServerReplayEntry => ({
  type: "emit_inbound",
  label,
  frame: {
    method: "mcpServer/startupStatus/updated",
    params: { threadId, name, status, error, failureReason: null },
  },
});

const layer = Layer.mergeAll(
  IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
  ServerSettings.layerTest().pipe(Layer.orDie),
  McpProviderSessions.layer,
  NodeServices.layer,
  NodeCrypto.layer,
  ThreadMcpStatusRegistry.layer,
);

describe("CodexAdapter thread MCP status", () => {
  it.effect.each([true, false])(
    "binds sign-in reports to the latest native start on a row (forced: %s)",
    (forceNewNativeThread) =>
      Effect.gen(function* () {
        const replacement = "replacement-native";
        const preamble = codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt: "unused" });
        const next = codexReplayPreamble({
          nativeThreadId: replacement,
          nativeTurnId,
          prompt: "unused",
          startRequestId: 3,
        });
        const harness = yield* makeCodexReplayHarness(
          makeCodexReplayTranscript({
            scenario: "codex-mcp-replacement",
            entries: [
              ...preamble.slice(0, 5),
              ...next.slice(3, 4),
              startupStatus(
                "early-failure",
                "login_mcp",
                "failed",
                "The login_mcp MCP server is not logged in. Run `codex mcp login login_mcp`.",
                replacement,
              ),
              ...next.slice(4, 5),
              {
                type: "expect_outbound",
                label: "unsubscribe old",
                frame: {
                  id: 4,
                  method: "thread/unsubscribe",
                  params: { threadId: nativeThreadId },
                },
              },
              startupStatus("stale-ready", "login_mcp", "ready"),
              {
                type: "emit_inbound",
                label: "unsubscribed",
                frame: { id: 4, result: { status: "notLoaded" } },
              },
            ],
          }),
        );
        const id = harness.providerThread.id;
        const recovered = yield* harness.runtime.ensureThread({
          threadId: harness.threadId,
          modelSelection: CODEX_TEST_MODEL_SELECTION,
          runtimePolicy: CODEX_TEST_RUNTIME_POLICY,
          existingProviderThread: { ...harness.providerThread, nativeThreadRef: null },
          forceNewNativeThread,
        });
        assert.equal(recovered.nativeThreadRef?.nativeId, replacement);
        assert.equal(recovered.id, id);
        yield* harness.runtime.unloadThread!({ providerThread: harness.providerThread });
        const registry = yield* ThreadMcpStatusRegistry.ThreadMcpStatusRegistry;
        const snapshot = yield* registry.snapshot(harness.threadId);
        assert.isTrue(snapshot.sessionActive);
        assert.equal(snapshot.servers[0]?.status, "needs-sign-in");
        assert.equal(snapshot.servers[0]?.providerThreadId, id);
        const sessions = yield* McpProviderSessions.McpProviderSessions;
        assert.deepEqual((yield* sessions.startupFailures)[0]?.signIn, {
          threadId: harness.threadId,
          providerThreadId: id,
        });
      }).pipe(Effect.provide(layer)),
  );

  it.effect("binds a fork's early native MCP status and sign-in to the destination row", () =>
    Effect.gen(function* () {
      const previous = "superseded-native";
      const fork = "fork-native";
      const expectFork = (id: number): CodexReplay.CodexAppServerReplayEntry => ({
        type: "expect_outbound",
        label: "thread/fork",
        frame: {
          id,
          method: "thread/fork",
          params: {
            threadId: nativeThreadId,
            excludeTurns: true,
            config: CODEX_THREAD_CONFIG,
          },
        },
      });
      const preamble = codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt: "unused" });
      const next = codexReplayPreamble({
        nativeThreadId: fork,
        nativeTurnId,
        prompt: "unused",
        startRequestId: 4,
      });
      const harness = yield* makeCodexReplayHarness(
        makeCodexReplayTranscript({
          scenario: "codex-mcp-fork",
          entries: [
            ...preamble.slice(0, 5),
            expectFork(3),
            ...codexReplayPreamble({
              nativeThreadId: previous,
              nativeTurnId,
              prompt: "unused",
              startRequestId: 3,
            }).slice(4, 5),
            expectFork(4),
            startupStatus(
              "fork-failure",
              "login_mcp",
              "failed",
              "The login_mcp MCP server is not logged in. Run `codex mcp login login_mcp`.",
              fork,
            ),
            ...next.slice(4, 5),
            {
              type: "expect_outbound",
              label: "unsubscribe previous fork",
              frame: { id: 5, method: "thread/unsubscribe", params: { threadId: previous } },
            },
            startupStatus("stale-fork-ready", "login_mcp", "ready", null, previous),
            {
              type: "emit_inbound",
              label: "unsubscribed",
              frame: { id: 5, result: { status: "notLoaded" } },
            },
            {
              type: "expect_outbound",
              label: "thread/resume",
              frame: {
                id: 6,
                method: "thread/resume",
                params: { threadId: fork, excludeTurns: true, config: CODEX_THREAD_CONFIG },
              },
            },
            startupStatus(
              "resumed-failure",
              "login_mcp",
              "failed",
              "The login_mcp MCP server is not logged in. Run `codex mcp login login_mcp`.",
              fork,
            ),
            {
              type: "emit_inbound",
              label: "thread/resume",
              frame: { id: 6, result: { thread: { id: fork, updatedAt: 1782622440 } } },
            },
          ],
        }),
      );
      const targetThreadId = ThreadId.make("fork-destination");
      const targetProviderThreadId = ProviderThreadId.make("app-fork-row");
      const input = {
        sourceProviderThread: harness.providerThread,
        targetThreadId,
        targetProviderThreadId,
      };
      const superseded = yield* harness.runtime.forkThread(input);
      assert.equal(superseded.id, targetProviderThreadId);
      assert.equal(superseded.nativeThreadRef?.nativeId, previous);
      const forked = yield* harness.runtime.forkThread(input);
      assert.equal(forked.nativeThreadRef?.nativeId, fork);
      assert.equal(forked.id, targetProviderThreadId);
      assert.equal(forked.forkedFrom?.providerThreadId, harness.providerThread.id);
      const registry = yield* ThreadMcpStatusRegistry.ThreadMcpStatusRegistry;
      yield* harness.runtime.unloadThread!({ providerThread: superseded });
      const snapshot = yield* registry.snapshot(targetThreadId);
      assert.isTrue(snapshot.sessionActive);
      assert.isTrue((yield* registry.snapshot(harness.threadId)).sessionActive);
      assert.equal(snapshot.servers[0]?.status, "needs-sign-in");
      assert.equal(snapshot.servers[0]?.providerThreadId, targetProviderThreadId);
      const sessions = yield* McpProviderSessions.McpProviderSessions;
      assert.deepEqual((yield* sessions.startupFailures)[0]?.signIn, {
        threadId: targetThreadId,
        providerThreadId: targetProviderThreadId,
      });

      const recoveredId = ProviderThreadId.make("different-row-same-native");
      yield* harness.runtime.resumeThread({ providerThread: { ...forked, id: recoveredId } });
      assert.equal(
        (yield* registry.snapshot(targetThreadId)).servers[0]?.providerThreadId,
        recoveredId,
      );
      assert.deepEqual((yield* sessions.startupFailures)[0]?.signIn, {
        threadId: targetThreadId,
        providerThreadId: recoveredId,
      });
    }).pipe(Effect.provide(layer)),
  );

  it.effect("reports native startup health on the thread status, not in the transcript", () =>
    Effect.gen(function* () {
      const preamble = codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt: "hello" });
      const transcript = makeCodexReplayTranscript({
        scenario: "codex-thread-mcp-status",
        entries: [
          ...preamble,
          startupStatus("example-starting", "example_mcp", "starting"),
          startupStatus(
            "example-failed",
            "example_mcp",
            "failed",
            "MCP client for `example_mcp` failed to start: MCP startup failed: handshaking with MCP server failed: connection refused",
          ),
          startupStatus(
            "login-failed",
            "login_mcp",
            "failed",
            "The login_mcp MCP server is not logged in. Run `codex mcp login login_mcp`.",
          ),
          startupStatus("docs-ready", "docs_mcp", "ready"),
          {
            type: "emit_inbound",
            label: "complete",
            frame: {
              method: "turn/completed",
              params: {
                threadId: nativeThreadId,
                turn: makeCodexReplayTurn({ id: nativeTurnId, status: "completed" }),
              },
            },
          },
        ],
      });
      const harness = yield* makeCodexReplayHarness(transcript);
      yield* harness.runtime.startTurn(
        makeCodexTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("mcp-status-attempt"),
          text: "hello",
        }),
      );
      yield* harness.firstTerminal;

      const notices = harness.events.filter(
        (event) => event.type === "turn_item.updated" && event.turnItem.type === "system_notice",
      );
      assert.deepEqual(notices, []);

      const registry = yield* ThreadMcpStatusRegistry.ThreadMcpStatusRegistry;
      const snapshot = yield* registry.snapshot(harness.threadId);
      assert.isTrue(snapshot.sessionActive);
      assert.deepEqual(
        snapshot.servers.map((server) => [server.name, server.status, server.action ?? null]),
        [
          ["example_mcp", "unreachable", null],
          ["login_mcp", "needs-sign-in", "sign-in"],
          ["docs_mcp", "ready", null],
        ],
      );
      const failed = snapshot.servers.find((server) => server.name === "example_mcp");
      assert.strictEqual(failed?.providerThreadId, harness.providerThread.id);
      assert.notInclude(failed?.detail ?? "", "MCP client for");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("ends the thread's status attachment when the thread unloads", () =>
    Effect.gen(function* () {
      const harness = yield* makeCodexReplayHarness(
        makeCodexReplayTranscript({
          scenario: "codex-thread-mcp-status-unload",
          entries: [
            ...codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt: "unused" }).slice(0, 5),
            startupStatus(
              "login-failed",
              "login_mcp",
              "failed",
              "The login_mcp MCP server is not logged in. Run `codex mcp login login_mcp`.",
            ),
            {
              type: "expect_outbound",
              label: "unsubscribe",
              frame: { id: 3, method: "thread/unsubscribe", params: { threadId: nativeThreadId } },
            },
            {
              type: "emit_inbound",
              label: "unsubscribe result",
              frame: { id: 3, result: { status: "notLoaded" } },
            },
          ],
        }),
      );
      const registry = yield* ThreadMcpStatusRegistry.ThreadMcpStatusRegistry;
      yield* registry.subscribe(harness.threadId).pipe(
        Stream.filter((snapshot) => snapshot.servers.some((server) => server.name === "login_mcp")),
        Stream.take(1),
        Stream.runDrain,
      );
      yield* harness.runtime.unloadThread!({ providerThread: harness.providerThread });
      const snapshot = yield* registry.snapshot(harness.threadId);
      assert.isFalse(snapshot.sessionActive);
      assert.deepEqual(
        snapshot.servers.map((server) => [server.name, server.status, server.sessionActive]),
        [["login_mcp", "needs-sign-in", false]],
      );
    }).pipe(Effect.provide(layer)),
  );

  it.effect("still fails the turn, with Codex's reason, when a required server blocks it", () =>
    Effect.gen(function* () {
      const reason = "required MCP servers failed to initialize: linear: not logged in";
      const harness = yield* makeCodexReplayHarness(
        makeCodexReplayTranscript({
          scenario: "codex-thread-mcp-status-required",
          entries: [
            ...codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt: "hello" }).slice(0, 6),
            {
              type: "emit_inbound",
              label: "turn/start refused",
              frame: { id: 3, error: { code: -32603, message: reason } },
            },
          ],
        }),
      );
      const started = yield* harness.runtime
        .startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("mcp-status-required-attempt"),
            text: "hello",
          }),
        )
        .pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(started));
      assert.include(String(Exit.isFailure(started) ? started.cause : ""), reason);
    }).pipe(Effect.provide(layer)),
  );
});
