import {
  AccountId,
  type AccountsError,
  type AccountsCheckInput,
  type AccountSummary,
} from "@t3tools/contracts/scient/accounts";
import { DEFAULT_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type PreviewAutomationStatus,
  PreviewAutomationExecutionError,
} from "@t3tools/contracts/previewAutomation";
import { it } from "@effect/vitest";
import { describe, expect, it as plain } from "vite-plus/test";
import * as DateTime from "effect/DateTime";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import * as Stream from "effect/Stream";
import { PreviewAutomationBroker } from "../../mcp/PreviewAutomationBroker.ts";
import { AccountsService } from "./AccountsService.ts";
import { fakeAccounts } from "./Accounts.testkit.ts";
import { samePinnedSession } from "./agent/cookies.ts";
import type { ProfileDetection } from "./agent/profileDetection.ts";
import { OPEN_ATHENS_CHECK_PAGE } from "@t3tools/shared/scientPaperLinks";
import {
  checkAccounts,
  lookBeforeRun,
  lookBeforeFetch,
  sessionState,
  worthChecking,
} from "./checkAccounts.ts";
import { checkAddress } from "./checkAddress.ts";

const account: AccountSummary = {
  accountId: AccountId.make("acc_fixture1"),
  name: "Fixture",
  details: { kind: "website", sites: ["example.com"], username: "fixture-user" },
  secrets: { password: { source: { type: "scient" } } },
  controls: {
    access: "off",
    permission: "full",
    visibility: "hidden",
    scope: { type: "all-projects" },
  },
  status: "ready",
  lastUsedAt: "2026-01-01T00:00:00.000Z",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};
const library: AccountSummary = {
  ...account,
  details: {
    kind: "website",
    sites: ["huji.ac.il"],
    proxyUrl: "https://go.example.org/redirector?url={url}",
  },
};
const university: AccountSummary = {
  ...account,
  details: {
    kind: "website",
    sites: ["huji.ac.il", "https://login.microsoftonline.com"],
    institution: {
      name: "Hebrew University",
      entityId: "https://idp.huji.ac.il/openathens",
      domain: "huji.ac.il",
    },
  },
};
/** A university that signs in with its own service, not OpenAthens. */
const shibboleth: AccountSummary = {
  ...account,
  details: {
    kind: "website",
    sites: ["huji.ac.il", "https://login.microsoftonline.com"],
    institution: {
      name: "Example University",
      entityId: "https://idp.cc.huji.ac.il/simplesaml/saml2/idp/metadata.php",
      domain: "huji.ac.il",
    },
  },
};
const url = "https://example.com";
const page: ProfileDetection = {
  finalUrl: url,
  title: "",
  passwordField: false,
  deniedText: false,
};

