import { UNKNOWN_RUN } from "../taskPinRules.ts";
import { checkPinnedPage, pinnedPageUrl } from "./pinnedPage.ts";
import { expect, it } from "@effect/vitest";
import { BrowserProfileId } from "@t3tools/contracts/browserProfile";
import {
  EnvironmentId,
  ProjectId,
  RunId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { AccountSummary } from "@t3tools/contracts/scient/accounts";
import type { PreviewAutomationStatus } from "@t3tools/contracts/previewAutomation";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import { settleReturnNotice } from "../returnNotices.ts";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { McpInvocationContext } from "../../../mcp/McpInvocationContext.ts";
import { PreviewAutomationBroker } from "../../../mcp/PreviewAutomationBroker.ts";
import { makeHarness } from "../Accounts.testkit.ts";
import { AccountsService } from "../AccountsService.ts";
import { findProfiles } from "./findProfiles.ts";
import { observePersonSignIn, PERSON_SIGN_IN_PENDING, personSignInKey } from "./personSignIn.ts";
import { previewProfileFallback } from "./previewProfileFallback.ts";

const threadId = ThreadId.make("fallback-thread");
const scope = { threadId, projectId: ProjectId.make("fallback-project"), unattended: false };
const profiles = [
  { id: "default", name: "Main" },
  { id: "home", name: "Home" },
  { id: "work", name: "Work" },
];

/** A browser whose pages open only for the URLs `opens` accepts; everything else asks to sign in. */
function browser(
  opens: (url: string, tabId: string) => boolean,
  shown: Record<string, unknown> = {},
  tabProfile = "work",
  /** Pages refused with Google's localized "Access required" (403) instead of a sign-in. */
  refused: (url: string, tabId: string) => boolean = () => false,
) {
  const urls = new Map<string, string>([["tab-work", ""]]);
  const calls: Array<{ operation: string; input: Record<string, unknown>; tabId?: string }> = [];
  const status = (tabId = "tab-work"): PreviewAutomationStatus => ({
    available: true,
    visible: true,
    tabId,
    url: urls.get(tabId) ?? null,
    title: "",
    loading: false,
    profiles,
    tabs: [
      {
        tabId,
        url: urls.get(tabId) ?? null,
        profileId: tabId === "tab-work" ? tabProfile : tabId.slice(4).replace(/-fresh$/u, ""),
      },
    ],
  });
  const invoke = <A>(request: { operation: string; input: unknown; tabId?: string }) =>
    Effect.sync(() => {
      const input = (request.input ?? {}) as Record<string, unknown>;
      const tabId = request.tabId ?? "tab-work";
      calls.push({ operation: request.operation, input, tabId });
      if (request.operation === "open") {
        const opened =
          input.profileId === "work" ? "tab-work-fresh" : `tab-${String(input.profileId)}`;
        urls.set(opened, String(input.url));
        return status(opened) as A;
      }
      if (request.operation === "navigate") urls.set(tabId, String(input.url));
      if (request.operation === "evaluate") {
        const url = urls.get(tabId)!;
        return (
          opens(url, tabId)
            ? { finalUrl: url, title: "Docs", passwordField: false, deniedText: false, ...shown }
            : refused(url, tabId)
              ? {
                  finalUrl: url,
                  title: "הגישה נדחתה",
                  passwordField: false,
                  deniedText: false,
                  status: 403,
                }
              : {
                  finalUrl: "https://accounts.google.com/signin",
                  title: "Sign in",
                  passwordField: true,
                  deniedText: false,
                }
        ) as A;
      }
      return (request.operation === "status" ? status(tabId) : {}) as A;
    });
  const layer = Layer.mock(PreviewAutomationBroker)({ invoke });
  return { layer, invoke, calls, status, urls };
}

const invocation = Layer.succeed(McpInvocationContext, {
  environmentId: EnvironmentId.make("fallback-environment"),
  requestNamespace: "fallback",
  issuedAt: 0,
  client: undefined,
  capabilities: new Set(["preview"] as const),
  thread: {
    threadId,
    providerSessionId: "fallback",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
});

type Accounts = AccountsService["Service"];

/** Opens `url` through the fallback from the fake's Work tab, as an agent's open would. */
const openThrough = (
  service: Accounts,
  fake: ReturnType<typeof browser>,
  url: string,
  unattended = false,
  scheduledTaskId?: string,
) => {
  fake.urls.set("tab-work", url);
  return previewProfileFallback({ ...scope, unattended, scheduledTaskId }, fake.status(), {
    operation: "open",
    requestedUrl: url,
    targetsExistingTab: false,
  }).pipe(
    Effect.provide(Layer.mergeAll(fake.layer, invocation, Layer.succeed(AccountsService, service))),
  );
};

/** Resolves once a snapshot has a row signed in that `matches`. */
const signedInOnce = (service: Accounts, matches: (row: AccountSummary) => boolean) =>
  service.changes.pipe(
    Stream.filter(({ accounts }) =>
      accounts.some((row) => row.signIn?.state === "signed-in" && matches(row)),
    ),
    Stream.take(1),
    Stream.runDrain,
    Effect.forkChild,
  );

const saveWebsite = (service: Accounts, name: string, site: string, profileId: string) =>
  service.save({
    name,
    details: { kind: "website", sites: [site], profileId: BrowserProfileId.make(profileId) },
    secrets: {},
  });

const UNVERIFIED = "; the page doesn't show which account is signed in. Check it before acting.";

it.effect.each([
  // Google can ignore authuser and open the file as another of the profile's accounts.
  { shown: "first@example.com", note: "Opened as first@example.com in Work." },
  {
    shown: undefined,
    note: `Opened in Work, asking Google for second@example.com${UNVERIFIED}`,
  },
])(
  "tries the profile's other Google accounts in the same tab, and names only the one shown ($shown)",
  ({ shown, note }) =>
    Effect.gen(function* () {
      const { service } = yield* makeHarness();
      yield* service.googleSessionsSeen({
        profileId: BrowserProfileId.make("work"),
        sessions: [
          { email: "first@example.com", valid: true },
          { email: "second@example.com", valid: true },
        ],
      });
      const fake = browser(
        (url) => url.includes("authuser=second%40example.com"),
        shown ? { identity: shown } : {},
      );
      const url = "https://docs.google.com/document/d/synthetic";
      const result = yield* openThrough(service, fake, url);
      expect(result.accountsNote).toBe(note);
      expect(
        fake.calls
          .filter(({ operation }) => operation === "navigate")
          .map(({ input }) => input.url),
      ).toEqual([`${url}?authuser=first%40example.com`, `${url}?authuser=second%40example.com`]);
      expect(fake.calls.some(({ operation }) => operation === "open")).toBe(false);
      const thread = (yield* service.snapshot).profileChoices?.threads[threadId];
      expect(thread?.sites["docs.google.com"]?.profileId).toBe("work");
      // Only this site: the conversation's own profile is left as it was.
      expect(thread?.profileId).toBeUndefined();
    }).pipe(Effect.scoped),
);

// regression: autofill typing the saved login while the page was checked stopped the sign-in.
it.effect("a login autofill puts into the page is neither a change nor a choice of profile", () =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    const { accountId } = yield* saveWebsite(service, "Lab", "example.org", "work");
    const filled = { accountId, url: "https://accounts.google.com/signin" };
    for (const before of [1, 0]) {
      let looks = 0;
      const accounts = {
        ...service,
        filledTab: () => Effect.sync(() => (looks++ < before ? undefined : filled)),
      };
      const fake = browser((_, tabId) => tabId === "tab-home");
      const result = yield* openThrough(accounts, fake, "https://example.org/data");
      expect(looks).toBeGreaterThan(1);
      expect(result.accountsNote).not.toContain("changed");
      expect(result.tabId).toBe("tab-home");
    }
  }).pipe(Effect.scoped),
);

