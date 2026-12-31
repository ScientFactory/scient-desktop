import { ProviderSetupError, type ProviderAuthState } from "@t3tools/contracts/providerSetup";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  markProviderConnectionFailure,
  providerConnectionFailureReason,
  type ProviderConnectionFailureReason,
} from "@t3tools/contracts/providerLifecycle";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as AcpErrors from "effect-acp/errors";

import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
// SCIENT-FORK:START — bounded local failure diagnostics and the shared setup-failure message.
import {
  ANTIGRAVITY_SESSION_SETUP_FAILED_MESSAGE,
  antigravityEarlyFailureReason,
  recordAntigravityAuthFailure,
  type AntigravityRuntimeFacts,
  type AntigravitySignInStep,
} from "../scient/providerLifecycle/antigravityAuthDiagnostics.ts";
import {
  signInProblem,
  SESSION_STARTING,
  SignInAttempt,
  signInLimits,
  knownSignInProblem,
  signInMessages,
  watchSignInDeadline,
  type SignInStage,
} from "../scient/providerLifecycle/antigravitySignIn.ts";
import { AnalyticsService } from "../telemetry/AnalyticsService.ts";
// SCIENT-FORK:END
import {
  antigravityAuthStageFailure,
  antigravityLoginResponse,
  isAntigravitySignInRequiredError, // SCIENT-FORK
  parseAntigravityAuthorizationUrl,
  type AntigravityAuthorizationUrl,
} from "./antigravityAuthSupport.ts";
import {
  forwardAntigravityCallback,
  validateAntigravityCallbackUrl,
} from "./antigravityCallback.ts";
import type { ProviderAuthController } from "./ProviderAuthService.ts";

// SCIENT-FORK: deadlines are per stage, including the user response and the exchange.
// Once initialized, a healthy agent shows the Google link within seconds; its bundled Python has no
// IPv4 fallback, so broken IPv6 stalls each Google request. Startup is timed separately: the
// one-file runtime unpacks on every launch (about a minute on Windows) before it answers initialize.
const NO_RESPONSE_HINT_MS = 30_000;
const STARTUP_HINT_MS = 90_000;
const NOT_STARTED_MESSAGE =
  "Antigravity has not started after 90 seconds. Its runtime may be stuck starting on this machine.";
const NOT_RESPONDING_MESSAGE =
  "Antigravity did not respond. Its runtime may not run on this machine.";
const NO_RESPONSE_MESSAGE =
  "Antigravity has not reached Google after 30 seconds. Check this machine's network connection. Broken IPv6 is a common cause.";
const UNREACHABLE_MESSAGE =
  "Antigravity could not reach Google. Check this machine's network connection, then start sign-in again.";
const FORWARDING_FAILED_MESSAGE = "Could not deliver the sign-in response. Start sign-in again.";
const LOGIN_CODE_FIELD = "code";
const isSetupError = Schema.is(ProviderSetupError);
const isAcpRequestError = Schema.is(AcpErrors.AcpRequestError);
const isAcpProcessExitedError = Schema.is(AcpErrors.AcpProcessExitedError);
const isAcpTransportError = Schema.is(AcpErrors.AcpTransportError);

interface AuthSnapshot {
  readonly ownerSessionId: string | null;
  readonly state: ProviderAuthState;
  readonly codeLogin?: boolean;
}

interface AuthFlow {
  readonly id: string;
  readonly ownerSessionId: string;
  // SCIENT-FORK:START — timers and bounded measurements for this attempt only.
  readonly deadline: SubscriptionRef.SubscriptionRef<number>;
  readonly startedAt: number;
  readonly attemptRef: string | undefined;
  stageStartedAt: number;
  stage: SignInStage;
  saved: boolean;
  rejects: number;
  expiresAtMillis: number;
  // SCIENT-FORK:END
  state: ProviderAuthState;
  pending: AntigravityAuthorizationUrl | undefined;
  initialized: boolean;
  callbackSent: boolean;
  authorizationUrlReceived: boolean;
  codeLogin: boolean;
  submitCode: ((response: string) => Effect.Effect<void>) | undefined;
  fiber: Fiber.Fiber<void> | undefined;
  forwarding: Fiber.Fiber<void, ProviderSetupError> | undefined;
  // SCIENT-FORK: the step the sign-in reached, so a failure says where it failed.
  step: AntigravitySignInStep;
}

interface OwnedProcess {
  readonly stop: Effect.Effect<void>;
  startup: Fiber.Fiber<unknown, unknown> | undefined;
}