describe("account session state", () => {
  plain("reads the page, then the sign-in links, then a protected cookie", () => {
    expect(sessionState(account, url, { ...page, passwordField: true }, true)).toBe("signed-out");
    expect(sessionState(account, url, { ...page, signOutLink: true }, false)).toBe("signed-in");
    expect(sessionState(account, url, { ...page, signInLink: true }, true)).toBe("signed-out");
    expect(sessionState(account, url, page, true)).toBe("unknown");
    expect(
      sessionState(
        { ...account, signIn: { state: "signed-in", at: "2026-01-01T00:00:00.000Z" } },
        url,
        page,
        true,
      ),
    ).toBe("signed-in");
    expect(sessionState(account, url, page, false)).toBe("unknown");
    expect(sessionState(account, url, { ...page, deniedText: true }, true)).toBe("unknown");
    expect(sessionState(account, url, { ...page, limited: true }, true)).toBe("limited");
  });

  plain("an OpenAthens university is asked on its OpenAthens page, never a journal", () => {
    expect(checkAddress(university)).toBe(OPEN_ATHENS_CHECK_PAGE);
  });

  plain("a university is signed in only when its link came back", () => {
    const address = checkAddress(shibboleth)!;
    expect(address).toContain("fsso.springer.com");
    const at = (finalUrl: string, extra = {}) =>
      sessionState(shibboleth, address, { ...page, finalUrl, ...extra }, false);
    expect(at("https://www.nature.com/")).toBe("signed-in");
    expect(at("https://idp.cc.huji.ac.il/simplesaml/login")).toBe("signed-out");
    expect(at("https://login.microsoftonline.com/common")).toBe("signed-out");
    expect(at("https://sso.other.example/start", { passwordField: true })).toBe("signed-out");
    // A sign-in service that isn't this university's sites still isn't a session.
    expect(at("https://www.nature.com/", { deniedText: true })).toBe("unknown");
    expect(at("https://fsso.springer.com/error")).toBe("unknown");
  });

  plain("a library link the network waved through says nothing about the sign-in", () => {
    const address = checkAddress(library)!;
    expect(address).toContain(encodeURIComponent("https://www.nature.com/"));
    const at = (finalUrl: string) => sessionState(library, address, { ...page, finalUrl }, false);
    expect(at("https://www.nature.com/")).toBe("unknown");
    expect(at("https://www-nature-com.ezproxy.huji.ac.il/")).toBe("signed-in");
    expect(at("https://ezproxy.huji.ac.il/login")).toBe("signed-out");
  });

  plain("a Microsoft account is asked on its own account page, not its sign-in page", () => {
    const microsoft = (site: string): AccountSummary => ({
      ...account,
      details: { kind: "website", sites: [site], username: "dana@contoso.example" },
    });
    const work = checkAddress(microsoft("login.microsoftonline.com"))!;
    expect(work).toBe("https://myaccount.microsoft.com/");
    expect(checkAddress(microsoft("login.live.com"))).toBe("https://account.microsoft.com/");
    // The account page opens signed in; signed out, Microsoft sends it to its sign-in page.
    const signedIn = {
      ...account,
      signIn: { state: "signed-in" as const, at: "2026-11-26T00:00:00Z" },
    };
    expect(
      sessionState(signedIn, work, { ...page, finalUrl: "https://myaccount.microsoft.com/" }, true),
    ).toBe("signed-in");
    expect(
      sessionState(
        signedIn,
        work,
        { ...page, finalUrl: "https://login.microsoftonline.com/common/oauth2" },
        true,
      ),
    ).toBe("signed-out");
  });

  plain("a whole run skips imported passwords nobody used", () => {
    const { lastUsedAt: _used, ...imported } = account;
    expect(worthChecking(imported)).toBe(false);
    expect(worthChecking(account)).toBe(true);
    expect(worthChecking(library)).toBe(true);
    const { password: _password, ...noSecrets } = imported.secrets;
    expect(worthChecking({ ...imported, secrets: noSecrets })).toBe(true);
  });
});

/** The browser calls of the last run whose tabs take time to close, read while it still runs. */
const closingRun: { operations: string[] } = { operations: [] };

const run = (
  accounts: ReadonlyArray<AccountSummary>,
  signInPage = true,
  shown: Partial<ProfileDetection> = {},
  input: AccountsCheckInput = {},
  call: Effect.Effect<
    unknown,
    AccountsError,
    AccountsService | PreviewAutomationBroker
  > = checkAccounts(input, EnvironmentId.make("env-fixture")),
  /** The accounts as read the n-th time, when they change during the look. */
  readAt: (reads: number) => ReadonlyArray<AccountSummary> = () => accounts,
  session?: { value: string; digest?: readonly string[] },
  closeTakes?: Duration.Input,
) => {
  const operations: string[] = [];
  if (closeTakes) closingRun.operations = operations;
  let submitted = false;
  const status: PreviewAutomationStatus = {
    available: true,
    visible: false,
    tabId: "tab-fixture",
    url,
    title: null,
    loading: false,
    tabs: [{ tabId: "tab-fixture", url, profileId: "default" as never, ownedByCaller: true }],
  };
  const broker = PreviewAutomationBroker.of({
    connect: () => Effect.succeed(Stream.empty),
    focusHost: () => Effect.void,
    respond: () => Effect.void,
    invoke: <A>(request: Parameters<PreviewAutomationBroker["Service"]["invoke"]>[0]) =>
      Effect.sync(() => {
        operations.push(request.operation);
        if (request.operation === "press" || request.operation === "click") submitted = true;
        const input = request.input as { expression?: string };
        if (request.operation === "accountCookies")
          return (
            session && (submitted || !signInPage)
              ? [
                  {
                    domain: "example.com",
                    name: "sid",
                    value: session.value,
                    path: "/",
                    hostOnly: true,
                    secure: true,
                    httpOnly: true,
                    sameSite: "lax",
                  },
                ]
              : []
          ) as A;
        if (request.operation !== "evaluate") return status as A;
        return (
          input.expression?.includes("finalUrl")
            ? {
                ...page,
                passwordField: signInPage && !submitted,
                ...(submitted
                  ? { signOutLink: true, ...(session ? {} : { identity: "fixture-user" }) }
                  : {}),
                ...shown,
              }
            : {
                origin: url,
                username: submitted ? null : "#user",
                password: submitted ? null : "#password",
                otp: null,
                submit: "button",
                challenge: null,
                signedIn: submitted,
              }
        ) as A;
      }).pipe(
        Effect.tap(() =>
          closeTakes && request.operation === "close"
            ? Effect.sleep(closeTakes).pipe(
                Effect.andThen(Effect.sync(() => void operations.push("closed"))),
              )
            : Effect.void,
        ),
      ),
  });
  const fake = fakeAccounts({ accounts, values: { password: "synthetic-password" } });
  let reads = 0;
  return call.pipe(
    Effect.provideService(AccountsService, {
      ...fake.service,
      ...(session
        ? {
            taskPins: Effect.succeed([
              {
                accountId: account.accountId,
                username: "fixture-user",
                profileId: DEFAULT_BROWSER_PROFILE_ID,
                scheduledTaskId: "task:hours",
                environmentId: "env-fixture",
              },
            ]),
            passwordVersion: () => Effect.succeed("test-version"),
            matchesPinnedSession: (_id: AccountId, digest: readonly string[]) =>
              Effect.succeed(samePinnedSession(session.digest, digest)),
            recordUse: (entry: Parameters<typeof fake.service.recordUse>[0]) =>
              Effect.sync(() => {
                if (entry.pinnedSession) session.digest = entry.pinnedSession;
              }),
          }
        : {}),
      snapshot: Effect.sync(() => ({ accounts: readAt(reads++) }) as never),
    }),
    Effect.provideService(PreviewAutomationBroker, broker),
    Effect.map((checked) => ({ checked, operations, checks: fake.checks, uses: fake.uses })),
  );
};

