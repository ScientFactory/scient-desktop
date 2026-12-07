import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { type OrchestrationV2RuntimeRequest, RunAttemptId } from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";

import {
  codexReplayPreamble,
  makeCodexReplayHarness,
  makeCodexReplayTranscript,
  makeCodexReplayTurn,
  makeCodexTestTurnInput,
} from "./CodexAdapterV2.replay.testkit.ts";

const services = Layer.mergeAll(
  IdAllocator.layer,
  McpProviderSessions.layer,
  NodeServices.layer,
  NodeCrypto.layer,
);

const nativeThreadId = "url-elicitation-thread";
const nativeTurnId = "url-elicitation-turn";
const prompt = "Sign in to CRM.";

const elicitUrl = (id: number, url: string) =>
  ({
    type: "emit_inbound",
    label: `elicitation ${id}`,
    frame: {
      id,
      method: "mcpServer/elicitation/request",
      params: {
        threadId: nativeThreadId,
        turnId: nativeTurnId,
        serverName: "crm",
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
