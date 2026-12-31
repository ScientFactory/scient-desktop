// oxlint-disable effecttsgo/node-builtin-import -- session ids are random UUIDs.
import * as NodeCrypto from "node:crypto";

import {
  ComputeLanguageId,
  ComputeSessionId,
  TERMINAL_COMPUTE_SESSION_STATUSES,
  type ComputeSessionOwner,
  type ComputeSessionRecord,
} from "@t3tools/contracts/scient-compute";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as AgentInvocationContext from "../../../scient/operations/AgentInvocationContext.ts";
import { consumeAgentWorkspace } from "../../../scient/operations/AgentWorkspaceScope.ts";
import { chosenRuntime } from "../../../scient/compute/ComputeSessionService.ts";
import {
  atComputeStep,
  computeSessionFacts,
  forgetComputeSession,
  noteComputeCall,
  type ComputeCallFacts,
} from "../../../telemetry/ComputeCallFacts.ts";
import { computeSessionKind } from "../../../telemetry/ComputeSessionAnalytics.ts";
import {
  computeToolFailure,
  UNCLASSIFIED_COMPUTE_FAILURE,
} from "../../../telemetry/ComputeFailures.ts";
import { withFailureClass } from "../../../telemetry/ScientMcpAnalytics.ts";
import { ComputeMcpGateway } from "./ComputeMcpGateway.ts";
import {
  endedPredecessor,
  replacedSessionNotice,
  restartedSessionNotice,
} from "./sessionNotice.ts";
import { withPythonSetupAdvice } from "./pythonSetup.ts";
import { isFull, SCRIPT_INSTEAD, startWhenRoom } from "./sessionRoom.ts";
import { ScientComputeToolError } from "./tools.ts";

const LANGUAGE_ALIASES: Readonly<Record<string, string>> = { py: "python", jl: "julia" };

type ToolErrorCode = ConstructorParameters<typeof ScientComputeToolError>[0]["code"];
export const toolError = (code: ToolErrorCode, message: string) =>
  new ScientComputeToolError({ code, message });
/** Why these tools refuse a call themselves. The caller can correct each unless it has an owner. */
export type ComputeRefusal =
  | "compute_options_conflict"
  | "compute_parameters_invalid"
  | "compute_path_outside_workspace"
  | "compute_file_missing"
  | "compute_file_unreadable"
  | "compute_file_unsupported"
  | "compute_script_size"
  | "compute_language_mismatch"
  | "compute_publish_unsupported"
  | "compute_notebook_unreadable"
  | "compute_notebook_empty"
  | "compute_saved_run_missing"
  | "compute_result_missing"
  | "compute_column_missing";
export const refused = (failureClass: ComputeRefusal, message: string) =>
  withFailureClass(toolError("compute-failed", message), failureClass, "input");
const isToolError = Schema.is(ScientComputeToolError);
/**
 * Any failure as this toolkit's own; one that already is keeps its code and class. Its typed reason
 * becomes a closed class with an owner, so the outcome says why without reading the message. When
 * no Python on this computer can run the code, the message also says how to add one.
 */
export const computeFailed = (
  error: { readonly message: string; readonly cause?: unknown },
  message = error.message,
): ScientComputeToolError => {
  if (isToolError(error)) return error;
  const known = computeToolFailure(error);
  const failure = toolError("compute-failed", withPythonSetupAdvice(message, known));
  return known === undefined
    ? withFailureClass(failure, UNCLASSIFIED_COMPUTE_FAILURE, "unknown")
    : withFailureClass(failure, known.failureClass, known.failureOwner, known.facts);
};

/** Notes the session a call uses, for its telemetry. */
export const noteSession = (session: ComputeSessionRecord, facts: ComputeCallFacts = {}) =>
  noteComputeCall({ ...computeSessionFacts(session, chosenRuntime(session)), ...facts });

/** The thread's project and identity; every compute tool acts in the caller's own project. */
export const agentScope = Effect.fn("ScientComputeToolkit.scope")(function* () {
  yield* atComputeStep("workspace");
  const invocation = yield* AgentInvocationContext.AgentInvocationContext;
  const workspace = yield* consumeAgentWorkspace().pipe(
    Effect.mapError((error) => toolError(error.code, error.message)),
  );
  yield* atComputeStep("operation");
  return {
    cwd: workspace.binding.canonicalRoot,
    threadId: invocation.threadId as string,
    gateway: yield* ComputeMcpGateway,
  };
});
export type AgentScope = Effect.Success<ReturnType<typeof agentScope>>;