it.effect("Check and Check all only look at untested or refused HUJI codes", () =>
  Effect.gen(function* () {
    if (shibboleth.details.kind !== "website") throw new Error("fixture");
    const field = { source: { type: "scient" as const } };
    const at = shibboleth.createdAt;
    for (const hujiKey of [field, { ...field, verifiedAt: at, refusedAt: at }]) {
      const codes = {
        ...shibboleth,
        details: {
          ...shibboleth.details,
          sites: ["huji.ac.il", "https://idp.cc.huji.ac.il"],
          hujiOtp: 60 as const,
        },
        secrets: { hujiId: field, hujiPin: field, hujiKey },
      };
      for (const input of [{}, { accountId: codes.accountId }]) {
        const { checks, uses } = yield* run([codes], true, {}, input);
        expect(checks).toEqual([{ accountId: codes.accountId, state: "signed-out" }]);
        expect(uses).toEqual([]);
      }
    }
  }),
);

it.effect("signs a signed-out account back in once per press, and closes up", () =>
  Effect.gen(function* () {
    const allowed = { ...account, controls: { ...account.controls, access: "allowed" as const } };
    const { checked, operations, uses } = yield* run([allowed]);
    expect(checked).toEqual({ checked: 1, restored: [allowed.accountId] });
    expect(uses[0]?.signInOutcome).toBe("signed-in");
    expect(operations.at(-1)).toBe("close");
    // Check is the user's press: a refused or unfinished sign-in gets one attempt again.
    for (const state of ["password-rejected", "needs-you"] as const) {
      const pressed = yield* run([
        { ...allowed, signIn: { state, at: "2026-01-01T00:00:00.000Z" } },
      ]);
      expect(pressed.uses[0]?.signInOutcome).toBe("signed-in");
    }
  }),
);

it.effect("signs in with a sign-in that is Off, and leaves a limiting site alone", () =>
  Effect.gen(function* () {
    // Check is the person's own press: Off governs agents only.
    const off = yield* run([account]);
    expect(off.uses[0]?.signInOutcome).toBe("signed-in");
    const at = yield* DateTime.now.pipe(Effect.map(DateTime.formatIso));
    const limited = yield* run([
      {
        ...account,
        controls: { ...account.controls, access: "allowed" },
        signIn: { state: "limited", at },
      },
    ]);
    expect(limited.uses).toEqual([]);
  }),
);