it.effect("checks the site's identities first, oldest first, before other profiles", () =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    for (const profileId of ["work", "home"]) {
      const { accountId } = yield* saveWebsite(service, "GitHub", "github.com", profileId);
      yield* service.recordCheck(accountId, { state: "signed-in" });
    }
    const fake = browser(() => true);
    const found = yield* Effect.gen(function* () {
      const context = yield* McpInvocationContext;
      return yield* findProfiles(
        scope,
        {
          environmentId: context.environmentId,
          threadId,
          capabilities: new Set(["preview"] as const),
          issuedAt: 0,
          providerSessionId: "fallback",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
        "https://github.com/settings/profile",
        { stopAtFirstOpen: true },
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(fake.layer, invocation, Layer.succeed(AccountsService, service)),
      ),
    );
    expect(found.profiles.map(({ profileId }) => profileId)).toEqual(["work"]);
  }).pipe(Effect.scoped),
);

it.effect("a page showing a sign-out control signs in that profile's rows, and makes none", () =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    const work = (yield* saveWebsite(service, "GitHub", "github.com", "work")).accountId;
    const home = (yield* saveWebsite(service, "GitHub", "github.com", "home")).accountId;
    const signedIn = signedInOnce(service, (row) => row.accountId === work);
    const fake = browser(() => true, { signOutLink: true, identity: "octo" });
    yield* openThrough(service, fake, "https://github.com/settings/profile");
    yield* Fiber.join(yield* signedIn);
    const rows = (yield* service.snapshot).accounts;
    expect(rows).toHaveLength(2);
    const row = (accountId: string) => rows.find((account) => account.accountId === accountId);
    expect(row(work)?.signIn).toMatchObject({ state: "signed-in", by: "look" });
    expect(row(work)?.details).toMatchObject({ username: "octo" });
    expect(row(home)?.signIn).toBeUndefined();
  }).pipe(Effect.scoped),
);

it.effect("attributes a page only to its named login in the profile", () =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    const save = (username: string, loginUrl?: string) =>
      service.save({
        name: username,
        details: {
          kind: "website",
          sites: ["example.com"],
          username,
          profileId: BrowserProfileId.make("work"),
          ...(loginUrl ? { loginUrl } : {}),
        },
        secrets: {},
      });
    const other = yield* save("other");
    const tenantA = yield* save("same", "https://example.com/tenant-a/login");
    const tenantB = yield* save("same", "https://example.com/tenant-b/login");
    const target = yield* save("Work@example.com");
    const see = (identity?: string) =>
      openThrough(
        service,
        browser(() => true, { signOutLink: true, identity }),
        "https://example.com/report",
      );
    const marked = signedInOnce(service, (row) => row.accountId === target.accountId);
    yield* see();
    yield* see("Other");
    yield* see("same");
    yield* see("work@example.com");
    yield* Fiber.join(yield* marked);
    const rows = (yield* service.snapshot).accounts;
    for (const { accountId } of [other, tenantA, tenantB])
      expect(rows.find((row) => row.accountId === accountId)?.signIn).toBeUndefined();
  }).pipe(Effect.scoped),
);

it.effect("marks a profile's only login for a site that names nobody", () =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    const { accountId } = yield* service.save({
      name: "Only",
      details: {
        kind: "website",
        sites: ["example.com"],
        username: "ada@example.com",
        profileId: BrowserProfileId.make("work"),
      },
      secrets: {},
    });
    const see = (identity?: string) =>
      openThrough(
        service,
        browser(() => true, { signOutLink: true, identity }),
        "https://example.com/report",
      );
    const marked = signedInOnce(service, (row) => row.accountId === accountId);
    yield* see("bob@example.com");
    yield* see();
    yield* Fiber.join(yield* marked);
    const row = (yield* service.snapshot).accounts.find((item) => item.accountId === accountId);
    expect(row?.details).toMatchObject({ username: "ada@example.com" });
  }).pipe(Effect.scoped),
);

