import {
  AccountId,
  defaultBrowserProfileRecord,
  type AccountSummary,
} from "@t3tools/contracts/scient/accounts";
import { BrowserProfileId, INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  PreviewAutomationUnavailableError,
  type PreviewAutomationStatus,
} from "@t3tools/contracts/previewAutomation";
import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { PreviewAutomationBroker } from "../../../mcp/PreviewAutomationBroker.ts";
import { AgentInvocationContext } from "../../operations/AgentInvocationContext.ts";
import { AccountsService } from "../AccountsService.ts";
import { fakeAccounts } from "../Accounts.testkit.ts";
import { answerTabCode, codeAccepted, heldUnderOneRule, tabCodeLogin } from "./tabCodes.ts";

const profileId = BrowserProfileId.make("default");
const threadId = ThreadId.make("thread-fixture");
const login = (accountId: string, username: string): AccountSummary => ({
  accountId: AccountId.make(accountId),
  name: "Fixture",
  details: { kind: "website", sites: ["example.com"], username },
  secrets: { password: { source: { type: "scient" } } },
  controls: {
    access: "allowed",
    permission: "full",
    visibility: "hidden",
    scope: { type: "all-projects" },
  },
  status: "ready",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});
const input = {
  threadId,
  tabId: "tab-person",
  origin: "https://example.com",
  evidence: "sign-in" as const,
};

const inTab = (
  tab: Partial<NonNullable<PreviewAutomationStatus["tabs"]>[number]>,
  rows: ReadonlyArray<AccountSummary> = [login("acc_fixture1", "fixture-user")],
  /** What the page shows the sign-in once it looks. */
  page: Record<string, unknown> = {},
) => {
  const kit = fakeAccounts({ accounts: rows, profiles: [defaultBrowserProfileRecord(profileId)] });
  /** The tab's sign-in attempts at each look at the page: it is private while it waits. */
  const covered: boolean[] = [];
  const status: PreviewAutomationStatus = {
    available: true,
    visible: true,
    tabId: "tab-person",
    url: "https://example.com/verify",
    title: null,
    loading: false,
    tabs: [{ tabId: "tab-person", url: "https://example.com/verify", profileId, ...tab }],
  };
  const broker = PreviewAutomationBroker.of({
    connect: () => Effect.succeed(Stream.empty),
    focusHost: () => Effect.void,
    respond: () => Effect.void,
    invoke: <A>(request: Parameters<PreviewAutomationBroker["Service"]["invoke"]>[0]) =>
      Effect.sync(() => {
        if (request.operation !== "evaluate") return status as A;
        covered.push(kit.attempts.size > 0);
        return {
          origin: "https://example.com",
          username: null,
          password: null,
          otp: null,
          submit: null,
          challenge: null,
          signedIn: true,
          ...page,
        } as A;
      }),
  });
  const provide = <A, E>(
    effect: Effect.Effect<A, E, AccountsService | PreviewAutomationBroker | AgentInvocationContext>,
  ) =>
    effect.pipe(
      Effect.provideService(AccountsService, kit.service),
      Effect.provideService(PreviewAutomationBroker, broker),
      Effect.provideService(AgentInvocationContext, {
        threadId,
        environmentId: EnvironmentId.make("env-fixture"),
        providerSessionId: `user-run:${threadId}`,
        providerInstanceId: ProviderInstanceId.make("scient"),
        capabilities: new Set(["preview", "accounts"] as const),
        issuedAt: 0,
      }),
    );
  return { kit, covered, provide };
};

