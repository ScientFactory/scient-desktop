import {
  DEFAULT_PROVIDER_STARTING_MESSAGE,
  ProviderConnectionError,
  publishedProviderConnectionOperation,
  type ProviderConnectionCancelInput,
  type ProviderConnectionFailureReason,
  type ProviderConnectionDisconnectInput,
  type ProviderConnectionOperation,
  type ProviderConnectionStartInput,
  type ProviderConnectionSubmitAuthorizationCodeInput,
  type ProviderSignInPageClaimInput,
  type ProviderSignInPageClaimResult,
} from "@t3tools/contracts/providerLifecycle";
import { ProviderDriverKind, type ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Semaphore from "effect/Semaphore";
import * as Scope from "effect/Scope";

import { analyticsSignInRef } from "../../telemetry/AnalyticsRunRef.ts";
import {
  AntigravityBrowserRequested,
  ReportSavedSignIn,
  SESSION_STARTING,
  SignInAttempt,
} from "./antigravitySignIn.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { ProviderSessionManagerV2 } from "../../orchestration-v2/ProviderSessionManager.ts";
import type {
  ProviderConnectionActionFailure,
  ProviderConnectionAttempt,
} from "../../provider/ScientProviderInstanceSeams.ts";
import { ProviderLifecycleCoordinator } from "./ProviderLifecycleCoordinator.ts";
import { observeAnalyticsEffect } from "../../telemetry/OperationAnalytics.ts";
import { recordProviderSignOut } from "../../telemetry/ProviderCredentialAnalytics.ts";
import { EXTERNAL_PROVIDER_AUTH_TYPES } from "./ClaudeApiEndpoint.ts";

export interface ProviderConnectionManagerShape {
  readonly start: (
    input: ProviderConnectionStartInput,
  ) => Effect.Effect<
    { readonly providers: ReadonlyArray<ServerProvider> },
    ProviderConnectionError
  >;
  readonly cancel: (
    input: ProviderConnectionCancelInput,
  ) => Effect.Effect<
    { readonly providers: ReadonlyArray<ServerProvider> },
    ProviderConnectionError
  >;
  /**
   * Grants the opening of an operation's sign-in page once: to a holder of the
   * request id stamped on the current operation while it waits on a primary page.
   * A grant carries that page's URL, so the client opens what is current now.
   */
  readonly claimSignInPage: (
    input: ProviderSignInPageClaimInput,
  ) => Effect.Effect<ProviderSignInPageClaimResult>;
  readonly submitAuthorizationCode: (
    input: ProviderConnectionSubmitAuthorizationCodeInput,
  ) => Effect.Effect<
    { readonly providers: ReadonlyArray<ServerProvider> },
    ProviderConnectionError
  >;
  readonly disconnect: (
    input: ProviderConnectionDisconnectInput,
  ) => Effect.Effect<
    { readonly providers: ReadonlyArray<ServerProvider> },
    ProviderConnectionError
  >;
}

export class ProviderConnectionManager extends Context.Service<
  ProviderConnectionManager,
  ProviderConnectionManagerShape
>()("t3/scient/providerLifecycle/ProviderConnectionManager") {}

interface ActiveConnection {
  readonly operationId: string;
  readonly scope: Scope.Closeable;
  readonly attemptRef: Ref.Ref<ProviderConnectionAttempt | undefined>;
  readonly authorizationCodeSubmittedRef: Ref.Ref<boolean>;
  /**
   * Questions published so far; the latest is the one open. An answer names
   * it, and cannot hide the next one.
   */
  readonly questionsAskedRef: Ref.Ref<number>;
  readonly fiberRef: Ref.Ref<Fiber.Fiber<void, never> | undefined>;
  /** Whether a client has been granted the opening of this operation's page. */
  readonly pageClaimedRef: Ref.Ref<string | true | false>;
  /** The manager-owned startup, until it hands off to its supervisor. */
  readonly startupRef: Ref.Ref<Fiber.Fiber<unknown, unknown> | undefined>;
  readonly transitionLock: Semaphore.Semaphore;
}

type ActiveConnectionCleanupMode = "complete" | "interrupt";

const PROVIDER_CANCEL_TIMEOUT = "5 seconds";
const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));

function operation(input: {
  readonly operationId: string;
  readonly method: ProviderConnectionStartInput["method"];
  readonly status: ProviderConnectionOperation["status"];
  readonly startedAt: string;
  readonly finishedAt?: string | null;
  readonly message: string;
  readonly authorizationUrl?: string;
  readonly authorizationUrlKind?: ProviderConnectionOperation["authorizationUrlKind"];
  readonly acceptsAuthorizationCode?: boolean;
  readonly authorizationConfirmed?: boolean | undefined;
  readonly responseExpiresAt?: string | undefined;
  readonly authorizationResponseKind?: ProviderConnectionOperation["authorizationResponseKind"];
  readonly userCode?: string;
  readonly account?: string | undefined;
  readonly instructions?: string | undefined;
  readonly failedAfterSignIn?: boolean | undefined;
  readonly signInRequestId?: string | undefined;
  readonly questionId?: string | undefined;
  readonly failureReason?: ProviderConnectionFailureReason | undefined;
}): ProviderConnectionOperation {
  return {
    operationId: input.operationId,
    method: input.method,
    status: input.status,
    startedAt: input.startedAt,
    finishedAt: input.finishedAt ?? null,
    message: input.message,
    ...(input.authorizationUrl ? { authorizationUrl: input.authorizationUrl } : {}),
    ...(input.authorizationUrlKind ? { authorizationUrlKind: input.authorizationUrlKind } : {}),
    ...(input.authorizationConfirmed ? { authorizationConfirmed: true } : {}),
    ...(input.responseExpiresAt ? { responseExpiresAt: input.responseExpiresAt } : {}),
    ...(input.authorizationResponseKind
      ? { authorizationResponseKind: input.authorizationResponseKind }
      : {}),
    ...(input.acceptsAuthorizationCode !== undefined
      ? { acceptsAuthorizationCode: input.acceptsAuthorizationCode }
      : {}),
    ...(input.userCode ? { userCode: input.userCode } : {}),
    ...(input.account ? { account: input.account } : {}),
    ...(input.instructions ? { instructions: input.instructions } : {}),
    ...(input.failedAfterSignIn === true ? { failedAfterSignIn: true } : {}),
    ...(input.signInRequestId ? { signInRequestId: input.signInRequestId } : {}),
    ...(input.questionId ? { questionId: input.questionId } : {}),
    ...(input.status === "failed" ? { failureReason: input.failureReason ?? "unknown" } : {}),
  };
}