it.effect("the person's own job stays in the profile it opened", () =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    const { privateSignIns } = yield* service.signInAttempts;
    const runId = RunId.make("run-self");
    privateSignIns.jobs([
      { threadId: scope.threadId, runId, self: "own-chat", storeId: "linked-owner" },
    ]);
    yield* service.googleSessionsSeen({
      profileId: BrowserProfileId.make("work"),
      sessions: [{ email: "other@example.com", valid: true }],
    });
    const fake = browser((url, tab) => url.includes("authuser=") || tab === "tab-home");
    const url = "https://docs.google.com/report";
    fake.urls.set("tab-work", url);
    const result = yield* previewProfileFallback({ ...scope, runId }, fake.status(), {
      operation: "open",
      requestedUrl: url,
      targetsExistingTab: false,
      profileId: BrowserProfileId.make("work"),
    }).pipe(
      Effect.provide(
        Layer.mergeAll(fake.layer, invocation, Layer.succeed(AccountsService, service)),
      ),
    );
    expect(fake.calls.map(({ operation }) => operation)).toEqual([
      "accountWaitForLoad",
      "evaluate",
    ]);
    for (const { input } of fake.calls) expect(input.scientPersistentKey).toContain('["self"');
    expect(result.accountsNote).toContain("Work");
    expect(result.accountsNote).not.toContain("scient_account_find_profile");
  }).pipe(Effect.scoped),
);

it.effect("stops before reading a page when the opening job and the current job differ", () =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    const fake = browser(() => true);
    const result = yield* previewProfileFallback(
      { ...scope, unattended: true, scheduledTaskId: "daily" },
      fake.status(),
      {
        operation: "open",
        requestedUrl: "https://example.com/report",
        targetsExistingTab: true,
        profileId: "work",
        persistent: { scientPersistentKey: "another job" },
      },
    ).pipe(
      Effect.provide(
        Layer.mergeAll(fake.layer, invocation, Layer.succeed(AccountsService, service)),
      ),
    );
    expect(fake.calls).toEqual([]);
    expect(result.accountsNote).toContain("couldn't verify");
  }).pipe(Effect.scoped),
);

it.effect("a pinned task never tries another Google identity in the same profile", () =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    const profileId = BrowserProfileId.make("work");
    yield* service.googleSessionsSeen({
      profileId,
      sessions: [
        { email: "first@example.com", valid: true },
        { email: "second@example.com", valid: true },
      ],
    });
    const first = (yield* service.snapshot).accounts.find(
      ({ details }) => details.kind === "website" && details.username === "first@example.com",
    )!;
    yield* service.updateTaskPin("task", () => ({
      accountId: first.accountId,
      profileId,
      scheduledTaskId: "task",
      username: "first@example.com",
      environmentId: "fallback-environment",
      projectId: scope.projectId,
    }));
    const fake = browser((url) => url.includes("authuser=second%40example.com"));
    const url = "https://docs.google.com/document/d/synthetic";
    const result = yield* openThrough(service, fake, url, true, "task");
    expect(result.accountsNote).toContain("pinned");
    expect(fake.calls.some(({ input }) => String(input.url).includes("second%40"))).toBe(false);
    expect(fake.calls.some(({ operation }) => operation === "open")).toBe(false);
    const different = browser(() => true, { signOutLink: true, identity: "second@example.com" });
    const denied = yield* Effect.flip(openThrough(service, different, url, true, "task"));
    expect(denied.message).toContain("different account");
    expect(denied.message).not.toContain("second@example.com");
    const job = { ...scope, scheduledTaskId: "task", unattended: true };
    const env = EnvironmentId.make("fallback-environment");
    const direct = (address: string) =>
      pinnedPageUrl(job, env, profileId, address).pipe(
        Effect.provideService(AccountsService, service),
      );
    expect(yield* direct(url + "?authuser=0")).toBe(url + "?authuser=first%40example.com");
    for (const other of [
      "https://docs.google.com.example.org/",
      "http://docs.google.com/",
      "https://accounts.google.com/",
    ])
      expect(yield* direct(other)).toBe(other);
    const drive = (identity: string) =>
      checkPinnedPage(
        job,
        env,
        different.status().tabs![0]!,
        Effect.succeed({
          finalUrl: url,
          title: "Docs",
          passwordField: false,
          deniedText: false,
          identity,
        }),
      ).pipe(Effect.provideService(AccountsService, service));
    expect((yield* Effect.flip(drive("second@example.com"))).message).toContain(
      "different account",
    );
    yield* drive("first@example.com");
    yield* service.setControls({
      target: { type: "account", accountId: first.accountId },
      access: "off",
    });
    expect((yield* Effect.flip(drive("first@example.com"))).message).toContain(
      "no longer available",
    );
  }).pipe(Effect.scoped),
);

it.effect("does not switch accounts after a person has taken and returned control", () =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    const fake = browser((_url, tabId) => tabId === "tab-home");
    const url = "https://example.com/report";
    const control = { owner: "agent" as const, ownedByCaller: true, generation: 1 };
    const changed = Layer.mock(PreviewAutomationBroker)({
      invoke: <A>(request: Parameters<typeof fake.invoke>[0]) =>
        request.operation === "status"
          ? Effect.succeed({ ...fake.status(), control: { ...control, generation: 3 } } as A)
          : fake.invoke<A>(request),
    });
    const result = yield* previewProfileFallback(
      scope,
      { ...fake.status(), control },
      {
        operation: "open",
        requestedUrl: url,
        targetsExistingTab: false,
      },
    ).pipe(
      Effect.provide(Layer.mergeAll(changed, invocation, Layer.succeed(AccountsService, service))),
    );
    expect(result.tabId).toBe("tab-work");
    expect(
      fake.calls.some(({ operation }) => ["open", "navigate", "close"].includes(operation)),
    ).toBe(false);
  }).pipe(Effect.scoped),
);

