import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Layer from "effect/Layer";
import { assert, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ProviderSetupError, type ProviderAuthState } from "@t3tools/contracts/providerSetup";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
// SCIENT-FORK:START
import * as Logger from "effect/Logger";
import * as References from "effect/References";
// SCIENT-FORK:END
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as AcpErrors from "effect-acp/errors";
import type * as AcpSchema from "effect-acp/compat";

import {
  makeAntigravityAuth,
  type AntigravityAuth,
  type AntigravityAuthRuntime,
} from "./AntigravityAuth.ts";
import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
// SCIENT-FORK:START — Scient's sign-in failure reporting.
import { makeAntigravityConnectionActionsFromController } from "../scient/providerLifecycle/AntigravityAcpLifecycleActions.ts";
import * as AnalyticsService from "../telemetry/AnalyticsService.ts";
import {
  ANTIGRAVITY_AUTH_BROWSER_MARKER,
  ANTIGRAVITY_HELPER_PREPARATION_FAILED_MESSAGE,
  ANTIGRAVITY_LINK_CAPTURE_FAILED_MESSAGE,
  ANTIGRAVITY_RUNTIME_STARTUP_FAILED_MESSAGE,
  ANTIGRAVITY_RUNTIME_RESOLUTION_FAILED_MESSAGE,
  makeAntigravityStderrHandler,
} from "./antigravityAuthSupport.ts";
import { makeTestAnalytics } from "../../testkit/AnalyticsFixtures.ts";
// SCIENT-FORK:END

const instanceId = ProviderInstanceId.make("antigravity-auth-test");
const owner = "t3-auth-session-owner";
const otherOwner = "t3-auth-session-other";
const authorizationUrl =
  "https://accounts.google.com/o/oauth2/v2/auth?response_type=code&redirect_uri=http%3A%2F%2F127.0.0.1%3A51234%2F&state=test-state";
const callbackUrl = "http://127.0.0.1:51234/?state=test-state&code=test-code";
const loginUrl =
  "https://accounts.google.com/o/oauth2/auth?response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=login-state";

const initialized = {
  protocolVersion: 1,
  authMethods: [{ id: "oauth-personal", name: "Log in with Google" }],
  agentCapabilities: { auth: { logout: {} } },
} satisfies AcpSchema.InitializeResponse;
const started: AcpSessionRuntime.AcpSessionRuntimeStartResult = {
  sessionId: "native-session",
  initializeResult: initialized,
  sessionSetupResult: {
    sessionId: "native-session",
    models: {
      currentModelId: "gemini-test",
      availableModels: [{ modelId: "gemini-test", name: "Gemini test" }],
    },
  },
  modelConfigId: "model",
};

const phase = (auth: AntigravityAuth, value: ProviderAuthState["phase"], sessionId = owner) =>
  auth.controller.subscribe(sessionId).pipe(
    Stream.filter((state) => state.phase === value),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );

const makeHarness = Effect.fn("makeAuthTestHarness")(function* (
  options: {
    readonly interactive?: boolean;
    readonly forwardCallback?: Effect.Effect<void, ProviderSetupError>;
    // SCIENT-FORK:START
    readonly beforeAuthorizationUrl?: Effect.Effect<void, AcpErrors.AcpError>;
    readonly runtimePreparation?: Effect.Effect<void, AcpErrors.AcpError | ProviderSetupError>;
    readonly exchange?: Effect.Effect<void, ProviderSetupError>;
    readonly enrichment?: Effect.Effect<void>;
    // SCIENT-FORK:END
    readonly codeLogin?: boolean;
  } = {},
) {
  const loginCodes: string[] = [];
  const loginCode = yield* Deferred.make<void>();
  const authenticated = yield* Deferred.make<void, AcpErrors.AcpError>();
  const discovered = yield* Deferred.make<void, AcpErrors.AcpError>();
  const closed = yield* Deferred.make<void>();
  const authenticateCalled = yield* Deferred.make<void>();
  const events: string[] = [];
  // SCIENT-FORK: a late authorization URL after its attempt is gone.
  let receiveAuthorizationUrl:
    | ((url: string) => Effect.Effect<void, AcpErrors.AcpError>)
    | undefined;
  let forwarded = 0;
  let catalog = ["previous-account-model"];
  const auth = yield* makeAntigravityAuth({
    instanceId,
    makeRuntime: (input) =>
      Effect.gen(function* () {
        receiveAuthorizationUrl = input.onAuthorizationUrl; // SCIENT-FORK
        events.push("process-open");
        yield* Effect.addFinalizer(() =>
          Effect.gen(function* () {
            events.push("process-close");
            yield* Deferred.succeed(closed, undefined);
          }),
        );
        yield* options.runtimePreparation ?? Effect.void; // SCIENT-FORK
        // Like AcpSessionRuntime, `start` reuses one memoized initialize handshake.
        const initialize = yield* Effect.cached(
          Effect.sync(() => {
            events.push("initialize");
            return initialized;
          }),
        );
        return {
          initialize: () => initialize,
          start: () =>
            Effect.gen(function* () {
              yield* initialize;
              events.push("authenticate");
              yield* Deferred.succeed(authenticateCalled, undefined);
              yield* options.beforeAuthorizationUrl ?? Effect.void; // SCIENT-FORK
              if (options.interactive !== false && input.onAuthorizationUrl) {
                yield* input.onAuthorizationUrl(authorizationUrl);
              }
              yield* Deferred.await(authenticated);
              events.push("session-new");
              yield* Deferred.await(discovered);
              return started;
            }),
          // SCIENT-FORK: Scient's Antigravity runtime exposes native logout, not raw requests.
          logout: Effect.sync(() => {
            events.push("logout");
            return {};
          }),
        } satisfies AntigravityAuthRuntime;
      }),
    afterReady: () => options.enrichment, // SCIENT-FORK
    onAuthenticated: () =>
      Effect.sync(() => {
        catalog = ["gemini-test"];
        events.push("catalog-published");
      }),
    onSignedOut: Effect.sync(() => {
      catalog = [];
      events.push("catalog-cleared");
    }),
    forwardCallback: () =>
      options.forwardCallback ??
      Effect.sync(() => {
        forwarded += 1;
      }),
    codeLogin: ({ onAuthorizationUrl }) =>
      Effect.gen(function* () {
        if (!options.codeLogin) return undefined;
        events.push("login-open");
        yield* Effect.addFinalizer(() => Effect.sync(() => events.push("login-close")));
        yield* onAuthorizationUrl(loginUrl);
        return {
          submit: (response: string) =>
            Effect.sync(() => loginCodes.push(response)).pipe(
              Effect.andThen(Deferred.succeed(loginCode, undefined)),
              Effect.asVoid,
            ),
          completed: Deferred.await(loginCode).pipe(
            Effect.andThen(options.exchange ?? Effect.void),
          ), // SCIENT-FORK
        };
      }),
  });
  return {
    auth,
    authenticated,
    discovered,
    closed,
    authenticateCalled,
    events,
    catalog: () => catalog,
    forwarded: () => forwarded,
    loginCodes,
    // SCIENT-FORK:START
    receiveAuthorizationUrl: (url: string) =>
      Effect.suspend(() =>
        receiveAuthorizationUrl
          ? receiveAuthorizationUrl(url)
          : Effect.die("Authorization URL receiver is not ready."),
      ),
    // SCIENT-FORK:END
  };
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("AntigravityAuth", (it) => {
  // SCIENT-FORK:START — Scient's safe sign-in failure reporting and cancellation.
  it.effect("records safe metadata when the current startup fails", () => {
    const records: Array<{ message: unknown; metadata: Record<string, unknown> }> = [];
    const logger = Logger.make<unknown, void>(({ fiber, message }) => {
      records.push({ message, metadata: { ...fiber.getRef(References.CurrentLogAnnotations) } });
    });
    return Effect.gen(function* () {
      const sensitive = `/private/profile/secret-key ${authorizationUrl}`;
      const harness = yield* makeHarness({
        runtimePreparation: Effect.fail(
          new AcpErrors.AcpSpawnError({
            command: sensitive,
            cause: { code: "EPERM", message: sensitive },
          }),
        ),
      });
      yield* harness.auth.controller.start(owner);
      yield* phase(harness.auth, "failed");
      yield* Deferred.await(harness.closed);
      assert.equal(records.length, 1);
      assert.include(records[0]!.metadata, {
        phase: "before-authorization",
        failureType: "AcpSpawnError",
        systemErrorCode: "EPERM",
      });
      assert.notInclude(JSON.stringify(records), "secret-key");
      assert.notInclude(JSON.stringify(records), authorizationUrl);
    }).pipe(Effect.provide(Logger.layer([logger], { mergeWithExisting: false })));
  });

  it.effect("records the step and allowlisted facts of a failed sign-in", () =>
    Effect.gen(function* () {
      const events: Array<{ event: string; properties: unknown }> = [];
      const analytics = AnalyticsService.AnalyticsService.of({
        ...makeTestAnalytics(),
        record: (event, properties) =>
          Effect.sync(() => {
            events.push({ event, properties });
            return true;
          }),
        flush: Effect.void,
      });
      const harness = yield* makeHarness({
        runtimePreparation: Effect.fail(
          new AcpErrors.AcpProcessExitedError({ code: 3, stderr: "/private/profile/secret-key" }),
        ),
      }).pipe(Effect.provideService(AnalyticsService.AnalyticsService, analytics));
      yield* harness.auth.controller.start(owner);
      const failed = yield* phase(harness.auth, "failed");
      yield* Deferred.await(harness.closed);
      assert.equal(failed.failureReason, "provider_exited");
      assert.deepStrictEqual(events, [
        {
          event: "provider.sign_in.diagnostic",
          properties: {
            provider: "antigravity",
            failedStep: "runtime_start",
            failureReason: "provider_exited",
            failureType: "process_exited",
            beforeSignInPage: true,
            exitCode: 3,
            runtimeSource: "unknown",
          },
        },
      ]);
    }),
  );

  it.effect("cancels bridge startup before a late URL without resurrecting the flow", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ beforeAuthorizationUrl: Effect.sleep("45 seconds") });
      const attemptScope = yield* Scope.make();
      yield* Effect.addFinalizer(() => Scope.close(attemptScope, Exit.void));
      const actions = makeAntigravityConnectionActionsFromController({
        instanceId,
        authMethod: "oauth-personal",
        controller: harness.auth.controller,
        stopSessions: Effect.void,
        randomOwnerId: Effect.succeed("cancelled-owner"),
      });
      const opening = yield* actions
        .start("antigravity_google")
        .pipe(Scope.provide(attemptScope), Effect.exit, Effect.forkScoped);
      yield* Deferred.await(harness.authenticateCalled);
      yield* TestClock.adjust("10 seconds");
      yield* Scope.close(attemptScope, Exit.void);
      yield* Deferred.await(harness.closed);
      assert.isTrue(Exit.isFailure(yield* Fiber.join(opening)));
      yield* TestClock.adjust("45 seconds");
      yield* harness.receiveAuthorizationUrl(authorizationUrl);
      yield* Deferred.succeed(harness.authenticated, undefined);
      yield* Deferred.succeed(harness.discovered, undefined);
      const cancelled = yield* phase(
        harness.auth,
        "cancelled",
        "scient-provider-lifecycle-cancelled-owner",
      );
      assert.isNull(cancelled.authorizationUrl);
      assert.isNull(cancelled.expiresAt);
      assert.notInclude(harness.events, "catalog-published");
      assert.deepEqual(harness.catalog(), ["previous-account-model"]);
    }),
  );

  it.effect("publishes safe helper, runtime, and link-capture failures and closes each flow", () =>
    Effect.gen(function* () {
      const sensitive = `/private/profile/secret-key ${authorizationUrl} ${callbackUrl}`;
      const cases = [
        {
          options: {
            runtimePreparation: Effect.fail(
              new ProviderSetupError({
                instanceId,
                operation: "resolve",
                detail: sensitive,
                cause: new Error(sensitive),
              }),
            ),
          },
          message: ANTIGRAVITY_RUNTIME_RESOLUTION_FAILED_MESSAGE,
        },
        {
          options: {
            runtimePreparation: Effect.fail(
              new AcpErrors.AcpTransportError({
                detail: "Antigravity browser suppression could not be verified.",
                cause: new Error(sensitive),
              }),
            ),
          },
          message: ANTIGRAVITY_HELPER_PREPARATION_FAILED_MESSAGE,
        },
        {
          options: {
            runtimePreparation: Effect.fail(
              new AcpErrors.AcpSpawnError({ command: sensitive, cause: new Error(sensitive) }),
            ),
          },
          message: ANTIGRAVITY_RUNTIME_STARTUP_FAILED_MESSAGE,
        },
        {
          options: {
            beforeAuthorizationUrl: Effect.fail(
              new AcpErrors.AcpProcessExitedError({ code: 1, stderr: sensitive }),
            ),
          },
          message: ANTIGRAVITY_RUNTIME_STARTUP_FAILED_MESSAGE,
        },
        {
          options: {
            beforeAuthorizationUrl: makeAntigravityStderrHandler({
              onAuthorizationUrl: () => Effect.void,
            })(`${ANTIGRAVITY_AUTH_BROWSER_MARKER}"https://example.invalid/secret-key"\n`),
          },
          message: ANTIGRAVITY_LINK_CAPTURE_FAILED_MESSAGE,
        },
      ];
      for (const scenario of cases) {
        const harness = yield* makeHarness(scenario.options);
        yield* harness.auth.controller.start(owner);
        const failed = yield* phase(harness.auth, "failed");
        assert.equal(failed.message, scenario.message);
        assert.notInclude(failed.message ?? "", "secret-key");
        assert.isNull(failed.authorizationUrl);
        assert.isNull(failed.expiresAt);
        yield* Deferred.await(harness.closed);
        assert.deepEqual(harness.catalog(), ["previous-account-model"]);
      }
    }),
  );
  // SCIENT-FORK:END

  // SCIENT-FORK:START — regressions for slow workstations, late codes and failed exchanges.
  const sendCode = (auth: AntigravityAuth, flowId: string) =>
    auth.controller.respond!(owner, {
      instanceId,
      flowId,
      interactionId: flowId,
      response: { type: "credentials", values: { code: '"4/0Ab-code"' } },
    });

  it.effect("gives a late code, exchange and cold session separate deadlines", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        codeLogin: true,
        exchange: Effect.sleep("80 seconds"),
        runtimePreparation: Effect.sleep("280 seconds"),
      });
      yield* harness.auth.controller.start(owner, Effect.sleep("240 seconds"));
      yield* TestClock.adjust("240 seconds");
      const waiting = yield* phase(harness.auth, "waiting");
      yield* TestClock.adjust("590 seconds");
      const sent = yield* sendCode(harness.auth, waiting.flowId!);
      assert.isTrue(Date.parse(sent.expiresAt!) > Date.parse(waiting.expiresAt!));
      yield* Deferred.succeed(harness.authenticated, undefined);
      yield* Deferred.succeed(harness.discovered, undefined);
      yield* TestClock.adjust("361 seconds");
      yield* phase(harness.auth, "succeeded");
      assert.deepEqual(harness.loginCodes, ["4/0Ab-code"]);
    }),
  );

  it.effect("never reports a rejected exchange as an authenticated session", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        codeLogin: true,
        exchange: Effect.fail(
          new ProviderSetupError({
            instanceId,
            operation: "start",
            detail: "private provider text",
          }),
        ),
      });
      yield* harness.auth.controller.start(owner);
      yield* sendCode(harness.auth, (yield* phase(harness.auth, "waiting")).flowId!);
      const failed = yield* phase(harness.auth, "failed");
      assert.equal(failed.failureReason, "provider_failed");
      assert.notInclude(failed.message ?? "", "private");
      assert.deepEqual(harness.events, ["login-open", "login-close"]);
    }),
  );

  it.effect("offers setup recovery for a paired session error after authentication", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* harness.auth.controller.start(owner);
      const waiting = yield* phase(harness.auth, "waiting");
      yield* harness.auth.controller.complete(owner, { flowId: waiting.flowId!, callbackUrl });
      yield* Deferred.succeed(harness.authenticated, undefined);
      yield* Deferred.fail(
        harness.discovered,
        new AcpErrors.AcpRequestError({
          code: -32603,
          method: "session/new",
          errorMessage: "internal error",
        }),
      );
      const failed = yield* phase(harness.auth, "failed");
      assert.equal(failed.failureReason, "post_signin_setup");
    }),
  );

  it.effect("does not treat a paired authentication request as a saved account", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ interactive: false });
      yield* harness.auth.controller.start(owner);
      yield* Deferred.succeed(harness.authenticated, undefined);
      yield* Deferred.fail(
        harness.discovered,
        new AcpErrors.AcpRequestError({
          code: -32000,
          method: "session/new",
          errorMessage: "authentication required",
        }),
      );
      const failed = yield* phase(harness.auth, "failed");
      assert.equal(failed.failureReason, "provider_failed");
    }),
  );

  it.effect("lets a paired callback finish a slow session after the native exchange limit", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* harness.auth.controller.start(owner);
      const waiting = yield* phase(harness.auth, "waiting");
      yield* TestClock.adjust("270 seconds");
      yield* harness.auth.controller.complete(owner, { flowId: waiting.flowId!, callbackUrl });
      yield* TestClock.adjust("75 seconds");
      yield* Deferred.succeed(harness.authenticated, undefined);
      yield* TestClock.adjust("280 seconds");
      yield* Deferred.succeed(harness.discovered, undefined);
      yield* phase(harness.auth, "succeeded");
      assert.equal(harness.forwarded(), 1);
    }),
  );

  it.effect("signing out interrupts unfinished model discovery and clears the account", () =>
    Effect.gen(function* () {
      const scanning = yield* Deferred.make<void>();
      const stopped = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        codeLogin: true,
        enrichment: Deferred.succeed(scanning, undefined).pipe(
          Effect.andThen(Effect.never),
          Effect.ensuring(Deferred.succeed(stopped, undefined)),
        ),
      });
      yield* harness.auth.controller.start(owner);
      yield* sendCode(harness.auth, (yield* phase(harness.auth, "waiting")).flowId!);
      yield* Deferred.succeed(harness.authenticated, undefined);
      yield* Deferred.succeed(harness.discovered, undefined);
      yield* Deferred.await(scanning);
      const result = yield* harness.auth.controller.logout(Effect.void);
      assert.isTrue(yield* Deferred.isDone(stopped));
      assert.equal(result.phase, "idle");
      assert.deepEqual(harness.catalog(), []);
      assert.isTrue(harness.events.indexOf("process-close") < harness.events.indexOf("logout"));
    }),
  );

  it.effect("a plausible stale code consumes the attempt before the correct code arrives", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ codeLogin: true, exchange: Effect.never });
      yield* harness.auth.controller.start(owner);
      const flowId = (yield* phase(harness.auth, "waiting")).flowId!;
      const response = yield* harness.auth.controller.respond!(owner, {
        instanceId,
        flowId,
        interactionId: flowId,
        response: { type: "credentials", values: { code: "4/previous-attempt" } },
      });
      assert.equal(response.phase, "verifying");
      assert.isTrue(Exit.isFailure(yield* sendCode(harness.auth, flowId).pipe(Effect.exit)));
      assert.deepEqual(harness.loginCodes, ["4/previous-attempt"]);
      yield* TestClock.adjust("91 seconds");
      yield* phase(harness.auth, "failed");
    }),
  );

  it.effect("stops an unconfirmed exchange without submitting the code again", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ codeLogin: true, exchange: Effect.never });
      yield* harness.auth.controller.start(owner);
      yield* sendCode(harness.auth, (yield* phase(harness.auth, "waiting")).flowId!);
      yield* TestClock.adjust("91 seconds");
      const failed = yield* phase(harness.auth, "failed");
      assert.equal(failed.failureReason, "timeout");
      assert.include(failed.message ?? "", "saved sign-in");
      assert.equal(harness.loginCodes.length, 1);
    }),
  );

  it.effect("a saved login with a stalled session gets setup recovery, not Google expiration", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ codeLogin: true });
      yield* harness.auth.controller.start(owner);
      yield* sendCode(harness.auth, (yield* phase(harness.auth, "waiting")).flowId!);
      yield* Deferred.await(harness.authenticateCalled);
      yield* TestClock.adjust("301 seconds");
      const failed = yield* phase(harness.auth, "failed");
      assert.equal(failed.failureReason, "post_signin_setup");
      assert.include(failed.message ?? "", "saved");
    }),
  );

  it.effect(
    "retries one transient cold start without replaying login and finishes before enrichment",
    () =>
      Effect.gen(function* () {
        let attempts = 0;
        const harness = yield* makeHarness({
          codeLogin: true,
          enrichment: Effect.never,
          runtimePreparation: Effect.suspend(() =>
            ++attempts === 1
              ? Effect.fail(
                  new AcpErrors.AcpTransportError({ detail: "ECONNRESET", cause: undefined }),
                )
              : Effect.void,
          ),
        });
        yield* harness.auth.controller.start(owner);
        yield* sendCode(harness.auth, (yield* phase(harness.auth, "waiting")).flowId!);
        yield* Deferred.succeed(harness.authenticated, undefined);
        yield* Deferred.succeed(harness.discovered, undefined);
        yield* TestClock.adjust("3 seconds");
        yield* phase(harness.auth, "succeeded");
        assert.equal(attempts, 2);
        assert.equal(harness.loginCodes.length, 1);
        assert.deepEqual(harness.catalog(), ["gemini-test"]);
        yield* harness.auth.stopProcesses;
      }),
  );
  // SCIENT-FORK:END

  it.effect("signs in through the CLI's code login, then authenticates a fresh process", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ codeLogin: true });
      const state = yield* harness.auth.controller.start(owner);
      const waiting = yield* phase(harness.auth, "waiting");
      assert.equal(waiting.authorizationUrl, loginUrl);
      assert.equal(waiting.interaction?.type, "credentials");
      const respond = (code: string) =>
        harness.auth.controller.respond!(owner, {
          instanceId,
          flowId: state.flowId!,
          interactionId: state.flowId!,
          response: { type: "credentials", values: { code } },
        });
      for (const invalid of [callbackUrl, "two words", ""]) {
        assert.isTrue(Exit.isFailure(yield* respond(invalid).pipe(Effect.exit)), invalid);
      }
      assert.equal((yield* respond("4/0Ab-code")).phase, "verifying");
      assert.deepEqual(harness.loginCodes, ["4/0Ab-code"]);

      yield* Deferred.succeed(harness.authenticated, undefined);
      yield* Deferred.succeed(harness.discovered, undefined);
      yield* phase(harness.auth, "succeeded");
      assert.deepEqual(harness.events, [
        "login-open",
        "login-close",
        "process-open",
        "initialize",
        "authenticate",
        "session-new",
        "catalog-published",
        "process-close",
      ]);
    }),
  );

  it.effect("keeps a remote flow private and waits for native auth and catalog discovery", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const state = yield* harness.auth.controller.start(owner);
      assert.isNotNull(state.flowId);
      const waiting = yield* phase(harness.auth, "waiting");
      assert.equal(waiting.authorizationUrl, authorizationUrl);

      const other = yield* phase(harness.auth, "waiting", otherOwner);
      assert.isNull(other.authorizationUrl);
      assert.isNull(other.flowId);
      const stolen = yield* harness.auth.controller
        .complete(otherOwner, { flowId: state.flowId!, callbackUrl })
        .pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(stolen));
      assert.equal(harness.forwarded(), 0);

      const verifying = yield* harness.auth.controller.complete(owner, {
        flowId: state.flowId!,
        callbackUrl,
      });
      assert.equal(verifying.phase, "verifying");
      assert.equal(harness.forwarded(), 1);
      assert.deepEqual(harness.catalog(), ["previous-account-model"]);

      yield* Deferred.succeed(harness.authenticated, undefined);
      yield* Deferred.succeed(harness.discovered, undefined);
      const succeeded = yield* phase(harness.auth, "succeeded");
      assert.deepEqual(harness.catalog(), ["gemini-test"]);
      assert.isNull(succeeded.authorizationUrl);
      assert.isNull(succeeded.expiresAt);
      assert.equal(harness.events.at(-1), "process-close");
    }),
  );

  it.effect("does not call callback HTTP success a successful Google sign-in", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const state = yield* harness.auth.controller.start(owner);
      yield* phase(harness.auth, "waiting");
      yield* harness.auth.controller.complete(owner, { flowId: state.flowId!, callbackUrl });
      yield* Deferred.fail(
        harness.authenticated,
        AcpErrors.AcpRequestError.internalError(`access_denied ${callbackUrl}`),
      );
      const failed = yield* phase(harness.auth, "failed");
      assert.include(failed.message ?? "", "not approved");
      assert.notInclude(failed.message ?? "", "test-code");
      assert.isNull(failed.authorizationUrl);
      assert.deepEqual(harness.catalog(), ["previous-account-model"]);
      yield* Deferred.await(harness.closed);
    }),
  );

  it.effect("tells the user when the agent cannot reach Google", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ interactive: false });
      yield* harness.auth.controller.start(owner);
      yield* Deferred.await(harness.authenticateCalled);

      yield* TestClock.adjust("30 seconds");
      const stalled = yield* harness.auth.controller.subscribe(owner).pipe(
        Stream.filter((state) => state.message?.includes("Broken IPv6") === true),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );
      assert.equal(stalled.phase, "starting");

      yield* TestClock.adjust("270 seconds");
      const failed = yield* phase(harness.auth, "failed");
      assert.include(failed.message ?? "", "could not reach Google");

      yield* harness.auth.onSignedInElsewhere;
      const cleared = yield* phase(harness.auth, "idle");
      assert.isNull(cleared.message);
    }),
  );

  it.effect("keeps the expired message once the Google link was shown", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* harness.auth.controller.start(owner);
      yield* phase(harness.auth, "waiting");

      yield* TestClock.adjust("300 seconds");
      const failed = yield* phase(harness.auth, "failed");
      assert.equal(failed.message, "Google sign-in expired. Start sign-in again.");
    }),
  );

  it.effect("accepts direct local or cached completion without a callback RPC", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ interactive: false });
      yield* harness.auth.controller.start(owner);
      yield* Deferred.succeed(harness.authenticated, undefined);
      yield* Deferred.succeed(harness.discovered, undefined);
      yield* phase(harness.auth, "succeeded");
      assert.equal(harness.forwarded(), 0);
      assert.deepEqual(harness.catalog(), ["gemini-test"]);
    }),
  );

  it.effect("rejects mismatched callbacks without sending any HTTP request", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const state = yield* harness.auth.controller.start(owner);
      yield* phase(harness.auth, "waiting");
      for (const invalidUrl of [
        callbackUrl.replace("51234", "51235"),
        callbackUrl.replace("test-state", "wrong-state"),
        callbackUrl.replace("/?", "/other?"),
        `${callbackUrl}&state=test-state`,
      ]) {
        const result = yield* harness.auth.controller
          .complete(owner, { flowId: state.flowId!, callbackUrl: invalidUrl })
          .pipe(Effect.exit);
        assert.isTrue(Exit.isFailure(result));
      }
      assert.equal(harness.forwarded(), 0);
      assert.equal((yield* phase(harness.auth, "waiting")).authorizationUrl, authorizationUrl);
      yield* harness.auth.controller.cancel(owner, state.flowId!);
    }),
  );

  it.effect("fails the flow when delivery fails after the requesting client disconnects", () =>
    Effect.gen(function* () {
      const deliveryGate = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        forwardCallback: Deferred.await(deliveryGate).pipe(
          Effect.andThen(
            Effect.fail(
              new ProviderSetupError({
                instanceId,
                operation: "complete",
                detail: "loopback refused",
              }),
            ),
          ),
        ),
      });
      const state = yield* harness.auth.controller.start(owner);
      yield* phase(harness.auth, "waiting");
      const request = yield* harness.auth.controller
        .complete(owner, { flowId: state.flowId!, callbackUrl })
        .pipe(Effect.forkScoped);
      yield* phase(harness.auth, "verifying");
      yield* Fiber.interrupt(request);
      yield* Deferred.succeed(deliveryGate, undefined);
      const failed = yield* phase(harness.auth, "failed");
      assert.include(failed.message ?? "", "Could not deliver");
      yield* Deferred.await(harness.closed);
    }),
  );

  it.effect("cancel closes the owned process without forwarding a denial", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const state = yield* harness.auth.controller.start(owner);
      yield* phase(harness.auth, "waiting");
      const wrongOwner = yield* harness.auth.controller
        .cancel(otherOwner, state.flowId!)
        .pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(wrongOwner));
      const cancelled = yield* harness.auth.controller.cancel(owner, state.flowId!);
      assert.equal(cancelled.phase, "cancelled");
      assert.isNull(cancelled.authorizationUrl);
      assert.equal(harness.forwarded(), 0);
      yield* Deferred.await(harness.closed);
      assert.deepEqual(harness.catalog(), ["previous-account-model"]);
    }),
  );

  it.effect("survives subscriber disconnect and does not replace a competing client's flow", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const first = yield* harness.auth.controller.start(owner);
      yield* phase(harness.auth, "waiting");
      const second = yield* harness.auth.controller.start(owner);
      assert.equal(first.flowId, second.flowId);
      const competing = yield* harness.auth.controller.start(otherOwner).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(competing));
      const resumed = yield* phase(harness.auth, "waiting");
      assert.equal(resumed.flowId, first.flowId);
      assert.deepEqual(harness.events, ["process-open", "initialize", "authenticate"]);
      yield* harness.auth.controller.cancel(owner, first.flowId!);
    }),
  );

  it.effect("sign-out closes admission and every process before fresh native logout", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const processScope = yield* Scope.make();
      yield* Effect.addFinalizer(() => Scope.close(processScope, Exit.void));
      const stop = Effect.gen(function* () {
        harness.events.push("chat-close");
        yield* Scope.close(processScope, Exit.void);
      });
      yield* harness.auth.withProcess(stop, Effect.void).pipe(Scope.provide(processScope));
      const stopSessions = Effect.gen(function* () {
        harness.events.push("sessions-stop");
        const denied = yield* harness.auth
          .withProcess(
            Effect.void,
            Effect.sync(() => harness.events.push("late-process")),
          )
          .pipe(Effect.scoped, Effect.exit);
        assert.isTrue(Exit.isFailure(denied));
      });
      const result = yield* harness.auth.controller.logout(stopSessions);
      assert.equal(result.phase, "idle");
      assert.deepEqual(harness.events, [
        "sessions-stop",
        "chat-close",
        "process-open",
        "initialize",
        "logout",
        "catalog-cleared",
        "process-close",
      ]);
      assert.deepEqual(harness.catalog(), []);
      yield* harness.auth.withProcess(Effect.void, Effect.void).pipe(Effect.scoped);
    }),
  );
});
