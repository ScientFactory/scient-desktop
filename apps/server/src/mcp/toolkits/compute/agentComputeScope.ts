// oxlint-disable effecttsgo/node-builtin-import -- session ids are random UUIDs.
import * as NodeCrypto from "node:crypto";

import {
  ComputeLanguageId,
  ComputeSessionId,
  TERMINAL_COMPUTE_SESSION_STATUSES,
  type ComputeSessionOwner,
  type ComputeSessionRecord,
} from "@t3tools/contracts/scient-compute";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

import * as AgentInvocationContext from "../../../scient/operations/AgentInvocationContext.ts";
import { consumeAgentWorkspace } from "../../../scient/operations/AgentWorkspaceScope.ts";
import { ComputeMcpGateway } from "./ComputeMcpGateway.ts";
import {
  endedPredecessor,
  replacedSessionNotice,
  restartedSessionNotice,
} from "./sessionNotice.ts";
import { ScientComputeToolError } from "./tools.ts";

const LANGUAGE_ALIASES: Readonly<Record<string, string>> = { py: "python", jl: "julia" };

type ToolErrorCode = ConstructorParameters<typeof ScientComputeToolError>[0]["code"];
export const toolError = (code: ToolErrorCode, message: string) =>
  new ScientComputeToolError({ code, message });
export const computeFailed = (error: { readonly message: string }) =>
  toolError("compute-failed", error.message);

/** The thread's project and identity; every compute tool acts in the caller's own project. */
export const agentScope = Effect.fn("ScientComputeToolkit.scope")(function* () {
  const invocation = yield* AgentInvocationContext.AgentInvocationContext;
  const workspace = yield* consumeAgentWorkspace().pipe(
    Effect.mapError((error) => toolError(error.code, error.message)),
  );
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

/**
 * The live session this owner holds for the language, started on first use, and whether the
 * namespace the owner last ran code in is gone. `deliver` hands the notice over once; a caller
 * that cannot show it leaves it for the next one that can.
 */
const findOrStartOwned = (
  scope: AgentScope,
  requestedLanguage: string | undefined,
  owner: ComputeSessionOwner,
  deliver: boolean,
) => {
  const languageId = agentComputeLanguageId(requestedLanguage);
  const key = ownerKey(scope, languageId, owner);
  return oneAtATime(
    key,
    findOrStart(scope, languageId, owner).pipe(
      Effect.map(({ session, sessions, started }): OwnedSession => {
        const seen = handed.get(key);
        const previous = started ? endedPredecessor(sessions, session, owner) : null;
        const restarted =
          !started &&
          seen !== undefined &&
          seen.sessionId === session.sessionId &&
          session.generation > seen.generation;
        const notice =
          previous !== null
            ? replacedSessionNotice(previous, session)
            : restarted
              ? restartedSessionNotice(session)
              : seen?.sessionId === session.sessionId
                ? seen.notice
                : null;
        remember(key, {
          sessionId: session.sessionId,
          generation: session.generation,
          notice: deliver ? null : notice,
        });
        return { session, notice };
      }),
    ),
  );
};

export const ownedSessionWithNotice = Effect.fn("ScientComputeToolkit.ownedSessionWithNotice")(
  function* (scope: AgentScope, requestedLanguage: string | undefined, owner: ComputeSessionOwner) {
    return yield* findOrStartOwned(scope, requestedLanguage, owner, true);
  },
  Effect.mapError(computeFailed),
);

/** The live session this owner holds for the language, started on first use. */
export const ownedSession = Effect.fn("ScientComputeToolkit.ownedSession")(function* (
  scope: AgentScope,
  requestedLanguage: string | undefined,
  owner: ComputeSessionOwner,
) {
  return (yield* findOrStartOwned(scope, requestedLanguage, owner, false)).session;
}, Effect.mapError(computeFailed));

const findOrStart = Effect.fn("ScientComputeToolkit.findOrStartSession")(function* (
  scope: AgentScope,
  languageId: ComputeLanguageId,
  owner: ComputeSessionOwner,
) {
  const sessions = yield* scope.gateway.listSessions({ cwd: scope.cwd });
  const existing = sessions.find(
    (session) =>
      isLive(session) &&
      session.lifetime !== "fresh" &&
      session.languageId === languageId &&
      session.owner !== undefined &&
      JSON.stringify(session.owner) === JSON.stringify(owner),
  );
  if (existing !== undefined) return { session: existing, sessions, started: false };
  // The same order as a person's Run: the project's environment comes first.
  const session = yield* scope.gateway.startSession({
    cwd: scope.cwd,
    sessionId: ComputeSessionId.make(`agent-${NodeCrypto.randomUUID()}`),
    languageId,
    executable: null,
    owner,
  });
  return { session, sessions, started: true };
});