it.effect("never looks at or signs in on a page in the person's Chrome", () =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    const fake = browser(() => false);
    const tabId = "chrome:tab:synthetic";
    const url = "https://docs.google.com/document/d/synthetic";
    const status = {
      ...fake.status(tabId),
      url,
      tabs: [{ tabId, profileId: "work", url, ownedByCaller: true }],
      accountsNote: "Borrowed tab.",
    };
    for (const operation of ["open", "navigate"] as const) {
      const result = yield* previewProfileFallback(scope, status, {
        operation,
        requestedUrl: url,
        targetsExistingTab: false,
      }).pipe(
        Effect.provide(
          Layer.mergeAll(fake.layer, invocation, Layer.succeed(AccountsService, service)),
        ),
      );
      expect(result).toEqual(status);
    }
    const named = yield* previewProfileFallback(scope, status, {
      operation: "open",
      requestedUrl: url + "?authuser=lab@example.com",
      targetsExistingTab: false,
    }).pipe(
      Effect.provide(
        Layer.mergeAll(fake.layer, invocation, Layer.succeed(AccountsService, service)),
      ),
    );
    expect(named.accountsNote).toContain("unverified");
    expect(fake.calls).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("an open that downloaded a file checks no sign-in and opens it nowhere else", () =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    const fake = browser(() => false);
    const url = "https://docs.google.com/spreadsheets/d/synthetic/export?format=xlsx";
    const status = {
      ...fake.status(),
      url: "about:blank",
      download: {
        state: "saved" as const,
        fileName: "Budget.xlsx",
        url,
        path: "/downloads/budget",
        sizeBytes: 3,
      },
    };
    const result = yield* previewProfileFallback(scope, status, {
      operation: "open",
      requestedUrl: url,
      targetsExistingTab: false,
    }).pipe(
      Effect.provide(
        Layer.mergeAll(fake.layer, invocation, Layer.succeed(AccountsService, service)),
      ),
    );
    expect(result).toEqual(status);
    // regression: the blank tab left behind read as a page to sign in on, in other profiles too.
    expect(fake.calls).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("a sign-in copied into Main at import is marked when a Main page shows it", () =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    const work = BrowserProfileId.make("work");
    yield* service.sessionsSeen({
      profileId: work,
      sessions: [{ site: "github.com", how: "imported", from: "Chrome · Person" }],
    });
    const imported = (yield* service.snapshot).accounts[0]!;
    // What the import's fill records for the unit it copied into Main.
    yield* service.mainFilled({ accountId: imported.accountId, profileName: "Work" });
    const main = () =>
      Effect.map(service.snapshot, ({ accounts }) =>
        accounts.find(
          (row) => row.details.kind === "website" && row.details.profileId === "default",
        ),
      );
    expect((yield* main())?.signIn).toMatchObject({ state: "unknown", from: "copy" });
    const marked = signedInOnce(
      service,
      (row) => row.details.kind === "website" && row.details.profileId === "default",
    );
    const fake = browser(() => true, { signOutLink: true, identity: "yaacovcorcos" }, "default");
    yield* openThrough(service, fake, "https://github.com/settings/profile");
    yield* Fiber.join(yield* marked);
    expect((yield* main())?.details).toMatchObject({
      username: "yaacovcorcos",
      origin: "browser-session",
    });
    expect((yield* main())?.signIn).toMatchObject({ state: "signed-in" });
  }).pipe(Effect.scoped),
);

it.effect("a page that opens in the profile it fell back to marks that profile's row", () =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    const { accountId } = yield* saveWebsite(service, "Overleaf", "overleaf.com", "home");
    const marked = signedInOnce(service, (row) => row.accountId === accountId);
    // Work's tab asks to sign in; Home's opens signed in.
    const fake = browser((_url, tabId) => tabId === "tab-home", { signOutLink: true });
    const result = yield* openThrough(service, fake, "https://www.overleaf.com/project");
    expect(result.accountsNote).toContain("Opened in Home");
    yield* Fiber.join(yield* marked);
  }).pipe(Effect.scoped),
);

it.effect(
  "marks a refused copy from the desktop as needing the user here, and tells the agent",
  () =>
    Effect.gen(function* () {
      const { service } = yield* makeHarness();
      const work = BrowserProfileId.make("work");
      yield* service.updateReceived(work, () => ({
        received: [
          {
            source: EnvironmentId.make("macbook"),
            sessionId: "session-desktop",
            label: "MacBook",
            sentAt: "2026-11-04T10:14:00.000Z",
            units: [{ sites: ["github.com"], revision: 1, outcome: "copied" }],
          },
        ],
      }));
      const needsYou = Effect.map(
        service.snapshot,
        ({ profiles }) =>
          profiles.find((profile) => profile.profileId === work)?.received?.[0]?.units[0]?.needsYou,
      );
      const url = "https://github.com/settings/profile";
      const open = (fake: ReturnType<typeof browser>, unattended: boolean) =>
        openThrough(service, fake, url, unattended);
      const attended = yield* open(
        browser(() => false),
        false,
      );
      expect(attended.accountsNote).toBe(
        "github.com refused the sign-in copied from MacBook. Call scient_account_add with kind website and site github.com: the user signs in once on this computer in a card, and it stays here.",
      );
      expect(yield* needsYou).toBeDefined();
      const unattended = yield* open(
        browser(() => false),
        true,
      );
      expect(unattended.accountsNote).toBe(
        "github.com refused the sign-in copied from MacBook, and nobody is here to sign in on this computer. Stop and say so; the user sees it in Accounts.",
      );
      // A page on the site that shows a sign-out control: the copy works again.
      yield* open(
        browser(() => true, { signOutLink: true }),
        false,
      );
      expect(yield* needsYou).toBeUndefined();
    }).pipe(Effect.scoped),
);

