// oxlint-disable effecttsgo/node-builtin-import -- Starts the short-lived Messages and Mail reader.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type { CodeSourceAvailability } from "@t3tools/contracts/scient/accounts";
import type { CodeCandidate } from "./messageCodes.ts";

/** What one look needs: the service's words, and the account's sites and username for Mail. */
export interface CodeLook {
  readonly sinceMs: number;
  readonly service: ReadonlyArray<string>;
  /** Named only by a domain other services share: by the sender, never typed. */
  readonly shared?: boolean | undefined;
  readonly sites: ReadonlyArray<string>;
  readonly username?: string | undefined;
}

export interface CodeReaders {
  readonly messagesStatus: () => CodeSourceAvailability["messages"];
  readonly mailStatus: () => CodeSourceAvailability["messages"];
  readonly readMessageCodes: (
    sinceMs: number,
    service: ReadonlyArray<string>,
    database?: string,
    shared?: boolean,
  ) => ReadonlyArray<CodeCandidate>;
  readonly readMailCodes: (
    sinceMs: number,
    service: ReadonlyArray<string>,
    account: { readonly sites: ReadonlyArray<string>; readonly username?: string | undefined },
    database?: string,
    shared?: boolean,
  ) => ReadonlyArray<CodeCandidate> | undefined;
}

const readSource = (read: () => ReadonlyArray<CodeCandidate> | undefined) => {
  try {
    const rows = read();
    if (rows === undefined) return "absent";
    return rows.map(
      ({ key, code, source, at, sender, toAccount, named, bound, embedded, ambiguous }) => ({
        key,
        code,
        source,
        at,
        sender,
        ...(toAccount === undefined ? {} : { toAccount }),
        ...(named === undefined ? {} : { named }),
        ...(bound === undefined ? {} : { bound }),
        ...(embedded === undefined ? {} : { embedded }),
        ...(ambiguous === undefined ? {} : { ambiguous }),
      }),
    );
  } catch {
    // null means the read failed. An empty list means a successful read with no matches.
    return null;
  }
};

/**
 * The reader process's whole work: `readable`, or `codes` with a `CodeLook`. Each candidate keeps
 * only what choosing and typing a code needs; a message's text never leaves this process.
 */
export function runSignInCodesWorker(args: ReadonlyArray<string>, readers: CodeReaders) {
  if (args[0] === "readable")
    return { messages: readers.messagesStatus(), mail: readers.mailStatus() };
  if (args[0] !== "codes" || args[1] === undefined) return [];
  const look = JSON.parse(args[1]) as CodeLook;
  const account = { sites: look.sites, username: look.username };
  return {
    messages: readSource(() =>
      readers.readMessageCodes(look.sinceMs, look.service, undefined, look.shared === true),
    ),
    mail: readSource(() =>
      readers.readMailCodes(look.sinceMs, look.service, account, undefined, look.shared === true),
    ),
  };
}

/** Runs the reader with these arguments and returns its JSON, or nothing when it can't run. */
export type CodeReaderRun = (args: ReadonlyArray<string>, signal: AbortSignal) => Promise<unknown>;

/** The built reader beside the server's bundle, or the source entry in a source run. */
const workerPath = () => {
  const here = new URL(import.meta.url);
  const built = here.pathname.endsWith(".mjs");
  const path = NodeURL.fileURLToPath(
    new URL(built ? "./sign-in-codes-worker.mjs" : "../../../sign-in-codes-worker.ts", here),
  );
  return NodeFS.existsSync(path) ? path : undefined;
};

/** A new process for each run, so macOS asks again about Full Disk Access. */
const runCodeReader: CodeReaderRun = (args, signal) =>
  new Promise((resolve) => {
    const path = workerPath();
    // A single executable has no reader beside it: nothing reads.
    if (path === undefined) return resolve(undefined);
    NodeChildProcess.execFile(
      process.execPath,
      [path, ...args],
      {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        signal,
        maxBuffer: 256 * 1024,
        windowsHide: true,
      },
      (error, stdout) => {
        if (error) return resolve(undefined);
        try {
          resolve(JSON.parse(stdout));
        } catch {
          resolve(undefined);
        }
      },
    );
  });

