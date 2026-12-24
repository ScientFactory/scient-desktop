import {
  AccountId,
  defaultBrowserProfileRecord,
  type AccountSummary,
} from "@t3tools/contracts/scient/accounts";
import { BrowserProfileId } from "@t3tools/contracts/browserProfile";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  PreviewAutomationUnavailableError,
  type PreviewAutomationStatus,
} from "@t3tools/contracts/previewAutomation";
import type { PreviewEvent } from "@t3tools/contracts/preview";
import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as PubSub from "effect/PubSub";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { PreviewAutomationBroker } from "../../../mcp/PreviewAutomationBroker.ts";
import { AgentInvocationContext } from "../../operations/AgentInvocationContext.ts";
import { AccountsService } from "../AccountsService.ts";
import { fakeAccounts } from "../Accounts.testkit.ts";
import { settleKeptOnClose } from "../agent/guardedSignIn.ts";
import { signIn } from "./engine.ts";

it.effect.each(["signed-in", "code", "cancel", "timeout", "unattended"] as const)(
  "sign-in hand-off: %s",
  (scenario) =>
    Effect.gen(function* () {
      const profileId = BrowserProfileId.make("default");
      const scope = {
        threadId: ThreadId.make("thread-fixture"),
        projectId: ProjectId.make("project-fixture"),
        unattended: false,
      };
      const account: AccountSummary = {
        accountId: AccountId.make("acc_fixture1"),
        name: "Fixture",
        details: {
          kind: "website",
          sites: ["example.com"],
          username: "fixture-user",
          loginUrl: "https://login.example.com",
        },
        secrets: { password: { source: { type: "scient" } }, totp: { source: { type: "scient" } } },
        controls: {
          access: "allowed",
          permission: "full",
          visibility: "hidden",
          scope: { type: "all-projects" },
        },
        status: "ready",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      };
      const status: PreviewAutomationStatus = {
        available: true,
        visible: false,
        tabId: "tab-fixture",
        url: "https://login.example.com",
        title: null,
        loading: false,
        defaultProfileId: profileId,
        profiles: [{ id: profileId, name: "Default" }],
        tabs: [{ tabId: "tab-fixture", url: null, profileId, ownedByCaller: true }],
      };

      const fake = fakeAccounts({ profiles: [defaultBrowserProfileRecord(profileId)] });
      let polls = 0;
      let inspections = 0;
      let fills = 0;
      let sent = false;
      let reveals = 0;
      const broker = PreviewAutomationBroker.of({
        connect: () => Effect.succeed(Stream.empty),
        focusHost: () => Effect.void,
        respond: () => Effect.void,
        invoke: <A>(request: Parameters<PreviewAutomationBroker["Service"]["invoke"]>[0]) =>
          Effect.gen(function* () {
            let result: unknown = {};
            if (request.operation === "status" || request.operation === "open") {
              result = status;
              if (request.operation === "open" && (request.input as { open?: boolean }).open) {
                reveals++;
                expect(request.tabId).toBe(status.tabId);
                expect(request.input).toMatchObject({
                  tabId: status.tabId,
                  reuseExistingTab: true,
                  open: true,
                });
              }
            }
            if (
              request.operation === "accountWaitForLoad" &&
              (request.input as { settleMs?: number }).settleMs === 2000
            ) {
              polls++;
              expect(fake.handoffs.size).toBe(1);
              if (scenario === "cancel")
                yield* fake.service.cancelHandoff([...fake.handoffs.keys()][0]!).pipe(Effect.orDie);
            }
            if (request.operation === "accountType") {
              expect((request.input as { text: string }).text).not.toBe("");
              fills++;
            }
            // The site answers the code when it is sent, not as it is typed.
            if ((request.operation === "click" || request.operation === "press") && fills > 0)
              sent = true;
            if (request.operation === "evaluate") {
              inspections++;
              const passwordStep = scenario === "cancel" && inspections === 1;
              const challenge =
                !passwordStep &&
                (polls === 0 || scenario === "timeout" || scenario === "unattended");
              result = {
                origin: "https://login.example.com",
                username: null,
                password: passwordStep ? "#password" : null,
                otp: scenario === "code" && polls > 0 && !sent ? "#code" : null,
                // An authenticator's code box: the saved key answers it.
                ...(scenario === "code" && polls > 0 && !sent ? { otpApp: true } : {}),
                submit: "button",
                challenge: challenge ? "push" : null,
                number: "42",
                signedIn: !passwordStep && !challenge && (scenario !== "code" || sent),
              };
            }
            return result as A;
          }),
      });
      const unattended = scenario === "unattended";
      const result = yield* signIn({ ...scope, unattended }, account, {
        password: Redacted.make("synthetic-password"),
        totp: Redacted.make("123456"),
      }).pipe(
        Effect.provideService(AccountsService, fake.service),
        Effect.provideService(PreviewAutomationBroker, broker),
        Effect.provideService(AgentInvocationContext, {
          ...scope,
          environmentId: EnvironmentId.make("env-fixture"),
          providerSessionId: "session-fixture",
          providerInstanceId: ProviderInstanceId.make("codex"),
          capabilities: new Set(["preview", "accounts"] as const),
          issuedAt: 0,
        }),
      );
      expect(result.outcome).toBe(
        scenario === "signed-in" || scenario === "code" ? "signed-in" : "needs-user",
      );
      if (scenario === "cancel")
        expect(result).toMatchObject({ message: "The user cancelled the sign-in." });
      if (scenario === "timeout")
        expect(result).toMatchObject({
          message: "The user did not finish signing in within 3 minutes.",
        });
      // With nobody here a phone approval is still watched for, then kept waiting at its step.
      if (unattended) expect(result).toMatchObject({ pending: { factor: { kind: "push" } } });
      expect(fake.handoffs.size).toBe(0);
      expect(polls).toBe(scenario === "timeout" || unattended ? 90 : 1);
      // The card shows the tab in the conversation; nothing opens the side panel on its own.
      expect(reveals).toBe(0);
      if (scenario === "code") expect(fills).toBe(1);
    }),
);

