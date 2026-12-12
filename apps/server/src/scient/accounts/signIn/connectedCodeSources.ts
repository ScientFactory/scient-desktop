// @effect-diagnostics nodeBuiltinImport:off -- Candidate keys are keyed hashes; Node's crypto computes them synchronously inside a reader's pure parse.
import * as NodeCrypto from "node:crypto";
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
  /** The codes in one source for one look; undefined when it couldn't be read this time. */
  readonly read: (
    sourceId: string,
    look: CodeLook,
  ) => Effect.Effect<ReadonlyArray<CodeCandidate> | undefined>;
}

const KEY_SECRET = NodeCrypto.randomBytes(32);

/**
 * A candidate's key for a message in a connected source: the same within this run, so a code is
 * claimed once, but no message id leaves the reader.
 */
export const connectedCodeKey = (sourceId: string, messageId: string) =>
  `${sourceId}:${NodeCrypto.createHmac("sha256", KEY_SECRET).update(`${sourceId}\0${messageId}`).digest("base64url")}`;

/** A connector or wacli that doesn't answer in this long gives nothing this time. */
const CONNECTED_READ_LIMIT = "5 seconds";

const listed = (reader: ConnectedCodeReader) =>
  reader.sources.pipe(
    Effect.timeoutOrElse({ duration: CONNECTED_READ_LIMIT, orElse: () => Effect.succeed([]) }),
    Effect.orElseSucceed(() => []),
  );

/** Every source of every reader; a reader that fails or doesn't answer lists none. */
export const listConnectedSources = (readers: ReadonlyArray<ConnectedCodeReader>) =>
  Effect.forEach(readers, listed, { concurrency: "unbounded" }).pipe(
    Effect.map((lists) => lists.flat()),
  );

/** What one source answered for one look; a source that failed or didn't answer isn't here. */
export interface ConnectedCodeRead {
  readonly sourceId: string;
  readonly found: ReadonlyArray<CodeCandidate>;
}

/**
 * The codes in the sources switched on (`on`) and ready, read at once, by source; one that fails or
 * doesn't answer in time is left out, so its earlier codes can stand.
 */
export const readConnectedSources = Effect.fn("Accounts.readConnectedCodeSources")(function* (
  readers: ReadonlyArray<ConnectedCodeReader>,
  on: (sourceId: string) => boolean,
  look: CodeLook,
) {
  const answered = yield* Effect.forEach(
    readers,
    (reader) =>
      listed(reader).pipe(
        Effect.flatMap((sources) =>
          Effect.forEach(
            sources.filter((source) => source.state === "ready" && on(source.id)),
            (source) =>
              reader.read(source.id, look).pipe(
                Effect.map((found): ReadonlyArray<ConnectedCodeRead> =>
                  found === undefined ? [] : [{ sourceId: source.id, found }],
                ),
                Effect.timeoutOrElse({
                  duration: CONNECTED_READ_LIMIT,
                  orElse: () => Effect.succeed([]),
                }),
                Effect.orElseSucceed(() => []),
              ),
            { concurrency: "unbounded" },
          ),
        ),
      ),
    { concurrency: "unbounded" },
  );
  return answered.flat(2);
});