it.effect.each([
  { shown: "home@example.com", note: "Opened as home@example.com in Home:", reopens: "home" },
  // Google showed the file as another account Home holds: the tab opens as that one.
  { shown: "other@example.com", note: "Opened as other@example.com in Home:", reopens: "other" },
  {
    shown: undefined,
    note: `Opened in Home, asking Google for home@example.com${UNVERIFIED}`,
    reopens: "home",
  },
])(
  "opens a Google page as the account another profile holds, and says which ($shown)",
  ({ shown, note, reopens }) =>
    Effect.gen(function* () {
      const { service } = yield* makeHarness();
      yield* service.googleSessionsSeen({
        profileId: BrowserProfileId.make("home"),
        sessions: [{ email: "home@example.com", valid: true }],
      });
      // Only Home's account can open the file; the agent guessed an account number.
      const fake = browser(
        (url) => /authuser=(home|other)%40example\.com/u.test(url),
        shown ? { identity: shown } : {},
      );
      const result = yield* openThrough(
        service,
        fake,
        "https://docs.google.com/document/u/1/d/synthetic/edit",
      );
      const as = (who: string) =>
        `https://docs.google.com/document/d/synthetic/edit?authuser=${who}%40example.com`;
      expect(result.accountsNote).toBe(`${note} Work showed a sign-in page.`);
      expect(result.tabId).toBe("tab-home");
      expect(
        fake.calls.filter(({ operation }) => operation === "open").map(({ input }) => input.url),
      ).toEqual([as("home"), as(reopens)]);
      const thread = (yield* service.snapshot).profileChoices?.threads[threadId];
      expect(thread?.sites["docs.google.com"]?.profileId).toBe("home");
    }).pipe(Effect.scoped),
);

it.effect("never switches to a profile refused access, and says which profiles can't open it", () =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    yield* service.googleSessionsSeen({
      profileId: BrowserProfileId.make("home"),
      sessions: [{ email: "home@example.com", valid: true }],
    });
    // Home is signed in to Google but its account has no access; Work and Main need a sign-in.
    const fake = browser(
      () => false,
      {},
      "work",
      (_url, tabId) => tabId === "tab-home",
    );
    const result = yield* openThrough(
      service,
      fake,
      "https://docs.google.com/spreadsheets/d/synthetic/edit",
      true,
    );
    expect(result.tabId).toBe("tab-work");
    // Every other open was a hidden check; none opened the page for the agent.
    expect(
      fake.calls
        .filter(({ operation }) => operation === "open")
        .every(({ input }) => input.open === false),
    ).toBe(true);
    expect(result.accountsNote).toBe(
      "No signed-in browser profile can open this page, so the tab stays in Work. Access denied: Home. Needs sign-in: Work, Main. Ask the user to sign in with an account that has access, or to allow a profile in Settings → Accounts & secrets.",
    );
    expect((yield* service.snapshot).profileChoices?.threads[threadId]).toBeUndefined();
  }).pipe(Effect.scoped),
);

it.effect("keeps the original tab when the page reopened in the found profile fails", () =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    // Home's hidden check opens the page; the tab then opened for the agent asks to sign in.
    let homeLooks = 0;
    const fake = browser((_url, tabId) => tabId === "tab-home" && ++homeLooks === 1);
    const url = "https://www.overleaf.com/project";
    const result = yield* openThrough(service, fake, url);
    expect(homeLooks).toBe(2);
    expect(result.tabId).toBe("tab-work");
    expect(result.accountsNote).toBe(
      "Home passed the check but showed a sign-in page when opened, so the tab stays in Work, which showed a sign-in page.",
    );
    const closed = fake.calls.filter(({ operation }) => operation === "close");
    expect(closed.map(({ tabId }) => tabId)).not.toContain("tab-work");
    expect(closed.at(-1)?.tabId).toBe("tab-home");
    // Nothing is remembered for the thread and site from a page that didn't open.
    expect((yield* service.snapshot).profileChoices?.threads[threadId]).toBeUndefined();
  }).pipe(Effect.scoped),
);

it.effect("names the account unverified when the reopened page shows none", () =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    yield* service.googleSessionsSeen({
      profileId: BrowserProfileId.make("home"),
      sessions: [{ email: "home@example.com", valid: true }],
    });
    // Discovery's check showed Home's account; the tab opened for the agent shows none.
    let looks = 0;
    const fake = browser((url) => url.includes("authuser=home%40example.com"), {
      get identity() {
        return ++looks === 1 ? "home@example.com" : undefined;
      },
    });
    const result = yield* openThrough(
      service,
      fake,
      "https://docs.google.com/document/d/synthetic/edit",
    );
    expect(looks).toBe(2);
    expect(result.accountsNote).toBe(
      `Opened in Home, asking Google for home@example.com${UNVERIFIED} Work showed a sign-in page.`,
    );
  }).pipe(Effect.scoped),
);

it.effect("says which Google account a page opened as", () =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    const url = "https://docs.google.com/spreadsheets/d/synthetic/edit";
    const named = yield* openThrough(
      service,
      browser(() => true, { identity: "ada@example.com" }),
      url,
    );
    expect(named.accountsNote).toBe("Opened as ada@example.com in Work.");
    // No account button read: nothing proves which of the profile's accounts opened it.
    yield* service.googleSessionsSeen({
      profileId: BrowserProfileId.make("work"),
      sessions: [{ email: "only@example.com", valid: true }],
    });
    const only = yield* openThrough(
      service,
      browser(() => true),
      url,
    );
    expect(only.accountsNote).toBe(
      "Opened in Work; the page doesn't show which Google account is signed in (this profile has only@example.com). Check it before acting.",
    );
  }).pipe(Effect.scoped),
);

const docsUrl = "https://docs.google.com/document/d/synthetic/edit";
const signInPage = "https://accounts.google.com/v3/signin/challenge/pwd";

/**
 * No profile can open the file: every tab shows Google's sign-in until the person signs in on the
 * agent's tab, which happens after they have been shown it and `looksBeforeDone` status reads.
 */
