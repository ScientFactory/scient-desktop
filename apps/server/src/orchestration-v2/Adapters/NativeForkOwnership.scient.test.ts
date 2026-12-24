import { assert, it } from "@effect/vitest";
import {
  ContextHandoffId,
  NodeId,
  ProviderSessionId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import { makeOpenCodeAdapter } from "@t3tools/provider-opencode/testing";
import { OpenCodeSettings } from "@t3tools/provider-opencode/settings";
import { OpenCodeRuntime } from "@t3tools/provider-opencode/server/OpenCodeRuntime";
import { makeFakePi, makeFakePiAdapter } from "@t3tools/provider-pi/testing";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import * as EventSink from "../EventSink.ts";
import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "../ProviderSessionManager.ts";
import {
  emptyState,
  makeTestLayer,
  makeThreadCreatedEvent,
  makeProviderThread,
} from "../../../testkit/ProviderSessionManagerTestHarness.ts";

const threadId = ThreadId.make("fork-destination");
const targetProviderThreadId = ProviderThreadId.make("pending:fork");
const providerSessionId = ProviderSessionId.make("fork-runtime");
const runtimePolicy = {
  runtimeMode: "full-access",
  interactionMode: "default",
  cwd: process.cwd(),
} as const;
const openCodeSettings = Schema.decodeSync(OpenCodeSettings)({ serverUrl: "http://test.invalid" });
const piFile = "/fake/forked.jsonl";

const piPeer = Effect.gen(function* () {
  const fake = yield* makeFakePi({ autoCompletePrompt: true });
  const forkFake = yield* makeFakePi({ initialSessionFile: piFile });
  const adapter = yield* makeFakePiAdapter(fake, { forkFake });
  return {
    adapter,
    model: "default",
    source: "/fake/source.jsonl",
    clone: piFile,
    finish: Effect.void,
    calls: () => fake.allRequests().map((r) => String(r.type)),
    reload: ["get_state", "get_entries"],
  };
});

const openCodePeer = Effect.fnUntraced(function* (relocate: boolean) {
  const calls: string[] = [];
  let events!: ReadableStreamDefaultController;
  let promptId = "";
  const stream = new ReadableStream({
    start(controller) {
      events = controller;
    },
  });
  let session = {
    id: "clone",
    directory: relocate ? "/previous-worktree" : runtimePolicy.cwd,
    time: { created: 1, updated: 1 },
  };
  let permission: unknown = [];
  const client = {
    event: {
      subscribe: async (_: unknown, { signal }: { signal: AbortSignal }) => {
        signal.addEventListener("abort", () => events.close(), { once: true });
        return { stream };
      },
    },
    path: {
      get: async () => {
        calls.push("path");
        return { data: { directory: runtimePolicy.cwd } };
      },
    },
    client: {
      post: async ({
        body,
      }: {
        body: { sessionID: string; destination: { directory: string } };
      }) => {
        assert.deepEqual(body, {
          sessionID: "clone",
          destination: { directory: runtimePolicy.cwd },
        });
        calls.push("move");
        session = { ...session, directory: body.destination.directory };
        return { data: true };
      },
    },
    session: {
      fork: async () => ({ data: session }),
      create: async () => {
        session = { ...session, id: "replacement" };
        return { data: session };
      },
      get: async () => {
        calls.push("get");
        return { data: { ...session, permission } };
      },
      update: async (input: { permission: typeof permission }) => {
        calls.push("update");
        permission = input.permission;
        return { data: session };
      },
      promptAsync: async (input: { messageID: string }) => {
        promptId = input.messageID;
        calls.push("prompt");
        return { data: true };
      },
      messages: async () => ({ data: [] }),
    },
  };
  const adapter = yield* makeOpenCodeAdapter({
    instanceId: ProviderInstanceId.make("opencode"),
    settings: openCodeSettings,
    environment: {},
  }).pipe(
    Effect.provideService(OpenCodeRuntime, {
      connectToOpenCodeServer: () =>
        Effect.succeed({
          url: "http://test.invalid",
          version: "1.14.19",
          external: true,
          exitCode: null,
        }),
      createOpenCodeSdkClient: () => Effect.succeed(client),
    } as unknown as OpenCodeRuntime["Service"]),
    Effect.provideService(ProviderContinuationRequests.ProviderContinuationRequests, {
      offer: () => Effect.void,
      take: Effect.never,
    }),
  );
  return {
    adapter,
    model: "anthropic/claude-sonnet",
    source: "source",
    clone: session.id,
    calls: () => calls,
    reload: ["get"],
    finish: Effect.sync(() => {
      if (session.id !== "clone")
        events.enqueue({
          type: "session.status",
          properties: { sessionID: "clone", status: { type: "busy" } },
        });
      events.enqueue({
        type: "message.updated",
        properties: {
          sessionID: session.id,
          info: { id: promptId, sessionID: session.id, role: "user", time: { created: 1 } },
        },
      });
      for (const type of ["busy", "idle"])
        events.enqueue({
          type: "session.status",
          properties: { sessionID: session.id, status: { type } },
        });
    }),
  };
});

it.effect.each([
  { driver: "pi", outcome: "accepted" },
  { driver: "opencode", outcome: "accepted" },
  { driver: "pi", outcome: "discarded" },
  { driver: "opencode", outcome: "discarded" },
  { driver: "opencode", outcome: "relocated" },
] as const)(
  "keeps the $driver destination warm after fork selection ($outcome) and reloads a different row",
  ({ driver, outcome }) =>
    Effect.gen(function* () {
      const peer = driver === "pi" ? yield* piPeer : yield* openCodePeer(outcome === "relocated");
      const adapter: ProviderAdapter.ProviderAdapter["Service"] = peer.adapter;
      const state = yield* Ref.make(emptyState);
      yield* Effect.gen(function* () {
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const now = yield* DateTime.now;
        const modelSelection = { instanceId: adapter.instanceId, model: peer.model };
        const load = { threadId, providerSessionId, modelSelection, runtimePolicy };
        const sink = yield* EventSink.EventSinkV2;
        yield* sink.write({
          events: [yield* makeThreadCreatedEvent({ threadId, idAllocator, now })],
        });
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const session = yield* manager.open(load);
        const harness = yield* AdapterHarness.open(
          { ...adapter, openSession: () => Effect.succeed(session) },
          load,
        );
        const source = {
          ...makeProviderThread({
            idAllocator,
            threadId: ThreadId.make("source"),
            providerSessionId,
            now,
            nativeThreadId: peer.source,
          }),
          driver: adapter.driver,
          providerInstanceId: adapter.instanceId,
          nativeThreadRef: {
            driver: adapter.driver,
            nativeId: peer.source,
            strength: "strong" as const,
          },
        };
        const forked = yield* session.forkThread({
          sourceProviderThread: source,
          targetThreadId: threadId,
          targetProviderThreadId,
          modelSelection,
          runtimePolicy,
        });
        assert.equal(forked.nativeThreadRef?.nativeId, peer.clone);
        assert.deepEqual(forked.forkedFrom, { providerThreadId: source.id });
        assert.equal(forked.id, targetProviderThreadId);
        const loaded =
          outcome !== "discarded"
            ? forked
            : yield* session.ensureThread({
                ...load,
                forceNewNativeThread: true,
                existingProviderThread: {
                  ...forked,
                  nativeThreadRef: null,
                  forkedFrom: null,
                  handoffIds: [],
                },
              });
        // A portable handoff is created only after the replacement session exists.
        const row = { ...loaded, handoffIds: [ContextHandoffId.make("fork-handoff")] };
        if (outcome === "discarded") {
          assert.equal(
            row.nativeThreadRef?.nativeId,
            driver === "pi" ? "/fake/new-1.jsonl" : "replacement",
          );
        }
        const appThread = AdapterHarness.appThread({
          threadId,
          modelSelection,
          now,
          activeProviderThreadId: row.id,
        });
        const turn = Effect.fnUntraced(function* (ordinal: number) {
          const before = peer.calls().length;
          yield* session.startTurn({
            ...load,
            appThread,
            providerThread: row,
            runId: RunId.make("run:" + ordinal),
            attemptId: RunAttemptId.make("attempt:" + ordinal),
            rootNodeId: NodeId.make("node:" + ordinal),
            runOrdinal: ordinal,
            providerTurnOrdinal: ordinal,
            message: AdapterHarness.turnMessage("continue"),
          });
          yield* peer.finish;
          const terminal = yield* harness.awaitTerminal({
            runOrdinal: ordinal,
            providerThread: row,
          });
          assert.equal(terminal.status, "completed");
          const requests = peer.calls().slice(before);
          if (driver === "opencode") {
            assert.deepEqual(requests, [
              ...(outcome === "relocated" && ordinal === 1 ? ["path", "move"] : []),
              "update",
              "get",
              "prompt",
            ]);
          } else {
            assert.deepEqual(requests, [
              "get_state",
              ...(ordinal === 1 ? ["set_session_name"] : []),
              "prompt",
              "get_state",
              "get_session_stats",
              "get_entries",
              "get_state",
            ]);
          }
        });
        yield* turn(1);
        const before = peer.calls().length;
        yield* session.resumeThread({ ...load, providerThread: row });
        assert.deepEqual(peer.calls().slice(before), []);
        assert.equal(forked.id, row.id);
        yield* turn(2);
        const updates = harness.eventsOf("provider_thread.updated");
        assert.isNotEmpty(updates);
        // Pi publishes the newly ensured replacement before the handoff is prepared.
        const publishesEnsure = driver === "pi" && outcome === "discarded";
        assert.isAbove(updates.length, publishesEnsure ? 1 : 0);
        for (const [index, { providerThread }] of updates.entries()) {
          assert.equal(providerThread.id, row.id);
          assert.equal(providerThread.nativeThreadRef?.nativeId, row.nativeThreadRef?.nativeId);
          assert.deepEqual(
            providerThread.handoffIds,
            publishesEnsure && index === 0 ? [] : row.handoffIds,
          );
          assert.deepEqual(providerThread.forkedFrom, row.forkedFrom);
        }
        const after = peer.calls().length;
        yield* session.resumeThread({
          ...load,
          providerThread: { ...row, id: ProviderThreadId.make("recovery-row") },
        });
        assert.deepEqual(peer.calls().slice(after), peer.reload);
      }).pipe(
        Effect.provide(
          makeTestLayer({
            state,
            configureMcp: false,
            idleTimeoutMs: 60000,
            adapterRegistryLayer: ProviderAdapterRegistry.layerSingle(adapter),
          }),
        ),
        Effect.scoped,
      );
    }).pipe(Effect.provide(AdapterHarness.testLayer())),
);