export interface AntigravityAuth {
  readonly controller: ProviderAuthController;
  /** Physical process teardown for connection actions; manager-owned sessions remain separate. */
  readonly stopProcesses: Effect.Effect<void>;
  readonly withProcess: <A, E, R>(
    stop: Effect.Effect<void>,
    task: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | ProviderSetupError, R | Scope.Scope>;
  /** A session started outside a flow, so an earlier flow's failure no longer describes sign-in. */
  readonly onSignedInElsewhere: Effect.Effect<void>;
}

/** `agy acp --login`: it prints a Google link and reads the code the Antigravity page shows. */
export interface AntigravityCodeLogin {
  // SCIENT-FORK: the native browser handles its own fallback without Scient input.
  readonly submit?: (response: string) => Effect.Effect<void>;
  /** Succeeds once the runtime has stored the sign-in. */
  readonly completed: Effect.Effect<void, ProviderSetupError | AcpErrors.AcpError>; // SCIENT-FORK
}

export type AntigravityAuthRuntime = Pick<
  AcpSessionRuntime.AcpSessionRuntime["Service"],
  "initialize" | "start" | "logout"
>;

export interface AntigravityAuthOptions<
  Runtime extends AntigravityAuthRuntime = AcpSessionRuntime.AcpSessionRuntime["Service"],
> {
  readonly instanceId: ProviderInstanceId;
  readonly makeRuntime: (input: {
    readonly onAuthorizationUrl?: (url: string) => Effect.Effect<void, AcpErrors.AcpError>;
  }) => Effect.Effect<Runtime, AcpErrors.AcpError | ProviderSetupError, Scope.Scope>;
  readonly onAuthenticated: (
    result: AcpSessionRuntime.AcpSessionRuntimeStartResult,
    runtime: Runtime,
  ) => Effect.Effect<void>;
  // SCIENT-FORK:START — optional catalog work uses the same disposable process after sign-in.
  readonly afterReady?: (
    started: AcpSessionRuntime.AcpSessionRuntimeStartResult,
    runtime: Runtime,
  ) => Effect.Effect<void> | undefined;
  // SCIENT-FORK:END
  readonly onSignedOut: Effect.Effect<void>;
  readonly forwardCallback?: (callback: URL) => Effect.Effect<void, ProviderSetupError>;
  readonly usesBrowser?: boolean;
  /** Undefined when the runtime signs in through ACP `authenticate` and T3's browser helper. */
  readonly codeLogin?: (input: {
    readonly onSpawn: Effect.Effect<void>; // SCIENT-FORK
    readonly onAuthorizationUrl: (url: string) => Effect.Effect<void, AcpErrors.AcpError>;
  }) => Effect.Effect<
    AntigravityCodeLogin | undefined,
    AcpErrors.AcpError | ProviderSetupError,
    Scope.Scope
  >;
  // SCIENT-FORK: the runtime the last check resolved, for a failed sign-in's analytics.
  readonly runtimeFacts?: () => AntigravityRuntimeFacts | undefined;
}

function visibleSnapshot(snapshot: AuthSnapshot, ownerSessionId: string): ProviderAuthState {
  if (snapshot.ownerSessionId === null || snapshot.ownerSessionId === ownerSessionId) {
    return snapshot.state;
  }
  const busy = ["starting", "waiting", "verifying"].includes(snapshot.state.phase);
  return {
    ...snapshot.state,
    flowId: null,
    authorizationUrl: null,
    interaction: null,
    expiresAt: null,
    ...(busy ? { message: "Sign-in is in progress in another client." } : {}),
  };
}

// SCIENT-FORK:START — safe failure presentation; native OAuth and account checks stay upstream.
/**
 * A deadline marked where it was set wins; past `start`, Antigravity accepted the sign-in. Before
 * its sign-in page, a runtime that exited or never started is named as such.
 */
function antigravityAuthFailureReason(
  cause: Cause.Cause<unknown>,
  saved: boolean,
  beforeAuthorizationUrl: boolean,
): ProviderConnectionFailureReason {
  const error = Option.getOrUndefined(Cause.findErrorOption(cause));
  // The paired runtime authenticates eagerly before session/new. A session
  // failure can still explicitly request fresh authentication.
  const sessionFailed =
    ((isAcpRequestError(error) && error.code === -32603) || isAcpTransportError(error)) &&
    error.method === "session/new";
  return (
    providerConnectionFailureReason(error) ??
    ((saved || sessionFailed) && !isAntigravitySignInRequiredError(error)
      ? "post_signin_setup"
      : (antigravityEarlyFailureReason(error, beforeAuthorizationUrl) ?? "provider_failed"))
  );
}

function connectionProblem(error: unknown) {
  const text = isAcpRequestError(error)
    ? error.errorMessage
    : isAcpTransportError(error) || isSetupError(error)
      ? error.detail
      : "";
  return signInProblem(text ?? "");
}

function safeAuthFailure(
  cause: Cause.Cause<unknown>,
  usesBrowser: boolean,
  beforeAuthorizationUrl: boolean,
): string {
  const error = Cause.findErrorOption(cause);
  if (Option.isSome(error)) {
    if (isSetupError(error.value) && knownSignInProblem(error.value.detail))
      return error.value.detail;
    if (usesBrowser && isAntigravitySignInRequiredError(error.value))
      return "Google sign-in is required. Sign in again.";
    const problem = connectionProblem(error.value);
    if (problem) return signInMessages[problem];
    const stageFailure = antigravityAuthStageFailure(error.value, beforeAuthorizationUrl);
    if (stageFailure !== undefined) return stageFailure;
    if (
      isSetupError(error.value) &&
      (error.value.detail === UNREACHABLE_MESSAGE || error.value.detail === NOT_RESPONDING_MESSAGE)
    ) {
      return error.value.detail;
    }
    // The driver wraps a refused runtime's update instruction in a transport error.
    if (isAcpTransportError(error.value) && isSetupError(error.value.cause)) {
      return error.value.cause.detail;
    }
    if (isAcpProcessExitedError(error.value)) {
      const { code, signal } = error.value;
      const reason =
        signal !== undefined
          ? ` after signal ${signal}`
          : code !== undefined
            ? ` with code ${code}`
            : "";
      return `Antigravity exited unexpectedly${reason}. Start sign-in again.`;
    }
    if (isAcpRequestError(error.value)) {
      if (error.value.errorMessage.includes("SUBSCRIPTION_REQUIRED")) {
        return "Google requires an eligible Antigravity subscription for this account.";
      }
      if (/access_denied|denied access|cancelled/i.test(error.value.errorMessage)) {
        return "Google sign-in was not approved. Start sign-in again.";
      }
      if (error.value.method === "session/new" && error.value.code === -32603) {
        return ANTIGRAVITY_SESSION_SETUP_FAILED_MESSAGE;
      }
      if (!usesBrowser && error.value.code === -32602) {
        return "Antigravity rejected the configured credentials. Check the provider settings.";
      }
    }
  }
  return usesBrowser
    ? "Google sign-in failed. Start sign-in again."
    : "Antigravity could not authenticate with the configured credentials.";
}

// SCIENT-FORK:END
export const makeAntigravityAuth = Effect.fn("makeAntigravityAuth")(function* <
  Runtime extends AntigravityAuthRuntime,
>(
  options: AntigravityAuthOptions<Runtime>,
): Effect.fn.Return<AntigravityAuth, never, SecureRandom.SecureRandom | Scope.Scope> {
  const random = yield* SecureRandom.SecureRandom;
  const instanceScope = yield* Scope.Scope;
  // SCIENT-FORK: a failed sign-in's step and failure facts, as T3's Codex sign-in records its own.
  const analytics = Option.getOrUndefined(yield* Effect.serviceOption(AnalyticsService));
  const usesBrowser = options.usesBrowser ?? true;
  const lock = yield* Semaphore.make(1);
  const closed = yield* Deferred.make<void>();
  const emptyState: ProviderAuthState = {
    instanceId: options.instanceId,
    phase: "idle",
    flowId: null,
    authorizationUrl: null,
    expiresAt: null,
    message: null,
  };
  const snapshot = yield* SubscriptionRef.make<AuthSnapshot>({
    ownerSessionId: null,
    state: emptyState,
  });
  const processes = new Set<OwnedProcess>();
  let activeFlow: AuthFlow | undefined;
  let operation: "idle" | "auth" | "logout" | "cancel" | "closed" = "idle";

  const setupError = (name: string, detail: string) =>
    new ProviderSetupError({ instanceId: options.instanceId, operation: name, detail });
  const currentState = (ownerSessionId: string) =>
    SubscriptionRef.get(snapshot).pipe(
      Effect.map((value) => visibleSnapshot(value, ownerSessionId)),
    );
  const publishFlow = (flow: AuthFlow, state: ProviderAuthState) => {
    flow.state = state;
    return SubscriptionRef.set(snapshot, {
      ownerSessionId: flow.ownerSessionId,
      state,
      codeLogin: flow.codeLogin,
    });
  };
  const stopOwnedProcesses = Effect.suspend(() =>
    Effect.forEach(
      Array.from(processes),
      (owned) =>
        Effect.gen(function* () {
          if (owned.startup) {
            yield* Fiber.interrupt(owned.startup);
          }
          yield* owned.stop;
        }),
      { discard: true, concurrency: "unbounded" },
    ),
  );

  const withProcess: AntigravityAuth["withProcess"] = (stop, task) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const scope = yield* Scope.Scope;
        const owned: OwnedProcess = { stop, startup: undefined };
        const fiber = yield* lock.withPermits(1)(
          Effect.gen(function* () {
            if (operation !== "idle") {
              return yield* setupError(
                "startProcess",
                operation === "closed"
                  ? "This Antigravity session belongs to a provider instance that was reconfigured. Send the message again to start a new session."
                  : "Antigravity sign-in or sign-out is in progress. Try again after it finishes.",
              );
            }
            processes.add(owned);
            yield* Scope.addFinalizer(
              scope,
              Effect.sync(() => {
                processes.delete(owned);
              }),
            );
            const child = yield* restore(task).pipe(Effect.forkIn(scope));
            owned.startup = child;
            return child;
          }),
        );
        // Propagate interruption after the exit wait so concurrent stop waiters stay attached.
        return yield* restore(Fiber.await(fiber)).pipe(
          Effect.flatten,
          Effect.ensuring(Fiber.interrupt(fiber)),
          Effect.ensuring(
            Effect.sync(() => {
              owned.startup = undefined;
            }),
          ),
        );
      }),
    );

  // SCIENT-FORK:START — publish phase timings without any input or provider output.
  const measure = (
    flow: AuthFlow,
    outcome: "advanced" | "failed" | "completed" | "cancelled",
    now: number,
  ) =>
    !flow.attemptRef || !analytics
      ? Effect.void
      : analytics
          .record("provider.sign_in.progress", {
            provider: "antigravity",
            attemptRef: flow.attemptRef,
            stage: flow.stage,
            outcome,
            stageMs: now - flow.stageStartedAt,
            elapsedMs: now - flow.startedAt,
            rejectedResponses: flow.rejects,
            ...options.runtimeFacts?.(),
          })
          .pipe(Effect.ignoreCause);
  const enter = Effect.fn("AntigravityAuth.enter")(function* (flow: AuthFlow, stage: SignInStage) {
    const now = yield* Clock.currentTimeMillis;
    const previous = measure(flow, "advanced", now);
    flow.stage = stage;
    flow.stageStartedAt = now;
    // The paired harness exposes login and session/new as one runtime.start call.
    const pairedExchange = stage === "exchange" && !flow.codeLogin;
    flow.expiresAtMillis = now + signInLimits[stage] + (pairedExchange ? signInLimits.session : 0);
    yield* SubscriptionRef.set(flow.deadline, flow.expiresAtMillis);
    yield* previous;
    return DateTime.formatIso(DateTime.makeUnsafe(flow.expiresAtMillis));
  });
  // SCIENT-FORK:END

  const finishFlow = (flow: AuthFlow, result: Exit.Exit<void, unknown>) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        if (activeFlow !== flow) return;
        // SCIENT-FORK:START — only the current failed attempt emits diagnostics.
        const failureReason = Exit.isFailure(result)
          ? antigravityAuthFailureReason(result.cause, flow.saved, !flow.authorizationUrlReceived)
          : undefined;
        yield* measure(
          flow,
          Exit.isFailure(result) ? "failed" : "completed",
          yield* Clock.currentTimeMillis,
        );
        if (Exit.isFailure(result)) {
          yield* recordAntigravityAuthFailure(
            result.cause,
            !flow.authorizationUrlReceived,
            analytics === undefined || failureReason === undefined
              ? undefined
              : {
                  step: flow.step,
                  attemptRef: flow.attemptRef,
                  stage: flow.stage,
                  failureReason,
                  runtime: options.runtimeFacts?.(),
                  record: (properties) =>
                    analytics
                      .record("provider.sign_in.diagnostic", properties)
                      .pipe(Effect.ignoreCause),
                },
          );
        }
        // SCIENT-FORK:END
        activeFlow = undefined;
        operation = "idle";
        flow.pending = undefined;
        yield* publishFlow(flow, {
          ...flow.state,
          phase: Exit.isSuccess(result) ? "succeeded" : "failed",
          authorizationUrl: null,
          expiresAt: null,
          message: Exit.isSuccess(result)
            ? usesBrowser
              ? "Signed in with Google."
              : "Connected to Antigravity."
            : safeAuthFailure(result.cause, usesBrowser, !flow.authorizationUrlReceived),
          // SCIENT-FORK: why the attempt failed, from where it failed.
          ...(failureReason === undefined ? {} : { failureReason }),
        });
      }),
    );

  const receiveAuthorizationUrl = (flow: AuthFlow, url: string, redirect: "loopback" | "code") =>
    parseAntigravityAuthorizationUrl(url, redirect).pipe(
      Effect.flatMap((authorization) =>
        lock.withPermits(1)(
          Effect.gen(function* () {
            if (activeFlow !== flow || operation !== "auth") return;
            if (flow.pending) {
              if (flow.pending.authorizationUrl === authorization.authorizationUrl) return;
              return yield* new AcpErrors.AcpTransportError({
                detail: "Antigravity started more than one Google sign-in request.",
                cause: undefined,
              });
            }
            flow.pending = authorization;
            flow.authorizationUrlReceived = true;
            flow.codeLogin = redirect === "code";
            yield* publishFlow(flow, {
              ...flow.state,
              phase: "waiting",
              // SCIENT-FORK: startup time never comes out of the user's allowance.
              expiresAt: yield* enter(flow, flow.codeLogin ? "code" : "callback"),
              authorizationUrl: authorization.authorizationUrl,
              message:
                redirect === "loopback"
                  ? "Open the Google sign-in link. If you are remote, paste the redirect URL here."
                  : "Open the Google sign-in link, then paste the code from the Antigravity page here.",
            });
          }),
        ),
      ),
    );

  const publishStartingHint = (flow: AuthFlow, delayMs: number, message: string) =>
    Effect.sleep(delayMs).pipe(
      Effect.andThen(
        lock.withPermits(1)(
          Effect.gen(function* () {
            if (activeFlow !== flow || flow.state.phase !== "starting") return;
            yield* publishFlow(flow, { ...flow.state, message });
          }),
        ),
      ),
      Effect.forkScoped,
    );

  const runSignIn = Effect.fn("AntigravityAuth.runSignIn")(
    function* (flow: AuthFlow, stopSessions: Effect.Effect<void, ProviderSetupError>) {
      yield* stopSessions.pipe(Effect.ensuring(stopOwnedProcesses));
      flow.step = "code_login"; // SCIENT-FORK
      const signedIn = yield* Effect.scoped(
        Effect.gen(function* () {
          const login = yield* (
            options.codeLogin?.({
              // SCIENT-FORK: time the CLI separately from preparing its profile.
              onSpawn: enter(flow, "link").pipe(Effect.asVoid),
              onAuthorizationUrl: (url) => receiveAuthorizationUrl(flow, url, "code"),
            }) ?? Effect.undefined
          );
          if (login === undefined) return false;
          flow.submitCode = login.submit;
          // SCIENT-FORK:START — agy can own the page, callback and manual entry together.
          if (!login.submit) {
            yield* lock.withPermits(1)(
              Effect.gen(function* () {
                if (activeFlow !== flow) return yield* Effect.interrupt;
                flow.authorizationUrlReceived = true; // The CLI owns authorization from here.
                yield* publishFlow(flow, {
                  ...flow.state,
                  phase: "waiting",
                  authorizationUrl: null,
                  expiresAt: yield* enter(flow, "code"),
                  message: "Continue with Google in the Antigravity browser tab.",
                });
              }),
            );
          }
          yield* login.completed;
          // Only a successful CLI exit or ACP authenticate reply confirms the account.
          flow.saved = true;
          // SCIENT-FORK:END
          return true;
        }),
      );
      // SCIENT-FORK:START — a stored login gets its own session budget.
      if (signedIn) {
        yield* lock.withPermits(1)(
          Effect.gen(function* () {
            if (activeFlow !== flow) return;
            flow.pending = undefined;
            yield* publishFlow(flow, {
              ...flow.state,
              phase: "verifying",
              authorizationUrl: null,
              expiresAt: yield* enter(flow, "session"),
              message: SESSION_STARTING,
            });
          }),
        );
      }
      flow.step = "runtime_start";
      // SCIENT-FORK:END
      const startupHint = yield* publishStartingHint(flow, STARTUP_HINT_MS, NOT_STARTED_MESSAGE);
      // SCIENT-FORK:START — retry a transient handshake once, in a new process. Never replay
      // an authorization response, browser request or session/new.
      const parent = yield* Effect.scope;
      const prepare = Effect.gen(function* () {
        const scope = yield* Scope.fork(parent);
        const runtime = yield* Effect.gen(function* () {
          flow.step = "runtime_start";
          const instance = yield* options.makeRuntime(
            signedIn
              ? {}
              : { onAuthorizationUrl: (url) => receiveAuthorizationUrl(flow, url, "loopback") },
          );
          flow.step = "initialize";
          yield* instance.initialize();
          return instance;
        }).pipe(
          Effect.provideService(Scope.Scope, scope),
          Effect.onError(() => Scope.close(scope, Exit.void)),
        );
        return { runtime, scope };
      });
      const { runtime, scope } = yield* prepare.pipe(
        Effect.catch((error) => {
          const problem = connectionProblem(error);
          if (!signedIn || (problem !== "offline" && problem !== "dns")) return Effect.fail(error);
          return Effect.sleep("2 seconds").pipe(Effect.andThen(prepare));
        }),
      );
      // SCIENT-FORK:END
      flow.initialized = true;
      yield* Fiber.interrupt(startupHint);
      // SCIENT-FORK: the paired runtime generates the link after initialize.
      if (!signedIn && !flow.authorizationUrlReceived && usesBrowser) yield* enter(flow, "link");
      yield* publishStartingHint(flow, NO_RESPONSE_HINT_MS, NO_RESPONSE_MESSAGE);
      flow.step = "start"; // SCIENT-FORK
      const started = yield* runtime.start();
      yield* lock.withPermits(1)(
        Effect.gen(function* () {
          if (activeFlow !== flow) return;
          flow.pending = undefined;
          flow.saved = true; // SCIENT-FORK: a session also confirms a direct browser return.
          yield* publishFlow(flow, {
            ...flow.state,
            phase: "verifying",
            authorizationUrl: null,
            message: "Checking Antigravity access and models.",
          });
        }),
      );
      flow.step = "verify"; // SCIENT-FORK
      yield* options.onAuthenticated(started, runtime);
      // SCIENT-FORK:START — subsequent probes use this process and can be stopped by sign-out.
      const enrich = options.afterReady?.(started, runtime);
      if (enrich) {
        yield* finishFlow(flow, Exit.void);
        yield* withProcess(Scope.close(scope, Exit.void), enrich).pipe(
          Effect.timeoutOption("90 seconds"),
          Effect.ignore,
        );
      }
      // SCIENT-FORK:END
    },
    (effect, flow, _stopSessions) =>
      effect.pipe(
        Effect.scoped,
        // SCIENT-FORK:START — replace the timer when the user gets a link or sends a code.
        Effect.raceFirst(
          watchSignInDeadline(flow.deadline, () =>
            markProviderConnectionFailure(
              flow.saved ? "post_signin_setup" : "timeout",
              setupError(
                "start",
                flow.saved
                  ? signInMessages.session
                  : flow.stage === "exchange"
                    ? signInMessages.exchange
                    : flow.stage === "callback" || flow.stage === "code"
                      ? signInMessages.expired
                      : flow.initialized
                        ? UNREACHABLE_MESSAGE
                        : flow.stage === "link"
                          ? signInMessages.link
                          : NOT_RESPONDING_MESSAGE,
              ),
            ),
          ),
        ),
        // SCIENT-FORK:END
        Effect.exit,
        Effect.flatMap((result) => finishFlow(flow, result)),
      ),
  );

  const stopFlow = (flow: AuthFlow, phase: "cancelled" | "failed", message: string) =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        const detached = yield* lock.withPermits(1)(
          Effect.gen(function* () {
            if (activeFlow !== flow) return false;
            activeFlow = undefined;
            operation = "cancel";
            // SCIENT-FORK: only the current attempt can be cancelled.
            yield* measure(flow, phase, yield* Clock.currentTimeMillis);
            flow.pending = undefined;
            yield* publishFlow(flow, {
              ...flow.state,
              phase,
              authorizationUrl: null,
              expiresAt: null,
              message,
              // SCIENT-FORK: a stopped flow fails only when Antigravity refused the callback.
              ...(phase === "failed" ? { failureReason: "provider_failed" as const } : {}),
            });
            return true;
          }),
        );
        if (!detached) return;
        if (flow.forwarding) yield* Fiber.interrupt(flow.forwarding);
        if (flow.fiber) yield* Fiber.interrupt(flow.fiber);
        yield* lock.withPermits(1)(
          Effect.sync(() => {
            if (operation === "cancel") operation = "idle";
          }),
        );
      }),
    );

  const requireFlow = Effect.fn("AntigravityAuth.requireFlow")(function* (
    ownerSessionId: string,
    flowId: string,
    name: string,
  ) {
    const flow = activeFlow;
    if (!flow || flow.id !== flowId || flow.ownerSessionId !== ownerSessionId) {
      return yield* setupError(name, "This sign-in is no longer active in this client.");
    }
    const now = yield* Clock.currentTimeMillis;
    if (name !== "cancel" && now >= flow.expiresAtMillis) {
      return yield* setupError(name, "Google sign-in expired. Start sign-in again.");
    }
    return flow;
  });

  const controller: ProviderAuthController = {
    start: (ownerSessionId, stopSessions = Effect.void) =>
      lock.withPermits(1)(
        Effect.uninterruptible(
          Effect.gen(function* () {
            if (activeFlow?.ownerSessionId === ownerSessionId && operation === "auth") {
              return activeFlow.state;
            }
            if (operation !== "idle") {
              return yield* setupError("start", "Antigravity setup is already in progress.");
            }
            const flowId = yield* random
              .uuidV4()
              .pipe(
                Effect.mapError(() =>
                  setupError("start", "Could not start Google sign-in. Try again."),
                ),
              );
            // SCIENT-FORK:START
            const startedAt = yield* Clock.currentTimeMillis;
            const expiresAtMillis = startedAt + signInLimits.preparation;
            // SCIENT-FORK:END
            const state: ProviderAuthState = {
              ...emptyState,
              phase: "starting",
              flowId,
              expiresAt: DateTime.formatIso(DateTime.makeUnsafe(expiresAtMillis)),
              message: usesBrowser ? "Starting Google sign-in." : "Checking credentials.",
            };
            const flow: AuthFlow = {
              id: flowId,
              ownerSessionId,
              expiresAtMillis,
              // SCIENT-FORK:START
              startedAt,
              stageStartedAt: startedAt,
              stage: "preparation",
              saved: false,
              rejects: 0,
              attemptRef: yield* SignInAttempt,
              deadline: yield* SubscriptionRef.make(expiresAtMillis),
              // SCIENT-FORK:END
              state,
              pending: undefined,
              initialized: false,
              callbackSent: false,
              authorizationUrlReceived: false,
              codeLogin: false,
              submitCode: undefined,
              fiber: undefined,
              forwarding: undefined,
              step: "stop_sessions", // SCIENT-FORK
            };
            activeFlow = flow;
            operation = "auth";
            yield* publishFlow(flow, state);
            flow.fiber = yield* runSignIn(flow, stopSessions).pipe(
              Effect.interruptible,
              Effect.forkIn(instanceScope),
            );
            return state;
          }),
        ),
      ),
    complete: Effect.fn("AntigravityAuth.complete")(function* (ownerSessionId, input) {
      const pending = yield* lock.withPermits(1)(
        Effect.gen(function* () {
          const flow = yield* requireFlow(ownerSessionId, input.flowId, "complete");
          if (!flow.pending || flow.callbackSent) {
            return yield* setupError(
              "complete",
              flow.callbackSent
                ? "The sign-in response was already sent. Wait for Google to finish."
                : "Wait for the Google sign-in link before you send a redirect URL.",
            );
          }
          const callback = yield* validateAntigravityCallbackUrl(
            options.instanceId,
            flow.pending,
            input.callbackUrl,
          );
          flow.callbackSent = true;
          yield* publishFlow(flow, {
            ...flow.state,
            phase: "verifying",
            authorizationUrl: null,
            expiresAt: yield* enter(flow, "exchange"), // SCIENT-FORK
            message: "Waiting for Google to finish sign-in.",
          });
          const forwarding = yield* (
            options.forwardCallback?.(callback) ??
            forwardAntigravityCallback(options.instanceId, callback)
          ).pipe(
            // stopFlow interrupts this fiber, so it runs from a sibling fiber.
            Effect.tapError(() =>
              stopFlow(flow, "failed", FORWARDING_FAILED_MESSAGE).pipe(
                Effect.forkIn(instanceScope),
              ),
            ),
            Effect.interruptible,
            Effect.forkIn(instanceScope),
          );
          flow.forwarding = forwarding;
          return { flow, forwarding };
        }),
      );
      const forwarded = yield* Fiber.await(pending.forwarding);
      if (Exit.isFailure(forwarded)) {
        return yield* setupError("complete", FORWARDING_FAILED_MESSAGE);
      }
      return pending.flow.state;
    }),
    respond: Effect.fn("AntigravityAuth.respond")(function* (ownerSessionId, input) {
      return yield* lock.withPermits(1)(
        Effect.gen(function* () {
          const flow = yield* requireFlow(ownerSessionId, input.flowId, "respond");
          if (!flow.pending || !flow.submitCode || flow.callbackSent) {
            return yield* setupError(
              "respond",
              flow.callbackSent
                ? "The sign-in response was already sent. Wait for Google to finish."
                : "Wait for the Google sign-in link before you send a code.",
            );
          }
          const response =
            input.interactionId === flow.id && input.response.type === "credentials"
              ? antigravityLoginResponse(
                  flow.pending,
                  input.response.values[LOGIN_CODE_FIELD] ?? "",
                )
              : undefined;
          if (response === undefined) {
            flow.rejects += 1; // SCIENT-FORK: count rejected answers without retaining them.
            return yield* setupError(
              "respond",
              "Paste the code from the Antigravity page, or that page's full URL.",
            );
          }
          flow.callbackSent = true;
          yield* flow.submitCode(response);
          // SCIENT-FORK: the response has been sent, but Google has not confirmed it yet.
          yield* publishFlow(flow, {
            ...flow.state,
            phase: "verifying",
            authorizationUrl: null,
            expiresAt: yield* enter(flow, "exchange"), // SCIENT-FORK
            message: "Waiting for Google to finish sign-in.",
          });
          return flow.state;
        }),
      );
    }),
    cancel: Effect.fn("AntigravityAuth.cancel")(function* (ownerSessionId, flowId) {
      const flow = yield* lock.withPermits(1)(requireFlow(ownerSessionId, flowId, "cancel"));
      yield* stopFlow(flow, "cancelled", "Google sign-in was cancelled.");
      return flow.state;
    }),
    logout: Effect.fn("AntigravityAuth.logout")(function* (stopSessions) {
      const task = Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const flow = yield* lock.withPermits(1)(
            Effect.gen(function* () {
              if (operation !== "idle" && operation !== "auth") {
                return yield* setupError("logout", "Antigravity setup is already stopping.");
              }
              operation = "logout";
              const currentFlow = activeFlow;
              activeFlow = undefined;
              if (currentFlow) {
                currentFlow.pending = undefined;
                yield* publishFlow(currentFlow, {
                  ...currentFlow.state,
                  phase: "cancelled",
                  authorizationUrl: null,
                  expiresAt: null,
                  message: "Google sign-in was cancelled by sign-out.",
                });
              }
              return currentFlow;
            }),
          );
          const stopRemaining = Effect.gen(function* () {
            if (flow?.forwarding) yield* Fiber.interrupt(flow.forwarding);
            if (flow?.fiber) yield* Fiber.interrupt(flow.fiber);
            yield* stopOwnedProcesses;
          });
          const result = yield* restore(
            Effect.gen(function* () {
              yield* stopSessions.pipe(Effect.ensuring(stopRemaining));
              const runtime = yield* options.makeRuntime({});
              const initialized = yield* runtime.initialize();
              if (!initialized.agentCapabilities?.auth?.logout) {
                return yield* setupError(
                  "logout",
                  "This Antigravity version does not support sign-out. Update the provider.",
                );
              }
              yield* runtime.logout;
              yield* options.onSignedOut;
            }).pipe(
              Effect.scoped,
              Effect.timeoutOrElse({
                // SCIENT-FORK:START — Antigravity unpacks itself (~320 MiB) on every start; slow disks need minutes.
                duration: "5 minutes",
                // SCIENT-FORK:END
                orElse: () => Effect.fail(setupError("logout", "Antigravity sign-out timed out.")),
              }),
            ),
          ).pipe(Effect.exit);
          yield* lock.withPermits(1)(
            Effect.gen(function* () {
              operation = "idle";
              yield* SubscriptionRef.set(snapshot, {
                ownerSessionId: null,
                state: {
                  ...emptyState,
                  phase: Exit.isSuccess(result) ? "idle" : "failed",
                  message: Exit.isSuccess(result)
                    ? "Signed out of Google."
                    : "Antigravity sign-out failed. Try again.",
                },
              });
            }),
          );
          if (Exit.isFailure(result)) {
            const failure = Cause.findErrorOption(result.cause);
            return yield* Option.isSome(failure) && isSetupError(failure.value)
              ? failure.value
              : setupError("logout", "Antigravity sign-out failed. Try again.");
          }
          return yield* currentState("");
        }),
      );
      const worker = yield* task.pipe(Effect.forkIn(instanceScope));
      return yield* Fiber.await(worker).pipe(Effect.flatten);
    }),
    subscribe: (ownerSessionId) =>
      SubscriptionRef.changes(snapshot).pipe(
        Stream.map((value) => {
          const state = visibleSnapshot(value, ownerSessionId);
          return {
            ...state,
            credentialOwner: "provider" as const,
            interaction:
              state.phase === "waiting" && state.authorizationUrl && state.flowId
                ? value.codeLogin
                  ? {
                      type: "credentials" as const,
                      id: state.flowId,
                      fields: [
                        {
                          name: LOGIN_CODE_FIELD,
                          label: "Code from the Antigravity page",
                          secret: false,
                        },
                      ],
                    }
                  : {
                      type: "browser" as const,
                      id: state.flowId,
                      url: state.authorizationUrl,
                      requiresConsent: false,
                      acceptsCallback: true,
                    }
                : null,
          };
        }),
        Stream.interruptWhen(Deferred.await(closed)),
      ),
    isLogoutPrompt: (text, hasAttachments) => !hasAttachments && text.trim() === "/logout",
  };

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      operation = "closed";
      const flow = activeFlow;
      activeFlow = undefined;
      if (flow) {
        flow.pending = undefined;
        if (flow.forwarding) yield* Fiber.interrupt(flow.forwarding);
        if (flow.fiber) yield* Fiber.interrupt(flow.fiber);
      }
      yield* stopOwnedProcesses;
      yield* Deferred.succeed(closed, undefined);
    }),
  );

  const onSignedInElsewhere = SubscriptionRef.update(snapshot, (value) =>
    activeFlow === undefined &&
    operation === "idle" &&
    (value.state.phase === "failed" || value.state.phase === "cancelled")
      ? { ownerSessionId: null, state: emptyState }
      : value,
  );

  return { controller, withProcess, stopProcesses: stopOwnedProcesses, onSignedInElsewhere };
});
