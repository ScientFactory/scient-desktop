import * as ServerSettings from "../../serverSettings.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProviderThreadId, RunAttemptId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type * as CodexReplay from "effect-codex-app-server/replay";

import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ThreadMcpStatusRegistry from "../../mcpApps/ThreadMcpStatusRegistry.ts";
import {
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
): CodexReplay.CodexAppServerReplayEntry => ({
  type: "emit_inbound",
  label,
  frame: {
    method: "mcpServer/startupStatus/updated",
    params: { threadId: nativeThreadId, name, status, error, failureReason: null },
  },
});

const goalObjective = "Ship the feature";
const codexReplayGoal = (status: "paused" | "active") => ({
  threadId: nativeThreadId,
  objective: goalObjective,
  status,
  tokenBudget: null,
  tokensUsed: 0,
  timeUsedSeconds: 0,
  createdAt: 1_782_622_440,
  updatedAt: 1_782_622_440,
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

  it.effect("moves the thread's status and sign-ins to the row the app starts its turn on", () =>
    Effect.gen(function* () {
      const preamble = codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt: "hello" });
      const harness = yield* makeCodexReplayHarness(
        makeCodexReplayTranscript({
          scenario: "codex-thread-mcp-status-adopted-row",
          entries: [
            ...preamble.slice(0, 5),
            startupStatus(
              "login-failed",
              "login_mcp",
              "failed",
              "The login_mcp MCP server is not logged in. Run `codex mcp login login_mcp`.",
            ),
            ...preamble.slice(5),
            {
              type: "emit_inbound",
              label: "login completed",
              frame: {
                method: "mcpServer/oauthLogin/completed",
                params: { name: "login_mcp", threadId: nativeThreadId, success: true },
              },
            },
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
        }),
      );
      const registry = yield* ThreadMcpStatusRegistry.ThreadMcpStatusRegistry;
      yield* registry.subscribe(harness.threadId).pipe(
        Stream.filter((snapshot) => snapshot.servers.some((server) => server.name === "login_mcp")),
        Stream.take(1),
        Stream.runDrain,
      );
      // The app keeps its own row for the thread, not the one the adapter derived on creation.
      const stored = { ...harness.providerThread, id: ProviderThreadId.make("stored-app-row") };
      assert.notEqual(stored.id, harness.providerThread.id);
      yield* harness.runtime.startTurn(
        makeCodexTestTurnInput({
          threadId: harness.threadId,
          providerThread: stored,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("mcp-status-adopted-attempt"),
          text: "hello",
        }),
      );
      yield* harness.firstTerminal;

      const snapshot = yield* registry.snapshot(harness.threadId);
      assert.strictEqual(snapshot.providerThreadId, stored.id);
      assert.isTrue(snapshot.sessionActive);
      assert.deepEqual(
        snapshot.servers.map((server) => [
          server.name,
          server.status,
          server.providerThreadId,
          server.sessionActive,
        ]),
        [["login_mcp", "checking", stored.id, true]],
      );
    }).pipe(Effect.provide(layer)),
  );

  it.effect.each([
    { form: "/goal", text: "/goal" },
    { form: "/goal <objective>", text: `/goal ${goalObjective}` },
  ])("moves the thread's status to the row a $form command starts on", ({ text }) =>
    Effect.gen(function* () {
      const preamble = codexReplayPreamble({
        nativeThreadId,
        nativeTurnId,
        prompt: "unused",
        sentPrompt: `This thread's goal is already set. Do not call create_goal. Start working on it now: ${goalObjective}`,
      });
      const request = (
        id: number,
        method: string,
        params: Record<string, unknown>,
        result: unknown,
      ): ReadonlyArray<CodexReplay.CodexAppServerReplayEntry> => [
        { type: "expect_outbound", label: method, frame: { id, method, params } },
        { type: "emit_inbound", label: method, frame: { id, result } },
      ];
      // The goal requests come first, so the goal's turn/start is the fifth client request.
      const [turnStart, turnStartResult, turnStarted] = preamble
        .slice(5, 8)
        .map((entry, index) =>
          entry.type === "runtime_exit" || index === 2
            ? entry
            : { ...entry, frame: { ...(entry.frame as object), id: 5 } },
        );
      const harness = yield* makeCodexReplayHarness(
        makeCodexReplayTranscript({
          scenario: "codex-thread-mcp-status-goal-row",
          entries: [
            ...preamble.slice(0, 5),
            startupStatus(
              "login-failed",
              "login_mcp",
              "failed",
              "The login_mcp MCP server is not logged in. Run `codex mcp login login_mcp`.",
            ),
            ...request(3, "thread/goal/get", { threadId: nativeThreadId }, { goal: null }),
            ...(text === "/goal"
              ? []
              : [
                  ...request(
                    4,
                    "thread/goal/set",
                    { threadId: nativeThreadId, objective: goalObjective, status: "paused" },
                    { goal: codexReplayGoal("paused") },
                  ),
                  turnStart!,
                  turnStartResult!,
                  turnStarted!,
                  ...request(
                    6,
                    "thread/goal/set",
                    { threadId: nativeThreadId, status: "active" },
                    { goal: codexReplayGoal("active") },
                  ),
                ]),
          ],
        }),
      );
      const registry = yield* ThreadMcpStatusRegistry.ThreadMcpStatusRegistry;
      yield* registry.subscribe(harness.threadId).pipe(
        Stream.filter((snapshot) => snapshot.servers.some((server) => server.name === "login_mcp")),
        Stream.take(1),
        Stream.runDrain,
      );
      const stored = { ...harness.providerThread, id: ProviderThreadId.make("stored-app-row") };
      yield* harness.runtime.startTurn(
        makeCodexTestTurnInput({
          threadId: harness.threadId,
          providerThread: stored,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("mcp-status-goal-attempt"),
          text,
        }),
      );

      const snapshot = yield* registry.snapshot(harness.threadId);
      assert.strictEqual(snapshot.providerThreadId, stored.id);
      assert.deepEqual(
        snapshot.servers.map((server) => [
          server.name,
          server.status,
          server.providerThreadId,
          server.sessionActive,
        ]),
        [["login_mcp", "needs-sign-in", stored.id, true]],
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
