import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { type OrchestrationV2RuntimeRequest, RunAttemptId } from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scheduler from "effect/Scheduler";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as CodexReplay from "effect-codex-app-server/replay";

import {
  codexReplayPreamble,
  makeCodexReplayHarness,
  makeCodexReplayTranscript,
  makeCodexReplayTurn,
  makeCodexTestTurnInput,
  withConfigReads,
} from "./CodexAdapterV2.replay.testkit.ts";

const services = Layer.mergeAll(
  IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
  McpProviderSessions.layer,
  NodeServices.layer,
  NodeCrypto.layer,
);

const nativeThreadId = "url-elicitation-thread";
const nativeTurnId = "url-elicitation-turn";
const prompt = "Sign in to CRM.";

const elicitUrl = (id: number, url: string, serverName = "crm") =>
  ({
    type: "emit_inbound",
    label: `elicitation ${id}`,
    frame: {
      id,
      method: "mcpServer/elicitation/request",
      params: {
        threadId: nativeThreadId,
        turnId: nativeTurnId,
        serverName,
        mode: "url",
        message: "Sign in to CRM.",
        elicitationId: `sign-in-${id}`,
        url,
      },
    },
  }) as const;

const turnCompleted = (status: "completed" | "interrupted") =>
  ({
    type: "emit_inbound",
    label: "turn/completed",
    frame: {
      method: "turn/completed",
      params: { threadId: nativeThreadId, turn: makeCodexReplayTurn({ id: nativeTurnId, status }) },
    },
  }) as const;

describe("Codex URL-mode MCP elicitations", () => {
  it.effect("asks the person to open a safe link even in Full access and refuses others", () =>
    Effect.gen(function* () {
      const url = "https://auth.example.com/authorize?state=1";
      const pending = yield* Queue.unbounded<OrchestrationV2RuntimeRequest>();
      const harness = yield* makeCodexReplayHarness(
        makeCodexReplayTranscript({
          scenario: "codex-url-elicitation",
          entries: [
            ...codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt }),
            elicitUrl(10, "file:///etc/passwd"),
            { type: "expect_outbound", frame: { id: 10, result: { action: "cancel" } } },
            elicitUrl(11, url),
            { type: "expect_outbound", frame: { id: 11, result: { action: "accept" } } },
            turnCompleted("completed"),
          ],
        }),
        (event) =>
          event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending"
            ? Queue.offer(pending, event.runtimeRequest)
            : Effect.void,
      );
      // The test runtime policy is Full access.
      yield* harness.runtime.startTurn(
        makeCodexTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("codex-url-elicitation-attempt"),
          text: prompt,
        }),
      );
      const request = yield* Effect.raceFirst(
        Queue.take(pending),
        harness.firstTerminal.pipe(Effect.andThen(Effect.die("The link was answered unseen"))),
      );
      const cards = harness.events.flatMap((event) =>
        event.type === "turn_item.updated" && event.turnItem.type === "approval_request"
          ? [event.turnItem]
          : [],
      );
      assert.deepEqual(
        cards.map((card) => card.url),
        [url],
      );
      yield* harness.runtime.respondToRuntimeRequest({ requestId: request.id, decision: "accept" });
      yield* harness.firstTerminal;
    }).pipe(Effect.scoped, Effect.provide(services)),
  );
});

const ask = (id: number, method: string, params: Record<string, unknown>) =>
  ({
    type: "emit_inbound",
    label: method,
    frame: { id, method, params: { threadId: nativeThreadId, turnId: nativeTurnId, ...params } },
  }) as const;

const mcpCall = (method: "item/started" | "item/completed", server = "crm") =>
  ({
    type: "emit_inbound",
    label: method,
    frame: {
      method,
      params: {
        threadId: nativeThreadId,
        turnId: nativeTurnId,
        item: {
          type: "mcpToolCall",
          id: `${server}-call`,
          server,
          tool: "sign_in",
          arguments: {},
          status: method === "item/started" ? "inProgress" : "completed",
          ...(method === "item/completed"
            ? { result: { content: [{ type: "text", text: "sign-in expired" }] } }
            : {}),
        },
      },
    },
  }) as const;

/** Replays `entries`, holding the entry labelled `gated` until `cardsOpen` cards are open. */
const replayHoldingUntilCardsOpen = (
  scenario: string,
  entries: ReadonlyArray<CodexReplay.CodexAppServerReplayEntry>,
  gated: string,
  cardsOpen: number,
) =>
  Effect.gen(function* () {
    const transcript = makeCodexReplayTranscript({
      scenario,
      entries: [...codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt }), ...entries],
    });
    const open = yield* Deferred.make<void>();
    const driver = yield* CodexReplay.makeReplayDriver(withConfigReads(transcript), {
      beforeEmitInbound: (entry) => (entry.label === gated ? Deferred.await(open) : Effect.void),
    });
    const pending: Array<OrchestrationV2RuntimeRequest> = [];
    const harness = yield* makeCodexReplayHarness(
      transcript,
      (event) =>
        event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending"
          ? Effect.suspend(() =>
              pending.push(event.runtimeRequest) === cardsOpen
                ? Deferred.succeed(open, undefined)
                : Effect.void,
            )
          : Effect.void,
      undefined,
      undefined,
      undefined,
      undefined,
      { replayDriver: driver },
    );
    yield* harness.runtime.startTurn(
      makeCodexTestTurnInput({
        threadId: harness.threadId,
        providerThread: harness.providerThread,
        now: yield* DateTime.now,
        attemptId: RunAttemptId.make(`${scenario}-attempt`),
        text: prompt,
      }),
    );
    yield* harness.firstTerminal;
    // Each answer Codex did not expect would be an unexpected outbound frame.
    assert.isNull((yield* Ref.get(driver.state)).failure);
    const cancelledAt = (request: OrchestrationV2RuntimeRequest) =>
      harness.events.findIndex(
        (event) =>
          event.type === "runtime_request.updated" &&
          event.runtimeRequest.id === request.id &&
          event.runtimeRequest.status === "cancelled",
      );
    return { harness, pending, cancelledAt };
  });

