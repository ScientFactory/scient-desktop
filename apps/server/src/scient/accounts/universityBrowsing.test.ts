import {
  AccountId,
  BrowserProfileId,
  EnvironmentId,
  PreviewAutomationNoAvailableHostError,
  ThreadId,
  defaultAccountControls,
  type AccountSummary,
  type AccountsSnapshot,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";
import * as Stream from "effect/Stream";
import { attemptKeys } from "@t3tools/shared/scientAccountSignIn";
import { publisherOf } from "@t3tools/shared/scientPaperLinks";
import { PreviewAutomationBroker } from "../../mcp/PreviewAutomationBroker.ts";
import { AccountsService } from "./AccountsService.ts";
import { fakeAccounts } from "./Accounts.testkit.ts";
import { laneFor } from "../papers/paperAttempt.ts";
import * as NodeVM from "node:vm";
import {
  articlePageScript,
  openAthensTarget,
  takeUniversityRoute,
  openThroughUniversity,
} from "./universityBrowsing.ts";

const ENTITY = "https://idp.example.edu/idp/shibboleth";
const university = (
  details: Partial<Extract<AccountSummary["details"], { kind: "website" }>> = {},
  state: "signed-in" | "signed-out" = "signed-in",
): AccountSummary => ({
  accountId: AccountId.make("acc_university1"),
  name: "Example University",
  details: {
    kind: "website",
    sites: ["example.edu"],
    institution: { name: "Example University", entityId: ENTITY, domain: "example.edu" },
    ...details,
  },
  secrets: {},
  controls: defaultAccountControls("website"),
  status: "ready",
  signIn: { state, at: "2026-11-02T00:00:00.000Z" },
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

const tab = (
  article: string | null,
  options: { readonly nowAt?: string; readonly profile?: string } = {},
) => {
  const navigated: Array<string> = [];
  const broker = PreviewAutomationBroker.of({
    connect: () => Effect.succeed(Stream.empty),
    focusHost: () => Effect.void,
    respond: () => Effect.void,
    invoke: <A>(request: Parameters<PreviewAutomationBroker["Service"]["invoke"]>[0]) =>
      Effect.sync(() => {
        if (request.operation === "status")
          return { tabs: [{ tabId: request.tabId, profileId: options.profile }] } as A;
        if (request.operation === "navigate")
          navigated.push((request.input as { url: string }).url);
        if (request.operation !== "evaluate") return {} as A;
        const expression = (request.input as { expression: string }).expression;
        if (expression === "location.href") return (options.nowAt ?? article) as A;
        return (article ? { url: article, doi: null } : null) as A;
      }),
  });
  return { broker, navigated };
};

const open = (
  url: string,
  accounts: ReadonlyArray<AccountSummary>,
  browser: ReturnType<typeof tab>,
  profileId = "default",
  /** Accounts as they are when read again, if they changed meanwhile. */
  now: () => ReadonlyArray<AccountSummary> = () => accounts,
  tabId = "tab-reading",
  signedOut: ReadonlyArray<{ profileId: string; site: string }> = [],
) =>
  openThroughUniversity(
    {
      threadId: ThreadId.make("thread-reading"),
      tabId,
      profileId: BrowserProfileId.make(profileId),
      url,
    },
    EnvironmentId.make("env-fixture"),
    { accounts, profiles: [] } as unknown as AccountsSnapshot,
  ).pipe(
    Effect.provideService(PreviewAutomationBroker, browser.broker),
    Effect.provideService(AccountsService, {
      ...fakeAccounts({ accounts }).service,
      signedOut: Effect.succeed(signedOut),
      snapshot: Effect.sync(() => ({ accounts: now() }) as unknown as AccountsSnapshot),
    }),
  );

it.effect("brings a journal article in through the university, once per journal", () =>
  Effect.gen(function* () {
    const article = "https://www.science.org/doi/10.1126/science.abc";
    const browser = tab(article);
    expect(yield* open(article, [university()], browser)).toEqual({ routed: true });
    expect(browser.navigated).toEqual([
      `https://www.science.org/action/ssostart?idp=${encodeURIComponent(ENTITY)}&redirectUri=${encodeURIComponent("/doi/10.1126/science.abc")}`,
    ]);
    // The journal now knows the reader; its next article loads as it is.
    expect(yield* open(`${article}2`, [university()], browser)).toEqual({ routed: false });
    expect(browser.navigated).toHaveLength(1);
  }),
);

it.effect("goes through the library link for a university that has one", () =>
  Effect.gen(function* () {
    const article = "https://www.jbc.org/article/S0021-9258(25)00001-1/fulltext";
    const browser = tab(article);
    const library = university({ proxyUrl: "https://ezproxy.example.edu/login?url={url}" });
    yield* open(article, [library], browser);
    expect(browser.navigated).toEqual([
      `https://ezproxy.example.edu/login?url=${encodeURIComponent(article)}`,
    ]);
  }),
);

it.effect("goes on to the university's library link when its directory entry has no way in", () =>
  Effect.gen(function* () {
    const article = "https://journals.example.org/article/1";
    const browser = tab(article);
    const legacy = {
      ...university({
        institution: undefined,
        proxyUrl: "https://ezproxy.example.edu/login?url={url}",
      }),
      accountId: AccountId.make("acc_university_library"),
    };
    // The directory row comes first and knows no route into this journal.
    yield* open(article, [university(), legacy], browser);
    expect(browser.navigated).toEqual([
      `https://ezproxy.example.edu/login?url=${encodeURIComponent(article)}`,
    ]);
  }),
);

it.effect("leaves alone pages that aren't articles, and readers who aren't signed in", () =>
  Effect.gen(function* () {
    const notArticle = tab(null);
    yield* open("https://www.pnas.org/", [university()], notArticle);
    expect(notArticle.navigated).toEqual([]);
    const article = "https://www.ahajournals.org/doi/10.1161/x";
    const signedOut = tab(article);
    yield* open(article, [university({}, "signed-out")], signedOut);
    expect(signedOut.navigated).toEqual([]);
    const otherProfile = tab(article);
    yield* open(article, [university()], otherProfile, "work");
    expect(otherProfile.navigated).toEqual([]);
  }),
);

it.effect("never reads private or local pages", () =>
  Effect.gen(function* () {
    for (const url of [
      "https://192.168.1.20/doc",
      "https://localhost:3000/a",
      "http://www.science.org/doi/x",
    ]) {
      const browser = tab(url);
      yield* open(url, [university()], browser);
      expect(browser.navigated).toEqual([]);
    }
  }),
);

const readPage = (
  metas: Record<string, string>,
  url = "https://journal.example.org/a?token=s#p",
) => {
  const document = {
    querySelector: (selector: string) => {
      const name = /name="([^"]+)" i/.exec(selector)?.[1]?.toLowerCase();
      const found = Object.entries(metas).find(([key]) => key.toLowerCase() === name);
      return found ? { getAttribute: () => found[1] } : null;
    },
  };
  return NodeVM.runInNewContext(articlePageScript, {
    document,
    location: { href: url },
  }) as unknown;
};

it("reads a page as an article only when it names a DOI or a journal", () => {
  expect(readPage({ "dc.Identifier": "doi:10.1056/NEJMra2506114" })).toEqual({
    url: "https://journal.example.org/a?token=s#p",
    doi: "10.1056/NEJMra2506114",
  });
  expect(readPage({ citation_journal_title: "Brain" })).toMatchObject({ doi: null });
  // A document system's own identifier is no article.
  expect(readPage({ "dc.identifier": "document-123" })).toBeNull();
  expect(readPage({ citation_title: "Meeting notes" })).toBeNull();
  expect(readPage({})).toBeNull();
});

it("tells OpenAthens the article's address without its query and fragment", () => {
  expect(openAthensTarget("https://journal.example.org/a?token=s#p")).toBe(
    "https://journal.example.org/a",
  );
});

it.effect("a page the person left doesn't stop the journal's next article from coming in", () =>
  Effect.gen(function* () {
    const first = "https://journals.sagepub.com/doi/10.1177/a";
    const second = "https://journals.sagepub.com/doi/10.1177/b";
    // The first page was left before its way in came back.
    expect(yield* open(first, [university()], tab(first, { nowAt: second }))).toEqual({
      routed: false,
    });
    const browser = tab(second);
    expect(yield* open(second, [university()], browser)).toEqual({ routed: true });
    expect(browser.navigated).toHaveLength(1);
  }),
);

it.effect("an article named by its query is a different page from its neighbour", () =>
  Effect.gen(function* () {
    const article = "https://www.ajronline.org/article?id=1";
    const browser = tab(article, { nowAt: "https://www.ajronline.org/article?id=2" });
    expect(yield* open(article, [university()], browser)).toEqual({ routed: false });
    expect(browser.navigated).toEqual([]);
  }),
);

const elsewhere = (id: string, domain: string, profileId: string, at: string) =>
  ({
    ...university({
      profileId: BrowserProfileId.make(profileId),
      sites: [domain],
      institution: { name: domain, entityId: `https://idp.${domain}/shibboleth`, domain },
    }),
    accountId: AccountId.make(id),
    signIn: { state: "signed-in", at },
  }) as AccountSummary;

it.effect("chooses among this tab's profile's universities before keeping two", () =>
  Effect.gen(function* () {
    const article = "https://www.pnas.org/doi/10.1073/pnas.profile";
    const browser = tab(article);
    // Signed in more recently, but in other profiles.
    const first = elsewhere("acc_elsewhere1", "first.edu", "work", "2026-11-25T00:00:00.000Z");
    const second = elsewhere("acc_elsewhere2", "second.edu", "lab", "2026-11-24T00:00:00.000Z");
    expect(yield* open(article, [first, second, university()], browser)).toEqual({ routed: true });
    expect(browser.navigated[0]).toContain(encodeURIComponent(ENTITY));
  }),
);

it.effect("a journal brought in through one university isn't routed again through another", () =>
  Effect.gen(function* () {
    const article = "https://www.ahajournals.org/doi/10.1161/one";
    const browser = tab(article);
    const other = elsewhere("acc_second_uni", "other.edu", "default", "2026-11-01T00:00:00.000Z");
    expect(yield* open(article, [university(), other], browser)).toEqual({ routed: true });
    // The journal now knows the reader through the first university; the second isn't tried.
    const next = "https://www.ahajournals.org/doi/10.1161/two";
    const again = tab(next);
    expect(yield* open(next, [university(), other], again)).toEqual({ routed: false });
    expect(again.navigated).toEqual([]);
  }),
);

it.effect(
  "goes through the row and route that last delivered, ahead of its signed-in sibling",
  () =>
    Effect.gen(function* () {
      const article = "https://www.healthaffairs.org/doi/10.1377/sibling";
      const browser = tab(article);
      // The directory row knows this journal's own sign-in; the library row delivered here last.
      const legacy = {
        ...university({
          institution: undefined,
          proxyUrl: "https://ezproxy.example.edu/login?url={url}",
        }),
        accountId: AccountId.make("acc_sibling_library"),
      } as AccountSummary;
      laneFor(publisherOf(article)).worked = { route: "library", accountId: legacy.accountId };
      yield* open(article, [university(), legacy], browser);
      expect(browser.navigated).toEqual([
        `https://ezproxy.example.edu/login?url=${encodeURIComponent(article)}`,
      ]);
    }),
);

it.effect("reads the person's sign-out again right before it would reroute the article", () =>
  Effect.gen(function* () {
    const article = "https://journals.physiology.org/doi/10.1152/signed-out";
    const browser = tab(article);
    const row = university();
    const out = {
      ...row,
      signIn: { state: "signed-out", at: "2026-11-26T00:00:00.000Z", by: "action" },
    };
    // Signed in when the page was read; signed out by the time it would navigate.
    expect(yield* open(article, [row], browser, "default", () => [out as AccountSummary])).toEqual({
      routed: false,
    });
    expect(browser.navigated).toEqual([]);
  }),
);

it.effect("only the rerouted tab's own article confirms the way in, never another tab", () =>
  Effect.gen(function* () {
    const article = "https://evidence.nejm.org/doi/10.1056/confirm-one";
    const other = elsewhere("acc_confirm_two", "two.edu", "default", "2026-11-01T00:00:00.000Z");
    expect(yield* open(article, [university(), other], tab(article))).toEqual({ routed: true });
    // An unrelated article in another tab, while the first tab still sits on a proxy's login.
    const unrelated = "https://evidence.nejm.org/doi/10.1056/elsewhere";
    yield* open(
      unrelated,
      [university(), other],
      tab(unrelated),
      "default",
      undefined,
      "tab-other",
    );
    // The first tab's journal never came back, so the next article can try the next university.
    yield* TestClock.adjust("3 minutes");
    const next = "https://evidence.nejm.org/doi/10.1056/confirm-two";
    const again = tab(next);
    expect(yield* open(next, [university(), other], again)).toEqual({ routed: true });
    expect(again.navigated[0]).toContain(encodeURIComponent("https://idp.two.edu/shibboleth"));
  }),
);

it.effect(
  "a proxied article confirms the rewrite without treating raw links as authenticated",
  () =>
    Effect.gen(function* () {
      const library = university({ proxyUrl: "https://login.ezproxy.example.edu/login?url={url}" });
      const article = "https://journal.fixture.org/article/1";
      const proxied = "https://journal-fixture-org.ezproxy.example.edu/article/1";
      expect(yield* open(article, [library], tab(article))).toEqual({ routed: true });
      expect(yield* open(proxied, [library], tab(proxied))).toEqual({ routed: false });
      yield* TestClock.adjust("3 minutes");
      const next = article + "2";
      expect(yield* open(next, [library], tab(next))).toEqual({ routed: true });
    }),
);

it.effect("Back before a proxy responds never establishes a raw journal session", () =>
  Effect.gen(function* () {
    const library = university({ proxyUrl: "https://login.ezproxy.example.edu/login?url={url}" });
    const article = "https://back.fixture.org/article/1";
    expect(yield* open(article, [library], tab(article))).toEqual({ routed: true });
    expect(yield* open(article, [library], tab(article))).toEqual({ routed: false });
    const next = article + "2";
    expect(yield* open(next, [library], tab(next))).toEqual({ routed: true });
  }),
);

it.effect("proxy returns can rewrite hyphens and article paths without losing the route", () =>
  Effect.gen(function* () {
    const library = university({ proxyUrl: "https://login.ezproxy.example.edu/login?url={url}" });
    for (const host of ["www-thieme--connect-de", "www.thieme-connect.de"]) {
      const article = "https://www.thieme-connect.de/products/abstract";
      const proxied = "https://" + host + ".ezproxy.example.edu/products/full";
      expect(yield* open(article, [library], tab(article))).toEqual({ routed: true });
      expect(yield* open(proxied, [library], tab(proxied))).toEqual({ routed: false });
      yield* TestClock.adjust("3 minutes");
    }
    const next = "https://www.thieme-connect.de/products/another";
    expect(yield* open(next, [library], tab(next))).toEqual({ routed: true });
  }),
);

it.effect(
  "routes only the selected tab and rechecks revocation and sign-out before navigating",
  () =>
    Effect.gen(function* () {
      const article = "https://www.science.org/doi/10.1126/profiles";
      const work = tab(article, { profile: "work" });
      const row = university({ universityProfiles: ["work"] });
      expect(yield* open(article, [row], work, "lab")).toEqual({ routed: false });
      expect(yield* open(article, [row], tab(article), "work")).toEqual({ routed: false });
      expect(yield* open(article, [row], work, "work", () => [university()])).toEqual({
        routed: false,
      });
      expect(
        yield* open(article, [row], work, "work", () => [row], "tab-reading", [
          { profileId: "work", site: "example.edu" },
        ]),
      ).toEqual({ routed: false });
      expect(work.navigated).toEqual([]);
      expect(yield* open(article, [row], work, "work")).toEqual({ routed: true });
      expect(work.navigated).toHaveLength(1);
      const target = {
        threadId: ThreadId.make("thread-reading"),
        tabId: "tab-reading",
        url: article,
        universityProfileId: "work",
      };
      expect(takeUniversityRoute({ ...target, tabId: "another" }, row.accountId, 0)).toBe(false);
      expect(takeUniversityRoute(target, row.accountId, 0)).toBe(true);
      expect(takeUniversityRoute(target, row.accountId, 0)).toBe(false);
      const other = tab(article, { profile: "personal" });
      expect(
        yield* open(article, [university({ universityProfiles: "all" })], other, "personal"),
      ).toEqual({ routed: true });
    }),
);

describe("an article opened after the university session ended", () => {
  const IDP = "https://idp.example.edu";
  const expired = (patch: Partial<AccountSummary> = {}): AccountSummary => ({
    ...university({ sites: ["example.edu", IDP], username: "reader" }, "signed-out"),
    secrets: { password: { source: { type: "scient" } } },
    ...patch,
  });
  /** The person's tabs on the article, and the hidden tab Scient signs in to the university in. */
  const campus = (
    article: string,
    row: AccountSummary,
    options: { readonly renewAutomatically?: boolean; readonly slowMs?: number } = {},
  ) => {
    let current = row;
    let signedOutSites: ReadonlyArray<{ profileId: string; site: string }> = [];
    /** What happens while Scient asks its hidden browser for its status, before it opens a tab. */
    let meanwhile: Effect.Effect<void> = Effect.void;
    /** What happens as the hidden tab opens the link, as Scient submits, or as it clears a session. */
    const as: {
      opens?: () => void;
      submits?: () => void;
      clears?: () => void;
      clearFails?: boolean;
      reads?: () => void;
    } = {};
    let signedIn = false;
    /** Each username Scient typed, and whether its login was held then. */
    const typed: Array<{ readonly username: string; readonly held: boolean }> = [];
    let submitted = false;
    let at = article;
    const events: string[] = [];
    let opens = 0;
    const hidden = "tab-hidden";
    const broker = PreviewAutomationBroker.of({
      connect: () => Effect.succeed(Stream.empty),
      focusHost: () => Effect.void,
      respond: () => Effect.void,
      invoke: <A>(request: Parameters<PreviewAutomationBroker["Service"]["invoke"]>[0]) =>
        Effect.gen(function* () {
          const { operation } = request;
          const { expression = "", url } = request.input as { expression?: string; url?: string };
          if (operation === "status" && request.tabId === undefined) yield* meanwhile;
          if (operation === "open") {
            opens += 1;
            as.opens?.();
            if (options.slowMs) yield* Effect.sleep(options.slowMs);
          }
          if (request.tabId !== undefined && request.tabId !== hidden) {
            if (operation === "status")
              return { tabs: [{ tabId: request.tabId, profileId: "default" }] };
            if (operation === "navigate") events.push(`article via ${new URL(url!).pathname}`);
            if (operation !== "evaluate") return {};
            return expression === "location.href" ? at : { url: article, doi: null };
          }
          if (operation === "press" || operation === "click") {
            submitted = true;
            events.push("submitted");
            as.submits?.();
          }
          const username =
            operation === "accountType"
              ? ["reader", "colleague"].find((name) => JSON.stringify(request.input).includes(name))
              : undefined;
          if (username !== undefined) {
            const login = { ...row, details: { ...row.details, username } } as AccountSummary;
            const locked = (yield* accounts.signInAttempts).lockedKeys();
            typed.push({ username, held: locked.includes(attemptKeys([login])(login)) });
          }
          if (operation === "accountCookies") return [];
          if (operation === "accountClearCookies") {
            events.push("session cleared");
            as.clears?.();
            if (as.clearFails)
              return yield* new PreviewAutomationNoAvailableHostError({
                operation,
                environmentId: EnvironmentId.make("env-fixture"),
                threadId: ThreadId.make("thread-reading"),
              } as never);
          }
          if (operation !== "evaluate")
            return {
              available: true,
              tabId: hidden,
              url: submitted ? "https://www.nature.com/" : `${IDP}/login`,
              tabs: [{ tabId: hidden, url: `${IDP}/login`, profileId: "default" }],
            };
          return expression.includes("finalUrl")
            ? {
                finalUrl: submitted ? "https://www.nature.com/" : `${IDP}/login`,
                title: "",
                passwordField: !submitted,
                deniedText: false,
              }
            : {
                origin: submitted ? "https://www.nature.com" : IDP,
                username: submitted ? null : "#user",
                password: submitted ? null : "#password",
                otp: null,
                submit: submitted ? null : "button",
                challenge: null,
                signedIn: submitted,
              };
        }) as Effect.Effect<A, PreviewAutomationNoAvailableHostError>,
    });
    const fake = fakeAccounts({ accounts: [row], values: { password: "synthetic-password" } });
    const snapshot = () =>
      ({
        accounts: [current],
        profiles: [],
        agentAccess: true,
        renewAutomatically: options.renewAutomatically ?? true,
        signInFactors: { [row.accountId]: "none" },
      }) as unknown as AccountsSnapshot;
    const seen = (state: NonNullable<AccountSummary["signIn"]>["state"]) =>
      Effect.sync(
        () => void (current = { ...current, signIn: { state, at: "2026-12-22T00:00:00.000Z" } }),
      );
    const accounts = AccountsService.of({
      ...fake.service,
      snapshot: Effect.sync(() => {
        as.reads?.();
        return snapshot();
      }),
      renewAutomatically: Effect.succeed(options.renewAutomatically ?? true),
      signInFactors: Effect.succeed({ [row.accountId]: "none" }),
      signedOut: Effect.sync(() => signedOutSites),
      signOutSequence: Effect.sync(() => signedOutSites.length),
      signOutsSince: (sequence) => Effect.sync(() => signedOutSites.slice(sequence)),
      notSignedInSince: (_began, _profileId, sites) => Effect.sync(() => (signedIn ? [] : sites)),
      recordCheck: (_id, { state }, began) =>
        state === "signed-in" && began !== undefined && signedOutSites.length > began
          ? Effect.void
          : seen(state),
      recordUse: (entry) => (entry.signInOutcome === "signed-in" ? seen("signed-in") : Effect.void),
    });
    /** As the person's sign-in and a university's Sign out hold it. */
    const holdLogin = (effect: Effect.Effect<void>) =>
      Effect.flatMap(accounts.signInAttempts, (attempts) =>
        attempts.exclusive(attemptKeys([row])(row), effect),
      );
    const read = (tabId: string) =>
      Effect.suspend(() =>
        openThroughUniversity(
          {
            threadId: ThreadId.make("thread-reading"),
            tabId,
            profileId: BrowserProfileId.make("default"),
            url: article,
          },
          EnvironmentId.make("env-fixture"),
          snapshot(),
        ),
      ).pipe(
        Effect.provideService(PreviewAutomationBroker, broker),
        Effect.provideService(AccountsService, accounts),
      );
    return {
      events,
      opens: () => opens,
      read,
      row: () => current,
      as,
      typed,
      during: (effect: Effect.Effect<void>) => void (meanwhile = effect),
      edit: (next: AccountSummary) => void (current = next),
      /** The person signs in again in their own tab, which Accounts keeps on a row of its own. */
      signBackIn: () => void (signedIn = true),
      signOutOf: (site: string) => void (signedOutSites = [{ profileId: "default", site }]),
      holdLogin,
      /** The person signing in there themselves, for as long as `ms`. */
      personSignsIn: (ms: number) =>
        holdLogin(Effect.sleep(ms).pipe(Effect.andThen(seen("signed-in")))),
      leaveFor: (url: string) => void (at = url),
    };
  };

  it.effect("signs back in first, in a tab of its own, then brings the article in", () =>
    Effect.gen(function* () {
      const reader = campus("https://onlinelibrary.wiley.com/doi/10.1002/one", expired());
      const reading = yield* Effect.forkChild(reader.read("tab-reading"));
      yield* TestClock.adjust("40 seconds");
      // regression: an ended session left the article on its paywall until the person signed in.
      expect(yield* Fiber.join(reading)).toEqual({ routed: true });
      expect(reader.row().signIn?.state).toBe("signed-in");
      expect(reader.events).toEqual(["submitted", "article via /action/ssostart"]);
    }),
  );

  it.effect("signs in once for articles opened together", () =>
    Effect.gen(function* () {
      const alone = campus("https://www.nejm.org/doi/10.1056/alone", expired());
      yield* Effect.forkChild(alone.read("tab-one"));
      const reader = campus("https://www.tandfonline.com/doi/10.1080/two", expired());
      const reading = yield* Effect.forkChild(
        Effect.all([reader.read("tab-one"), reader.read("tab-two")], { concurrency: "unbounded" }),
      );
      yield* TestClock.adjust("40 seconds");
      yield* Fiber.join(reading);
      expect(reader.events.filter((event) => event === "submitted")).toHaveLength(1);
      // The second article finds it signed in, without a visit of its own.
      expect(alone.opens()).toBeGreaterThan(0);
      expect(reader.opens()).toBe(alone.opens());
    }),
  );

  it.effect("never signs in where the person or the login's own state says not to", () =>
    Effect.gen(function* () {
      const article = "https://ascopubs.org/doi/10.1200/three";
      const at = "2026-11-02T00:00:00.000Z";
      const row = expired();
      for (const [kept, options] of [
        [expired({ signIn: { state: "signed-out", at, by: "action" } }), {}],
        [expired({ signIn: { state: "password-rejected", at } }), {}],
        [expired({ secrets: {} }), {}],
        [expired({ controls: { ...row.controls, access: "off" } }), {}],
        [expired({ details: { ...row.details, oneSession: true } as never }), {}],
        [row, { renewAutomatically: false }],
      ] as const) {
        const reader = campus(article, kept, options);
        expect(yield* reader.read("tab-reading")).toEqual({ routed: false });
        expect([reader.events, reader.opens()]).toEqual([[], 0]);
      }
      // The same article, where nothing says no.
      const reading = yield* Effect.forkChild(campus(article, row).read("tab-reading"));
      yield* TestClock.adjust("40 seconds");
      expect(yield* Fiber.join(reading)).toEqual({ routed: true });
    }),
  );

  it.effect("opens nothing once the person signed out of the site, even as it starts", () =>
    Effect.gen(function* () {
      const reader = campus("https://rupress.org/doi/10.1084/out", expired());
      reader.during(Effect.sync(() => reader.signOutOf("example.edu")));
      expect(yield* reader.read("tab-reading")).toEqual({ routed: false });
      // regression: the hidden visit could bring the session back through single sign-on.
      expect([reader.events, reader.opens()]).toEqual([[], 0]);
      expect(reader.row().signIn?.state).toBe("signed-out");
    }),
  );

  it.effect("a sign-out while it runs stands, and takes the late session with it", () =>
    Effect.gen(function* () {
      for (const [article, moment] of [
        ["https://www.sciencedirect.com/science/article/pii/open", "opens"],
        ["https://rupress.org/doi/10.1084/submit", "submits"],
      ] as const) {
        const reader = campus(article, expired());
        reader.as[moment] = () => reader.signOutOf("example.edu");
        const reading = yield* Effect.forkChild(reader.read("tab-reading"));
        yield* TestClock.adjust("60 seconds");
        expect(yield* Fiber.join(reading)).toEqual({ routed: false });
        // regression: the look after a submit recorded success over it, and a visit under way
        // kept the session the university's answer left.
        expect(reader.row().signIn?.state).toBe("signed-out");
        expect(reader.events).toContain("session cleared");
        expect(reader.events.filter((event) => event.startsWith("article"))).toEqual([]);
      }
    }),
  );

  it.effect("never clears the session of someone who signed back in meanwhile", () =>
    Effect.gen(function* () {
      for (const [id, moment, clearFails] of [
        ["opens", "opens", false],
        ["opens-retry", "opens", true],
        ["submits", "submits", false],
        ["submits-retry", "submits", true],
      ] as const) {
        const row = expired();
        const proxyUrl = "https://ezproxy.example.edu/login?url={url}";
        const reader = campus(`https://${id}.back.example.org/article/1`, {
          ...row,
          details: { ...row.details, proxyUrl } as never,
        });
        reader.as[moment] = () => reader.signOutOf("example.edu");
        reader.as.clears = () => reader.signBackIn();
        reader.as.clearFails = clearFails;
        const reading = yield* Effect.forkChild(reader.read("tab-reading"));
        yield* TestClock.adjust("60 seconds");
        yield* Fiber.join(reading);
        // regression: the second clear, or a failed one's retry, ran whatever had happened since.
        expect([id, reader.events.filter((event) => event === "session cleared")]).toEqual([
          id,
          ["session cleared"],
        ]);
      }
    }),
  );

  it.effect("types only for the login it holds, whenever the account becomes another one", () =>
    Effect.gen(function* () {
      const row = expired();
      const renamed = {
        ...row,
        details: { ...row.details, username: "colleague" },
      } as AccountSummary;
      const attempt = Effect.fnUntraced(function* (renameAt: number) {
        const each = campus(`https://www.tandfonline.com/doi/10.1080/renamed-${renameAt}`, row);
        let reads = 0;
        each.as.reads = () => {
          reads += 1;
          if (reads === renameAt) each.edit(renamed);
        };
        // Past the journal's memory of the attempt before.
        yield* TestClock.adjust("7 hours");
        const reading = yield* Effect.forkChild(each.read("tab-reading"));
        yield* TestClock.adjust("60 seconds");
        yield* Fiber.join(reading);
        return { reads, typed: each.typed };
      });
      const whole = yield* attempt(0);
      expect(whole.typed).toEqual([{ username: "reader", held: true }]);
      // Renamed at every read of the account in turn, the one it would sign in from included.
      for (let at = 1; at <= whole.reads; at += 1) {
        const { typed } = yield* attempt(at);
        // regression: it held the old login while signing in to the new one, beside anyone there.
        expect([at, typed.filter(({ held }) => !held)]).toEqual([at, []]);
      }
    }),
  );

  it.effect("waits for the person's own sign-in there, and holds up no other university", () =>
    Effect.gen(function* () {
      const reader = campus("https://www.jstor.org/stable/1", expired());
      yield* Effect.forkChild(reader.personSignsIn(30_000), { startImmediately: true });
      const reading = yield* Effect.forkChild(reader.read("tab-reading"));
      yield* TestClock.adjust("5 seconds");
      // regression: Scient waited behind that sign-in with every other look waiting behind it.
      const elsewhere = campus("https://link.springer.com/article/10.1007/other", expired());
      const other = yield* Effect.forkChild(elsewhere.read("tab-other"));
      yield* TestClock.adjust("20 seconds");
      expect(yield* Fiber.join(other)).toEqual({ routed: true });
      expect(reader.events).toEqual([]);
      yield* TestClock.adjust("20 seconds");
      expect(yield* Fiber.join(reading)).toEqual({ routed: true });
      // Their session is the one used: Scient visited and submitted nothing.
      expect([reader.events, reader.opens()]).toEqual([["article via /start"], 0]);
    }),
  );

  it.effect("the person's sign-in or sign-out never lands in the middle of Scient's", () =>
    Effect.gen(function* () {
      const reader = campus("https://ieeexplore.ieee.org/document/1", expired());
      let meanwhile = "";
      reader.during(
        Effect.suspend(() => {
          reader.during(Effect.void);
          return reader
            .holdLogin(Effect.sync(() => void (meanwhile = reader.row().signIn!.state)))
            .pipe(Effect.forkDetach({ startImmediately: true }), Effect.asVoid);
        }),
      );
      const reading = yield* Effect.forkChild(reader.read("tab-reading"));
      yield* TestClock.adjust("40 seconds");
      expect(yield* Fiber.join(reading)).toEqual({ routed: true });
      // The login goes to whoever waited for it.
      yield* TestClock.adjust("1 second");
      // regression: one that failed at once let go before Scient went on to submit.
      expect(meanwhile).toBe("signed-in");
    }),
  );

  it.effect("follows no attempt made while its article waited with one of its own", () =>
    Effect.gen(function* () {
      const first = campus("https://www.thelancet.com/article/first", expired(), {
        slowMs: 10_000,
      });
      yield* Effect.forkChild(first.read("tab-first"));
      yield* TestClock.adjust("1 second");
      const reader = campus("https://www.cell.com/article/second", expired());
      const reading = yield* Effect.forkChild(reader.read("tab-reading"));
      yield* TestClock.adjust("1 second");
      // The person's sign-in opened and failed, with nothing to say of the login.
      yield* reader.holdLogin(Effect.void);
      yield* TestClock.adjust("50 seconds");
      expect(yield* Fiber.join(reading)).toEqual({ routed: false });
      expect([reader.events, reader.opens()]).toEqual([[], 0]);
    }),
  );

  it.effect("never sends an article through a library link changed meanwhile", () =>
    Effect.gen(function* () {
      const link = (host: string) => {
        const row = expired();
        return {
          ...row,
          details: { ...row.details, proxyUrl: `https://${host}/login?url={url}` },
        } as AccountSummary;
      };
      const article = "https://journal.edited.example.org/article/1";
      const reader = campus(article, link("old.example.edu"));
      reader.during(Effect.sync(() => reader.edit(link("new.example.edu"))));
      const reading = yield* Effect.forkChild(reader.read("tab-reading"));
      yield* TestClock.adjust("60 seconds");
      // regression: it signed in to the new address and sent the article to the old one.
      expect(yield* Fiber.join(reading)).toEqual({ routed: false });
      expect(reader.events).toEqual(["submitted"]);
      const kept = campus(article, link("old.example.edu"));
      const again = yield* Effect.forkChild(kept.read("tab-reading"));
      yield* TestClock.adjust("60 seconds");
      expect(yield* Fiber.join(again)).toEqual({ routed: true });
    }),
  );

  it.effect("leaves an article alone once it was left, or read for a minute", () =>
    Effect.gen(function* () {
      const left = campus("https://journals.asm.org/doi/10.1128/left", expired(), {
        slowMs: 5_000,
      });
      const leaving = yield* Effect.forkChild(left.read("tab-reading"));
      yield* TestClock.adjust("2 seconds");
      left.leaveFor("https://journals.asm.org/");
      yield* TestClock.adjust("40 seconds");
      expect(yield* Fiber.join(leaving)).toEqual({ routed: false });
      expect(left.events).toEqual(["submitted"]);
      const slow = campus("https://pubs.rsna.org/doi/10.1148/slow", expired(), {
        slowMs: 70_000,
      });
      const reading = yield* Effect.forkChild(slow.read("tab-reading"));
      yield* TestClock.adjust("61 seconds");
      expect(yield* Fiber.join(reading)).toEqual({ routed: false });
      // The sign-in itself goes on, for the next article.
      yield* TestClock.adjust("5 minutes");
      expect(slow.row().signIn?.state).toBe("signed-in");
      expect(slow.events).not.toContain("article via /action/ssostart");
    }),
  );
});