const isCandidate = (value: unknown): value is CodeCandidate => {
  const row = value as Partial<CodeCandidate> | null;
  return (
    typeof row?.key === "string" &&
    typeof row.code === "string" &&
    /^\d{4,8}$/u.test(row.code) &&
    (row.source === "messages" || row.source === "mail") &&
    Number.isSafeInteger(row.at) &&
    (row.toAccount === undefined || typeof row.toAccount === "boolean") &&
    (row.named === undefined || row.named === false || row.named === "shared") &&
    typeof row.sender === "string" &&
    (row.bound === undefined || typeof row.bound === "string") &&
    (row.embedded === undefined || row.embedded === true) &&
    (row.ambiguous === undefined || row.ambiguous === true)
  );
};

function encodeLook(look: CodeLook) {
  return JSON.stringify(look);
}

const runReader = (run: CodeReaderRun, args: ReadonlyArray<string>) =>
  Effect.tryPromise({
    try: (signal) => run(args, signal),
    catch: () => "unavailable" as const,
  }).pipe(Effect.orElseSucceed(() => undefined));

/** The last answer and when it came, which snapshots reuse for a moment. */
let lastCheck:
  | {
      readonly availability: CodeSourceAvailability;
      readonly readable: boolean;
      readonly messages: boolean;
      readonly mail: boolean;
      readonly at: number;
    }
  | undefined;
export const lastCodeSourcesCheck = () => lastCheck;

function indexStatus(status: unknown) {
  if (status === true) return "ready";
  return status === "ready" || status === "missing" || status === "denied" ? status : "unknown";
}

export const checkMacCodeSources = Effect.fn("Accounts.checkMacCodeSources")(function* (
  run: CodeReaderRun = runCodeReader,
) {
  const answer = yield* runReader(run, ["readable"]).pipe(
    Effect.timeoutOrElse({ duration: "10 seconds", orElse: () => Effect.undefined }),
  );
  const read = answer as { readonly messages?: unknown; readonly mail?: unknown } | undefined;
  const availability: CodeSourceAvailability = {
    messages: indexStatus(read?.messages),
    mail: indexStatus(read?.mail),
  };
  const messages = availability.messages === "ready";
  const mail = availability.mail === "ready";
  lastCheck = {
    readable: messages || mail,
    messages,
    mail,
    availability,
    at: yield* Clock.currentTimeMillis,
  };
  return {
    availability,
    messagesNeedAccess: availability.messages === "denied" || availability.mail === "denied",
  };
});

export interface MacCodeRead {
  readonly source: "messages" | "mail";
  readonly issue?: "unavailable" | "timeout";
  readonly found: ReadonlyArray<CodeCandidate>;
}

const macSources = ["messages", "mail"] as const;

/** A missing worker, malformed reply or failed database must not look like a successful search. */
export const readCodesFresh = (look: CodeLook, run: CodeReaderRun = runCodeReader) =>
  runReader(run, ["codes", encodeLook(look)]).pipe(
    Effect.map((answer) =>
      macSources
        .filter(
          (source) =>
            source !== "mail" || (answer as { mail?: unknown } | undefined)?.mail !== "absent",
        )
        .map((source): MacCodeRead => {
          const rows = (answer as Partial<Record<MacCodeRead["source"], unknown>> | null)?.[source];
          if (!Array.isArray(rows)) return { source, found: [], issue: "unavailable" };
          const found = rows.filter(isCandidate).filter((row) => row.source === source);
          return found.length === rows.length
            ? { source, found }
            : { source, found, issue: "unavailable" };
        }),
    ),
    Effect.timeoutOrElse({
      duration: "5 seconds",
      orElse: () =>
        Effect.succeed(
          macSources.map((source): MacCodeRead => ({ source, found: [], issue: "timeout" })),
        ),
    }),
  );
