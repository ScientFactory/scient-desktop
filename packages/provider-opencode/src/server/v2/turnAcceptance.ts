/**
 * OpenCode native acceptance and confirmed prompt boundaries.
 *
 * A turn is accepted when OpenCode starts executing it or answers its
 * command. A client-chosen prompt boundary is confirmed only by the native
 * prompt response, and a fork cut is resolved from complete native history.
 */
import { type OpenCodeClient, Session } from "@opencode/client/effect";
import type {
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
  ProviderDriverKind,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { paginate } from "./OpenCode2Client.ts";

interface AcceptanceTurn {
  providerTurn: OrchestrationV2ProviderTurn;
  /** The last state emitted for this turn; the event feed may already have settled it. */
  readonly emittedProviderTurn?: OrchestrationV2ProviderTurn;
  readonly unsent: boolean;
}

interface AcceptanceThread<Turn> {
  readonly sessionId: string;
  readonly providerThread: Pick<OrchestrationV2ProviderThread, "id">;
  readonly active: Turn | undefined;
}

export const makeOpenCodeTurnAcceptance = <
  Turn extends AcceptanceTurn,
  State extends AcceptanceThread<Turn>,
  E,
  R,
>(input: {
  readonly driver: ProviderDriverKind;
  readonly lock: Semaphore.Semaphore;
  readonly threads: ReadonlyMap<string, State>;
  readonly emitProviderTurn: (
    turn: Turn,
    providerTurn: OrchestrationV2ProviderTurn,
  ) => Effect.Effect<void, E, R>;
  readonly ref: (nativeId: string) => NonNullable<OrchestrationV2ProviderTurn["nativeTurnRef"]>;
  readonly promptOf: (turn: OrchestrationV2ProviderTurn) => string | undefined;
  /** Read once per fork, since a reconnect replaces the session's client. */
  readonly getClient: () => OpenCodeClient;
}) => {
  const { driver, lock, threads, emitProviderTurn, ref, promptOf, getClient } = input;

  const markTurnAccepted = Effect.fnUntraced(function* (state: State, turn: Turn) {
    if (state.active !== turn || turn.unsent || turn.providerTurn.acceptedAt !== undefined) return;
    turn.providerTurn = {
      ...turn.providerTurn,
      nativeAcceptance: "accepted",
      acceptedAt: yield* DateTime.now,
    };
    yield* emitProviderTurn(turn, turn.providerTurn);
  });

  const confirmPromptBoundary = (
    state: State,
    turn: Turn,
    response: { readonly id: string; readonly sessionID: string },
    offeredId: string,
    turnInput: ProviderAdapter.ProviderAdapterV2TurnInput,
  ) =>
    lock.withPermit(
      Effect.gen(function* () {
        if (
          response.id !== offeredId ||
          response.sessionID !== state.sessionId ||
          threads.get(state.sessionId) !== state ||
          state.providerThread.id !== turnInput.providerThread.id ||
          (state.active !== undefined && state.active !== turn)
        )
          return;
        // Only the native response can confirm a client-chosen message boundary.
        // The ordered event feed may already have settled this exact turn.
        const latest = turn.emittedProviderTurn ?? turn.providerTurn;
        if (
          latest.runAttemptId !== turnInput.attemptId ||
          latest.nodeId !== turnInput.rootNodeId ||
          latest.providerThreadId !== turnInput.providerThread.id ||
          latest.nativeTurnRef?.nativeId !== offeredId ||
          latest.nativeTurnRef.driver !== driver
        )
          return;
        turn.providerTurn = {
          ...latest,
          nativeTurnRef: ref(response.id),
          nativeAcceptance: "accepted",
          acceptedAt: latest.acceptedAt ?? (yield* DateTime.now),
        };
        yield* emitProviderTurn(turn, turn.providerTurn);
      }),
    );

  // OpenCode's cut is exclusive; frozen evidence ends at the included turn.
  // Resolve the next native prompt from complete history, never from later app turns.
  const forkBoundaryAfter = Effect.fnUntraced(function* (
    sessionId: string,
    providerThreadId: OrchestrationV2ProviderThread["id"],
    selected: OrchestrationV2ProviderTurn,
    // The next retained turn, when it is a slash command with no prompt id to cut at.
    command?: { readonly cursor: string },
  ) {
    const messageId = promptOf(selected);
    if (
      selected.providerThreadId !== providerThreadId ||
      selected.nativeTurnRef?.driver !== driver ||
      selected.nativeTurnRef.strength !== "strong" ||
      messageId === undefined ||
      selected.status !== "completed"
    ) {
      return yield* new ProviderAdapter.ProviderAdapterProtocolError({
        driver,
        detail: "This OpenCode fork has no confirmed completed native prompt boundary.",
      });
    }
    const client = getClient();
    // Only prompts can be cuts. Listing them by type also skips compaction
    // messages that the bundled SDK cannot decode (OpenCode 2.2.5 omits `recent`).
    const history = yield* Stream.fromIterable(["user", "synthetic"] as const).pipe(
      Stream.flatMap((type) =>
        paginate({ sessionID: Session.ID.make(sessionId), limit: 100, type }, client.message.list),
      ),
      Stream.runCollect,
    );
    // Native order is an unexposed sequence; creation time stands in for it across message types.
    const prompts = history.toSorted((left, right) =>
      DateTime.Order(right.time.created, left.time.created),
    );
    const ids = prompts.map((message) => String(message.id));
    const index = ids.indexOf(messageId);
    if (index < 0 || new Set(ids).size !== ids.length) {
      return yield* new ProviderAdapter.ProviderAdapterProtocolError({
        driver,
        detail: "The confirmed OpenCode fork boundary is absent or ambiguous in native history.",
      });
    }
    const next = index === 0 ? undefined : prompts[index - 1]!;
    if (command === undefined) return next === undefined ? null : String(next.id);
    // The command's cursor dates from its dispatch, so a wake or external prompt
    // after the selected turn can precede the first message after that cursor.
    const page = yield* client.message.list({
      sessionID: Session.ID.make(sessionId),
      ...(command.cursor ? { cursor: command.cursor } : { order: "asc" }),
      limit: 1,
    });
    const first = page.data[0];
    const unordered = new ProviderAdapter.ProviderAdapterProtocolError({
      driver,
      detail: "The OpenCode slash command does not demonstrably follow the fork boundary.",
    });
    const selectedTime = prompts[index]!.time.created;
    const nextTime = next?.time.created;
    const older = prompts[index + 1];
    if (
      first === undefined ||
      (nextTime !== undefined && DateTime.Order(nextTime, selectedTime) === 0) ||
      (older !== undefined && DateTime.Order(older.time.created, selectedTime) === 0)
    ) {
      return yield* unordered;
    }
    const position = ids.indexOf(String(first.id));
    // When the cursor found a prompt, use the copy already present in history.
    const firstTime = position >= 0 ? prompts[position]!.time.created : first.time.created;
    if (DateTime.Order(firstTime, selectedTime) <= 0) return yield* unordered;
    if (next === undefined) return String(first.id);
    const order = DateTime.Order(firstTime, next.time.created);
    if (order < 0) return String(first.id);
    const later = prompts[index - 2];
    if (later !== undefined && DateTime.Order(later.time.created, next.time.created) === 0) {
      return yield* unordered;
    }
    if (String(first.id) === String(next.id)) return String(next.id);
    if (order === 0) return yield* unordered;
    return String(next.id);
  });

  return { markTurnAccepted, confirmPromptBoundary, forkBoundaryAfter };
};