function signInBrowser(looksBeforeDone: number) {
  let signedIn = false;
  let revealed = false;
  let looks = 0;
  const pageOf = (tabId: string) => (tabId === "tab-work" && signedIn ? docsUrl : signInPage);
  const status = (tabId: string): PreviewAutomationStatus => ({
    available: true,
    visible: true,
    tabId,
    url: pageOf(tabId),
    title: "",
    loading: false,
    profiles,
    tabs: [{ tabId: "tab-work", url: pageOf("tab-work"), profileId: "work" }],
  });
  const invoke = <A>(request: { operation: string; input: unknown; tabId?: string }) =>
    Effect.sync(() => {
      const input = (request.input ?? {}) as Record<string, unknown>;
      const tabId = request.tabId ?? "tab-work";
      if (request.operation === "open") {
        if (request.tabId === "tab-work" && input.open === true) {
          revealed = true;
          return status(tabId) as A;
        }
        return status(`tab-${String(input.profileId)}`) as A;
      }
      if (request.operation === "status") {
        if (revealed && tabId === "tab-work" && ++looks > looksBeforeDone) signedIn = true;
        return status(tabId) as A;
      }
      if (request.operation === "evaluate")
        return {
          finalUrl: pageOf(tabId),
          title: "Sign in",
          passwordField: !signedIn,
          deniedText: false,
        } as A;
      return {} as A;
    });
  return {
    layer: Layer.mock(PreviewAutomationBroker)({ invoke }),
    status,
    revealed: () => revealed,
  };
}

const openAsAgent = (
  service: AccountsService["Service"],
  fake: ReturnType<typeof signInBrowser>,
  unattended = false,
  requestedUrl = docsUrl,
  runId = RunId.make("run-1"),
) =>
  previewProfileFallback(
    { ...scope, runId, unattended, ...(unattended ? { scheduledTaskId: "daily" } : {}) },
    fake.status("tab-work"),
    {
      operation: "open",
      requestedUrl,
      targetsExistingTab: false,
    },
  ).pipe(
    Effect.provide(Layer.mergeAll(fake.layer, invocation, Layer.succeed(AccountsService, service))),
  );

it.effect("shows the person a sign-in no profile can pass and carries on once they finish", () =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    const fake = signInBrowser(3);
    const opening = yield* Effect.forkChild(openAsAgent(service, fake));
    yield* TestClock.adjust("5 seconds");
    const result = yield* Fiber.join(opening);
    expect(fake.revealed()).toBe(true);
    expect(result.url).toBe(docsUrl);
    expect(result.accountsNote).toBe(
      "The person finished signing in and the page opened. Take a fresh preview_snapshot before acting.",
    );
    const { personSignIns } = yield* service.signInAttempts;
    expect(personSignIns.size).toBe(0);
  }).pipe(Effect.scoped),
);

it.effect("returns within the wait while the person is still signing in, and marks the tab", () =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    const fake = signInBrowser(Number.POSITIVE_INFINITY);
    const opening = yield* Effect.forkChild(openAsAgent(service, fake));
    yield* TestClock.adjust("30 seconds");
    const result = yield* Fiber.join(opening);
    expect(result.accountsNote).toContain(
      "No signed-in browser profile can open this page, so the tab stays in Work. Needs sign-in: Work, Main, Home. This page needs the person to sign in",
    );
    expect(result.accountsNote).toContain(PERSON_SIGN_IN_PENDING);
    expect((yield* service.snapshot).needsYou).toContainEqual(
      expect.objectContaining({ threadId, browserTabId: "tab-work" }),
    );
    const { personSignIns } = yield* service.signInAttempts;
    expect(personSignIns.get(personSignInKey(threadId, "tab-work"))).toEqual({
      requestedUrl: docsUrl,
    });
    const loaded = (url: string) =>
      observePersonSignIn(threadId, "tab-work", url, "").pipe(
        Effect.provideService(AccountsService, service),
      );
    yield* loaded("https://accounts.google.com/signin");
    expect(personSignIns.size).toBe(1);
    yield* loaded(docsUrl);
    expect(personSignIns.size).toBe(0);
    expect((yield* service.snapshot).needsYou ?? []).toHaveLength(0);
  }).pipe(Effect.scoped),
);

it.effect("retires the sign-in request when an agent reuses a tab for an ordinary page", () =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    const opening = yield* Effect.forkChild(openAsAgent(service, signInBrowser(Infinity)));
    yield* TestClock.adjust("30 seconds");
    yield* Fiber.join(opening);
    expect((yield* service.snapshot).needsYou).toHaveLength(1);
    yield* openThrough(
      service,
      browser(() => true),
      "https://other.example/read",
    );
    expect((yield* service.snapshot).needsYou ?? []).toHaveLength(0);
    expect((yield* service.signInAttempts).personSignIns.size).toBe(0);
  }).pipe(Effect.scoped),
);

it.effect.each(["other.example", "www.other.example"])(
  "tracks the second sign-in on a reused tab until its destination loads from %s",
  (host) =>
    Effect.gen(function* () {
      const { service } = yield* makeHarness();
      for (const url of [docsUrl, `https://${host}/read`]) {
        const opening = yield* Effect.forkChild(
          openAsAgent(service, signInBrowser(Infinity), false, url),
        );
        yield* TestClock.adjust("30 seconds");
        expect((yield* Fiber.join(opening)).accountsNote).toContain(PERSON_SIGN_IN_PENDING);
      }
      const loaded = (url: string) =>
        observePersonSignIn(threadId, "tab-work", url, "").pipe(
          Effect.provideService(AccountsService, service),
        );
      yield* loaded(docsUrl);
      yield* loaded("https://other.example/login");
      yield* loaded("https://elsewhere.example/read");
      expect((yield* service.snapshot).needsYou).toHaveLength(1);
      yield* loaded("https://other.example/read");
      expect((yield* service.snapshot).needsYou ?? []).toHaveLength(0);
    }).pipe(Effect.scoped),
);