/** A tab on `origin`'s page; Scient's own fills and loads are counted. */
const personBrowser = (page: Record<string, unknown>) => {
  const seen = { opens: [] as Array<Record<string, unknown>>, fills: 0 };
  const profileId = BrowserProfileId.make("default");
  const status: PreviewAutomationStatus = {
    available: true,
    visible: true,
    tabId: "tab-person",
    url: "https://login.example.com",
    title: null,
    loading: false,
    defaultProfileId: profileId,
    profiles: [{ id: profileId, name: "Default" }],
    tabs: [
      { tabId: "tab-person", url: "https://login.example.com", profileId, ownedByCaller: true },
    ],
  };
  const broker = PreviewAutomationBroker.of({
    connect: () => Effect.succeed(Stream.empty),
    focusHost: () => Effect.void,
    respond: () => Effect.void,
    invoke: <A>(request: Parameters<PreviewAutomationBroker["Service"]["invoke"]>[0]) =>
      Effect.sync(() => {
        const input = (request.input ?? {}) as Record<string, unknown>;
        if (request.operation === "open") seen.opens.push(input);
        if (request.operation === "accountType") seen.fills++;
        if (request.operation === "evaluate")
          return {
            origin: "https://login.example.com",
            username: null,
            password: null,
            otp: null,
            submit: "button",
            challenge: null,
            signedIn: false,
            ...page,
          } as A;
        return status as A;
      }),
  });
  return { broker, seen };
};

