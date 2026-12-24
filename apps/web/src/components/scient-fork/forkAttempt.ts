import { CommandId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ScientThreadForkOptions } from "@t3tools/contracts/scientConversationFork";
import type { ForkDisposition } from "@t3tools/contracts/orchestrationDispatch";
import { ConnectionTransientError } from "@t3tools/client-runtime/connection";
import * as Schema from "effect/Schema";
import * as RpcClientError from "effect/rpc/RpcClientError";

/** The fork command as the client sends it: T3's thread.fork with Scient's options. */
const AttemptCommand = Schema.Struct({
  commandId: CommandId,
  sourceThreadId: ThreadId,
  targetThreadId: ThreadId,
  /** A title the user chose; without one the server numbers the fork. */
  title: Schema.optionalKey(Schema.String),
  scient: ScientThreadForkOptions,
});
export type ForkAttemptCommand = typeof AttemptCommand.Type;

const Attempt = Schema.Struct({
  environmentId: EnvironmentId,
  command: AttemptCommand,
  ready: Schema.Boolean,
  handoffDone: Schema.Boolean,
  composerDraftFingerprint: Schema.optional(Schema.String),
  /** The title the fork card showed, shown again when the fork is resumed. */
  displayTitle: Schema.optional(Schema.String),
  /** Where a local fork works when that differs from the original; shown again on retry. */
  workspaceNotice: Schema.optional(Schema.String),
  attachmentIdMap: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});
export type ForkAttempt = typeof Attempt.Type;
const decodeAttempt = Schema.decodeUnknownSync(Schema.fromJsonString(Attempt));
const decodeAttemptValue = Schema.decodeUnknownSync(Attempt);
const STORAGE_PREFIX = "scient:fork-attempt:v2:";
const V1_STORAGE_PREFIX = "scient:fork-attempt:v1:";

/** A v1 entry journalled Scient's former fork command; it resumes as the same fork. */
function fromV1Attempt(value: string): ForkAttempt | null {
  try {
    const v1 = JSON.parse(value) as Record<string, unknown> & {
      readonly command?: Record<string, unknown>;
    };
    const command = v1.command ?? {};
    const boundary =
      command.sourceRunningRunId !== undefined
        ? { kind: "running-turn", runId: command.sourceRunningRunId }
        : command.sourceUserMessageId !== undefined
          ? { kind: "user-message", messageId: command.sourceUserMessageId }
          : { kind: "assistant-response", messageId: command.sourceAssistantMessageId };
    const { command: _command, ...rest } = v1;
    return decodeAttemptValue({
      ...rest,
      command: {
        commandId: command.commandId,
        sourceThreadId: command.originThreadId,
        targetThreadId: command.newThreadId,
        ...(typeof command.titleOverride === "string" ? { title: command.titleOverride } : {}),
        scient: { boundary, workspaceMode: command.workspaceMode },
      },
    });
  } catch {
    return null;
  }
}

/** Entries survive navigation/reload until the same operation is resolved. */
export function createForkAttemptStore(
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">,
) {
  return {
    get(key: string): ForkAttempt | null {
      const value = storage.getItem(STORAGE_PREFIX + key);
      if (value !== null) return decodeAttempt(value);
      const v1 = storage.getItem(V1_STORAGE_PREFIX + key);
      const migrated = v1 === null ? null : fromV1Attempt(v1);
      if (migrated !== null) {
        storage.setItem(STORAGE_PREFIX + key, JSON.stringify(migrated));
        storage.removeItem(V1_STORAGE_PREFIX + key);
      }
      return migrated;
    },
    set(key: string, attempt: ForkAttempt) {
      storage.setItem(STORAGE_PREFIX + key, JSON.stringify(attempt));
    },
    delete(key: string) {
      storage.removeItem(STORAGE_PREFIX + key);
    },
  };
}
export type ForkAttemptStore = ReturnType<typeof createForkAttemptStore>;

