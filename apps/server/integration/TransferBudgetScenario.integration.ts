import {
  ProviderInstanceId,
  RunId,
  type OrchestrationV2ShellStreamItem,
  type ProviderDriverKind,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";

import { TRANSFER_HISTORY_TURN_COUNT } from "./fixtures/transferBudget.ts";
import { THREAD_ID } from "./TransferBudgetV2Fixture.integration.ts";

export const TRANSFER_THREAD_ID = THREAD_ID;
const TRANSFER_MEASURED_TURN_INDEX = TRANSFER_HISTORY_TURN_COUNT;

/** A projected shell may already contain the final state at an earlier event cursor. */
export function isMeasuredTransferShellUpdate(
  item: OrchestrationV2ShellStreamItem,
  provider: ProviderDriverKind,
  afterSequence: number,
): item is Extract<OrchestrationV2ShellStreamItem, { readonly kind: "thread.updated" }> {
  return (
    item.kind === "thread.updated" &&
    item.sequence > afterSequence &&
    item.thread.id === TRANSFER_THREAD_ID &&
    item.thread.providerInstanceId === ProviderInstanceId.make(provider) &&
    item.thread.latestRunId === RunId.make(`run-${TRANSFER_MEASURED_TURN_INDEX}`) &&
    item.thread.activeRunId === null &&
    item.thread.latestRunCompletedAt != null
  );
}

/** Takes from the queue until one value matches, and returns everything taken. */
export const collectQueueUntil = Effect.fn("TransferBudget.collectQueueUntil")(function* <A>(
  queue: Queue.Queue<A>,
  predicate: (value: A) => boolean,
  waitDescription: string,
) {
  return yield* Effect.gen(function* () {
    const values: A[] = [];
    while (true) {
      const value = yield* Queue.take(queue);
      values.push(value);
      if (predicate(value)) return values;
    }
  }).pipe(
    Effect.timeoutOrElse({
      duration: "10 seconds",
      orElse: () => Effect.die(new Error(`Timed out waiting for ${waitDescription}`)),
    }),
  );
});

export { TRANSFER_HISTORY_TURN_COUNT };
