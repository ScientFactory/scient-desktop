import type { AccountConnectedCodeSource } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type { CodeLook } from "./codeSourcesHelper.ts";
import type { CodeCandidate } from "./messageCodes.ts";

/**
 * Code sources on any computer, beside Messages and Mail on a Mac: a connected mailbox, linked
 * WhatsApp. The owner of each registers one with Accounts; Accounts asks only those the person
 * switched on. A reader keeps message text to itself: only candidates come back.
 */
export interface ConnectedCodeReader {
  /** This reader's sources now, with what each needs; whether each is on is Accounts'. */
  readonly sources: Effect.Effect<ReadonlyArray<Omit<AccountConnectedCodeSource, "on">>>;
  /** The codes in one source for one look; none when it can't be read. */
  readonly read: (sourceId: string, look: CodeLook) => Effect.Effect<ReadonlyArray<CodeCandidate>>;
}

/** Every source of every reader; a reader that fails lists none. */
export const listConnectedSources = (readers: ReadonlyArray<ConnectedCodeReader>) =>
  Effect.forEach(readers, (reader) => reader.sources.pipe(Effect.orElseSucceed(() => [])), {
    concurrency: "unbounded",
  }).pipe(Effect.map((lists) => lists.flat()));

/** The codes in the sources switched on (`on`), read at once; a source that fails gives none. */
export const readConnectedSources = Effect.fn("Accounts.readConnectedCodeSources")(function* (
  readers: ReadonlyArray<ConnectedCodeReader>,
  on: (sourceId: string) => boolean,
  look: CodeLook,
) {
  const found = yield* Effect.forEach(
    readers,
    (reader) =>
      reader.sources.pipe(
        Effect.flatMap((sources) =>
          Effect.forEach(
            sources.filter((source) => source.state === "ready" && on(source.id)),
            (source) => reader.read(source.id, look),
            { concurrency: "unbounded" },
          ),
        ),
        Effect.orElseSucceed(() => []),
      ),
    { concurrency: "unbounded" },
  );
  return found.flat(2);
});
