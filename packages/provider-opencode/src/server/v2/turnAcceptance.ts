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
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { paginate } from "./OpenCode2Client.ts";

interface AcceptanceTurn {
  providerTurn: OrchestrationV2ProviderTurn;
  readonly promptId: string | undefined;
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
    turnInput: ProviderAdapter.ProviderAdapterTurnInput,
  ) =>
    lock.withPermit(
      Effect.gen(function* () {
        if (
          turn.promptId !== offeredId ||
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
        // A report can move the start of history before the next provider update.
        // The response acknowledges our prompt, but only confirms a cut at that same ID.
        const boundary = turn.providerTurn.nativeTurnRef;
        if (
          latest.runAttemptId !== turnInput.attemptId ||
          latest.nodeId !== turnInput.rootNodeId ||
          latest.providerThreadId !== turnInput.providerThread.id ||
          boundary?.driver !== driver
        )
          return;
        turn.providerTurn = {
          ...latest,
          nativeTurnRef: boundary.nativeId === offeredId ? ref(response.id) : boundary,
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
    const unlocated = new ProviderAdapter.ProviderAdapterProtocolError({
      driver,
      detail: "The confirmed OpenCode fork boundary is absent or ambiguous in native history.",
    });
    if (command !== undefined) {
      // The command's cursor dates from its dispatch, so a wake or external prompt can sit
      // between it and the selected turn. Only the full history gives their native order.
      const history = yield* paginate(
        { sessionID: Session.ID.make(sessionId), order: "asc" as const, limit: 100 },
        client.message.list,
      ).pipe(Stream.runCollect);
      const page = yield* client.message.list({
        sessionID: Session.ID.make(sessionId),
        ...(command.cursor ? { cursor: command.cursor } : { order: "asc" }),
        limit: 1,
      });
      const ids = history.map((message) => String(message.id));
      const index = ids.indexOf(messageId);
      const first = ids.indexOf(String(page.data[0]?.id));
      if (index < 0 || first <= index || new Set(ids).size !== ids.length) return yield* unlocated;
      const prompt = history.findIndex(
        (message, position) =>
          position > index && (message.type === "user" || message.type === "synthetic"),
      );
      return ids[prompt < 0 ? first : Math.min(prompt, first)]!;
    }
    // Only prompts can be cuts, and the next turn is one, so list them by type.
    const history = yield* Stream.fromIterable(["user", "synthetic"] as const).pipe(
      Stream.flatMap((type) =>
        paginate({ sessionID: Session.ID.make(sessionId), limit: 100, type }, client.message.list),
      ),
      Stream.runCollect,
    );
    const prompts = history
      .toSorted((left, right) => DateTime.Order(right.time.created, left.time.created))
      .map((message) => String(message.id));
    const index = prompts.indexOf(messageId);
    if (index < 0 || new Set(prompts).size !== prompts.length) return yield* unlocated;
    return index === 0 ? null : prompts[index - 1]!;
  });

  return { markTurnAccepted, confirmPromptBoundary, forkBoundaryAfter };
};