it.effect(
  "a site without a username can continue the session established with the pinned login",
  () =>
    Effect.gen(function* () {
      const allowed = { ...account, controls: { ...account.controls, access: "allowed" as const } };
      const session: { value: string; digest?: readonly string[] } = { value: "synthetic-cookie" };
      const look = (submit: boolean, identity?: string) =>
        run(
          [allowed],
          submit,
          submit ? {} : { signOutLink: true, ...(identity ? { identity } : {}) },
          {},
          lookBeforeRun(allowed, EnvironmentId.make("env-fixture"), "task:hours"),
          undefined,
          session,
        );
      expect((yield* look(true)).checked).toMatchObject({ state: "signed-in" });
      expect(session.digest?.[0]).toMatch(/^[a-f0-9]{64}$/);
      expect((yield* look(false)).checked).toMatchObject({ state: "signed-in" });
      expect((yield* look(false, "someone-else")).checked).toMatchObject({ unverified: true });
      session.value = "changed";
      expect((yield* look(false)).checked).toMatchObject({ unverified: true });
    }),
);

plain("a surviving secondary cookie cannot establish identity by itself", () => {
  expect(samePinnedSession(["session", "other"], ["other", "different"])).toBe(false);
  expect(samePinnedSession([], ["other"])).toBe(false);
  expect(samePinnedSession(["session"], ["other", "session"])).toBe(true);
});

it.effect("a pinned look needs the intended identity even on a page with Sign out", () =>
  Effect.gen(function* () {
    for (const identity of ["another", "", "fixture-user"]) {
      const { checked, uses } = yield* run(
        [account],
        false,
        { signOutLink: true, ...(identity ? { identity } : {}) },
        {},
        lookBeforeRun(account, EnvironmentId.make("env-fixture"), "task:hours"),
      );
      expect(checked).toMatchObject({
        state: identity === "fixture-user" ? "signed-in" : "unknown",
        unreachable: false,
      });
      expect(uses).toEqual([]);
    }
  }),
);

it.effect("a pinned run's look says signed in once its own sign-in worked", () =>
  Effect.gen(function* () {
    const allowed = { ...account, controls: { ...account.controls, access: "allowed" as const } };
    // regression: the look's signed-out stood after its sign-in worked, so the run was blocked.
    const { checked, uses } = yield* run(
      [allowed],
      true,
      {},
      {},
      lookBeforeRun(allowed, EnvironmentId.make("env-fixture"), "task:hours"),
    );
    expect(uses[0]?.signInOutcome).toBe("signed-in");
    expect(checked).toMatchObject({ state: "signed-in", unreachable: false });
  }),
);

it.effect(
  "a pinned run takes a Google row's state from Google, never from a look at its pages",
  () =>
    Effect.gen(function* () {
      const google: AccountSummary = {
        ...account,
        details: { kind: "website", sites: ["google.com"], username: "a@example.com" },
        secrets: {},
        signIn: { state: "signed-in", at: "2026-01-01T00:00:00.000Z" },
      };
      // regression: the look read accounts.google.com's sign-in page as signed out.
      const { checked, operations } = yield* run(
        [google],
        true,
        {},
        {},
        lookBeforeRun(google, EnvironmentId.make("env-fixture"), "task:hours"),
      );
      expect(checked).toMatchObject({ state: "signed-in" });
      expect(operations).not.toContain("open");
    }),
);

/** A broker whose every open fails as the server browser's navigation does (DNS, TLS, refused). */
const unreachableBroker = (operations: string[]) => {
  const navigation = new PreviewAutomationExecutionError({
    operation: "open",
    environmentId: EnvironmentId.make("env-fixture"),
    threadId: "scient-accounts-renewal" as never,
    clientId: "server-browser",
    connectionId: "fixture-connection" as never,
    requestId: "fixture-request",
    timeoutMs: 15_000,
    remoteTag: "PreviewAutomationExecutionError",
    remoteMessageLength: 60,
    remoteDetailKind: "object",
    cause: {
      _tag: "PreviewAutomationExecutionError",
      message: "Navigation to https://example.com/ failed: net::ERR_NAME_NOT_RESOLVED",
      detail: { failureClass: "navigation_network" },
    },
    reason: "Navigation to https://example.com/ failed: net::ERR_NAME_NOT_RESOLVED",
  });
  return PreviewAutomationBroker.of({
    connect: () => Effect.succeed(Stream.empty),
    focusHost: () => Effect.void,
    respond: () => Effect.void,
    invoke: <A>(request: Parameters<PreviewAutomationBroker["Service"]["invoke"]>[0]) =>
      Effect.suspend(() => {
        operations.push(request.operation);
        return request.operation === "open"
          ? Effect.fail(navigation)
          : Effect.succeed({ available: true, tabs: [] } as A);
      }),
  });
};