describe("Codex requests that Codex ends itself", () => {
  // Codex can end a turn before, or without, serverRequest/resolved for its open requests.
  it.effect.each([
    { status: "completed", cancelled: ["mcp-elicitation", "user_input"] },
    { status: "interrupted", cancelled: ["file-change", "mcp-elicitation", "user_input"] },
  ] as const)(
    "cancels the cards a $status turn ends before the turn ends",
    ({ status, cancelled }) =>
      Effect.gen(function* () {
        const { harness, pending, cancelledAt } = yield* replayHoldingUntilCardsOpen(
          `codex-requests-at-${status}-turn-end`,
          [
            ask(20, "item/fileChange/requestApproval", {
              itemId: "patch",
              startedAtMs: 0,
              reason: null,
              grantRoot: null,
            }),
            ask(21, "item/tool/requestUserInput", {
              itemId: "question",
              questions: [
                {
                  id: "q1",
                  header: "Choice",
                  question: "Pick one",
                  options: [{ label: "Yes", description: "Proceed" }],
                },
              ],
            }),
            elicitUrl(22, "https://auth.example.com/authorize"),
            turnCompleted(status),
          ],
          "turn/completed",
          3,
        );
        const terminalAt = harness.events.findIndex((event) => event.type === "turn.terminal");
        assert.deepEqual(
          pending
            .filter((request) => {
              const at = cancelledAt(request);
              return at !== -1 && at < terminalAt;
            })
            .map((request) => request.kind)
            .toSorted(),
          [...cancelled],
        );
        // A cancelled card takes no late answer.
        const elicitation = pending.find((request) => request.kind === "mcp-elicitation")!;
        const late = yield* Effect.flip(
          harness.runtime.respondToRuntimeRequest({
            requestId: elicitation.id,
            decision: "accept",
          }),
        );
        assert.include(String(late.cause), "No pending Codex runtime request");
      }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.effect("cancels a link card when the MCP call that asked for it ends", () =>
    Effect.gen(function* () {
      const { harness, pending, cancelledAt } = yield* replayHoldingUntilCardsOpen(
        "codex-elicitation-call-end",
        [
          mcpCall("item/started"),
          elicitUrl(30, "https://auth.example.com/authorize"),
          mcpCall("item/completed"),
          turnCompleted("completed"),
        ],
        "item/completed",
        1,
      );
      // Before the call's own completion is shown, and so before the turn ends.
      const callCompletedAt = harness.events.findIndex(
        (event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type !== "approval_request" &&
          event.turnItem.status === "completed",
      );
      assert.equal(pending.length, 1);
      assert.isAbove(cancelledAt(pending[0]!), -1);
      assert.isBelow(cancelledAt(pending[0]!), callCompletedAt);
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  // The card is prepared asynchronously; the call can end before it is enrolled.
  it.effect("shows no card when the MCP call asking it ends before the card opens", () =>
    Effect.gen(function* () {
      const callStarted = yield* Deferred.make<void>();
      const preparing = yield* Deferred.make<Fiber.Fiber<unknown, unknown>>();
      const callEnded = yield* Deferred.make<void>();
      const handlerDone = yield* Deferred.make<void>();
      // A request under Scient's own server name reads its session while its card is prepared.
      const sessions = Layer.effect(
        McpProviderSessions.McpProviderSessions,
        Effect.gen(function* () {
          const real = yield* McpProviderSessions.McpProviderSessions;
          return McpProviderSessions.McpProviderSessions.of({
            ...real,
            findApprovalRequest: (threadId, message) =>
              Effect.fiber.pipe(
                Effect.flatMap((handler) => Deferred.succeed(preparing, handler)),
                Effect.andThen(Deferred.await(callEnded)),
                Effect.andThen(real.findApprovalRequest(threadId, message)),
              ),
          });
        }),
      ).pipe(Layer.provide(McpProviderSessions.layer));
      const transcript = makeCodexReplayTranscript({
        scenario: "codex-elicitation-call-ends-first",
        entries: [
          ...codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt }),
          mcpCall("item/started", "scient"),
          elicitUrl(40, "https://auth.example.com/authorize", "scient"),
          mcpCall("item/completed", "scient"),
          turnCompleted("completed"),
        ],
      });
      const driver = yield* CodexReplay.makeReplayDriver(withConfigReads(transcript), {
        beforeEmitInbound: (entry) =>
          entry.label === "elicitation 40"
            ? Deferred.await(callStarted)
            : entry.label === "item/completed"
              ? Effect.asVoid(Deferred.await(preparing))
              : entry.label === "turn/completed"
                ? Deferred.await(handlerDone)
                : Effect.void,
      });
      const pending = yield* Queue.unbounded<OrchestrationV2RuntimeRequest>();
      yield* Effect.gen(function* () {
        const harness = yield* makeCodexReplayHarness(
          transcript,
          (event) =>
            event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending"
              ? Queue.offer(pending, event.runtimeRequest)
              : event.type === "turn_item.updated" && event.turnItem.type === "dynamic_tool"
                ? Deferred.succeed(
                    event.turnItem.status === "completed" ? callEnded : callStarted,
                    undefined,
                  )
                : Effect.void,
          undefined,
          undefined,
          undefined,
          undefined,
          { replayDriver: driver },
        );
        yield* harness.runtime.startTurn(
          makeCodexTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now: yield* DateTime.now,
            attemptId: RunAttemptId.make("codex-elicitation-call-ends-first-attempt"),
            text: prompt,
          }),
        );
        const handler = yield* Deferred.await(preparing);
        const outcome = yield* Effect.raceFirst(
          Fiber.await(handler).pipe(Effect.map(Exit.hasInterrupts)),
          Queue.take(pending).pipe(Effect.as("card shown" as const)),
        );
        assert.isTrue(outcome, "the handler stops without a card or a reply");
        yield* Deferred.succeed(handlerDone, undefined);
        yield* harness.firstTerminal;
        assert.isNull((yield* Ref.get(driver.state)).failure);
      }).pipe(Effect.provide(sessions));
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
          NodeServices.layer,
          NodeCrypto.layer,
        ),
      ),
    ),
  );
  it.effect("cleans up a link card that Codex resolves while it is being published", () => {
    let handler: Fiber.Fiber<unknown, unknown> | undefined;
    // Publication has no suspension of its own; yielding at every step lets the resolution in.
    class StepScheduler extends Scheduler.MixedScheduler {
      override shouldYield(fiber: Fiber.Fiber<unknown, unknown>) {
        return fiber === handler || super.shouldYield(fiber);
      }
    }
    const sessions = Layer.effect(
      McpProviderSessions.McpProviderSessions,
      Effect.gen(function* () {
        const real = yield* McpProviderSessions.McpProviderSessions;
        return McpProviderSessions.McpProviderSessions.of({
          ...real,
          findApprovalRequest: (threadId, message) =>
            Effect.withFiber((fiber) => {
              handler = fiber;
              return real.findApprovalRequest(threadId, message);
            }),
        });
      }),
    ).pipe(Layer.provide(McpProviderSessions.layer));
    return Effect.gen(function* () {
      const publishing = yield* Deferred.make<void>();
      const transcript = makeCodexReplayTranscript({
        scenario: "codex-elicitation-resolved-while-published",
        entries: [
          ...codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt }),
          elicitUrl(50, "https://auth.example.com/authorize", "scient"),
          {
            type: "emit_inbound",
            label: "serverRequest/resolved",
            frame: {
              method: "serverRequest/resolved",
              params: { threadId: nativeThreadId, requestId: 50 },
            },
          },
          turnCompleted("completed"),
        ],
      });
      const driver = yield* CodexReplay.makeReplayDriver(withConfigReads(transcript), {
        beforeEmitInbound: (entry) =>
          entry.label === "serverRequest/resolved"
            ? Deferred.await(publishing)
            : entry.label === "turn/completed"
              ? Effect.asVoid(Fiber.await(handler!))
              : Effect.void,
      });
      const harness = yield* makeCodexReplayHarness(
        transcript,
        (event) =>
          event.type === "node.updated" &&
          event.node.kind === "approval_request" &&
          event.node.status === "waiting"
            ? Deferred.succeed(publishing, undefined)
            : Effect.void,
        undefined,
        undefined,
        undefined,
        undefined,
        { replayDriver: driver },
      );
      yield* harness.runtime.startTurn(
        makeCodexTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("codex-elicitation-resolved-while-published-attempt"),
          text: prompt,
        }),
      );
      yield* harness.firstTerminal;
      const requests = harness.events.flatMap((event) =>
        event.type === "runtime_request.updated" ? [event.runtimeRequest] : [],
      );
      assert.deepEqual(
        requests.map((request) => request.status),
        ["pending", "cancelled"],
      );
      const late = yield* Effect.flip(
        harness.runtime.respondToRuntimeRequest({
          requestId: requests[0]!.id,
          decision: "accept",
        }),
      );
      assert.include(String(late.cause), "No pending Codex runtime request");
    }).pipe(
      Effect.provide(sessions),
      Effect.provideService(Scheduler.Scheduler, new StepScheduler()),
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
          NodeServices.layer,
          NodeCrypto.layer,
        ),
      ),
    );
  });
});