/** Why an action failure failed: its own reason, else what its flags say. */
const failureReasonOf = (
  failure: ProviderConnectionActionFailure,
): ProviderConnectionFailureReason | undefined =>
  failure.failureReason ?? (failure.afterSignIn === true ? "post_signin_setup" : undefined);

/** How often a waiting sign-in re-checks a provider whose account check finishes it. */
const ACCOUNT_CONNECTED_POLL = "15 seconds";

/** The id the `count`th question of an operation is published and answered under. */
const questionIdFor = (count: number) => `question-${count}`;

export const make = Effect.fn("ProviderConnectionManager.make")(function* () {
  const providerRegistry = yield* ProviderRegistry;
  const providerSessions = yield* ProviderSessionManagerV2;
  const lifecycleCoordinator = yield* ProviderLifecycleCoordinator;
  const random = yield* SecureRandom.SecureRandom;
  const activeRef = yield* Ref.make<ReadonlyMap<ProviderInstanceId, ActiveConnection>>(new Map());

  const readTarget = Effect.fn("ProviderConnectionManager.readTarget")(function* (
    instanceId: ProviderInstanceId,
  ) {
    const [actions, providers] = yield* Effect.all([
      providerRegistry.getProviderConnectionActionsForInstance(instanceId),
      providerRegistry.getProviders,
    ]);
    const snapshot = providers.find((provider) => provider.instanceId === instanceId);
    const provider = snapshot?.driver ?? ProviderDriverKind.make("unknown");
    return { actions, providers, snapshot, provider };
  });

  const takeIfCurrent = (instanceId: ProviderInstanceId, operationId: string) =>
    Ref.modify(activeRef, (active) => {
      const current = active.get(instanceId);
      if (current?.operationId !== operationId) {
        return [undefined, active] as const;
      }
      const next = new Map(active);
      next.delete(instanceId);
      return [current, next] as const;
    });

  const cleanupOwnedResources = Effect.fn("ProviderConnectionManager.cleanupOwnedResources")(
    function* (active: ActiveConnection, mode: ActiveConnectionCleanupMode) {
      if (mode === "interrupt") {
        const attempt = yield* Ref.get(active.attemptRef);
        if (attempt) {
          yield* attempt.cancel.pipe(
            Effect.interruptible,
            Effect.timeout(PROVIDER_CANCEL_TIMEOUT),
            Effect.ignoreCause({ log: true }),
          );
        }
        const supervisor = yield* Ref.get(active.fiberRef);
        if (supervisor) yield* Fiber.interrupt(supervisor);
      }
      yield* Scope.close(active.scope, Exit.void).pipe(Effect.ignoreCause({ log: true }));
    },
  );

  const settleActive = <A, E, R>(
    active: ActiveConnection,
    mode: ActiveConnectionCleanupMode,
    terminalPublication: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> =>
    // Stop owned resources first, but keep lifecycle ownership until the
    // terminal write settles so an older operation cannot overwrite a newer one.
    cleanupOwnedResources(active, mode).pipe(
      Effect.andThen(terminalPublication),
      Effect.ensuring(
        lifecycleCoordinator.release({ operationId: active.operationId }).pipe(Effect.asVoid),
      ),
    );

  const cleanupActive = (active: ActiveConnection, mode: ActiveConnectionCleanupMode) =>
    settleActive(active, mode, Effect.void);

  const cleanupIfCurrent = Effect.fn("ProviderConnectionManager.cleanupIfCurrent")(function* (
    instanceId: ProviderInstanceId,
    operationId: string,
    mode: ActiveConnectionCleanupMode,
  ) {
    const active = yield* takeIfCurrent(instanceId, operationId);
    if (active) yield* cleanupActive(active, mode);
    return active;
  });

  const cleanupAll = Effect.gen(function* () {
    const active = yield* Ref.getAndSet(activeRef, new Map());
    yield* Effect.forEach(active.values(), (connection) => cleanupActive(connection, "interrupt"), {
      discard: true,
    });
  });

  yield* Effect.addFinalizer(() => cleanupAll);
  // Accepted startups run here, not in the request that asked for them.
  const managerScope = yield* Scope.Scope;

  const cleanupInterruptedStart = Effect.fn("ProviderConnectionManager.cleanupInterruptedStart")(
    function* (input: {
      readonly instanceId: ProviderInstanceId;
      readonly operationId: string;
      readonly method: ProviderConnectionStartInput["method"];
      readonly account: string | undefined;
      readonly signInRequestId: string | undefined;
      readonly startedAt: string;
    }) {
      const active = yield* takeIfCurrent(input.instanceId, input.operationId);
      if (!active) return;
      yield* settleActive(
        active,
        "interrupt",
        Effect.gen(function* () {
          const previousOperation = publishedProviderConnectionOperation(
            (yield* providerRegistry.getProviders).find(
              (provider) => provider.instanceId === input.instanceId,
            )?.connection,
          );
          if (previousOperation?.operationId !== input.operationId) return;
          const finishedAt = yield* nowIso;
          yield* providerRegistry.setProviderConnectionOperation({
            instanceId: input.instanceId,
            operation: operation({
              operationId: input.operationId,
              method: input.method,
              account: input.account,
              signInRequestId: input.signInRequestId,
              status: "cancelled",
              startedAt: input.startedAt,
              finishedAt,
              message: "Provider sign in cancelled.",
            }),
          });
        }),
      );
    },
  );

  const start: ProviderConnectionManagerShape["start"] = Effect.fn(
    "ProviderConnectionManager.start",
  )(function* (input) {
    // Account state can change outside Scient and immediately after a managed
    // install/reload. Re-probe before reserving or launching an account flow
    // so an existing provider session is treated as ready, not as a reason to
    // start a duplicate sign-in process.
    const providerBeforeRefresh = (yield* providerRegistry.getProviders).find(
      (provider) => provider.instanceId === input.instanceId,
    )?.driver;
    yield* providerRegistry.refreshInstanceStrict(input.instanceId).pipe(
      Effect.mapError(
        () =>
          new ProviderConnectionError({
            provider: providerBeforeRefresh ?? ProviderDriverKind.make("unknown"),
            instanceId: input.instanceId,
            reason: "connection_failed",
            message: "Scient could not verify the provider before starting sign in. Try again.",
          }),
      ),
    );
    const target = yield* readTarget(input.instanceId);
    if (!target.actions || !target.snapshot) {
      return yield* new ProviderConnectionError({
        provider: target.provider,
        instanceId: input.instanceId,
        reason: "unsupported_provider",
        message: "This provider instance is not available in the current Scient runtime.",
      });
    }
    if (!target.snapshot.enabled) {
      return yield* new ProviderConnectionError({
        provider: target.provider,
        instanceId: input.instanceId,
        reason: "provider_disabled",
        message: "Enable this provider before connecting an account.",
      });
    }
    if (!target.snapshot.installed) {
      return yield* new ProviderConnectionError({
        provider: target.provider,
        instanceId: input.instanceId,
        reason: "provider_not_installed",
        message: "Install this provider before connecting an account.",
      });
    }

    const actions = target.actions;
    if (!actions.methods.includes(input.method)) {
      return yield* new ProviderConnectionError({
        provider: target.provider,
        instanceId: input.instanceId,
        reason: "invalid_method",
        message: "The selected connection method is not valid for this provider.",
      });
    }
    // A provider that signs in to accounts takes one named entry of its own
    // list, and nothing is started or published without it; any other provider
    // takes no account. The driver says which it is: a list the latest check
    // could not read is not a reason to start a sign-in to no account.
    const listedAccounts = target.snapshot.connection?.accounts;
    const accountValid =
      actions.requiresAccount === true
        ? listedAccounts?.some((candidate) => candidate.id === input.account) === true
        : input.account === undefined && listedAccounts === undefined;
    if (!accountValid) {
      return yield* new ProviderConnectionError({
        provider: target.provider,
        instanceId: input.instanceId,
        reason: "invalid_method",
        message:
          actions.requiresAccount === true
            ? "Choose an account from this provider's sign-in list."
            : "This provider does not sign in to a named account.",
      });
    }
    if (
      input.account === undefined &&
      target.snapshot.auth.status === "authenticated" &&
      input.mode !== "reauthenticate"
    ) {
      return { providers: target.providers };
    }

    // Only a provider with no account yet can be finished by seeing one: an
    // account switch starts authenticated, so the old account proves nothing.
    const finishableByAccount =
      input.account === undefined && target.snapshot.auth.status !== "authenticated";
    const operationId = `connect-${yield* random.uuidV4()}`;
    const startedAt = yield* nowIso;
    const scope = yield* Scope.make();
    const attemptRef = yield* Ref.make<ProviderConnectionAttempt | undefined>(undefined);
    const authorizationCodeSubmittedRef = yield* Ref.make(false);
    const questionsAskedRef = yield* Ref.make(0);
    const fiberRef = yield* Ref.make<Fiber.Fiber<void, never> | undefined>(undefined);
    const transitionLock = yield* Semaphore.make(1);
    const startupRef = yield* Ref.make<Fiber.Fiber<unknown, unknown> | undefined>(undefined);
    const pageClaimedRef = yield* Ref.make<string | true | false>(false);
    const active: ActiveConnection = {
      operationId,
      scope,
      attemptRef,
      authorizationCodeSubmittedRef,
      questionsAskedRef,
      fiberRef,
      pageClaimedRef,
      startupRef,
      transitionLock,
    };
    const lifecycleReserved = yield* lifecycleCoordinator.reserve({
      instanceId: input.instanceId,
      provider: target.provider,
      reservation: { operationId, kind: "connection" },
    });
    if (!lifecycleReserved) {
      yield* Scope.close(scope, Exit.void).pipe(Effect.ignore);
      return yield* new ProviderConnectionError({
        provider: target.provider,
        instanceId: input.instanceId,
        reason: "already_running",
        message: "Another setup or connection operation is already running for this provider.",
      });
    }
    const reserved = yield* Ref.modify(activeRef, (current) => {
      if (current.has(input.instanceId)) {
        return [false, current] as const;
      }
      const next = new Map(current);
      next.set(input.instanceId, active);
      return [true, next] as const;
    });
    if (!reserved) {
      yield* lifecycleCoordinator.release({ operationId });
      yield* Scope.close(scope, Exit.void).pipe(Effect.ignore);
      return yield* new ProviderConnectionError({
        provider: target.provider,
        instanceId: input.instanceId,
        reason: "already_running",
        message: "A connection operation is already running for this provider.",
      });
    }

    // Once accepted, startup belongs to the manager: a provider can take a minute
    // to reach its browser step, and a reload or brief disconnect of the client
    // that asked only detaches it from the reply. Cancel, the operation's own
    // failure, and manager teardown still stop it.
    yield* providerRegistry
      .setProviderConnectionOperation({
        instanceId: input.instanceId,
        operation: operation({
          operationId,
          method: input.method,
          account: input.account,
          signInRequestId: input.signInRequestId,
          status: "starting",
          startedAt,
          message: actions.startingMessage ?? DEFAULT_PROVIDER_STARTING_MESSAGE,
        }),
      })
      .pipe(
        Effect.onExit((exit) =>
          Exit.isSuccess(exit)
            ? Effect.void
            : cleanupInterruptedStart({
                instanceId: input.instanceId,
                operationId,
                method: input.method,
                account: input.account,
                signInRequestId: input.signInRequestId,
                startedAt,
              }),
        ),
      );
    const startup = yield* Effect.gen(function* () {
      const attemptResult = yield* (
        input.desktopReturn && input.method === "scient_agent_account"
          ? actions.start(input.method, input.account, input.desktopReturn)
          : actions.start(input.method, input.account)
      ).pipe(
        Effect.provideService(Scope.Scope, scope),
        Effect.provideService(
          AntigravityBrowserRequested,
          input.method === "antigravity_google" &&
            input.mode !== "reauthenticate" &&
            input.antigravityBrowser === true,
        ),
        Effect.provideService(SignInAttempt, analyticsSignInRef(operationId)),
        Effect.result,
        Effect.catchCause(() =>
          Effect.succeed(
            Result.fail<ProviderConnectionActionFailure>({
              message: "The provider sign-in flow stopped unexpectedly.",
              failureReason: "flow_stopped",
            }),
          ),
        ),
      );
      if (attemptResult._tag === "Failure") {
        const removed = yield* takeIfCurrent(input.instanceId, operationId);
        // A second client may have cancelled while the provider was still
        // preparing its browser flow. Preserve that authoritative cancelled
        // state instead of overwriting it with a late startup failure.
        if (!removed) {
          return { providers: yield* providerRegistry.getProviders };
        }
        const finishedAt = yield* nowIso;
        yield* settleActive(
          removed,
          "complete",
          providerRegistry.setProviderConnectionOperation({
            instanceId: input.instanceId,
            operation: operation({
              operationId,
              method: input.method,
              account: input.account,
              signInRequestId: input.signInRequestId,
              status: "failed",
              startedAt,
              finishedAt,
              message: attemptResult.failure.message,
              failedAfterSignIn: attemptResult.failure.afterSignIn,
              failureReason: failureReasonOf(attemptResult.failure),
            }),
          }),
        );
        return yield* new ProviderConnectionError({
          provider: target.provider,
          instanceId: input.instanceId,
          reason: "connection_failed",
          message: attemptResult.failure.message,
        });
      }

      const attempt = attemptResult.success;
      const waitingStatus = attempt.initialStatus;
      const waitingMessage =
        waitingStatus === "verifying"
          ? "Verifying the connected provider account."
          : waitingStatus === "waiting_for_device_code"
            ? "Enter the code in the provider's secure sign-in page."
            : "Finish signing in securely in your browser.";
      const waitingProviders = yield* transitionLock.withPermits(1)(
        Effect.gen(function* () {
          const current = (yield* Ref.get(activeRef)).get(input.instanceId);
          if (current?.operationId !== operationId) {
            // Cancellation can race the provider's initial URL discovery. The
            // scope has already been closed by cancel; ask the provider process
            // to stop as a best-effort fallback and never resurrect waiting.
            yield* attempt.cancel.pipe(Effect.ignoreCause({ log: true }));
            yield* Scope.close(scope, Exit.void).pipe(Effect.ignoreCause({ log: true }));
            return undefined;
          }
          yield* Ref.set(attemptRef, attempt);
          const asking = attempt.submitAuthorizationCode !== undefined;
          if (asking) yield* Ref.set(questionsAskedRef, 1);
          return yield* providerRegistry.setProviderConnectionOperation({
            instanceId: input.instanceId,
            operation: operation({
              operationId,
              method: input.method,
              account: input.account,
              signInRequestId: input.signInRequestId,
              instructions: attempt.instructions,
              ...(asking ? { questionId: questionIdFor(1) } : {}),
              status: waitingStatus,
              startedAt,
              message: waitingMessage,
              ...(attempt.authorizationUrl
                ? {
                    authorizationUrl: attempt.authorizationUrl,
                    ...(attempt.authorizationUrlKind
                      ? { authorizationUrlKind: attempt.authorizationUrlKind }
                      : {}),
                  }
                : {}),
              acceptsAuthorizationCode: asking,
              responseExpiresAt: attempt.responseExpiresAt,
              ...(attempt.authorizationResponseKind
                ? { authorizationResponseKind: attempt.authorizationResponseKind }
                : {}),
              ...(attempt.userCode ? { userCode: attempt.userCode } : {}),
            }),
          });
        }),
      );
      if (!waitingProviders) {
        return { providers: yield* providerRegistry.getProviders };
      }

      if (attempt.nextQuestion) {
        // The provider can ask after the link was shown, and again after each
        // answer. Publish every question on the operation that is still
        // waiting for it, and nothing else.
        yield* attempt.nextQuestion.pipe(
          Effect.flatMap((question) =>
            transitionLock.withPermits(1)(
              Effect.gen(function* () {
                const current = (yield* Ref.get(activeRef)).get(input.instanceId);
                if (current?.operationId !== operationId) return;
                const published = publishedProviderConnectionOperation(
                  (yield* providerRegistry.getProviders).find(
                    (provider) => provider.instanceId === input.instanceId,
                  )?.connection,
                );
                // `verifying` here is an answer being finished: the completion
                // publishes its own `verifying` and its result in one claim.
                if (
                  published?.operationId !== operationId ||
                  (published.status !== "waiting_for_browser" &&
                    published.status !== "waiting_for_device_code" &&
                    published.status !== "verifying")
                ) {
                  return;
                }
                yield* Ref.set(attemptRef, {
                  ...attempt,
                  submitAuthorizationCode: question.submitAuthorizationCode,
                });
                const asked = yield* Ref.updateAndGet(questionsAskedRef, (count) => count + 1);
                yield* providerRegistry.setProviderConnectionOperation({
                  instanceId: input.instanceId,
                  operation: {
                    ...published,
                    status: waitingStatus,
                    message: waitingMessage,
                    acceptsAuthorizationCode: true,
                    questionId: questionIdFor(asked),
                    ...(question.instructions ? { instructions: question.instructions } : {}),
                  },
                });
              }),
            ),
          ),
          Effect.forever,
          Effect.ignoreCause({ log: true }),
          Effect.forkIn(scope),
        );
      }

      // A provider whose own account check is authoritative can be done while
      // its process still waits: a fresh check that finds the account connected
      // finishes the flow, and the final verification below still decides.
      const finishWhenAccountConnected = attempt.finishWhenAccountConnected;
      const accountConnected = Effect.gen(function* () {
        while (true) {
          yield* Effect.sleep(ACCOUNT_CONNECTED_POLL);
          // Canonical evidence: a proven authentication failure from before this sign-in
          // still overlays published snapshots, and only the final verification clears it.
          const fresh = yield* providerRegistry
            .readFreshInstance(input.instanceId)
            .pipe(Effect.option);
          // A custom endpoint or API key reads as authenticated without any sign-in.
          const auth = Option.getOrUndefined(fresh)?.auth;
          if (
            auth?.status === "authenticated" &&
            (auth.type === undefined || !EXTERNAL_PROVIDER_AUTH_TYPES.has(auth.type))
          ) {
            return;
          }
        }
      });
      const completion =
        finishWhenAccountConnected === undefined || !finishableByAccount
          ? attempt.waitForCompletion
          : Effect.raceFirst(
              attempt.waitForCompletion.pipe(Effect.as(false)),
              accountConnected.pipe(Effect.as(true)),
            ).pipe(
              Effect.flatMap((byAccount) => (byAccount ? finishWhenAccountConnected : Effect.void)),
            );
      const saved = transitionLock.withPermits(1)(
        Effect.gen(function* () {
          if ((yield* Ref.get(activeRef)).get(input.instanceId)?.operationId !== operationId)
            return;
          yield* providerRegistry.setProviderConnectionOperation({
            instanceId: input.instanceId,
            operation: operation({
              operationId,
              method: input.method,
              startedAt,
              signInRequestId: input.signInRequestId,
              status: "verifying",
              message: SESSION_STARTING,
              authorizationConfirmed: true,
            }),
          });
        }),
      );
      const supervise = completion.pipe(
        Effect.provideService(ReportSavedSignIn, saved),
        Effect.result,
        Effect.flatMap((result) =>
          transitionLock.withPermits(1)(
            Effect.gen(function* () {
              const current = (yield* Ref.get(activeRef)).get(input.instanceId);
              if (current?.operationId !== operationId) {
                return;
              }
              let completion = result;
              if (completion._tag === "Success") {
                // Final account verification decides the truthful terminal state.
                // Keep it in the same transition claim as publication so a late
                // cancel cannot overwrite the probe-derived terminal result.
                yield* providerRegistry.setProviderConnectionOperation({
                  instanceId: input.instanceId,
                  operation: operation({
                    operationId,
                    method: input.method,
                    account: input.account,
                    signInRequestId: input.signInRequestId,
                    status: "verifying",
                    startedAt,
                    authorizationConfirmed: input.method === "antigravity_google",
                    message: "Verifying the connected provider account.",
                  }),
                });
                const refreshResult = yield* (
                  providerRegistry
                    // SCIENT-FORK: a sign-in to one model account clears only that account's failure.
                    .refreshInstanceAfterAccountChange(
                      input.instanceId,
                      input.account === undefined ? undefined : { account: input.account },
                    )
                    .pipe(Effect.result)
                );
                const refreshedProvider =
                  refreshResult._tag === "Success"
                    ? refreshResult.success.find(
                        (provider) => provider.instanceId === input.instanceId,
                      )
                    : undefined;
                // An account sign-in is verified by the provider's own list; the
                // provider as a whole has no single signed-in state.
                const verified =
                  input.account === undefined
                    ? refreshedProvider?.auth.required === false ||
                      refreshedProvider?.auth.status === "authenticated"
                    : refreshedProvider?.connection?.accounts?.some(
                        (candidate) => candidate.id === input.account && candidate.connected,
                      ) === true;
                if (refreshResult._tag === "Failure" || !verified) {
                  completion = Result.fail({
                    message:
                      "The provider finished sign in, but Scient could not verify the connected account.",
                    afterSignIn: true,
                    failureReason: "verification",
                  });
                }
              }
              const finishedAt = yield* nowIso;
              yield* providerRegistry.setProviderConnectionOperation({
                instanceId: input.instanceId,
                operation: operation({
                  operationId,
                  method: input.method,
                  account: input.account,
                  signInRequestId: input.signInRequestId,
                  status: completion._tag === "Success" ? "connected" : "failed",
                  startedAt,
                  finishedAt,
                  message:
                    completion._tag === "Success"
                      ? "Provider account connected."
                      : completion.failure.message,
                  failedAfterSignIn:
                    completion._tag === "Failure" ? completion.failure.afterSignIn : undefined,
                  failureReason:
                    completion._tag === "Failure" ? failureReasonOf(completion.failure) : undefined,
                }),
              });
              yield* cleanupIfCurrent(input.instanceId, operationId, "complete");
            }),
          ),
        ),
        Effect.catchCause(() =>
          transitionLock.withPermits(1)(
            Effect.gen(function* () {
              const current = (yield* Ref.get(activeRef)).get(input.instanceId);
              if (current?.operationId !== operationId) return;
              const finishedAt = yield* nowIso;
              yield* providerRegistry
                .setProviderConnectionOperation({
                  instanceId: input.instanceId,
                  operation: operation({
                    operationId,
                    method: input.method,
                    account: input.account,
                    signInRequestId: input.signInRequestId,
                    status: "failed",
                    startedAt,
                    finishedAt,
                    message: "The provider sign-in flow stopped unexpectedly.",
                    failureReason: "flow_stopped",
                  }),
                })
                .pipe(
                  Effect.ensuring(
                    cleanupIfCurrent(input.instanceId, operationId, "complete").pipe(Effect.asVoid),
                  ),
                );
              yield* Effect.logError("Provider connection supervisor failed");
            }),
          ),
        ),
      );
      const handedOff = yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const fiber = yield* Effect.forkDetach(supervise);
          yield* Ref.set(fiberRef, fiber);
          const stillCurrent = (yield* Ref.get(activeRef)).get(input.instanceId)?.operationId;
          if (stillCurrent === operationId) return true;
          // Cancellation can claim the operation before this handoff begins.
          // Register the detached fiber and close that race atomically so no
          // supervisor can outlive both manager ownership and its fiber handle.
          yield* Fiber.interrupt(fiber);
          return false;
        }),
      );
      if (!handedOff) {
        return { providers: yield* providerRegistry.getProviders };
      }

      return { providers: waitingProviders };
    }).pipe(
      Effect.onExit((exit) =>
        Exit.isSuccess(exit)
          ? Effect.void
          : cleanupInterruptedStart({
              instanceId: input.instanceId,
              operationId,
              method: input.method,
              account: input.account,
              signInRequestId: input.signInRequestId,
              startedAt,
            }),
      ),
      Effect.forkIn(managerScope),
    );
    yield* Ref.set(startupRef, startup);
    const outcome = yield* Fiber.await(startup);
    // A cancelled startup answers with the cancelled state.
    return Exit.isFailure(outcome) && Cause.hasInterruptsOnly(outcome.cause)
      ? { providers: yield* providerRegistry.getProviders }
      : yield* outcome;
  });

  const claimSignInPage: ProviderConnectionManagerShape["claimSignInPage"] = Effect.fn(
    "ProviderConnectionManager.claimSignInPage",
  )(function* (input) {
    const active = (yield* Ref.get(activeRef)).get(input.instanceId);
    if (!active || active.operationId !== input.operationId) return { granted: false } as const;
    // Under the operation's transition lock, so its state cannot change between
    // the check and the grant.
    return yield* active.transitionLock.withPermits(1)(
      Effect.gen(function* () {
        if ((yield* Ref.get(activeRef)).get(input.instanceId) !== active)
          return { granted: false } as const;
        const published = publishedProviderConnectionOperation(
          (yield* providerRegistry.getProviders).find(
            (provider) => provider.instanceId === input.instanceId,
          )?.connection,
        );
        const waitsOnPage =
          published?.operationId === input.operationId &&
          (published.status === "waiting_for_browser" ||
            published.status === "waiting_for_device_code") &&
          published.authorizationUrlKind === "primary" &&
          published.authorizationUrl !== undefined &&
          published.signInRequestId === input.signInRequestId;
        if (!waitsOnPage) return { granted: false } as const;
        // A renderer may lose the reply after we grant it. Only that same renderer can
        // recover the grant, while this operation is still asking for the same response.
        const claimed = yield* Ref.get(active.pageClaimedRef);
        if (claimed !== false && claimed !== input.openingId) return { granted: false } as const;
        yield* Ref.set(active.pageClaimedRef, input.openingId ?? true);
        return { granted: true, authorizationUrl: published.authorizationUrl } as const;
      }),
    );
  });

  const submitAuthorizationCode: ProviderConnectionManagerShape["submitAuthorizationCode"] =
    Effect.fn("ProviderConnectionManager.submitAuthorizationCode")(function* (input) {
      const target = yield* readTarget(input.instanceId);
      const candidate = (yield* Ref.get(activeRef)).get(input.instanceId);
      if (!candidate || candidate.operationId !== input.operationId) {
        return yield* new ProviderConnectionError({
          provider: target.provider,
          instanceId: input.instanceId,
          reason: "operation_not_found",
          message: "The connection operation is no longer active.",
        });
      }
      const prepared = yield* candidate.transitionLock.withPermits(1)(
        Effect.gen(function* () {
          const active = (yield* Ref.get(activeRef)).get(input.instanceId);
          if (!active || active.operationId !== input.operationId) {
            return yield* new ProviderConnectionError({
              provider: target.provider,
              instanceId: input.instanceId,
              reason: "operation_not_found",
              message: "The connection operation is no longer active.",
            });
          }
          const attempt = yield* Ref.get(active.attemptRef);
          if (!attempt?.submitAuthorizationCode) {
            return yield* new ProviderConnectionError({
              provider: target.provider,
              instanceId: input.instanceId,
              reason: "authorization_code_not_supported",
              message: "This provider sign-in flow does not accept an authorization code.",
            });
          }
          // An answer names the question it was typed for. Only the first
          // question takes one from a client that predates question ids.
          const questionsAsked = yield* Ref.get(active.questionsAskedRef);
          if (
            input.questionId === undefined
              ? questionsAsked > 1
              : input.questionId !== questionIdFor(questionsAsked)
          ) {
            return yield* new ProviderConnectionError({
              provider: target.provider,
              instanceId: input.instanceId,
              reason: "authorization_code_not_supported",
              message:
                "That answer was for an earlier question. Answer the question the provider is asking now.",
            });
          }

          const claimed = yield* Ref.modify(
            active.authorizationCodeSubmittedRef,
            (alreadySubmitted) => (alreadySubmitted ? [false, true] : [true, true]),
          );
          if (!claimed) {
            return yield* new ProviderConnectionError({
              provider: target.provider,
              instanceId: input.instanceId,
              reason: "authorization_code_not_supported",
              message: "Another one-time authorization code is being submitted.",
            });
          }
          return {
            active,
            submitAuthorizationCode: attempt.submitAuthorizationCode,
            questionsAsked,
          };
        }),
      );
      const submitted = yield* prepared
        .submitAuthorizationCode(input.authorizationCode)
        .pipe(
          Effect.ensuring(Ref.set(prepared.active.authorizationCodeSubmittedRef, false)),
          Effect.result,
        );
      if (submitted._tag === "Failure") {
        return yield* new ProviderConnectionError({
          provider: target.provider,
          instanceId: input.instanceId,
          reason: "connection_failed",
          message: submitted.failure.message,
        });
      }
      return yield* candidate.transitionLock.withPermits(1)(
        Effect.gen(function* () {
          const active = (yield* Ref.get(activeRef)).get(input.instanceId);
          if (!active || active.operationId !== input.operationId) {
            return yield* new ProviderConnectionError({
              provider: target.provider,
              instanceId: input.instanceId,
              reason: "operation_not_found",
              message: "The connection operation is no longer active.",
            });
          }
          // The provider already asked its next question, which stays shown.
          if ((yield* Ref.get(active.questionsAskedRef)) !== prepared.questionsAsked) {
            return { providers: yield* providerRegistry.getProviders };
          }
          const previous = publishedProviderConnectionOperation(
            (yield* providerRegistry.getProviders).find(
              (provider) => provider.instanceId === input.instanceId,
            )?.connection,
          );
          const providers = yield* providerRegistry.setProviderConnectionOperation({
            instanceId: input.instanceId,
            operation:
              previous?.operationId === input.operationId
                ? previous.method === "antigravity_google"
                  ? {
                      ...operation({
                        operationId: previous.operationId,
                        method: previous.method,
                        startedAt: previous.startedAt,
                        signInRequestId: previous.signInRequestId,
                        status: "verifying",
                        message: previous.authorizationConfirmed
                          ? SESSION_STARTING
                          : "Waiting for Google to finish sign-in.",
                      }),
                      ...(previous.authorizationConfirmed ? { authorizationConfirmed: true } : {}),
                    }
                  : {
                      ...previous,
                      status: "verifying",
                      message: "The provider is finishing secure sign in.",
                    }
                : null,
          });
          return { providers };
        }),
      );
    });

  const cancel: ProviderConnectionManagerShape["cancel"] = Effect.fn(
    "ProviderConnectionManager.cancel",
  )(function* (input) {
    const target = yield* readTarget(input.instanceId);
    const candidate = (yield* Ref.get(activeRef)).get(input.instanceId);
    if (!candidate || candidate.operationId !== input.operationId) {
      return yield* new ProviderConnectionError({
        provider: target.provider,
        instanceId: input.instanceId,
        reason: "operation_not_found",
        message: "The connection operation is no longer active.",
      });
    }
    const active = yield* candidate.transitionLock.withPermits(1)(
      takeIfCurrent(input.instanceId, input.operationId),
    );
    if (!active) {
      return yield* new ProviderConnectionError({
        provider: target.provider,
        instanceId: input.instanceId,
        reason: "operation_not_found",
        message: "The connection operation is no longer active.",
      });
    }
    // A startup still running stops with its operation; its own cleanup finds
    // nothing left to do because the operation was taken above.
    const startup = yield* Ref.get(active.startupRef);
    if (startup) yield* Fiber.interrupt(startup).pipe(Effect.forkDetach);
    const providers = yield* settleActive(
      active,
      "interrupt",
      Effect.gen(function* () {
        const previousOperation = publishedProviderConnectionOperation(
          (yield* providerRegistry.getProviders).find(
            (provider) => provider.instanceId === input.instanceId,
          )?.connection,
        );
        const finishedAt = yield* nowIso;
        return yield* providerRegistry.setProviderConnectionOperation({
          instanceId: input.instanceId,
          operation: previousOperation
            ? {
                ...previousOperation,
                status: "cancelled",
                finishedAt,
                message: "Provider sign in cancelled.",
              }
            : null,
        });
      }),
    );
    return { providers };
  });

  const disconnect: ProviderConnectionManagerShape["disconnect"] = Effect.fn(
    "ProviderConnectionManager.disconnect",
  )(function* (input) {
    const target = yield* readTarget(input.instanceId);
    const account = input.account;
    const disconnectAccount = target.actions?.disconnectAccount;
    const supported =
      account === undefined
        ? target.snapshot?.connection?.canDisconnect === true
        : disconnectAccount !== undefined &&
          target.snapshot?.connection?.accounts?.some(
            (candidate) => candidate.id === account && candidate.canDisconnect,
          ) === true;
    if (!target.actions || !target.snapshot || !supported) {
      return yield* new ProviderConnectionError({
        provider: target.provider,
        instanceId: input.instanceId,
        reason: "unsupported_provider",
        message:
          account === undefined
            ? "This provider does not support assisted disconnection yet."
            : "Scient has no stored sign-in to remove for this account.",
      });
    }
    const actions = target.actions;
    const signOut =
      account !== undefined && disconnectAccount !== undefined
        ? disconnectAccount(account)
        : actions.disconnect;
    const runtimeSource = target.snapshot.connection?.runtime?.source ?? "unknown";
    const operationId = `disconnect-${yield* random.uuidV4()}`;
    const reserved = yield* lifecycleCoordinator.reserve({
      instanceId: input.instanceId,
      provider: target.provider,
      reservation: { operationId, kind: "connection" },
    });
    if (!reserved) {
      return yield* new ProviderConnectionError({
        provider: target.provider,
        instanceId: input.instanceId,
        reason: "already_running",
        message: "Finish or cancel the active setup operation before signing out.",
      });
    }

    return yield* Effect.gen(function* () {
      // Ordinary provider sign-out cannot remove credentials while a native
      // session still holds them. Account-scoped removal settles below, because
      // an explicit rejection leaves that account's running work unchanged.
      if (account === undefined) {
        yield* providerSessions.closeInstance(input.instanceId).pipe(
          Effect.mapError(
            () =>
              new ProviderConnectionError({
                provider: target.provider,
                instanceId: input.instanceId,
                reason: "disconnect_failed",
                message: "Could not stop live sessions before signing out of the provider.",
              }),
          ),
        );
      }
      const attempt = signOut.pipe(
        Effect.scoped,
        Effect.result,
        Effect.catchCause(() =>
          Effect.succeed(
            Result.fail<ProviderConnectionActionFailure>({
              message: "The provider sign-out flow stopped unexpectedly.",
              // It stopped somewhere between asking and hearing back.
              signInMayBeRemoved: account !== undefined,
            }),
          ),
        ),
      );
      // Account removal and native teardown are one uninterruptible step.
      // Only this instance owns the removed account's state root; other
      // instances of the same driver keep their independent credentials.
      const result =
        account === undefined
          ? yield* attempt
          : yield* Effect.uninterruptible(
              Effect.gen(function* () {
                const removal = yield* attempt;
                if (removal._tag === "Failure" && removal.failure.signInMayBeRemoved !== true) {
                  return removal;
                }
                const stopped = yield* providerSessions
                  .closeInstance(input.instanceId)
                  .pipe(Effect.result);
                return removal._tag === "Success" && stopped._tag === "Failure"
                  ? Result.fail<ProviderConnectionActionFailure>({
                      message:
                        "The sign-in was removed, but Scient could not stop the provider's running conversations. Stop them to make sure none keeps it.",
                    })
                  : removal;
              }),
            );
      if (result._tag === "Failure") {
        return yield* new ProviderConnectionError({
          provider: target.provider,
          instanceId: input.instanceId,
          reason: "disconnect_failed",
          message: result.failure.message,
        });
      }
      // An account-scoped removal leaves the instance's own sign-in in place.
      if (account === undefined) yield* recordProviderSignOut(input.instanceId, target.provider);
      yield* providerRegistry.setProviderConnectionOperation({
        instanceId: input.instanceId,
        operation: null,
      });
      const providers = yield* (
        providerRegistry
          // SCIENT-FORK: signing out of one model account clears only that account's failure.
          .refreshInstanceAfterAccountChange(
            input.instanceId,
            account === undefined ? undefined : { account },
          )
          .pipe(
            Effect.mapError(
              () =>
                new ProviderConnectionError({
                  provider: target.provider,
                  instanceId: input.instanceId,
                  reason: "disconnect_failed",
                  message:
                    "The provider completed sign out, but Scient could not verify the current account state.",
                }),
            ),
          )
      );
      return { providers };
    }).pipe(
      (effect) =>
        observeAnalyticsEffect(effect, {
          kind: "provider-sign-out",
          provider: target.provider,
          source: runtimeSource,
        }),
      Effect.ensuring(lifecycleCoordinator.release({ operationId }).pipe(Effect.asVoid)),
    );
  });

  return ProviderConnectionManager.of({
    start,
    cancel,
    claimSignInPage,
    submitAuthorizationCode,
    disconnect,
  });
});

export const layer = Layer.effect(ProviderConnectionManager, make());