it.effect("a site the browser couldn't navigate to is unreachable, never signed out", () =>
  Effect.gen(function* () {
    const allowed = { ...account, controls: { ...account.controls, access: "allowed" as const } };
    const fake = fakeAccounts({ accounts: [allowed], values: { password: "synthetic-password" } });
    const operations: string[] = [];
    // regression: the failed open folded to unknown with no mark, so a pinned run went ahead.
    const state = yield* lookBeforeRun(
      allowed,
      EnvironmentId.make("env-fixture"),
      "task:hours",
    ).pipe(
      Effect.provideService(AccountsService, fake.service),
      Effect.provideService(PreviewAutomationBroker, unreachableBroker(operations)),
    );
    expect(state).toEqual({ state: "unknown", unreachable: true, looked: false });
    expect(fake.checks.at(-1)).toMatchObject({ state: "unknown", unreachable: true });
    expect(operations).not.toContain("accountType");
  }),
);

it.effect("a pinned run's failed visit to a university that stays signed in is unreachable", () =>
  Effect.gen(function* () {
    const kept: AccountSummary = {
      ...shibboleth,
      controls: { ...shibboleth.controls, access: "allowed" as const },
      signIn: { state: "signed-in", at: "2026-01-01T00:00:00.000Z" },
    };
    const fake = fakeAccounts({ accounts: [kept], values: { password: "synthetic-password" } });
    const look = yield* lookBeforeRun(kept, EnvironmentId.make("env-fixture"), "task:hours").pipe(
      Effect.provideService(AccountsService, fake.service),
      Effect.provideService(PreviewAutomationBroker, unreachableBroker([])),
    );
    // The row keeps its last signed-in; this visit reached nothing.
    expect(fake.checks).toEqual([]);
    // regression: the row's kept signed-in, with no unreachable mark, let the pinned run go ahead.
    expect(look).toEqual({ state: "unknown", unreachable: true, looked: false });
  }),
);

it.effect("keeps a site it couldn't reach apart from a sign-out, and signs nothing in", () =>
  Effect.gen(function* () {
    const allowed = { ...account, controls: { ...account.controls, access: "allowed" as const } };
    // The browser's own error page, with the session still in the profile.
    const { uses, checks } = yield* run([allowed], false, {
      finalUrl: "chrome-error://chromewebdata/",
    });
    expect(uses).toEqual([]);
    expect(checks[0]).toMatchObject({ state: "unknown", unreachable: true });
  }),
);

it.effect("looks at the next site while the last one's tab closes, and ends once all have", () =>
  Effect.gen(function* () {
    const row = (id: string): AccountSummary => ({
      ...account,
      accountId: AccountId.make(id),
      details: { kind: "website", sites: ["example.com"] },
      secrets: {},
    });
    const checking = yield* run(
      [row("acc_firstrow"), row("acc_secondrow")],
      false,
      { signOutLink: true },
      {},
      undefined,
      undefined,
      undefined,
      "5 seconds",
    ).pipe(Effect.forkChild);
    // regression: every page slow to unload held the whole check for five seconds.
    yield* TestClock.adjust("2 seconds");
    const { operations } = closingRun;
    const opened = operations.filter((operation) => operation === "open").length;
    const done = checking.pollUnsafe();
    // Ended before anything is expected of it, so a failure here fails instead of hanging.
    yield* TestClock.adjust("20 seconds");
    const { checks } = yield* Fiber.join(checking);
    expect(opened).toBe(2);
    expect(done).toBeUndefined();
    expect(checks).toHaveLength(2);
    expect(operations.filter((operation) => operation === "closed")).toHaveLength(2);
  }),
);

it.effect("looks at a university before a paper goes through it, unless OpenAthens answers", () =>
  Effect.gen(function* () {
    const environmentId = EnvironmentId.make("env-fixture");
    // Another membership than the glance above, so its look isn't the one just taken.
    const fresh = {
      ...shibboleth,
      accountId: AccountId.make("acc_lookfirst1"),
      details: { ...shibboleth.details, username: "staff@huji.ac.il" },
    } as AccountSummary;
    const looked = yield* run(
      [fresh],
      true,
      { finalUrl: "https://idp.cc.huji.ac.il/login" },
      {},
      lookBeforeFetch(fresh, environmentId),
    );
    expect(looked.checks).toEqual([{ accountId: fresh.accountId, state: "signed-out" }]);
    const confirmed = yield* run(
      [fresh],
      false,
      { finalUrl: "https://www.nature.com/" },
      { accountId: fresh.accountId, glance: true, verifyUniversity: true },
    );
    expect(confirmed.checks).toEqual([{ accountId: fresh.accountId, state: "signed-in" }]);
    expect(confirmed.operations).not.toContain("accountType");
    expect(confirmed.checked).toMatchObject({ verified: fresh.accountId });
    // OpenAthens says on its keep-alive visit whether the person is signed in.
    const answered = yield* run(
      [university],
      true,
      {},
      {},
      lookBeforeFetch(university, environmentId),
    );
    expect(answered.operations).toEqual([]);
  }),
);

