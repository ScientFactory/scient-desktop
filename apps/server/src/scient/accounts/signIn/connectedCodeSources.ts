// oxlint-disable effecttsgo/node-builtin-import -- Candidate keys are keyed hashes; Node's crypto computes them synchronously inside a reader's pure parse.
import * as NodeCrypto from "node:crypto";
import type {
  AccountCodeSources,
  AccountConnectedCodeSource,
} from "@t3tools/contracts/scient/accounts";
import * as Effect from "effect/Effect";
import type { CodeLook } from "./codeSourcesHelper.ts";
import type { CodeCandidate } from "./messageCodes.ts";

/**
 * Code sources on any computer, beside Messages and Mail on a Mac: a connected mailbox, linked
 * WhatsApp. The owner of each registers one with Accounts; Accounts asks only those the person
 * switched on. A reader keeps message text to itself: only candidates come back.
 */
export interface ConnectedCodeReader {
  /** When known, skip listing entirely if every source of this kind is off. */
  readonly kind?: AccountConnectedCodeSource["kind"];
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
    Effect.map((sources) => ({ sources, issue: undefined })),
    Effect.timeoutOrElse({
      duration: CONNECTED_READ_LIMIT,
      orElse: () => Effect.succeed({ sources: [], issue: "timeout" as const }),
    }),
    Effect.catchCause(() => Effect.succeed({ sources: [], issue: "unavailable" as const })),
  );

/** Every source of every reader; a reader that fails or doesn't answer lists none. */
export const listConnectedSources = (readers: ReadonlyArray<ConnectedCodeReader>) =>
  Effect.forEach(readers, listed, { concurrency: "unbounded" }).pipe(
    Effect.map((lists) => lists.flatMap(({ sources }) => sources)),
  );

/** Only report a failure category. Never forward reader errors or message text. */
export interface ConnectedCodeRead {
  readonly sourceId: string;
  readonly issue?: "unavailable" | "timeout";
  readonly found: ReadonlyArray<CodeCandidate>;
}

export interface ConnectedCodeLook extends CodeLook {
  /** Let a fast source answer while another is still listing or reading. */
  readonly onRead?: (answer: ConnectedCodeRead) => void;
}

const readSource = (
  reader: ConnectedCodeReader,
  source: Omit<AccountConnectedCodeSource, "on">,
  look: CodeLook,
) => {
  const sourceId = source.id;
  const failure = (issue: "timeout" | "unavailable"): ConnectedCodeRead => ({
    sourceId,
    found: [],
    issue,
  });
  if (source.state !== "ready") return Effect.succeed(failure("unavailable"));
  return Effect.suspend(() => reader.read(sourceId, look)).pipe(
    Effect.map((found): ConnectedCodeRead =>
      found === undefined ? failure("unavailable") : { sourceId, found },
    ),
    Effect.timeoutOrElse({
      duration: CONNECTED_READ_LIMIT,
      orElse: () => Effect.succeed(failure("timeout")),
    }),
    Effect.catchCause(() => Effect.succeed(failure("unavailable"))),
  );
};

/** A failed listing has no ids of its own. Match it only to switches that were actually on. */
export const readConnectedSources = Effect.fn("Accounts.readConnectedCodeSources")(function* (
  readers: ReadonlyArray<ConnectedCodeReader>,
  on: (sourceId: string) => boolean,
  { onRead, ...look }: ConnectedCodeLook,
  switches?: AccountCodeSources,
) {
  const expected = new Set([
    ...(switches?.mailboxes ?? []),
    ...(switches?.whatsapp ? ["whatsapp"] : []),
  ]);
  const belongs = (reader: ConnectedCodeReader, id: string) =>
    reader.kind === undefined || reader.kind === (id === "whatsapp" ? "whatsapp" : "mailbox");
  const answers = new Map<string, ConnectedCodeRead>();
  const record = (read: ConnectedCodeRead) => {
    answers.set(read.sourceId, read);
    onRead?.(read);
  };
  const timedOut = new Set<string>();
  yield* Effect.forEach(
    readers,
    (reader) =>
      Effect.gen(function* () {
        const ids = [...expected].filter((id) => belongs(reader, id));
        if (switches && !ids.length) return;
        const { sources, issue } = yield* listed(reader);
        if (issue === "timeout") for (const id of ids) timedOut.add(id);
        yield* Effect.forEach(
          sources.filter(({ id }) => (!switches || expected.has(id)) && on(id)),
          (source) =>
            readSource(reader, source, look).pipe(
              Effect.tap((result) => Effect.sync(() => record(result))),
            ),
          { concurrency: "unbounded", discard: true },
        );
      }),
    { concurrency: "unbounded", discard: true },
  );
  for (const sourceId of expected) {
    if (on(sourceId) && !answers.has(sourceId))
      record({ sourceId, found: [], issue: timedOut.has(sourceId) ? "timeout" : "unavailable" });
  }
  return [...answers.values()];
});