it.effect("alerts only once per scheduled run when multiple pages need sign-in", () =>
  Effect.gen(function* () {
    const { service, operations } = yield* makeHarness();
    const notify = (run: string) =>
      openAsAgent(service, signInBrowser(0), true, docsUrl, RunId.make(run));
    yield* notify("first");
    const notice = (yield* service.snapshot).needsYou?.[0];
    expect(notice?.needId).toBe("browser-task:daily");
    yield* TestClock.adjust("1 second");
    yield* notify("first");
    expect((yield* service.snapshot).needsYou).toEqual([notice]);
    yield* service.clearNeedsYou("browser-task:daily");
    yield* notify("first");
    expect((yield* service.snapshot).needsYou ?? []).toHaveLength(0);
    yield* notify("second");
    const next = (yield* service.snapshot).needsYou?.[0];
    expect(next?.needId).toBe("browser-task:daily");
    expect(next?.since).not.toBe(notice?.since);
    // Isolate the notification write from unrelated profile activity on each open.
    const writes = operations.length;
    yield* service.setNeedsYou(
      {
        needId: "browser-task:daily",
        name: "Scheduled task needs sign-in",
        detail: "Retry",
        threadId,
      },
      RunId.make("second"),
    );
    expect(operations).toHaveLength(writes);
  }).pipe(Effect.scoped),
);

it.effect("never waits for a person in an unattended run", () =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    const fake = signInBrowser(0);
    const start = yield* DateTime.now;
    const result = yield* openAsAgent(service, fake, true);
    expect(fake.revealed()).toBe(false);
    expect(yield* service.hasReturnNotice(threadId, true)).toBe(true);
    const prompt = {
      role: "user",
      createdBy: "user",
      threadId,
      createdAt: start,
      scheduledTaskId: ScheduledTaskId.make("daily"),
    } as const;
    yield* settleReturnNotice(service, prompt, true);
    expect(yield* service.hasReturnNotice(threadId, true)).toBe(true);
    yield* TestClock.adjust("1 second");
    const next = { ...prompt, createdAt: yield* DateTime.now };
    yield* settleReturnNotice(service, next, false);
    expect(yield* service.hasReturnNotice(threadId, true)).toBe(true);
    yield* settleReturnNotice(service, next, true);
    expect(yield* service.hasReturnNotice(threadId, true)).toBe(false);
    expect(result.accountsNote).toContain("No signed-in browser profile can open this page");
  }).pipe(Effect.scoped),
);

const addressed = docsUrl + "?authuser=lab%40example.com";
const labSession = (service: Accounts) =>
  service.googleSessionsSeen({
    profileId: BrowserProfileId.make("home"),
    sessions: [{ email: "lab@example.com", valid: true }],
  });

it.effect.each(["work", "home"])("honors a deliberate Google sign-out in %s", (id) =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    yield* labSession(service);
    const fake = browser((_, tab) => tab === "tab-home", { identity: "lab@example.com" });
    const result = yield* openThrough(
      {
        ...service,
        signedOut: Effect.succeed([{ profileId: BrowserProfileId.make(id), site: "google.com" }]),
      },
      fake,
      addressed,
    );
    expect(result.tabId).toBe("tab-work");
    expect(fake.calls.some(({ operation }) => operation === "open")).toBe(false);
  }).pipe(Effect.scoped),
);

it.effect.each(["sign-in", "denied", "wrong", "unknown"])(
  "recovers a named Google account after %s without changing defaults",
  (initial) =>
    Effect.gen(function* () {
      const { service } = yield* makeHarness();
      yield* labSession(service);
      let lookingAt = "";
      const fake = browser(
        (_, tab) => {
          lookingAt = tab;
          return tab === "tab-home" || initial === "wrong" || initial === "unknown";
        },
        {
          get identity() {
            return lookingAt === "tab-home"
              ? "lab@example.com"
              : initial === "wrong"
                ? "other@example.com"
                : undefined;
          },
        },
        "work",
        () => initial === "denied",
      );
      const result = yield* openThrough(service, fake, addressed);
      expect(result.tabId).toBe("tab-home");
      expect(result.accountsNote).toContain("Opened as lab@example.com in Home");
      expect(
        fake.calls.filter(({ operation }) => operation === "open").map(({ input }) => input.url),
      ).toEqual([addressed, addressed]);
      expect(
        fake.calls.filter(({ operation }) => operation === "close").map(({ tabId }) => tabId),
      ).toEqual(["tab-home", "tab-work"]);
      expect((yield* service.snapshot).profileChoices?.threads[threadId]).toBeUndefined();
    }).pipe(Effect.scoped),
);

it.effect.each(["other@example.com", undefined])(
  "keeps the original when the reopened Google page shows %s",
  (identity) =>
    Effect.gen(function* () {
      const { service } = yield* makeHarness();
      yield* labSession(service);
      let looks = 0;
      const fake = browser((_, tab) => tab === "tab-home", {
        get identity() {
          return ++looks === 1 ? "lab@example.com" : identity;
        },
      });
      const result = yield* openThrough(service, fake, addressed, true);
      expect(looks).toBe(2);
      expect(result.tabId).toBe("tab-work");
      expect(result.accountsNote).toContain("lab@example.com");
      expect(result.accountsNote).toContain("Chrome");
      expect(
        fake.calls.filter(({ operation }) => operation === "close").map(({ tabId }) => tabId),
      ).toEqual(["tab-home", "tab-home"]);
      expect((yield* service.snapshot).profileChoices?.threads[threadId]).toBeUndefined();
    }).pipe(Effect.scoped),
);

it.effect("does not replay an action or one-use link, with or without an address", () =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    yield* labSession(service);
    for (const url of [
      addressed + "&code=synthetic",
      addressed + "#access_token=synthetic",
      docsUrl.replace("/edit", "/copy"),
      "https://accounts.google.com/o/oauth2/auth?authuser=lab@example.com",
    ]) {
      const fake = browser(() => false);
      const result = yield* openThrough(service, fake, url);
      expect(result.tabId).toBe("tab-work");
      expect(fake.calls.map(({ operation }) => operation)).toEqual([
        "accountWaitForLoad",
        "evaluate",
      ]);
    }
  }).pipe(Effect.scoped),
);

