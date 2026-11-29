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

const acceptance = (
  turn: OrchestrationV2ProviderTurn,
  prompts: ReadonlyArray<string | { readonly id: string; readonly created: number }>,
  command?: {
    readonly cursor: string;
    readonly first?: { readonly id: string; readonly created: number };
  },
) => {
  const nativeClient = {
    message: {
      // Newest first, created 10 ms apart; every prompt here is a user message.
      list: (input: { readonly type?: string }) =>
        Effect.succeed({
          data:
            input.type === "user"
              ? prompts.map((prompt, index) => ({
                  id: typeof prompt === "string" ? prompt : prompt.id,
                  type: "user",
                  time: {
                    created: DateTime.makeUnsafe(
                      typeof prompt === "string" ? 10 * (prompts.length - index) : prompt.created,
                    ),
                  },
                }))
              : // A slash command's cut is read without a type filter, from its cursor.
                input.type === undefined && command?.first !== undefined
                ? [
                    {
                      id: command.first.id,
                      time: { created: DateTime.makeUnsafe(command.first.created) },
                    },
                  ]
                : [],
          cursor: {},
        }),
    },
  } as unknown as OpenCodeClient;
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
      getClient: () => nativeClient,
    });
    return yield* helper.forkBoundaryAfter(
      state.sessionId,
      providerThreadId,
      turn,
      command === undefined ? undefined : { cursor: command.cursor },
    );
  });
};

it.effect("resolves the next prompt after a completed, strong native fork boundary", () =>
  Effect.gen(function* () {
    assert.strictEqual(
      yield* acceptance(selectedTurn(), ["message:later", promptId]),
      "message:later",
    );
  }),
);

it.effect("refuses a boundary missing from native history", () =>
  Effect.gen(function* () {
    const error = yield* acceptance(selectedTurn(), ["message:later"]).pipe(Effect.flip);
    assert.instanceOf(error, ProviderAdapter.ProviderAdapterProtocolError);
  }),
);

it.effect("refuses an ambiguous duplicate boundary in native history", () =>
  Effect.gen(function* () {
    const error = yield* acceptance(selectedTurn(), [promptId, promptId]).pipe(Effect.flip);
    assert.instanceOf(error, ProviderAdapter.ProviderAdapterProtocolError);
  }),
);

it.effect("refuses a weak native reference even if its id is in history", () =>
  Effect.gen(function* () {
    const turn = {
      ...selectedTurn(),
      nativeTurnRef: { driver, nativeId: promptId, strength: "weak" as const },
    };
    const error = yield* acceptance(turn, [promptId]).pipe(Effect.flip);
    assert.instanceOf(error, ProviderAdapter.ProviderAdapterProtocolError);
  }),
);

const commandAt = (id: string, created: number, cursor = "cursor:next") => ({
  cursor,
  first: { id, created },
});

// The selected prompt is created at 10 and each later native prompt 10 ms after the previous.
it.effect.each([
  {
    label: "its first message when that precedes the next native prompt",
    prompts: ["message:later", promptId],
    command: commandAt("message:command", 15),
    cut: "message:command",
  },
  {
    label: "a wake or external prompt sent before the command",
    prompts: ["message:wake", promptId],
    command: commandAt("message:command", 30),
    cut: "message:wake",
  },
  {
    label: "its own prompt by native position, not its listed time",
    prompts: ["message:command", promptId],
    command: commandAt("message:command", 0),
    cut: "message:command",
  },
  {
    label: "its first message when no native prompt follows the selected one",
    prompts: [promptId],
    command: commandAt("message:command", 20),
    cut: "message:command",
  },
])("cuts a slash command at $label", ({ prompts, command, cut }) =>
  Effect.gen(function* () {
    assert.strictEqual(yield* acceptance(selectedTurn(), prompts, command), cut);
  }),
);

it.effect.each([
  {
    label: "the selected prompt is absent",
    prompts: ["message:later"],
    command: commandAt("message:command", 20),
  },
  {
    label: "the selected prompt is ambiguous",
    prompts: [promptId, promptId],
    command: commandAt("message:command", 20),
  },
  {
    label: "no message follows a stale cursor",
    prompts: ["message:later", promptId],
    command: { cursor: "cursor:stale" },
  },
  {
    label: "an empty cursor reads a prompt at or before the selected one",
    prompts: [promptId],
    command: commandAt(promptId, 10, ""),
  },
  {
    label: "its first message is not after the selected prompt",
    prompts: [promptId],
    command: commandAt("message:command", 10),
  },
  {
    label: "its first message ties the next native prompt",
    prompts: ["message:wake", promptId],
    command: commandAt("message:command", 20),
  },
  {
    label: "the selected and next prompts cannot be ordered by time",
    prompts: [{ id: "message:wake", created: 10 }, promptId],
    command: commandAt("message:command", 30),
  },
  {
    label: "two native prompts tie for the earliest cut",
    prompts: [{ id: "message:other", created: 20 }, "message:wake", promptId],
    command: commandAt("message:command", 30),
  },
])("refuses a slash-command cut when $label", ({ prompts, command }) =>
  Effect.gen(function* () {
    const error = yield* acceptance(selectedTurn(), prompts, command).pipe(Effect.flip);
    assert.instanceOf(error, ProviderAdapter.ProviderAdapterProtocolError);
  }),
);