export const isLive = (session: ComputeSessionRecord) =>
  !TERMINAL_COMPUTE_SESSION_STATUSES.has(session.status);

export function agentComputeLanguageId(requestedLanguage = "python") {
  const normalized = requestedLanguage.trim().toLowerCase();
  return ComputeLanguageId.make(LANGUAGE_ALIASES[normalized] ?? normalized);
}

/**
 * One find-or-start at a time per workspace, owner and language, so first calls share it. A lock
 * lives only while someone holds or waits for it.
 */
const acquiring = new Map<string, { readonly lock: Semaphore.Semaphore; callers: number }>();
const oneAtATime = <A, E, R>(key: string, effect: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const entry = acquiring.get(key) ?? { lock: Semaphore.makeUnsafe(1), callers: 0 };
      entry.callers += 1;
      acquiring.set(key, entry);
      return entry;
    }),
    (entry) => entry.lock.withPermits(1)(effect),
    (entry) =>
      Effect.sync(() => {
        entry.callers -= 1;
        if (entry.callers === 0) acquiring.delete(key);
      }),
  );

export interface OwnedSession {
  readonly session: ComputeSessionRecord;
  /** Set when the namespace this owner last used is gone: replaced, or restarted. */
  readonly notice: string | null;
  /** Run once a result carrying the notice is on its way. Until then a later call repeats it. */
  readonly delivered: Effect.Effect<void>;
  /** How long this call waited for a slot on a full host, which its run's wait then lacks. */
  readonly waitedMs?: number;
}

/**
 * What each owner was last handed, so a restart in between is reported, and a notice not yet
 * delivered. A generation only advances while this server runs, so memory is enough; after a
 * server restart every session is new and its persisted predecessor speaks instead. Bounded,
 * oldest first out.
 */
interface Handed {
  readonly sessionId: ComputeSessionRecord["sessionId"];
  readonly generation: ComputeSessionRecord["generation"];
  readonly notice: string | null;
}
const MAXIMUM_REMEMBERED_OWNERS = 1024;
const handed = new Map<string, Handed>();
const remember = (key: string, entry: Handed) => {
  handed.delete(key);
  handed.set(key, entry);
  while (handed.size > MAXIMUM_REMEMBERED_OWNERS) {
    const oldest = handed.keys().next().value;
    if (oldest === undefined) break;
    handed.delete(oldest);
  }
};

const ownerKey = (scope: AgentScope, languageId: ComputeLanguageId, owner: ComputeSessionOwner) =>
  [scope.cwd, languageId, owner._tag, owner._tag === "agent" ? owner.threadId : owner.path].join(
    "\u0000",
  );

const handOver = (
  key: string,
  session: ComputeSessionRecord,
  previous: ComputeSessionRecord | null,
): OwnedSession => {
  const seen = handed.get(key);
  const same = seen?.sessionId === session.sessionId;
  const notice =
    previous !== null
      ? replacedSessionNotice(previous, session)
      : same && session.generation > seen.generation
        ? restartedSessionNotice(session)
        : same
          ? seen.notice
          : null;
  remember(key, { sessionId: session.sessionId, generation: session.generation, notice });
  const delivered = Effect.sync(() => {
    const entry = handed.get(key);
    if (entry?.notice === notice) handed.set(key, { ...entry, notice: null });
  });
  return { session, notice, delivered };
};

/** Closing a runtime takes seconds; past this its room is no longer worth waiting for. */
const CLOSING_WAIT = Duration.seconds(20);

/** Waits until a session that is closing has ended and given back its place on the host. */
const awaitClosed = (scope: AgentScope, session: ComputeSessionRecord) =>
  Effect.scoped(
    Effect.gen(function* () {
      const events = yield* scope.gateway.subscribeSessions({ cwd: scope.cwd });
      yield* events.pipe(
        Stream.filter(
          (event) =>
            (event._tag === "session-snapshot" || event._tag === "session-updated") &&
            event.session.sessionId === session.sessionId &&
            !isLive(event.session),
        ),
        Stream.runHead,
      );
      // Answers for an ended session only once its runtime is cleaned up.
      yield* scope.gateway.getSession({ cwd: scope.cwd, sessionId: session.sessionId });
    }),
  ).pipe(Effect.timeoutOption(CLOSING_WAIT), Effect.ignore);