it.effect("never looks at a university the person signed out of: the look could sign them in", () =>
  Effect.gen(function* () {
    const out = {
      ...shibboleth,
      accountId: AccountId.make("acc_signedout01"),
      details: { ...shibboleth.details, username: "left@huji.ac.il" },
      signIn: { state: "signed-out", at: "2026-11-26T00:00:00.000Z", by: "action" },
    } as AccountSummary;
    const verify = yield* run(
      [out],
      false,
      {},
      { accountId: out.accountId, glance: true, verifyUniversity: true },
    );
    expect(verify.checked).toEqual({ checked: 0 });
    expect(verify.operations).toEqual([]);
    const glanced = yield* run([out], true, {}, { accountId: out.accountId, glance: true });
    expect(glanced.operations).toEqual([]);
    const checked = yield* run([out], true, {}, { accountId: out.accountId });
    expect(checked.operations).toEqual([]);
  }),
);

it.effect("reads the person's sign-out again right before a look opens the page", () =>
  Effect.gen(function* () {
    const row = {
      ...shibboleth,
      accountId: AccountId.make("acc_outduring1"),
      details: { ...shibboleth.details, username: "during@huji.ac.il" },
    } as AccountSummary;
    const out = {
      ...row,
      signIn: { state: "signed-out", at: "2026-11-26T00:00:00.000Z", by: "action" },
    } as AccountSummary;
    // Signed in when the glance started; signed out while the browser answered its status.
    const looked = yield* run(
      [row],
      true,
      {},
      { accountId: row.accountId, glance: true },
      undefined,
      (reads) => (reads < 2 ? [row] : [out]),
    );
    expect(looked.operations).toContain("status");
    expect(looked.operations).not.toContain("open");
  }),
);

it.effect("an automatic sign-in that lost the connection is unreachable, and the row stays", () =>
  Effect.gen(function* () {
    const allowed: AccountSummary = {
      ...account,
      controls: { ...account.controls, access: "allowed" },
      signIn: { state: "unknown", at: "2026-01-01T00:00:00.000Z" },
    };
    const fake = fakeAccounts({ accounts: [allowed], values: { password: "synthetic-password" } });
    const operations: string[] = [];
    const broker = PreviewAutomationBroker.of({
      connect: () => Effect.succeed(Stream.empty),
      focusHost: () => Effect.void,
      respond: () => Effect.void,
      invoke: <A>(request: Parameters<PreviewAutomationBroker["Service"]["invoke"]>[0]) =>
        Effect.sync(() => {
          operations.push(request.operation);
          const { expression } = request.input as { expression?: string };
          if (request.operation === "accountCookies") return [] as A;
          if (request.operation !== "evaluate")
            return {
              tabId: "tab-fixture",
              tabs: [{ tabId: "tab-fixture", url, profileId: "default", ownedByCaller: true }],
            } as A;
          return (
            expression?.includes("finalUrl")
              ? { ...page, passwordField: true }
              : {
                  origin: "null",
                  username: null,
                  password: null,
                  otp: null,
                  submit: null,
                  challenge: null,
                  signedIn: false,
                  broken: true,
                  unreached: true,
                }
          ) as A;
        }),
    });
    const look = yield* lookBeforeRun(
      allowed,
      EnvironmentId.make("env-fixture"),
      "task:hours",
    ).pipe(
      Effect.provideService(AccountsService, fake.service),
      Effect.provideService(PreviewAutomationBroker, broker),
    );
    // The run waits for the connection, not for the person.
    expect(look).toEqual({ state: "unknown", unreachable: true, looked: false });
    // What the site did show is kept: its session had ended.
    expect(fake.checks).toMatchObject([{ state: "signed-out" }]);
    expect(fake.uses.map((use) => use.signInOutcome)).toEqual([undefined]);
    expect(operations).not.toContain("accountType");
  }),
);