it.effect("a code box is answered only in the person's own tab on a site with one login", () =>
  Effect.gen(function* () {
    const found = (...args: Parameters<typeof inTab>) => {
      const { provide } = inTab(...args);
      return provide(tabCodeLogin(input)).pipe(Effect.map((login) => login?.account.accountId));
    };
    expect(yield* found({})).toBe("acc_fixture1");
    // An agent's tab, a private window, or a page off the reported origin: none of the person's.
    expect(yield* found({ owner: "agent" })).toBeUndefined();
    expect(yield* found({ profileId: INCOGNITO_BROWSER_PROFILE_ID })).toBeUndefined();
    expect(yield* found({ url: "https://other.example.org/verify" })).toBeUndefined();
    // Two identities on the site: whose code it is can't be told.
    expect(
      yield* found({}, [
        login("acc_fixture1", "fixture-user"),
        login("acc_fixture2", "second-user"),
      ]),
    ).toBeUndefined();
    // A tab Scient signs in on already has its own code handler.
    const busy = inTab({});
    yield* busy.kit.service.setAttempt({
      attemptId: "attempt-fixture",
      threadId,
      tabId: "tab-person",
      accountId: AccountId.make("acc_fixture1"),
      state: "typing",
    });
    expect(yield* busy.provide(tabCodeLogin(input))).toBeUndefined();
  }),
);

// regression: after one code, no later sign-in at that address in the tab was ever offered one.
it.effect("a page loaded anew where a code went in before is answered once shown clear", () =>
  Effect.gen(function* () {
    const again = (clears: boolean) =>
      Effect.gen(function* () {
        const { kit, provide } = inTab({});
        let clear = false;
        const broker = PreviewAutomationBroker.of({
          connect: () => Effect.succeed(Stream.empty),
          focusHost: () => Effect.void,
          respond: () => Effect.void,
          invoke: <A>(request: Parameters<PreviewAutomationBroker["Service"]["invoke"]>[0]) =>
            Effect.gen(function* () {
              if (request.operation === "accountType" && !clears)
                return yield* new PreviewAutomationUnavailableError({
                  capability: "preview",
                  threadId,
                  environmentId: EnvironmentId.make("env-fixture"),
                });
              if (request.operation === "accountHistory") {
                clear ||= "clean" in (request.input as object);
                return { entry: 2, document: "new", private: !clear, marked: !clear } as A;
              }
              const url = clear ? "https://example.com/verify" : null;
              return {
                available: true,
                visible: true,
                tabId: "tab-person",
                url,
                title: null,
                loading: false,
                tabs: [{ tabId: "tab-person", url, profileId }],
              } as A;
            }),
        });
        const { privateHistory } = yield* kit.service.signInAttempts;
        privateHistory.set("tab-person", {
          invocation: {
            threadId,
            environmentId: EnvironmentId.make("env-fixture"),
            providerSessionId: `user-run:${threadId}`,
            providerInstanceId: ProviderInstanceId.make("scient"),
            capabilities: new Set(["preview", "accounts"] as const),
            issuedAt: 0,
          },
          accountId: AccountId.make("acc_fixture1"),
          accountName: "Fixture",
          codes: [
            { origin: "https://example.com", selector: "#code", expected: "123456", absent: true },
          ],
          unsure: false,
          holding: false,
        });
        const login = yield* provide(
          tabCodeLogin(input).pipe(Effect.provideService(PreviewAutomationBroker, broker)),
        );
        return { id: login?.account.accountId, handoffs: kit.attempts.size };
      });
    expect(yield* again(true)).toEqual({ id: "acc_fixture1", handoffs: 0 });
    // The code may still show there: not answered, and the person is asked nothing.
    expect(yield* again(false)).toEqual({ id: undefined, handoffs: 0 });
  }),
);

it.effect("the tab is the sign-in's while its code step is answered, and free after", () =>
  Effect.gen(function* () {
    const { kit, covered, provide } = inTab({});
    const login = yield* provide(tabCodeLogin(input));
    const ended = yield* provide(answerTabCode(input, login!));
    expect(ended.outcome).toBe("signed-in");
    expect(covered.length).toBeGreaterThan(0);
    expect(covered.every(Boolean)).toBe(true);
    expect(kit.attempts.size).toBe(0);
  }),
);