const personRun = (
  broker: PreviewAutomationBroker["Service"],
  fake: ReturnType<typeof fakeAccounts>,
  options: Parameters<typeof signIn>[4],
  values: Parameters<typeof signIn>[2] = {},
  details: AccountSummary["details"] = {
    kind: "website",
    sites: ["example.com"],
    username: "fixture-user",
  },
) => {
  const scope = {
    threadId: ThreadId.make("thread-person"),
    projectId: undefined,
    unattended: false,
  };
  return signIn(
    scope,
    {
      accountId: AccountId.make("acc_person_fixture"),
      name: "Fixture",
      details,
      secrets: {},
      controls: {
        access: "allowed",
        permission: "full",
        visibility: "hidden",
        scope: { type: "all-projects" },
      },
      status: "ready",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    values,
    "tab-person",
    options,
  ).pipe(
    Effect.provideService(AccountsService, fake.service),
    Effect.provideService(PreviewAutomationBroker, broker),
    Effect.provideService(AgentInvocationContext, {
      ...scope,
      environmentId: EnvironmentId.make("env-fixture"),
      providerSessionId: "user-run:thread-person",
      providerInstanceId: ProviderInstanceId.make("scient"),
      capabilities: new Set(["preview", "accounts"] as const),
      issuedAt: 0,
    }),
  );
};

// regression: a closed tab was looked at again thousands of times a second, then told as a timeout.
it.effect.each(["the browser says so", "only its looks fail"] as const)(
  "a tab the person closes ends the wait as cancelled: %s",
  (how) =>
    Effect.scoped(
      Effect.gen(function* () {
        const fake = fakeAccounts();
        const { broker } = personBrowser({ password: "#password" });
        const said = how === "the browser says so";
        const seen = { looks: 0, closed: false };
        const events = yield* PubSub.unbounded<PreviewEvent>();
        yield* settleKeptOnClose(yield* PubSub.subscribe(events)).pipe(
          Effect.provideService(AccountsService, fake.service),
          Effect.forkScoped,
        );
        const closing = PreviewAutomationBroker.of({
          ...broker,
          invoke: <A>(request: Parameters<PreviewAutomationBroker["Service"]["invoke"]>[0]) => {
            if (
              request.operation === "accountWaitForLoad" &&
              (request.input as { settleMs?: number }).settleMs === 2000
            ) {
              seen.looks++;
              // A look already on its way to the page never hears back.
              if (said) return Effect.never;
              // The first fails with the tab still there, as while a page changes.
              if (seen.looks > 1) seen.closed = true;
              return Effect.fail(
                new PreviewAutomationUnavailableError({
                  capability: "preview",
                  environmentId: EnvironmentId.make("env-fixture"),
                  threadId: ThreadId.make("thread-person"),
                }),
              );
            }
            return broker
              .invoke<A>(request)
              .pipe(
                Effect.map((result) =>
                  request.operation === "status" && seen.closed
                    ? ({ ...result, tabId: null, tabs: [] } as A)
                    : result,
                ),
              );
          },
        });
        const running = yield* personRun(closing, fake, {
          userRun: true,
          person: { waitMs: 15 * 60_000, lookGapMs: 2_000, learnOrigins: false },
        }).pipe(Effect.forkChild({ startImmediately: true }));
        yield* TestClock.adjust("3 seconds");
        expect(fake.handoffs.size).toBe(1);
        if (said)
          yield* PubSub.publish(events, {
            type: "closed",
            threadId: ThreadId.make("thread-person"),
            tabId: "tab-person",
            createdAt: "2026-12-17T00:00:00.000Z",
            serverEpoch: "epoch-fixture",
            revision: 1,
          });
        else yield* TestClock.adjust("3 seconds");
        expect(yield* Fiber.join(running)).toMatchObject({
          message: "The user cancelled the sign-in.",
          ended: "cancelled",
        });
        expect(seen.looks).toBe(said ? 1 : 2);
        expect(fake.handoffs.size).toBe(0);
        expect((yield* fake.service.signInAttempts).tabWaits.size).toBe(0);
      }),
    ),
);

it.effect("a sign-in that worked stands when its tab closes while the wait is cleaned up", () =>
  Effect.gen(function* () {
    const fake = fakeAccounts();
    const page: Record<string, unknown> = { otp: "#code" };
    const { broker } = personBrowser({});
    const answering = PreviewAutomationBroker.of({
      ...broker,
      invoke: <A>(request: Parameters<PreviewAutomationBroker["Service"]["invoke"]>[0]) =>
        broker
          .invoke<A>(request)
          .pipe(
            Effect.map((result) =>
              request.operation === "evaluate" ? ({ ...result, ...page } as A) : result,
            ),
          ),
    });
    const cleaning = yield* Deferred.make<void>();
    const running = yield* personRun(answering, fake, {
      userRun: true,
      person: { waitMs: 15 * 60_000, lookGapMs: 400, learnOrigins: false },
      askCode: () =>
        Effect.never.pipe(
          Effect.onInterrupt(() =>
            Deferred.succeed(cleaning, undefined).pipe(Effect.andThen(Effect.sleep("1 second"))),
          ),
        ),
    }).pipe(Effect.forkChild({ startImmediately: true }));
    yield* TestClock.adjust("1 second");
    expect(fake.handoffs.size).toBe(1);
    Object.assign(page, { otp: null, signedIn: true });
    yield* TestClock.adjust("500 millis");
    yield* Deferred.await(cleaning);
    for (const wait of (yield* fake.service.signInAttempts).tabWaits)
      yield* Deferred.succeed(wait.closed, undefined);
    yield* TestClock.adjust("5 seconds");
    // regression: the late close won, and the sign-in was told as cancelled.
    expect(yield* Fiber.join(running)).toMatchObject({ outcome: "signed-in" });
  }),
);

// regression: Facebook's remembered-login page ended the person's sign-in, and dropped its new row,
// with the page still open in front of them.
it.effect("a link that leads back to itself is left to the person, who goes on from there", () =>
  Effect.gen(function* () {
    const fake = fakeAccounts();
    const { broker } = personBrowser({});
    const seen = { presses: 0, waited: 0 };
    const chooser = PreviewAutomationBroker.of({
      ...broker,
      invoke: <A>(request: Parameters<PreviewAutomationBroker["Service"]["invoke"]>[0]) => {
        if (request.operation === "click") seen.presses++;
        if (request.operation === "accountWaitForLoad" && fake.handoffs.size > 0) seen.waited++;
        return request.operation !== "evaluate"
          ? broker.invoke<A>(request)
          : Effect.sync(
              () =>
                ({
                  origin: "https://login.example.com",
                  url: "https://login.example.com/login",
                  username: null,
                  password: null,
                  otp: null,
                  submit: null,
                  challenge: null,
                  // The person answers the page's own question after a few looks.
                  signedIn: seen.waited > 3,
                  signInLink: "#link",
                  signInLinkName: "log in",
                }) as A,
            );
      },
    });
    const result = yield* personRun(chooser, fake, {
      userRun: true,
      person: { waitMs: 15 * 60_000, lookGapMs: 400, learnOrigins: false },
    });
    expect(result).toMatchObject({ outcome: "signed-in" });
    expect(seen.presses).toBe(2);
    expect(fake.handoffs.size).toBe(0);
  }),
);

it.effect("a university sign-in waits when Google drops the connection, and ends on return", () =>
  Effect.gen(function* () {
    const fake = fakeAccounts();
    let looks = 0;
    const { broker } = personBrowser({});
    const dropped = PreviewAutomationBroker.of({
      ...broker,
      invoke: <A>(request: Parameters<PreviewAutomationBroker["Service"]["invoke"]>[0]) =>
        request.operation !== "evaluate"
          ? broker.invoke<A>(request)
          : Effect.sync(() => {
              looks += 1;
              // Google's page failed to load; the person comes back through the Chrome window.
              const shown = {
                username: null,
                password: null,
                otp: null,
                submit: null,
                challenge: null,
                signedIn: false,
              };
              return (
                looks < 5
                  ? { ...shown, origin: "https://accounts.google.com", broken: true }
                  : { ...shown, origin: "https://www.nature.com", url: "https://www.nature.com/" }
              ) as A;
            }),
    });
    const result = yield* personRun(
      dropped,
      fake,
      { userRun: true, person: { waitMs: 15 * 60_000, lookGapMs: 400, learnOrigins: true } },
      {},
      {
        kind: "website",
        sites: ["example.edu"],
        institution: {
          name: "Example University",
          entityId: "https://idp.example.edu/shibboleth",
          domain: "example.edu",
        },
      },
    );
    expect(result).toMatchObject({ outcome: "signed-in" });
  }),
);

it.effect("resume: continues in the kept tab and never submits the password twice", () =>
  Effect.gen(function* () {
    const fake = fakeAccounts();
    const resume = {
      submissions: [
        {
          origin: "https://login.example.com",
          fields: ["username", "password"] as const,
          otpPeriod: undefined,
        },
      ],
      submittedAt: 0,
    };
    const quiet = personBrowser({ password: "#password", refused: false });
    const silent = yield* personRun(
      quiet.broker,
      fakeAccounts(),
      { userRun: true, resume },
      { password: Redacted.make("synthetic-password") },
    );
    expect(silent).toMatchObject({ outcome: "failed", passwordReturned: true });
    expect(quiet.seen.fills).toBe(0);
    // An explicit refusal after the same submit is conclusive.
    const { broker, seen } = personBrowser({ password: "#password", refused: true });
    const result = yield* personRun(
      broker,
      fake,
      { userRun: true, resume },
      { password: Redacted.make("synthetic-password") },
    );
    expect(result.outcome).toBe("password-rejected");
    expect(seen.fills).toBe(0);
    // Kept where it was: no address to go to.
    expect(seen.opens[0]).not.toHaveProperty("url");
  }),
);

it.effect("a university's sign-in opens in its own profile, whatever tab the person was on", () =>
  Effect.gen(function* () {
    const fake = fakeAccounts();
    // The person's current tab is in the default profile; this copy of the university is Work's.
    const { broker, seen } = personBrowser({
      origin: "https://www.nature.com",
      url: "https://www.nature.com/",
    });
    yield* personRun(
      broker,
      fake,
      { userRun: true, person: { waitMs: 15 * 60_000, lookGapMs: 400, learnOrigins: true } },
      {},
      {
        kind: "website",
        sites: ["example.edu"],
        profileId: BrowserProfileId.make("work"),
        institution: {
          name: "Example University",
          entityId: "https://idp.example.edu/shibboleth",
          domain: "example.edu",
        },
      },
    );
    expect(seen.opens[0]).toMatchObject({ profileId: "work" });
  }),
);
