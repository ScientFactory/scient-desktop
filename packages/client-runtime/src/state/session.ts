import * as Function from "effect/Function";
import {
  type AuthEnvironmentScope,
  AuthSessionState,
  sessionGrantsScope,
} from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { EnvironmentScopeRequiredError } from "@t3tools/contracts/environmentConnectHttp";
import {
  EnvironmentAuthInvalidError,
  EnvironmentOperationForbiddenError,
} from "@t3tools/contracts/environmentHttp";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import type * as EnvironmentRegistry from "../connection/registry.ts";
import type { PreparedConnection } from "../connection/model.ts";
import {
  RemoteEnvironmentAuthFetchError,
  RemoteEnvironmentAuthUndeclaredStatusError,
} from "../rpc/http.ts";
import type { RpcSession } from "../rpc/session.ts";
import { groupUpdates } from "./groupedUpdates.ts";
import {
  EnvironmentSessions,
  initialConfigChanges,
  loadEnvironmentSessionState,
  preparedConnectionChanges,
  sameHttpAuthorization,
  transportSessionChanges,
} from "./environmentSessions.ts";

export {
  fetchEnvironmentSessionState,
  loadEnvironmentSessionState,
  SessionHttpClientUnavailable,
} from "./environmentSessions.ts";
export * as EnvironmentSessions from "./environmentSessions.ts";

const SESSION_STATE_RETRY_BASE_MS = 2_000;
const SESSION_STATE_RETRY_MAX_MS = 60_000;

/**
 * How long a failed session state read waits before asking again, after `failures` failures in
 * a row on one connection: doubling from 2 seconds, at most a minute.
 */
export const sessionStateRetryDelayMs = (failures: number) =>
  Math.min(SESSION_STATE_RETRY_BASE_MS * 2 ** failures, SESSION_STATE_RETRY_MAX_MS);

const isSessionRejectionError = Schema.is(
  Schema.Union([
    EnvironmentAuthInvalidError,
    EnvironmentScopeRequiredError,
    EnvironmentOperationForbiddenError,
  ]),
);
const isSessionResponse = Schema.is(AuthSessionState);
const isUndeclaredStatusError = Schema.is(RemoteEnvironmentAuthUndeclaredStatusError);
const isAuthFetchError = Schema.is(RemoteEnvironmentAuthFetchError);

/**
 * True only when the host said no: its session lacks the scope, or it rejected the credential.
 * A lookup that is still pending or failed on the network is not a denial.
 */
export function sessionDeniesScope(
  result: AsyncResult.AsyncResult<AuthSessionState, unknown>,
  scope: AuthEnvironmentScope,
): boolean {
  if (result._tag === "Success") return !sessionGrantsScope(result.value, scope);
  return result._tag === "Failure" && isSessionRejection(result.cause);
}

// SCIENT-FORK:START — a read lost on the network keeps the grant the host last gave.
/**
 * True while this client's session grants the scope. A read that failed on the network keeps
 * the last answer; `sessionStateAtom` drops that answer once the host rejects the credential or
 * the credential is replaced, so only a fresh read can grant the scope again.
 */
export function sessionKeepsScope(
  result: AsyncResult.AsyncResult<AuthSessionState, unknown>,
  scope: AuthEnvironmentScope,
): boolean {
  const session = AsyncResult.getOrElse(result, () => null);
  return (
    session !== null && sessionGrantsScope(session, scope) && !sessionDeniesScope(result, scope)
  );
}
// SCIENT-FORK:END

function isSessionRejection(cause: Cause.Cause<unknown>): boolean {
  const error = Option.getOrNull(Cause.findErrorOption(cause));
  if (isUndeclaredStatusError(error)) {
    return error.status === 401 || error.status === 403;
  }
  // A twice-rejected relay credential arrives wrapping the `authenticated: false` response.
  if (isAuthFetchError(error)) return isSessionResponse(error.cause);
  return isSessionRejectionError(error);
}

const sharedOrDirectSessionStream = <A>(
  select: (sessions: EnvironmentSessions["Service"]) => Stream.Stream<A>,
  fallback: Stream.Stream<A, never, EnvironmentRegistry.EnvironmentRegistry>,
) =>
  Stream.unwrap(
    Effect.serviceOption(EnvironmentSessions).pipe(
      Effect.map(Option.match({ onNone: () => fallback, onSome: select })),
    ),
  );

function makeEnvironmentSessionAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, E>,
) {
  const initialConfigAtom = Atom.family((environmentId: EnvironmentId) =>
    groupUpdates(
      runtime.atom(
        sharedOrDirectSessionStream(
          (sessions) => sessions.initialConfig(environmentId),
          initialConfigChanges(environmentId),
        ),
        { initialValue: Option.none() },
      ),
    ),
  );

  // This is only the bootstrap config captured when a transport session is
  // established. Consumers that need current provider/settings state must use
  // createServerEnvironmentAtoms(...).configValueAtom instead.
  const initialConfigValueAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): ServerConfig | null =>
      Function.pipe(
        get(initialConfigAtom(environmentId)),
        AsyncResult.value,
        Option.flatten,
        Option.getOrNull,
      ),
    ).pipe(Atom.withLabel(`environment-config-value:${environmentId}`)),
  );

  const preparedConnectionAtom = Atom.family((environmentId: EnvironmentId) =>
    runtime.atom(
      sharedOrDirectSessionStream(
        (sessions) => sessions.preparedConnection(environmentId),
        preparedConnectionChanges(environmentId),
      ),
      {
        initialValue: Option.none<PreparedConnection>(),
      },
    ),
  );

  const preparedConnectionValueAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) =>
      AsyncResult.getOrElse(get(preparedConnectionAtom(environmentId)), () =>
        Option.none<PreparedConnection>(),
      ),
    ).pipe(Atom.withLabel(`environment-prepared-connection:${environmentId}`)),
  );

  const transportSessionAtom = Atom.family((environmentId: EnvironmentId) =>
    runtime.atom(
      sharedOrDirectSessionStream(
        (sessions) => sessions.transportSession(environmentId),
        transportSessionChanges(environmentId),
      ),
      { initialValue: Option.none() },
    ),
  );

  const sessionStateAtom = Atom.family((environmentId: EnvironmentId) => {
    let consecutiveFailures = 0;
    let backoffConnection: RpcSession | null = null;
    // SCIENT-FORK:START — the credential whose successful read the shown session came from;
    // undefined before any, and once the host rejected it until a new read succeeds.
    let grantedAuthorization: PreparedConnection["httpAuthorization"] | undefined;
    // SCIENT-FORK:END
    return runtime
      .atom((get) => {
        const prepared = Option.getOrNull(get(preparedConnectionValueAtom(environmentId)));
        // Each established connection fetches anew, and a failure retries while it stays up,
        // so a fetch that failed mid-reconnect cannot outlive the socket that recovered.
        const connection = AsyncResult.getOrElse(get(transportSessionAtom(environmentId)), () =>
          Option.none(),
        );
        // SCIENT-FORK:START — a different credential retires the earlier one's answer for good,
        // so clearing the connection later (a disconnect) cannot bring that answer back.
        if (
          prepared !== null &&
          grantedAuthorization !== undefined &&
          !sameHttpAuthorization(grantedAuthorization, prepared.httpAuthorization)
        ) {
          grantedAuthorization = undefined;
        }
        // SCIENT-FORK:END
        if (prepared === null || Option.isNone(connection)) {
          return Effect.never;
        }
        if (connection.value !== backoffConnection) {
          backoffConnection = connection.value;
          consecutiveFailures = 0;
        }
        return loadEnvironmentSessionState(
          prepared,
          // SCIENT-FORK:START — the host said this credential is unauthenticated: its earlier
          // answer is withdrawn now, even if the renewal is interrupted and never reports back.
          () => {
            grantedAuthorization = undefined;
          },
          // SCIENT-FORK:END
        ).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              consecutiveFailures = 0;
              // SCIENT-FORK: this credential's answer is now the one shown.
              grantedAuthorization = prepared.httpAuthorization;
            }),
          ),
          // SCIENT-FORK:START — the host rejecting the credential withdraws its earlier answer.
          Effect.tapCause((cause) =>
            Effect.sync(() => {
              if (isSessionRejection(cause)) grantedAuthorization = undefined;
            }),
          ),
          // SCIENT-FORK:END
          Effect.tapError(() => {
            const delayMs = sessionStateRetryDelayMs(consecutiveFailures);
            consecutiveFailures += 1;
            return Effect.sleep(delayMs).pipe(
              Effect.andThen(Effect.sync(() => get.refreshSelf())),
              Effect.forkScoped,
            );
          }),
        );
      })
      .pipe(
        Atom.swr({ staleTime: 30_000, revalidateOnMount: true }),
        // SCIENT-FORK:START — an earlier answer survives a pending or failed re-read only while it
        // is still this credential's latest: a rejection or a replaced credential drops it, so a
        // later network failure cannot bring back a grant the host withdrew.
        (source) =>
          Atom.transform(
            source,
            (get): Atom.Type<typeof source> => {
              const result = get(source);
              if (result._tag === "Success" && !result.waiting) return result;
              const prepared = Option.getOrNull(get(preparedConnectionValueAtom(environmentId)));
              const answerIsCurrent =
                grantedAuthorization !== undefined &&
                (prepared === null ||
                  sameHttpAuthorization(grantedAuthorization, prepared.httpAuthorization));
              if (answerIsCurrent || Option.isNone(AsyncResult.value(result))) return result;
              return result._tag === "Failure"
                ? AsyncResult.failure(result.cause, { waiting: result.waiting })
                : AsyncResult.initial(result.waiting);
            },
            { initialValueTarget: source },
          ),
        // SCIENT-FORK:END
        Atom.setIdleTTL(5 * 60_000),
        Atom.withLabel(`environment-session-state:${environmentId}`),
      );
  });

  const sessionStateValueAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(
      (get): AuthSessionState | null =>
        AsyncResult.getOrElse(get(sessionStateAtom(environmentId)), () => null) ?? null,
    ).pipe(Atom.withLabel(`environment-session-state-value:${environmentId}`)),
  );

  return {
    initialConfigAtom,
    initialConfigValueAtom,
    preparedConnectionAtom,
    preparedConnectionValueAtom,
    sessionStateAtom,
    sessionStateValueAtom,
    transportSessionAtom,
  };
}

const sessionAtomsByRuntime = new WeakMap<object, ReturnType<typeof makeEnvironmentSessionAtoms>>();

export function createEnvironmentSessionAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, E>,
): ReturnType<typeof makeEnvironmentSessionAtoms<R, E>> {
  const existing = sessionAtomsByRuntime.get(runtime);
  if (existing) return existing as ReturnType<typeof makeEnvironmentSessionAtoms<R, E>>;
  const atoms = makeEnvironmentSessionAtoms(runtime);
  sessionAtomsByRuntime.set(runtime, atoms);
  return atoms;
}