it.effect("with no sign-in seen, only a page that says it's a sign-in's code is answered", () =>
  Effect.gen(function* () {
    const unproven = { threadId, tabId: "tab-person", origin: "https://example.com" };
    const found = (page: Record<string, unknown>) => {
      const { kit, provide } = inTab({}, undefined, page);
      return provide(tabCodeLogin(unproven)).pipe(
        Effect.map((login) => ({ id: login?.account.accountId, private: kit.attempts.size > 0 })),
      );
    };
    // A checkout: a ZIP, a card's security code or a promo box. "Code" in its words is no sign-in.
    expect(yield* found({ otp: "#zip", otpContext: true, signedIn: false })).toEqual({
      id: undefined,
      private: false,
    });
    expect(yield* found({ otp: "#promo", otpContext: true, otpOnly: true })).toEqual({
      id: undefined,
      private: false,
    });
    // A page that says the code was texted, or names an authenticator.
    expect((yield* found({ otp: "#code", otpSent: "text" })).id).toBe("acc_fixture1");
    expect((yield* found({ otp: "#code", otpApp: true })).id).toBe("acc_fixture1");
    // Still never beside a login box, or on another origin than the one reported.
    expect((yield* found({ otp: "#code", otpSent: "text", password: "#pw" })).id).toBeUndefined();
    expect(
      (yield* found({ otp: "#code", otpSent: "text", origin: "https://other.example.org" })).id,
    ).toBeUndefined();
  }),
);

it("a found code's sender is learned once the site took it, signed in or past the step", () => {
  expect(codeAccepted({ outcome: "signed-in" })).toBe(true);
  expect(codeAccepted({ outcome: "needs-user", sourcedCodeTaken: true })).toBe(true);
  // Past the step on a backup or key code (`codeTaken` alone): the found code before it wasn't
  // what the site took.
  expect(codeAccepted({ outcome: "needs-user" })).toBe(false);
  expect(codeAccepted({ outcome: "failed" })).toBe(false);
});

it.effect("a certain code goes in by itself only where the one rule lets Scient sign in", () =>
  Effect.gen(function* () {
    const code = {
      key: "msg-fixture",
      code: "123456",
      source: "messages" as const,
      at: 0,
      sender: "+15550100",
      toAccount: undefined,
    };
    const sources = {
      enabled: Effect.succeed(true),
      look: () => Effect.succeed({ automatic: code, offered: [code] }),
      used: () => Effect.void,
    };
    const typedAlone = (row: Partial<AccountSummary>, renew = true) => {
      const kit = fakeAccounts({
        accounts: [{ ...login("acc_fixture1", "fixture-user"), ...row }],
      });
      const accounts = { ...kit.service, renewAutomatically: Effect.succeed(renew) };
      return heldUnderOneRule(sources, accounts, AccountId.make("acc_fixture1"))
        .look({ since: 0, requestedAt: undefined })
        .pipe(
          Effect.map((found) => ({ alone: found.automatic !== undefined, offered: found.offered })),
        );
    };
    expect(yield* typedAlone({})).toEqual({ alone: true, offered: [code] });
    // The person's choices: still offered for their click, never typed by itself.
    expect(yield* typedAlone({}, false)).toEqual({ alone: false, offered: [code] });
    expect(
      (yield* typedAlone({
        details: { kind: "website", sites: ["example.com"], username: "u", oneSession: true },
      })).alone,
    ).toBe(false);
    expect(
      (yield* typedAlone({
        signIn: { state: "signed-out", by: "action", at: "1970-01-01T00:00:00.000Z" },
      })).alone,
    ).toBe(false);
    // The site's answer doesn't: the person's own submit just began this sign-in.
    expect(
      (yield* typedAlone({ signIn: { state: "failed", at: "1970-01-01T00:00:00.000Z" } })).alone,
    ).toBe(true);
  }),
);