export function forkAttemptKey(environmentId: string, originId: string, source: string): string {
  return JSON.stringify([environmentId, originId, source]);
}

function forkErrorDisposition(error: unknown): ForkDisposition {
  if (typeof error !== "object" || error === null) return "unknown";
  // T3's dispatch reports a durably refused command; readiness reports the fork's own state.
  if ("commandDisposition" in error && error.commandDisposition === "rejected") return "rejected";
  const disposition = "forkDisposition" in error ? error.forkDisposition : undefined;
  return disposition === "rejected" ||
    disposition === "pending" ||
    disposition === "provisioning" ||
    disposition === "failed" ||
    disposition === "abandoned" ||
    disposition === "ready"
    ? disposition
    : "unknown";
}

const isConnectionTransient = Schema.is(ConnectionTransientError);
const isRpcFailure = Schema.is(RpcClientError.RpcClientError);

/** The request lost its connection; the server may still be working on the fork. */
function isForkConnectionLoss(error: unknown): boolean {
  if (isConnectionTransient(error)) return true;
  if (isRpcFailure(error)) return error.reason._tag.startsWith("Socket");
  return (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    error._tag === "EnvironmentRpcUnavailableError"
  );
}

/** Waits between repeats of a fork command whose request lost its connection. */
export const FORK_RECONNECT_DELAYS_MS: ReadonlyArray<number> = [1_000, 2_000, 4_000, 8_000, 15_000];

const waitFor = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

/** A missing acknowledgement never proves rejection. Only typed server evidence does. */
export async function deliverForkAttempt(input: {
  key: string;
  attempt: ForkAttempt;
  store: ForkAttemptStore;
  dispatch: (attempt: ForkAttempt) => Promise<Readonly<Record<string, string>> | void>;
  discardDraft: () => void;
  wait?: (milliseconds: number) => Promise<void>;
}): Promise<ForkAttempt> {
  let attempt = input.attempt;
  if (attempt.ready) return attempt;
  input.store.set(input.key, attempt);
  // A fork keeps running on the server when its request loses the connection,
  // and the command is idempotent: repeating it returns that same fork.
  const dispatch = async (current: ForkAttempt) => {
    for (let repeat = 0; ; repeat++) {
      try {
        return await input.dispatch(current);
      } catch (error) {
        const delay = FORK_RECONNECT_DELAYS_MS[repeat];
        if (delay === undefined || !isForkConnectionLoss(error)) throw error;
        await (input.wait ?? waitFor)(delay);
      }
    }
  };
  try {
    const attachmentIdMap = await dispatch(attempt);
    if (attachmentIdMap !== undefined) attempt = { ...attempt, attachmentIdMap };
  } catch (error) {
    const disposition = forkErrorDisposition(error);
    if (disposition === "rejected" || disposition === "abandoned") {
      input.discardDraft();
      input.store.delete(input.key);
    }
    if (disposition !== "ready") throw error;
  }
  attempt = { ...attempt, ready: true };
  input.store.set(input.key, attempt);
  return attempt;
}

// A hook can unmount while its command is running. Ownership outlives that hook.
const activeOrigins = new Set<string>();
const listeners = new Set<() => void>();
export const subscribeForkOrigins = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export const isForkOriginBusy = (key: string) => activeOrigins.has(key);
const notifyOrigins = () => {
  for (const listener of listeners) listener();
};
export async function withForkOriginLock<T>(key: string, run: () => Promise<T>): Promise<T | null> {
  if (activeOrigins.has(key)) return null;
  activeOrigins.add(key);
  notifyOrigins();
  try {
    return typeof navigator !== "undefined" && navigator.locks
      ? await navigator.locks.request(`scient:fork-origin:${key}`, { ifAvailable: true }, (lock) =>
          lock ? run() : null,
        )
      : await run();
  } finally {
    activeOrigins.delete(key);
    notifyOrigins();
  }
}