const findOrStart = Effect.fn("ScientComputeToolkit.findOrStartSession")(function* (
  scope: AgentScope,
  languageId: ComputeLanguageId,
  owner: ComputeSessionOwner,
  roomWaitMs: number | null,
) {
  const find = scope.gateway.ownedSessions({ cwd: scope.cwd, owner });
  let sessions = yield* find;
  const open = sessions.filter(
    (session) =>
      isLive(session) && session.lifetime !== "fresh" && session.languageId === languageId,
  );
  const existing = open.find((session) => session.status !== "stopping");
  if (existing !== undefined) {
    yield* noteSession(existing, { sessionUse: "reused" });
    return { session: existing, previous: null, waitedMs: 0 };
  }
  if (open.length > 0) {
    yield* Effect.forEach(open, (session) => awaitClosed(scope, session), { discard: true });
    sessions = yield* find;
  }
  yield* noteComputeCall({
    language: languageId,
    sessionKind: computeSessionKind({ owner }),
    sessionUse: "started",
  });
  // The same order as a person's Run: the project's environment comes first.
  const sessionId = ComputeSessionId.make(`agent-${NodeCrypto.randomUUID()}`);
  const start = (waitsForRoom: boolean) =>
    scope.gateway.startSession({
      cwd: scope.cwd,
      sessionId,
      languageId,
      executable: null,
      owner,
      requester: "agent",
      ...(waitsForRoom ? { waitsForRoom } : {}),
    });
  const { session, waitedMs } =
    roomWaitMs === null
      ? { session: yield* start(false), waitedMs: 0 }
      : yield* startWhenRoom(start, roomWaitMs).pipe(
          Effect.mapError((error) =>
            isFull(error) ? computeFailed(error, `${error.message} ${SCRIPT_INSTEAD}`) : error,
          ),
        );
  yield* noteSession(session);
  return { session, previous: endedPredecessor(sessions, session, owner), waitedMs };
});

/**
 * The live session this owner holds for the language, started on first use, and whether the
 * namespace the owner last ran code in is gone.
 */
export const ownedSession = Effect.fn("ScientComputeToolkit.ownedSession")(
  function* (
    scope: AgentScope,
    requestedLanguage: string | undefined,
    owner: ComputeSessionOwner,
    /** For a snippet: how long to wait for a slot on a full host. Null refuses at once. */
    roomWaitMs: number | null = null,
  ) {
    const languageId = agentComputeLanguageId(requestedLanguage);
    yield* atComputeStep("start");
    yield* noteComputeCall({ language: languageId });
    const key = ownerKey(scope, languageId, owner);
    return yield* oneAtATime(
      key,
      findOrStart(scope, languageId, owner, roomWaitMs).pipe(
        Effect.map(({ session, previous, waitedMs }) => ({
          ...handOver(key, session, previous),
          waitedMs,
        })),
      ),
    );
  },
  Effect.mapError((error) => computeFailed(error)),
);

/** A live session the agent named. Its own one says so when it was restarted since the last call. */
export const namedSession = (scope: AgentScope, session: ComputeSessionRecord): OwnedSession =>
  session.owner?._tag === "agent" &&
  session.owner.threadId === scope.threadId &&
  session.lifetime !== "fresh"
    ? handOver(ownerKey(scope, session.languageId, session.owner), session, null)
    : { session, notice: null, delivered: Effect.void };

const CLOSED_REASONS: ReadonlySet<unknown> = new Set(["session-not-running", "session-terminal"]);
/** The session ended or was closing when the request reached it, so nothing was admitted. */
export const sessionClosed = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  "reason" in error &&
  CLOSED_REASONS.has(error.reason);

/**
 * Uses the owner's session. An idle one can close between the lookup and the request; then the
 * session is looked up once more, which starts a new one, and the request is made again.
 */
export const useOwnedSession = <A, E extends { readonly message: string }, R>(
  scope: AgentScope,
  requestedLanguage: string | undefined,
  owner: ComputeSessionOwner,
  use: (held: OwnedSession) => Effect.Effect<A, E, R>,
  roomWaitMs: number | null = null,
) => {
  const attempt = ownedSession(scope, requestedLanguage, owner, roomWaitMs).pipe(
    Effect.flatMap(use),
  );
  return attempt.pipe(
    Effect.catchIf(sessionClosed, () =>
      forgetComputeSession().pipe(
        Effect.andThen(noteComputeCall({ sessionRetried: true })),
        Effect.andThen(attempt),
      ),
    ),
    Effect.mapError((error) => computeFailed(error)),
  );
};