it.effect("honors a selected login, an explicit profile, an existing tab and a navigation", () =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    yield* labSession(service);
    const { accountId } = yield* saveWebsite(service, "Selected", "google.com", "work");
    for (const choice of ["login", "profile", "existing", "navigate", "human"]) {
      const fake = browser((_, tab) => tab === "tab-home", { identity: "lab@example.com" });
      const accounts =
        choice === "login"
          ? {
              ...service,
              filledTab: () =>
                Effect.succeed({ accountId, url: "https://accounts.google.com/signin" }),
            }
          : service;
      const status =
        choice === "human"
          ? {
              ...fake.status(),
              control: { owner: "human" as const, ownedByCaller: false, generation: 1 },
            }
          : fake.status();
      const result = yield* previewProfileFallback(scope, status, {
        operation: choice === "navigate" ? "navigate" : "open",
        requestedUrl: addressed,
        targetsExistingTab: choice === "existing",
        input: choice === "profile" ? { profileId: "work" } : {},
      }).pipe(
        Effect.provide(
          Layer.mergeAll(fake.layer, invocation, Layer.succeed(AccountsService, accounts)),
        ),
      );
      expect(result.tabId).toBe("tab-work");
      expect(
        fake.calls.some(({ operation }) => ["open", "navigate", "close"].includes(operation)),
      ).toBe(false);
    }
  }).pipe(Effect.scoped),
);

it.effect.each(["discovery", "reopen", "selection"])(
  "stops when permission changes during %s",
  (stage) =>
    Effect.gen(function* () {
      const { service } = yield* makeHarness();
      yield* labSession(service);
      const accountId = (yield* service.snapshot).accounts[0]!.accountId;
      const fake = browser((_, tab) => tab === "tab-home", { identity: "lab@example.com" });
      let looks = 0;
      let selected = false;
      const layer = Layer.mock(PreviewAutomationBroker)({
        invoke: <A>(
          request: Parameters<typeof fake.invoke>[0] & {
            deferTabSelection?: (effect: Effect.Effect<void>) => void;
          },
        ) =>
          fake.invoke<A>(request).pipe(
            Effect.tap(() =>
              request.deferTabSelection
                ? Effect.sync(() =>
                    request.deferTabSelection?.(
                      Effect.sync(() => {
                        selected = true;
                      }),
                    ),
                  )
                : Effect.void,
            ),
            Effect.tap(() =>
              request.tabId === "tab-home" &&
              (stage === "selection"
                ? !!request.deferTabSelection
                : request.operation === "evaluate" && ++looks === (stage === "discovery" ? 1 : 2))
                ? service
                    .setControls({ target: { type: "account", accountId }, access: "off" })
                    .pipe(Effect.orDie)
                : Effect.void,
            ),
          ),
      });
      const result = yield* openThrough(service, { ...fake, layer }, addressed);
      expect(selected).toBe(false);
      if (stage === "selection")
        expect(
          fake.calls.filter((c) => c.operation === "close" && c.tabId === "tab-home"),
        ).toHaveLength(2);
      expect(result.tabId).toBe("tab-work");
      expect(result.accountsNote).toContain("couldn't verify");
      expect(fake.calls.filter(({ operation }) => operation === "open")).toHaveLength(
        stage === "discovery" ? 1 : 2,
      );
      expect(
        fake.calls.some(({ operation, tabId }) => operation === "close" && tabId === "tab-work"),
      ).toBe(false);
      expect((yield* service.snapshot).profileChoices?.threads[threadId]).toBeUndefined();
    }).pipe(Effect.scoped),
);

it.effect("can remove a conflicting account number in a fresh tab of the same profile", () =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    yield* service.googleSessionsSeen({
      profileId: BrowserProfileId.make("work"),
      sessions: [{ email: "lab@example.com", valid: true }],
    });
    const fake = browser((url) => url === addressed, { identity: "lab@example.com" });
    const result = yield* openThrough(service, fake, addressed.replace("/d/", "/u/2/d/"));
    expect(result.tabId).toBe("tab-work-fresh");
    expect(
      fake.calls.filter(({ operation }) => operation === "open").map(({ input }) => input.url),
    ).toEqual([addressed, addressed]);
  }).pipe(Effect.scoped),
);

it.effect("asks for the requested sign-in when only other sessions are available", () =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    yield* service.googleSessionsSeen({
      profileId: BrowserProfileId.make("home"),
      sessions: [{ email: "other@example.com", valid: true }],
    });
    const fake = browser(() => true, { identity: "other@example.com" });
    const result = yield* openThrough(service, fake, addressed);
    expect(result.tabId).toBe("tab-work");
    expect(result.accountsNote).toContain("lab@example.com");
    expect(result.accountsNote).toContain("Chrome");
    expect(result.accountsNote).not.toContain("other@example.com");
    expect(
      fake.calls.some(({ operation }) => ["open", "navigate", "close"].includes(operation)),
    ).toBe(false);
  }).pipe(Effect.scoped),
);

it.effect("never tries another addressed session for an unresolved scheduled run", () =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    yield* labSession(service);
    const fake = browser((_, tab) => tab === "tab-home", { identity: "lab@example.com" });
    const result = yield* openThrough(service, fake, addressed, true, UNKNOWN_RUN);
    expect(result.tabId).toBe("tab-work");
    expect(fake.calls.some(({ operation }) => operation === "open")).toBe(false);
  }).pipe(Effect.scoped),
);

it.effect("a late connector notice belongs to the next person turn in its chat", () =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    yield* service.setNeedsYou({
      needId: "connector-return:" + threadId,
      threadId,
      name: "Connector ready",
      detail: "Continue.",
    });
    yield* TestClock.adjust("1 second");
    const prompt = {
      role: "user",
      createdBy: "user",
      threadId,
      createdAt: yield* DateTime.now,
    } as const;
    yield* settleReturnNotice(service, { ...prompt, createdBy: "agent" }, true);
    yield* settleReturnNotice(service, { ...prompt, threadId: ThreadId.make("elsewhere") }, false);
    expect(yield* service.hasReturnNotice(threadId, false)).toBe(true);
    yield* settleReturnNotice(service, prompt, false);
    expect(yield* service.hasReturnNotice(threadId, false)).toBe(false);
  }).pipe(Effect.scoped),
);
