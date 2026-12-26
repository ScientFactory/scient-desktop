import { assert, describe, it } from "@effect/vitest";
import { ChatAttachmentId, ChatFileAttachment } from "@t3tools/contracts/chatAttachment";
import {
  CheckpointId,
  EnvironmentId,
  NodeId,
  ProviderSessionId,
  ProviderTurnId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2ExecutionNode,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import { AgentScope } from "@t3tools/shared/AgentScope";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import {
  type FakePi,
  PI_INSTANCE_ID,
  makeFakePi,
  makeFakePiAdapter,
  pi,
  piRef,
} from "./fakePi.testkit.ts";
import { PI_NATIVE_WORK_MODEL, makeProviderWorkCapture } from "./fakePi.scient.testkit.ts";

const layerTest = AdapterHarness.testLayer();

const THREAD_ID = ThreadId.make("thread-pi-scient-test");
const SESSION_ID = ProviderSessionId.make("provider-session-pi-scient-test");
const BASE_POLICY = { runtimeMode: "full-access", interactionMode: "default", cwd: null } as const;
const CONTINUATION = { createdBy: "agent", creationSource: "provider" } as const;

const piTest = <A, E>(
  name: string,
  body: Effect.Effect<A, E, AdapterHarness.TestServices | Scope.Scope>,
) => it.effect(name, () => body.pipe(Effect.scoped, Effect.provide(layerTest)));

const piEach = <T, A, E>(
  cases: ReadonlyArray<T>,
  name: string,
  body: (row: T) => Effect.Effect<A, E, AdapterHarness.TestServices | Scope.Scope>,
) => it.effect.each(cases)(name, (row) => body(row).pipe(Effect.scoped, Effect.provide(layerTest)));

const sel = (model: string, options?: ModelSelection["options"]): ModelSelection => ({
  instanceId: PI_INSTANCE_ID,
  model,
  ...(options === undefined ? {} : { options }),
});

interface OpenPiOptions {
  readonly fake?: FakePi;
  readonly spawner?: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly modelSelection?: ModelSelection;
  readonly withOffers?: boolean;
  readonly configureMcp?: boolean;
}

const openPiSession = Effect.fn("PiScientTest.openSession")(function* (
  options: OpenPiOptions = {},
) {
  const fake = options.fake ?? (yield* makeFakePi());
  const offers = options.withOffers
    ? yield* Queue.unbounded<ProviderContinuationRequests.ProviderContinuationRequest>()
    : undefined;
  const work = makeProviderWorkCapture();
  if (offers !== undefined) fake.queueState({ model: PI_NATIVE_WORK_MODEL });
  const adapter = yield* makeFakePiAdapter(fake, {
    ...(options.spawner === undefined ? {} : { spawner: options.spawner }),
    ...(offers === undefined
      ? {}
      : {
          continuationRequests: {
            offer: work.capture((req) => Queue.offer(offers, req).pipe(Effect.asVoid)),
          },
        }),
  });
  const configureMcp = options.configureMcp;
  const linked = work.link(adapter);
  const harness = yield* AdapterHarness.open(
    configureMcp === undefined
      ? linked
      : {
          ...linked,
          openSession: (input) => linked.openSession({ ...input, configureMcp }),
        },
    {
      threadId: THREAD_ID,
      providerSessionId: SESSION_ID,
      modelSelection: options.modelSelection ?? sel("default"),
      runtimePolicy: BASE_POLICY,
      backgroundCompaction: Effect.succeed(false),
    },
  );
  return { fake, harness, offers: offers! };
});

const openPi = Effect.fn("PiScientTest.open")(function* (options: OpenPiOptions = {}) {
  const opened = yield* openPiSession(options);
  return { ...opened, thread: yield* opened.harness.ensureThread() };
});

const beginTurn = Effect.fn("PiScientTest.beginTurn")(function* (
  thread: AdapterHarness.ThreadHandle,
  fake: FakePi,
  text = "Hello pi",
  options?: AdapterHarness.StartTurnOptions,
) {
  const turn = yield* thread.startTurn(text, options);
  yield* fake.takeRequest("prompt");
  yield* fake.emit(pi.agentStart);
  return turn;
});

const awaitReadySession = (harness: AdapterHarness.AdapterHarness) => {
  const seen = new Set(harness.events());
  return harness.awaitEventOf(
    "provider_session.updated",
    (event) => !seen.has(event) && event.providerSession.status === "ready",
  );
};

describe("PiAdapter (Scient)", () => {
  piTest(
    "adds up each model request Pi reports into the provider turn's usage",
    Effect.gen(function* () {
      const { fake, harness, thread } = yield* openPi();
      yield* beginTurn(thread, fake);
      const assistant = (stopReason: string, usage: Record<string, unknown>) =>
        fake.emit({
          type: "message_end",
          message: { role: "assistant", model: "gpt-6.1-sol", content: [], stopReason, usage },
        });
      yield* assistant("toolUse", {
        input: 100,
        output: 30,
        cacheRead: 400,
        cacheWrite: 20,
        reasoning: 10,
        cost: { total: 0.001 },
      });
      yield* fake.emit({ type: "message_end", message: { role: "toolResult", content: [] } });
      yield* assistant("stop", { input: 50, output: 70, cacheRead: 500, cost: { total: 0.004 } });
      yield* fake.emit(pi.settled());
      const completed = yield* harness.awaitEventOf(
        "provider_turn.updated",
        (event) => event.providerTurn.status === "completed",
      );
      assert.deepStrictEqual(completed.providerTurn.turnTokenUsage, {
        usageScope: "main_agent",
        usageStatus: "complete",
        hasSubagents: false,
        inputTokens: 520 + 550,
        outputTokens: 100,
        cachedInputTokens: 900,
        cacheCreationTokens: 20,
        models: ["gpt-6.1-sol"],
        requests: 2,
        failedRequests: 0,
        estimatedCostUsd: 0.005,
      });
    }),
  );

  piTest(
    "keeps the native session when Stop wins after the prompt was offered",
    Effect.gen(function* () {
      const { fake, harness, thread } = yield* openPi();
      const first = yield* beginTurn(thread, fake);
      yield* fake.emit(pi.settled());
      yield* first.awaitTerminal();
      let offered = false;
      const error = yield* harness.session
        .startTurn({
          ...first.input,
          providerThread: thread.currentProviderThread(),
          onPromptOffer: Effect.sync(() => void (offered = true)),
          shouldStartProviderTurn: () => Effect.succeed(!offered),
        })
        .pipe(Effect.flip);
      assert.isTrue(offered);
      // regression: Pi ended with an interruption, so the offered history was never taken back.
      assert.equal(error._tag, "ProviderAdapterTurnStartError");
      assert.isTrue("refusedBeforePrompt" in error && error.refusedBeforePrompt);

      const next = yield* beginTurn(thread, fake, "After Stop");
      yield* fake.emit(pi.settled());
      assert.equal((yield* next.awaitTerminal()).status, "completed");
      assert.lengthOf(fake.requestsOf("prompt"), 2);
    }),
  );

  piEach(
    [false, true],
    "retains a confirmed native rollback binding when its later entries probe fails, transport closes=%s",
    (closeTransport) =>
      Effect.gen(function* () {
        const { fake, harness, thread } = yield* openPi();
        const providerThread = thread.currentProviderThread();
        fake.queueState({ sessionFile: "/fake/confirmed-rollback-session.jsonl" });
        fake.failNextEntries(closeTransport);
        const rollingBack = yield* harness.session
          .rollbackThread({
            providerThread,
            target: {
              type: "thread_start",
              checkpointId: CheckpointId.make("rollback-probe-failure"),
              appRunOrdinal: 0,
            },
            providerThreadTurns: [
              {
                id: ProviderTurnId.make("previous-turn"),
                providerThreadId: providerThread.id,
                nodeId: NodeId.make("previous-node"),
                runAttemptId: null,
                nativeTurnRef: piRef("previous-user-entry"),
                ordinal: 1,
                status: "completed",
                startedAt: providerThread.createdAt,
                completedAt: providerThread.createdAt,
              },
            ],
          })
          .pipe(Effect.result, Effect.forkScoped);
        yield* harness.awaitEventOf(
          "provider_thread.updated",
          (event) =>
            event.providerThread.nativeThreadRef?.nativeId ===
            "/fake/confirmed-rollback-session.jsonl",
        );
        const result = yield* Fiber.join(rollingBack);
        assert.equal(result._tag, closeTransport ? "Failure" : "Success");
        assert.isFalse(yield* harness.session.hasPendingBackgroundWork!);
      }),
  );

  piEach(
    [
      { selection: sel("xai/grok-4.6"), policy: {} },
      { selection: sel("default", [{ id: "thinkingLevel", value: "low" }]), policy: {} },
      { selection: sel("default"), policy: { cwd: "/another-workspace" } },
    ],
    "keeps native dialogs answerable and refuses a different selection or policy over captured work: %j",
    ({ selection, policy }) =>
      Effect.gen(function* () {
        const { fake, harness, thread, offers } = yield* openPi({ withOffers: true });
        yield* fake.emit(pi.agentStart);
        const offer = yield* Queue.take(offers);
        yield* fake.emit(pi.confirm("owned-selection-dialog", "Continue native work?"));
        const dialog = yield* harness.awaitRequest();
        assert.isNull(dialog.providerTurnId);
        yield* harness.session.respondToRuntimeRequest({
          requestId: dialog.id,
          decision: "accept",
        });
        assert.isTrue((yield* fake.takeRequest("extension_ui_response"))["confirmed"]);
        const rejected = yield* thread
          .startTurn("Change selection", { modelSelection: selection, runtimePolicy: policy })
          .pipe(Effect.flip);
        assert.equal(rejected._tag, "ProviderAdapterTurnStartError");
        assert.isTrue(yield* harness.session.hasPendingBackgroundWork!);
        assert.isFalse(
          fake
            .allRequests()
            .some(
              (request) =>
                request["type"] === "set_model" ||
                request["type"] === "set_thinking_level" ||
                request["type"] === "prompt",
            ),
        );
        yield* offer.clearIfCurrent!();
      }),
  );

  piEach(
    [
      { resumes: false, expected: "interrupted" },
      { resumes: true, expected: "completed" },
    ],
    "settles an aborted wake before a slash command turn, resumes=$resumes",
    ({ resumes, expected }) =>
      Effect.gen(function* () {
        const { fake, harness, thread, offers } = yield* openPi({ withOffers: true });
        yield* fake.emit(pi.agentStart);
        yield* Queue.take(offers);
        const ready = yield* awaitReadySession(harness).pipe(Effect.forkChild);
        yield* fake.emit(pi.settled(true));
        yield* Fiber.join(ready);

        fake.deferNextLifecycle("prompt");
        const slashTurn = yield* thread.startTurn("/hello");
        yield* fake.takeRequest("prompt");
        if (resumes) yield* fake.emit(pi.agentStart);
        yield* fake.emit(pi.promptAck());
        if (resumes) yield* fake.emit(pi.settled(false));
        assert.equal((yield* slashTurn.awaitTerminal()).status, expected);

        yield* thread.startTurn("Stale continuation", CONTINUATION).pipe(Effect.flip);
        assert.isFalse(yield* harness.session.hasPendingBackgroundWork!);
        assert.lengthOf(fake.requestsOf("prompt"), 1);
      }),
  );

  // Session scopes close their finalizers in parallel; Pi's ordered transport scope must
  // still reap detached work only after the process is released.
  it.effect("reaps detached work after Pi when its parent closes finalizers in parallel", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi();
      let processReleased = false;
      const stopped: Array<{ unit: string; processReleased: boolean }> = [];
      const parent = yield* Scope.make("parallel");
      yield* openPiSession({
        fake,
        spawner: ChildProcessSpawner.make((command) =>
          Effect.acquireRelease(fake.spawner.spawn(command), () =>
            Effect.sync(() => void (processReleased = true)),
          ),
        ),
      }).pipe(
        Scope.provide(parent),
        Effect.provideService(AgentScope, {
          ...AgentScope.defaultValue(),
          wrap: ({ command, args }) =>
            Effect.succeed({ command, args, unit: "t3code-pi-parallel.scope" }),
          stop: (unit) => Effect.sync(() => void stopped.push({ unit, processReleased })),
        }),
      );
      assert.deepStrictEqual(stopped, []);
      yield* Scope.close(parent, Exit.void);
      assert.deepStrictEqual(stopped, [
        { unit: "t3code-pi-parallel.scope", processReleased: true },
      ]);
    }).pipe(Effect.provide(layerTest)),
  );

  piTest(
    "delivers Scient connectors to the Pi extension with the session credential",
    Effect.gen(function* () {
      yield* (yield* McpProviderSessions.McpProviderSessions).set({
        environmentId: EnvironmentId.make("environment-pi-mcp-connectors"),
        threadId: THREAD_ID,
        providerSessionId: "mcp-session-pi-connectors",
        providerInstanceId: PI_INSTANCE_ID,
        endpoint: "http://127.0.0.1:43123/mcp",
        authorizationHeader: "Bearer secret-pi-token",
        capabilities: new Set<string>(["preview"]),
        connectors: [
          {
            connectorId: "connector-linear",
            serverName: "linear",
            displayName: "Linear",
            url: "http://127.0.0.1:43123/mcp/connectors/connector-linear",
          },
        ],
      });
      const { fake } = yield* openPiSession();
      const { args, env } = fake.lastSpawn();
      assert.deepEqual(JSON.parse(String(env.T3_MCP_CONNECTORS ?? "null")), [
        { serverName: "linear", url: "http://127.0.0.1:43123/mcp/connectors/connector-linear" },
      ]);
      assert.equal(env.T3_MCP_BEARER_TOKEN, "secret-pi-token");
      assert.notInclude(args.join(" "), "secret-pi-token");
    }),
  );

  piTest(
    "does not read or inject a stale MCP credential when the session disables MCP",
    Effect.gen(function* () {
      yield* (yield* McpProviderSessions.McpProviderSessions).set({
        environmentId: EnvironmentId.make("environment-pi-mcp-disabled"),
        threadId: THREAD_ID,
        providerSessionId: "mcp-session-pi-disabled",
        providerInstanceId: PI_INSTANCE_ID,
        endpoint: "http://127.0.0.1:43123/mcp",
        authorizationHeader: "Bearer stale-pi-token",
        capabilities: new Set<string>(["preview"]),
        connectors: [],
      });
      const { fake } = yield* openPiSession({ configureMcp: false });
      const { env } = fake.lastSpawn();
      assert.isUndefined(env.T3_MCP_URL);
      assert.isUndefined(env.T3_MCP_BEARER_TOKEN);
      assert.equal(env.T3_PI_RUNTIME_MODE, "full-access");
    }),
  );

  piTest(
    "expands known skill references when a non-image attachment is present",
    Effect.gen(function* () {
      const fake = yield* makeFakePi();
      fake.queueCommands({ commands: [{ name: "repo-review", source: "skill" }] });
      const { thread } = yield* openPi({ fake });
      const host = yield* ProviderHost.ProviderHost;
      const fileSystem = yield* FileSystem.FileSystem;
      const attachment = ChatFileAttachment.make({
        id: ChatAttachmentId.make("pi-test-document"),
        type: "file",
        name: "notes.pdf",
        mimeType: "application/pdf",
        sizeBytes: 123,
      });
      const attachmentPath = host.resolveAttachmentPath(attachment);
      assert.isNotNull(attachmentPath);
      yield* fileSystem.writeFileString(attachmentPath!, "test document");

      yield* thread.startTurn("Review this change please $repo-review", {
        attachments: [attachment],
      });
      const prompt = yield* fake.takeRequest("prompt");
      assert.equal(
        prompt["message"],
        `/skill:repo-review Review this change please\n\n[Attached file "notes.pdf" is saved at: ${attachmentPath}]`,
      );
    }),
  );

  // Scient confirms the selection with set_model on every turn, so a thinking-only change
  // still sets both.
  piTest(
    "reapplies the selection after an extension changes only thinking natively",
    Effect.gen(function* () {
      const selection = sel("anthropic/model-a", [{ id: "thinking", value: "high" }]);
      const { fake, thread } = yield* openPi({ modelSelection: selection });
      const first = yield* beginTurn(thread, fake, "/preset fast", { modelSelection: selection });
      fake.changeNatively({ thinking: "minimal" });
      yield* fake.emit(pi.settled());
      yield* first.awaitTerminal();

      yield* thread.startTurn("Next", { modelSelection: selection });
      yield* fake.takeRequest("prompt");
      assert.deepEqual(fake.promptModels, ["anthropic/model-a", "anthropic/model-a"]);
      assert.deepEqual(fake.promptThinkingLevels, ["high", "high"]);
      assert.lengthOf(fake.requestsOf("set_model"), 2);
    }),
  );

  piTest(
    "completes a compact an extension cancelled",
    Effect.gen(function* () {
      const { fake, thread } = yield* openPi();
      const turn = yield* thread.startTurn("/compact");
      yield* fake.takeRequest("compact");
      yield* fake.emitAll(pi.compactStart(), pi.compactEnd({ result: null, aborted: true }));
      yield* fake.emit({
        type: "response",
        command: "compact",
        success: false,
        error: "Compaction cancelled",
      });
      const terminal = yield* turn.awaitTerminal();
      assert.deepEqual(
        { status: terminal.status, failure: terminal.failure?.message },
        { status: "completed", failure: undefined },
      );
    }),
  );

  piEach(
    [
      { compactionEnd: null, error: "Nothing to compact (session too small)" },
      {
        compactionEnd: { aborted: false, errorMessage: "Compaction failed: model request failed" },
        error: "model request failed",
      },
    ],
    "keeps the session reusable and reports the error when Pi refuses a compact: $error",
    ({ compactionEnd, error }) =>
      Effect.gen(function* () {
        const { fake, harness, thread } = yield* openPi();
        const turn = yield* thread.startTurn("/compact");
        yield* fake.takeRequest("compact");
        if (compactionEnd !== null)
          yield* fake.emitAll(pi.compactStart(), pi.compactEnd({ result: null, ...compactionEnd }));
        yield* fake.emit({ type: "response", command: "compact", success: false, error });
        const session = yield* harness.awaitEventOf(
          "provider_session.updated",
          (event) => event.providerSession.lastError === error,
        );
        assert.equal(session.providerSession.status, "ready");
        assert.equal((yield* turn.awaitTerminal()).status, "failed");
      }),
  );

  it.effect.each(["confirm", "input"] as const)(
    "keeps an immediately answered %s dialog's artifacts terminal",
    (method) =>
      Effect.gen(function* () {
        const fake = yield* makeFakePi();
        const adapter = yield* makeFakePiAdapter(fake);
        const runtime = yield* adapter.openSession({
          threadId: THREAD_ID,
          providerSessionId: SESSION_ID,
          modelSelection: sel("default"),
          runtimePolicy: BASE_POLICY,
        });
        yield* runtime.ensureThread({
          threadId: THREAD_ID,
          modelSelection: sel("default"),
          runtimePolicy: BASE_POLICY,
        });
        const nodes = new Map<string, OrchestrationV2ExecutionNode>();
        const items = new Map<string, OrchestrationV2TurnItem>();
        const completed = yield* Queue.unbounded<OrchestrationV2TurnItem>();
        const responding = yield* runtime.events.pipe(
          Stream.runForEach((event: ProviderAdapter.ProviderAdapterEvent) =>
            Effect.gen(function* () {
              if (event.type === "node.updated") nodes.set(event.node.id, event.node);
              if (event.type === "turn_item.updated") {
                items.set(event.turnItem.id, event.turnItem);
                if (event.turnItem.status === "completed") {
                  yield* Queue.offer(completed, event.turnItem);
                }
              }
              if (
                event.type !== "runtime_request.updated" ||
                event.runtimeRequest.status !== "pending"
              )
                return;
              const request = event.runtimeRequest;
              assert.equal(nodes.get(request.nodeId)?.status, "waiting");
              assert.isTrue(
                [...items.values()].some(
                  (item) =>
                    (item.type === "approval_request" || item.type === "user_input_request") &&
                    item.requestId === request.id &&
                    item.nodeId === request.nodeId &&
                    item.status === "waiting",
                ),
              );
              yield* runtime.respondToRuntimeRequest({
                requestId: request.id,
                ...(method === "confirm"
                  ? { decision: "accept" as const }
                  : { answers: { "immediate-dialog": "Native answer" } }),
              });
            }),
          ),
          Effect.forkScoped,
        );
        yield* fake.emit({
          type: "extension_ui_request",
          id: "immediate-dialog",
          method,
          title: "Answer now",
          timeout: 1_000,
        });
        const item = yield* Queue.take(completed).pipe(
          Effect.raceFirst(Fiber.join(responding).pipe(Effect.andThen(Effect.never))),
        );
        const response = yield* fake.takeRequest("extension_ui_response");
        assert.equal(response["id"], "immediate-dialog");
        assert.equal(
          method === "confirm" ? response["confirmed"] : response["value"],
          method === "confirm" ? true : "Native answer",
        );
        assert.equal(nodes.get(item.nodeId!)?.status, "completed");
        assert.equal(items.get(item.id)?.status, "completed");
        yield* TestClock.adjust(Duration.seconds(2));
        assert.isFalse(
          fake
            .allRequests()
            .some(
              (request) =>
                request["type"] === "extension_ui_response" && request["cancelled"] === true,
            ),
        );
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});
