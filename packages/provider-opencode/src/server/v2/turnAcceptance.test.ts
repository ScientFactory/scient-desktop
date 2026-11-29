import { assert, it } from "@effect/vitest";
import {
  NodeId,
  ProviderDriverKind,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
} from "@t3tools/contracts";
import type { OpenCodeClient } from "@opencode/client/effect";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type { OrchestrationV2ProviderTurn } from "@t3tools/contracts";
import { makeOpenCodeTurnAcceptance } from "./turnAcceptance.ts";

const driver = ProviderDriverKind.make("opencode");
const providerThreadId = ProviderThreadId.make("provider-thread:opencode-acceptance");
const promptId = "message:selected-prompt";

const selectedTurn = (nativeId = promptId): OrchestrationV2ProviderTurn => ({
  id: ProviderTurnId.make("provider-turn:selected"),
  providerThreadId,
  nodeId: NodeId.make("node:selected"),
  runAttemptId: RunAttemptId.make("attempt:selected"),
  nativeTurnRef: { driver, nativeId, strength: "strong" },
  ordinal: 1,
  status: "completed",
  startedAt: null,
  completedAt: null,
});

interface NativeMessage {
  readonly id: string;
  readonly type: string;
  readonly created: number;
}

/** Oldest first; a cursor is the position its page starts at, and pages hold two messages. */
const nativeClient = (history: ReadonlyArray<NativeMessage>) =>
  ({
    message: {
      list: (input: {
        readonly type?: string;
        readonly cursor?: string;
        readonly order?: string;
        readonly limit: number;
      }) => {
        const listed = history.filter((message) => !input.type || message.type === input.type);
        // A typed read has no order and starts with the newest message.
        const ordered = input.type ? listed.toReversed() : listed;
        const from = Number(input.cursor ?? 0);
        const to = from + Math.min(input.limit, 2);
        return Effect.succeed({
          data: ordered.slice(from, to).map(({ created, ...message }) => ({
            ...message,
            time: { created: DateTime.makeUnsafe(created) },
          })),
          cursor: to < ordered.length ? { next: String(to) } : {},
        });
      },
    },
  }) as unknown as OpenCodeClient;

const acceptance = (
  turn: OrchestrationV2ProviderTurn,
  history: ReadonlyArray<NativeMessage>,
  command?: { readonly cursor: string },
) => {
  const state = {
    sessionId: "session:opencode-acceptance",
    providerThread: { id: providerThreadId },
    active: undefined,
  };
  return Effect.gen(function* () {
    const lock = yield* Semaphore.make(1);
    const helper = makeOpenCodeTurnAcceptance({
      driver,
      lock,
      threads: new Map([[state.sessionId, state]]),
      emitProviderTurn: () => Effect.void,
      ref: (nativeId) => ({ driver, nativeId, strength: "strong" }),
      promptOf: () => promptId,
      getClient: () => nativeClient(history),
    });
    return yield* helper.forkBoundaryAfter(state.sessionId, providerThreadId, turn, command);
  });
};

const message = (id: string, created: number, type = "user"): NativeMessage => ({
  id,
  type,
  created,
});
const selected = message(promptId, 100);
const reply = message("message:reply", 101, "assistant");

it.effect("resolves the next prompt after a completed, strong native fork boundary", () =>
  Effect.gen(function* () {
    assert.strictEqual(
      yield* acceptance(selectedTurn(), [selected, reply, message("message:later", 110)]),
      "message:later",
    );
  }),
);

it.effect.each([
  { label: "missing from", history: [message("message:later", 110)] },
  { label: "duplicated in", history: [selected, selected] },
])("refuses a boundary $label native history", ({ history }) =>
  Effect.gen(function* () {
    const error = yield* acceptance(selectedTurn(), history).pipe(Effect.flip);
    assert.instanceOf(error, ProviderAdapter.ProviderAdapterProtocolError);
  }),
);

it.effect("refuses a weak native reference even if its id is in history", () =>
  Effect.gen(function* () {
    const turn = {
      ...selectedTurn(),
      nativeTurnRef: { driver, nativeId: promptId, strength: "weak" as const },
    };
    const error = yield* acceptance(turn, [selected]).pipe(Effect.flip);
    assert.instanceOf(error, ProviderAdapter.ProviderAdapterProtocolError);
  }),
);

// The selected turn is always followed by its reply; the cursor is the command's first position.
it.effect.each([
  {
    label: "the command's own prompt",
    after: [message("message:command", 110)],
    cursor: "2",
    cut: "message:command",
  },
  {
    label: "a command that starts with another message, even at the selected time",
    after: [message("message:command", 100, "assistant")],
    cursor: "2",
    cut: "message:command",
  },
  {
    label: "the first of two earlier prompts, whatever their clock says",
    after: [
      message("message:wake", 90, "synthetic"),
      message("message:external", 80),
      message("message:command", 110, "assistant"),
    ],
    cursor: "4",
    cut: "message:wake",
  },
])("cuts before a slash command at $label", ({ after, cursor, cut }) =>
  Effect.gen(function* () {
    const history = [selected, reply, ...after];
    assert.strictEqual(yield* acceptance(selectedTurn(), history, { cursor }), cut);
  }),
);

it.effect.each([
  { label: "the selected prompt is missing", history: [reply, reply], cursor: "1" },
  { label: "nothing follows a stale cursor", history: [selected, reply], cursor: "9" },
  { label: "its cursor is not after the selected prompt", history: [selected, reply], cursor: "" },
])("refuses a slash-command cut when $label", ({ history, cursor }) =>
  Effect.gen(function* () {
    const error = yield* acceptance(selectedTurn(), history, { cursor }).pipe(Effect.flip);
    assert.instanceOf(error, ProviderAdapter.ProviderAdapterProtocolError);
  }),
);
