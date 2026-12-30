import { EnvironmentSupervisor } from "@t3tools/client-runtime/connection";
import { subscribeDynamicWithInput } from "@t3tools/client-runtime/rpc";
import {
  createEnvironmentRpcCommand,
  createEnvironmentSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { OfficeError } from "@t3tools/contracts/scientOffice";
import type { WordClient } from "@scientfactory/scient-office/session";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { connectionAtomRuntime } from "~/connection/runtime";

const isOfficeError = Schema.is(OfficeError);

/** Each open editor, by its id, and how to connect it once more. */
const editors = new Map<string, { readonly word: WordClient; again: () => void }>();

/** Until the returned function is called, `officeLine` with this id feeds it. */
export function joinOffice(clientId: string, word: WordClient) {
  editors.set(clientId, { word, again: () => {} });
  return () => void editors.delete(clientId);
}
export const officeAgain = (clientId: string) => editors.get(clientId)?.again();

interface Address {
  readonly cwd: string;
  readonly path: string;
  readonly clientId: string;
}

/**
 * One editor's line to the document the server holds. Every event matters, so each goes to the
 * editor right here; the atom only keeps the line open.
 */
export const officeLine = createEnvironmentSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:scient-office:document",
  subscribe: (input: Address) => {
    const word = () => editors.get(input.clientId)?.word;
    const events = subscribeDynamicWithInput(
      WS_METHODS.subscribeOfficeDocument,
      () => Effect.sync(() => ({ ...input, ...word()?.had })),
      {
        resubscribeOnCompleteAfter: "1 second",
        retryExpectedFailureAfter: "1 second",
        onExpectedFailure: (cause) =>
          Effect.sync(() => {
            const problem = Cause.squash(cause);
            const code = isOfficeError(problem) ? problem.code : "disconnected";
            word()?.fail(problem instanceof Error ? problem.message : String(problem), code);
          }),
        resubscribe: Stream.callback<void>((queue) =>
          Effect.sync(() => {
            const editor = editors.get(input.clientId);
            if (editor !== undefined) editor.again = () => void Queue.offerUnsafe(queue, undefined);
          }),
        ),
      },
    ).pipe(Stream.map(([, event]) => Effect.sync(() => word()?.hear(event))));
    // Whoever has the turn must know at once that nobody hears them any more.
    const breaks = Stream.unwrap(
      Effect.map(EnvironmentSupervisor.EnvironmentSupervisor, ({ session }) =>
        SubscriptionRef.changes(session),
      ),
    ).pipe(
      Stream.filter(Option.isNone),
      Stream.map(() => Effect.sync(() => word()?.lost())),
    );
    return Stream.merge(events, breaks).pipe(
      Stream.mapEffect((tell) => tell),
      Stream.drain,
    );
  },
  idleTtlMs: 0,
});

export const officeSend = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:scient-office:send",
  tag: WS_METHODS.officeSend,
  // Each editor sends one thing after the other itself.
  concurrency: { mode: "parallel" },
});
