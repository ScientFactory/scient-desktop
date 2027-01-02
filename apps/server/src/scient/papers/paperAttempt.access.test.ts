import {
  AccountsError,
  AccountId,
  type AccountSummary,
  type AccountTarget,
  type PaperItem,
} from "@t3tools/contracts/scient/accounts";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";
import { PreviewAutomationBroker } from "../../mcp/PreviewAutomationBroker.ts";
import { AgentInvocationContext } from "../operations/AgentInvocationContext.ts";
import { AccountsService } from "../accounts/AccountsService.ts";
import { fakeAccounts } from "../accounts/Accounts.testkit.ts";
import type * as PaperFetch from "./paperFetch.ts";
import type * as PaperLookup from "./paperLookup.ts";
import type * as PaperRoutes from "./paperRoutes.ts";
import { clearHolds, fetchOnePaper, type PaperRequester } from "./paperAttempt.ts";

const session = vi.hoisted(() => ({ checks: 0, valid: false }));
vi.mock("../accounts/checkAccounts.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../accounts/checkAccounts.ts")>();
  return {
    ...actual,
    checkAccounts: ({ accountId }: { accountId: AccountId }) =>
      Effect.sync(() => {
        session.checks++;
        return { checked: 1, verified: session.valid ? accountId : undefined };
      }),
  };
});

const opened = vi.hoisted(() => [] as Array<{ url: string; profileId: string }>);
const prompt = vi.hoisted(() => ({ active: false, renewalOff: false }));
/** Runs as each page opens, before it answers. */
const onOpen = vi.hoisted(() => ({ current: undefined as ((url: string) => void) | undefined }));
/** Each fallback the attempt budget is asked for: the route that would give it up. */
const fallbacks = vi.hoisted(() => [] as Array<string>);
/** The scope each sign-in handoff was shown for. */
const handoffs = vi.hoisted(() => [] as Array<{ threadId: string; runId?: string | undefined }>);

vi.mock("./paperRoutes.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof PaperRoutes>();
  const { sync } = await import("effect/Effect");
  const takeFallback: typeof actual.takeFallback = (original) =>
    sync(() => {
      fallbacks.push(original.url);
      return true;
    });
  return { ...actual, takeFallback };
});

// vi.mock factories are hoisted above this file's imports, so they import what they use.
/** Each journal answers with a paywall at its own address, and the PDF through a university. */
vi.mock("./paperFetch.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof PaperFetch>();
  const { succeed } = await import("effect/Effect");
  const { paperHandoffShown } = await import("./paperRouteDeadline.ts");
  const fetchFromPage: typeof actual.fetchFromPage = ({
    url,
    profileId,
    passive,
    caller,
    afterSignIn,
  }) => {
    // A sign-in that shows its person a handoff, who finishes it in two and a half minutes.
    if (url.includes("handoff"))
      return Effect.gen(function* () {
        handoffs.push({ threadId: caller.scope.threadId, runId: caller.scope.runId });
        yield* paperHandoffShown();
        yield* Effect.sleep("150 seconds");
        if (afterSignIn && !(yield* afterSignIn))
          return {
            status: "no-access" as const,
            reason: "sign-in" as const,
            profileId,
            openUrl: url,
            message: "Access changed.",
          };
        return { status: "saved" as const, bytes: new Uint8Array([1]) };
      });
    if (url.includes("shared-login")) {
      if (passive) return succeed({ status: "saved" as const, bytes: new Uint8Array([1]) });
      caller.onBusy?.(Effect.sleep("20 seconds"));
      return succeed({
        status: "needs-sign-in",
        reason: "sign-in",
        message: "Already signing in",
        openUrl: url,
        profileId,
      });
    }
    if (url.includes("route-down") && !url.includes("openathens"))
      return Effect.fail(
        new AccountsError({ reason: "unavailable", message: "Page unavailable." }),
      );
    opened.push({ url, profileId });
    onOpen.current?.(url);
    // The university's address is lost on the way; the publisher's own page still answers.
    if (url.includes("university-down") && url.includes("openathens.net/redirector/huji"))
      return Effect.fail(
        new AccountsError({ reason: "unavailable", message: "Page unavailable." }),
      );
    if (url.includes("university-down-refused"))
      return succeed({
        status: "blocked",
        reason: "refused",
        message: "Refused",
        openUrl: url,
        profileId,
      });
    if (url.includes("registered-refused.pdf"))
      return succeed({
        status: "blocked",
        reason: "refused",
        message: "Refused",
        openUrl: url,
        profileId,
      });
    if (url.includes("registered-sold.pdf"))
      return succeed({
        status: "no-access",
        reason: "paywall",
        message: "Paywall",
        openUrl: url,
        profileId,
      });
    // The publisher refuses while another attempt signs in; then only the university is lost.
    if (url.includes("busy-then-lost")) {
      if (url.includes("openathens")) {
        if (passive)
          return Effect.fail(
            new AccountsError({ reason: "unavailable", message: "Page unavailable." }),
          );
        caller.onBusy?.(Effect.sleep("20 seconds"));
      }
      return succeed({
        ...(url.includes("openathens")
          ? { status: "needs-sign-in" as const, reason: "sign-in" as const }
          : passive
            ? { status: "no-access" as const, reason: "paywall" as const }
            : { status: "blocked" as const, reason: "refused" as const }),
        message: "Stopped",
        openUrl: url,
        profileId,
      });
    }
    if (url.includes("verified-session") && profileId === "work")
      return succeed({ status: "saved", bytes: new Uint8Array([1]) });
    if (url.includes("registered-check.pdf"))
      return succeed({
        status: "blocked",
        reason: "bot-check",
        profileId,
        message: "Check",
        openUrl: url,
      });
    if (
      url.includes("session-confirm") &&
      url.includes("openathens") &&
      (!session.checks || (url.includes("persistent") && passive))
    )
      return succeed({
        status: "needs-sign-in",
        reason: "sign-in",
        message: "Choose login",
        universityPrompt: university.accountId,
        openUrl: url,
        profileId,
      });
    if (
      url.includes("registered.pdf") ||
      (url.includes("session-confirm") && url.includes("openathens"))
    ) {
      return Effect.sync(() => {
        expect(passive).toBe(true);
        if (url.includes("session-confirm-sale"))
          return {
            status: "no-access" as const,
            reason: "paywall" as const,
            message: "Paywall",
            openUrl: url,
            profileId,
          };
        return { status: "saved" as const, bytes: new Uint8Array([1]) };
      });
    }
    if (url.includes("second-article") && !url.includes("openathens"))
      return succeed({ status: "saved", bytes: new Uint8Array([1]) });
    if (url.includes("article-miss") || url.includes("second-article"))
      return succeed({
        status: "no-access",
        reason: "unclear",
        message: "Missing",
        openUrl: url,
        profileId,
      });
    return succeed(
      prompt.active && url.includes("openathens")
        ? {
            status: "needs-sign-in" as const,
            reason: "sign-in" as const,
            message: "Sign in",
            ...(prompt.renewalOff
              ? { signInAccountId: university.accountId, signInBlock: "renewal-off" as const }
              : {}),
            openUrl: url,
            profileId,
          }
        : url.includes("openathens") && !url.includes("paywalled.edu")
          ? { status: "saved" as const, bytes: new Uint8Array([1]) }
          : {
              status: "no-access" as const,
              reason: "paywall" as const,
              message: "Paywall.",
              openUrl: url,
              profileId,
            },
    );
  };
  return { ...actual, fetchFromPage, defaultPaperProfile: succeed("main") };
});

vi.mock("./paperLookup.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof PaperLookup>();
  const { succeed } = await import("effect/Effect");
  return {
    ...actual,
    lookUpPaper: (asked: { readonly doi?: string; readonly url?: string }) =>
      succeed({
        doi: asked.doi,
        landingUrl: `https://doi.org/${asked.doi}`,
        articleUrl: asked.url ?? `https://${asked.doi?.replace("/", ".")}.example.org/article`,
        openAccess:
          asked.doi?.endsWith("free-missing-handle") || asked.doi?.endsWith("shared-login-free")
            ? [{ pdfUrl: "https://repo.example/paper.pdf", version: "accepted" }]
            : [],
      }),
    openAccessPdf: () => succeed(new Uint8Array([1, 2, 3])),
    registeredPdf: (doi: string) =>
      succeed(
        doi.includes("registered-check")
          ? "https://check.example.org/registered-check.pdf"
          : doi.endsWith("article-miss")
            ? "https://registered.example.org/registered.pdf"
            : doi.includes("alternate-refused")
              ? "https://registry.example.org/university-down/registered-refused.pdf"
              : doi.includes("alternate-lost")
                ? "https://registry.example.org/university-down/article.pdf"
                : doi.includes("alternate-sold")
                  ? "https://registry.example.org/registered-sold.pdf"
                  : undefined,
      ),
    articleAddress: (doi: string) =>
      succeed(
        doi.endsWith("missing-handle")
          ? null
          : doi.includes("registered-check")
            ? "https://check.example.org/" + doi
            : doi.includes("session-confirm")
              ? "https://" + doi.slice(8) + ".example.org/" + doi
              : doi.includes("registered-article")
                ? "https://registered.example.org/" + doi
                : doi.includes("-article")
                  ? "https://same.example.org/" + doi
                  : doi.startsWith("10.1010/")
                    ? "https://www.nature.com/articles/" + doi.slice(8)
                    : undefined,
      ),
  };
});

vi.mock("../sources/researchKeys.ts", async () => {
  const { succeed } = await import("effect/Effect");
  return { readResearchKeys: () => succeed({}) };
});

const university = {
  accountId: AccountId.make("acc_university_fixture"),
  name: "Hebrew University",
  details: {
    kind: "website",
    sites: ["huji.ac.il"],
    profileId: "work",
    institution: {
      name: "Hebrew University",
      entityId: "https://idp.openathens.net/huji",
      domain: "huji.ac.il",
    },
  },
} as unknown as AccountSummary;

/** A conversation per paper: decisions are reused for a minute per conversation. */
const agent = (doi: string): PaperRequester => ({
  environmentId: EnvironmentId.make("env-fixture"),
  threadId: ThreadId.make(`thread-${doi}`),
  browser: true,
});

/** One paper, as an agent's request, with the university connected after it asked. */
const fetchAs = (
  doi: string,
  refused: (
    target: AccountTarget,
    scope: { readonly scheduledTaskId?: string | undefined },
  ) => boolean,
  requester = agent(doi),
  accounts: ReadonlyArray<AccountSummary> = [university],
  later = true,
  agentAccess = true,
  needed?: PaperItem["needed"],
  url?: string,
) =>
  Effect.gen(function* () {
    opened.length = 0;
    // Long after any earlier failure at the publisher, so its own page is tried first.
    if (later) yield* TestClock.adjust("2 hours");
    const fake = fakeAccounts({ accounts: [...accounts], agentAccess });
    const fiber = yield* fetchOnePaper(
      { doi, ...(url ? { url } : {}), ...(needed ? { needed } : {}) },
      requester,
      () =>
        doi.endsWith("/saved-missing-handle")
          ? Effect.succeed({ path: "papers/prior.pdf", version: "published" as const })
          : Effect.undefined,
    ).pipe(
      Effect.provideService(AccountsService, {
        ...fake.service,
        authorizeUse: (scope, target) =>
          refused(target, scope)
            ? Effect.fail(new AccountsError({ reason: "denied", message: "Permission changed" }))
            : Effect.void,
        authorize: (scope, target) =>
          Effect.succeed(
            refused(target, scope)
              ? ({ decision: "denied", reason: "declined" } as const)
              : ({ decision: "allowed" } as const),
          ),
      }),
      // The page, the lookup and the files are stubbed above; these only satisfy the types.
      Effect.provideService(AgentInvocationContext, {} as never),
      Effect.provideService(PreviewAutomationBroker, {} as never),
      Effect.provideService(HttpClient.HttpClient, {} as never),
      Effect.provideService(FileSystem.FileSystem, {} as never),
      Effect.forkChild,
    );
    // Publishers are paced at a reader's speed.
    for (let turn = 0; turn < 8; turn += 1) yield* TestClock.adjust("20 seconds");
    return { outcome: yield* Fiber.join(fiber), opened: [...opened], checks: fake.checks };
  });

it.effect("asks for a pinned scheduled task's run, so its pin decides the university", () =>
  Effect.gen(function* () {
    // Accounts refuses anything but the pinned sign-in to that task's run.
    const { outcome } = yield* fetchAs(
      "10.1/pinned-run",
      (target, scope) => target.type === "account" && scope.scheduledTaskId === "task:hours",
      { ...agent("10.1/pinned-run"), scheduledTaskId: "task:hours" },
    );
    // regression: a paper fetched for a pinned run went through another sign-in.
    expect(outcome).toMatchObject({ state: "needs-you", needed: { kind: "access" } });
  }),
);

it.effect.each(["account", "profile"])(
  "rechecks the scheduled task's %s pin after waiting for its turn at the publisher",
  (kind) =>
    Effect.gen(function* () {
      const doi = "10.1/repinned-" + kind;
      let repinned = false;
      // Access settings and task id stay unchanged. Only the task's selected target changes.
      onOpen.current = () => {
        repinned = true;
      };
      const result = yield* fetchAs(
        doi,
        (target, scope) => repinned && target.type === kind && scope.scheduledTaskId === "task:pin",
        { ...agent(doi), scheduledTaskId: "task:pin" },
      ).pipe(Effect.ensuring(Effect.sync(() => void (onOpen.current = undefined))));
      expect(result.opened).toHaveLength(1);
      expect(result.opened[0]!.url).not.toContain("openathens");
      expect(result.outcome).toMatchObject({ state: "needs-you", needed: { kind: "access" } });
    }),
);

it.effect("skips a university the conversation may not use, and says so", () =>
  Effect.gen(function* () {
    const account = yield* fetchAs("10.1/account-off", (target) => target.type === "account");
    expect(account.outcome).toMatchObject({
      state: "needs-you",
      needed: { kind: "access", site: "Hebrew University" },
    });
    expect(account.opened.map(({ url }) => url).join()).not.toContain("openathens");
    // Its profile closed to the conversation: the publisher opens in the default profile instead.
    const profile = yield* fetchAs(
      "10.1/profile-off",
      (target) => target.type === "profile" && target.profileId === "work",
    );
    expect(profile.outcome).toMatchObject({ needed: { kind: "access" } });
    expect(profile.opened.map(({ profileId }) => profileId)).toEqual(["main"]);
  }),
);

it.effect("decides again as soon as the university's access changes, not a minute later", () =>
  Effect.gen(function* () {
    const requester = agent("10.1/changed");
    const changing = {
      ...university,
      controls: { access: "allowed", scope: { type: "all-projects" } },
    };
    const refused = (target: AccountTarget) =>
      target.type === "account" && changing.controls.access === "off";
    const first = yield* fetchAs("10.1/changed-first", refused, requester, [changing as never]);
    expect(first.outcome).toMatchObject({ state: "saved", route: "university" });
    // Turned off in Settings right after: the next paper of the same conversation doesn't use it.
    changing.controls = { ...changing.controls, access: "off" };
    const next = yield* fetchAs(
      "10.1/changed-next",
      refused,
      requester,
      [changing as never],
      false,
    );
    expect(next.opened.map(({ url }) => url).join()).not.toContain("openathens");
    expect(next.outcome).toMatchObject({ needed: { kind: "access" } });
  }),
);

it.effect("stops at once when the user turns agents' access off, default profiles included", () =>
  Effect.gen(function* () {
    const requester = agent("10.1/switched");
    const on = { value: true };
    const refused = () => !on.value;
    yield* fetchAs("10.1/switched-first", refused, requester);
    on.value = false;
    const next = yield* fetchAs(
      "10.1/switched-next",
      refused,
      requester,
      [university],
      false,
      false,
    );
    expect(next.opened).toEqual([]);
  }),
);

it.effect("resumes a terms gate in its profile, but never after that profile is denied", () =>
  Effect.gen(function* () {
    clearHolds();
    fallbacks.length = 0;
    const other = {
      ...university,
      accountId: AccountId.make("acc_other_university"),
      details: { ...university.details, profileId: "other" },
    } as AccountSummary;
    const needed = { kind: "terms" as const, site: "ai.nejm.org", profileId: "work" };
    const first = yield* fetchAs(
      "10.1/terms-profile",
      () => false,
      undefined,
      [other, university],
      true,
      true,
      needed,
    );
    expect(first.outcome).toMatchObject({ state: "saved", route: "university" });
    expect(first.opened.map(({ profileId }) => profileId)).toEqual(["work", "work"]);
    // The other profile's routes never ran, so nothing was charged as a fallback.
    expect(fallbacks).toEqual([]);
    const denied = yield* fetchAs(
      "10.1/terms-denied",
      (target) => target.type === "profile" && target.profileId === "work",
      undefined,
      [other, university],
      true,
      true,
      needed,
    );
    expect(denied.outcome.state).not.toBe("saved");
    expect(denied.opened).toEqual([]);
  }),
);

it.effect("reaches a university the conversation may use behind two it may not", () =>
  Effect.gen(function* () {
    const other = (id: string, domain: string, at: string) =>
      ({
        ...university,
        accountId: AccountId.make(id),
        name: domain,
        details: {
          kind: "website",
          sites: [domain],
          profileId: "work",
          institution: { name: domain, entityId: `https://idp.${domain}/shibboleth`, domain },
        },
        signIn: { state: "signed-in", at },
      }) as unknown as AccountSummary;
    // Signed in more recently, so they rank first, but this conversation may use neither.
    const first = other("acc_first_univ", "first.edu", "2026-11-25T00:00:00.000Z");
    const second = other("acc_second_univ", "second.edu", "2026-11-24T00:00:00.000Z");
    const { outcome } = yield* fetchAs(
      "10.1/third-allowed",
      (target) =>
        target.type === "account" &&
        (target.accountId === first.accountId || target.accountId === second.accountId),
      undefined,
      [first, second, university],
    );
    expect(outcome).toMatchObject({ state: "saved", route: "university" });
  }),
);

it.effect("says a university was turned off when that happens while the paper waits its turn", () =>
  Effect.gen(function* () {
    const changing = {
      ...university,
      controls: { access: "allowed", scope: { type: "all-projects" } },
    };
    // Allowed when the paper starts; Off by the time its turn comes.
    const refused = (target: AccountTarget) => {
      if (target.type !== "account") return false;
      const off = changing.controls.access === "off";
      changing.controls = { ...changing.controls, access: "off" };
      return off;
    };
    const { outcome } = yield* fetchAs("10.1/withdrawn", refused, undefined, [changing as never]);
    expect(outcome).toMatchObject({ needed: { kind: "access", site: "Hebrew University" } });
  }),
);

it.effect("never opens a university the person signed out of while the paper waited its turn", () =>
  Effect.gen(function* () {
    const leaving = { ...university } as AccountSummary & { signIn?: AccountSummary["signIn"] };
    // Usable when the paper starts; the person signs out while the publisher's own page loads.
    onOpen.current = () => {
      leaving.signIn = { state: "signed-out", at: "2026-11-26T00:00:00.000Z", by: "action" };
    };
    const { outcome, opened } = yield* fetchAs("10.1/signed-out", () => false, undefined, [
      leaving,
    ]).pipe(Effect.ensuring(Effect.sync(() => void (onOpen.current = undefined))));
    expect(opened.map(({ url }) => url).join()).not.toContain("openathens");
    expect(outcome.state).not.toBe("saved");
  }),
);

it.effect("never charges a fallback for a university turned off while the paper waited", () =>
  Effect.gen(function* () {
    clearHolds();
    fallbacks.length = 0;
    const library = {
      ...university,
      accountId: AccountId.make("acc_library_first"),
      name: "First university",
      details: {
        kind: "website",
        sites: ["paywalled.edu"],
        profileId: "work",
        institution: {
          name: "First university",
          entityId: "https://idp.openathens.net/paywalled",
          domain: "paywalled.edu",
        },
      },
      signIn: { state: "signed-in", at: "2026-11-25T00:00:00.000Z" },
      controls: { access: "allowed", scope: { type: "all-projects" } },
    } as unknown as AccountSummary;
    const second = {
      ...university,
      controls: { access: "allowed", scope: { type: "all-projects" } },
    } as unknown as AccountSummary & { controls: { access: string } };
    // The first university's paywall is met; meanwhile the second is turned off.
    onOpen.current = (url) => {
      if (url.includes("paywalled.edu"))
        second.controls = { ...second.controls, access: "off" } as never;
    };
    const refused = (target: AccountTarget) =>
      target.type === "account" &&
      target.accountId === second.accountId &&
      second.controls.access === "off";
    yield* fetchAs("10.1/no-charge", refused, undefined, [library, second]).pipe(
      Effect.ensuring(Effect.sync(() => void (onOpen.current = undefined))),
    );
    expect(fallbacks).toEqual([]);
  }),
);

it.effect("keeps a publisher sign-in local to one paper and tries the next publisher", () =>
  Effect.gen(function* () {
    clearHolds();
    const connected = [
      { ...university, signIn: { state: "signed-in" as const, at: "2026-12-01T00:00:00.000Z" } },
    ];
    prompt.active = true;
    try {
      const first = yield* fetchAs("10.1/asks", () => false, undefined, connected);
      expect(first.checks).toEqual([]);
      expect(first.outcome).toMatchObject({
        state: "no-access",
        message: expect.stringContaining("verify access"),
      });
      prompt.active = false;
      const next = yield* fetchAs("10.1/other-journal", () => false, undefined, connected);
      expect(next.checks).toEqual([]);
      expect(next.outcome).toMatchObject({ state: "saved", route: "university" });
    } finally {
      prompt.active = false;
      clearHolds();
    }
  }),
);

it.effect("one confirmed expired university session holds subsequent papers until sign-in", () =>
  Effect.gen(function* () {
    clearHolds();
    const expired = [
      {
        ...university,
        signIn: {
          state: "signed-out" as const,
          at: "2026-12-01T00:00:00.000Z",
          by: "look" as const,
        },
      },
    ];
    prompt.active = true;
    try {
      const first = yield* fetchAs("10.1/expired", () => false, undefined, expired);
      const need = {
        state: "needs-you",
        needed: { kind: "sign-in", accountId: university.accountId },
      };
      expect(first.outcome).toMatchObject(need);
      prompt.active = false;
      const next = yield* fetchAs("10.1/blocked", () => false, undefined, expired);
      expect(next.outcome).toMatchObject(need);
      expect(next.opened.some(({ url }) => url.includes("openathens"))).toBe(false);
      clearHolds(university.accountId);
      expect((yield* fetchAs("10.1/continued", () => false)).outcome.state).toBe("saved");
    } finally {
      prompt.active = false;
      clearHolds();
    }
  }),
);

it.effect(
  "waits for an identified university when renewal is off despite an old signed-in state",
  () =>
    Effect.gen(function* () {
      clearHolds();
      prompt.active = true;
      prompt.renewalOff = true;
      try {
        const { outcome } = yield* fetchAs("10.1/renewal-off", () => false, undefined, [
          { ...university, signIn: { state: "signed-in", at: "2026-12-01T00:00:00.000Z" } },
        ]);
        expect(outcome).toMatchObject({
          state: "needs-you",
          needed: { kind: "sign-in", accountId: university.accountId },
        });
      } finally {
        prompt.active = false;
        prompt.renewalOff = false;
        clearHolds();
      }
    }),
);

it.effect(
  "a missing handle still allows a saved copy or a free manuscript without the browser",
  () =>
    Effect.gen(function* () {
      for (const [prefix, route] of [
        ["saved", "saved-before"],
        ["free", "open-access"],
      ] as const) {
        const result = yield* fetchAs("10.1000/" + prefix + "-missing-handle", () => false);
        expect(result.outcome).toMatchObject({ state: "saved", route });
        expect(result.opened).toEqual([]);
      }
    }),
);

it.effect("an unregistered DOI ends without a browser or a user verification request", () =>
  Effect.gen(function* () {
    const result = yield* fetchAs("10.1000/missing-handle", () => false);
    expect(result.outcome).toMatchObject({ state: "not-found" });
    expect(result.opened).toEqual([]);
  }),
);

it.effect("Library and agent DOI links reach the publisher in the university's Main profile", () =>
  Effect.gen(function* () {
    const unassigned = {
      ...university,
      details: { ...university.details, profileId: undefined },
    } as AccountSummary;
    for (const host of ["doi.org", "dx.doi.org"]) {
      const doi = "10.1010/" + host;
      const requester =
        host === "doi.org"
          ? { environmentId: agent(doi).environmentId, browser: true }
          : agent(doi);
      const result = yield* fetchAs(
        doi,
        () => false,
        requester,
        [unassigned],
        true,
        true,
        undefined,
        "https://" + host + "/" + doi,
      );
      expect(result.outcome).toMatchObject({ state: "saved", route: "university" });
      expect(result.opened.every((step) => step.profileId === "default")).toBe(true);
      expect(result.opened.some((step) => step.url.includes("www.nature.com"))).toBe(true);
    }
  }),
);

it.effect("reaching a working second subscription does not spend a credential retry", () =>
  Effect.gen(function* () {
    const other = {
      ...university,
      accountId: AccountId.make("acc_unavailable_first"),
      details: {
        kind: "website",
        sites: ["paywalled.edu"],
        profileId: "work",
        institution: {
          name: "A",
          entityId: "https://idp.openathens.net/paywalled",
          domain: "paywalled.edu",
        },
      },
      signIn: { state: "signed-in", at: "2026-11-25T00:00:00.000Z" },
    } as AccountSummary;
    fallbacks.length = 0;
    for (const i of [1, 2, 3]) {
      const doi = "10.1/multiple" + i;
      const result = yield* fetchAs(doi, () => false, agent(doi), [other, university]);
      expect(result.opened.some((step) => step.url.includes("paywalled.edu"))).toBe(true);
      expect(result.outcome).toMatchObject({ state: "saved", route: "university" });
    }
    expect(fallbacks).toEqual([]);
  }),
);

it.effect(
  "asks to sign back in instead of connecting a new university after deliberate sign-out",
  () =>
    Effect.gen(function* () {
      const row = {
        ...university,
        signIn: {
          state: "signed-out" as const,
          at: "2026-11-12T00:00:00.000Z",
          by: "action" as const,
        },
      };
      const result = yield* fetchAs("10.1/explicit", () => false, undefined, [row]);
      expect(result.opened.every((step) => !step.url.includes("openathens"))).toBe(true);
      expect(result.outcome).toMatchObject({
        state: "needs-you",
        needed: { kind: "sign-in", accountId: row.accountId },
      });
    }),
);

it.effect("an unavailable publisher tab still allows the university route", () =>
  Effect.gen(function* () {
    const result = yield* fetchAs("10.1/route-down", () => false);
    expect(result.outcome).toMatchObject({ state: "saved", route: "university" });
  }),
);

it.effect("a fresh university check releases the article without another saved login", () =>
  Effect.gen(function* () {
    clearHolds();
    session.checks = 0;
    session.valid = true;
    try {
      const row = {
        ...university,
        signIn: { state: "signed-in" as const, at: "2026-01-01T00:00:00.000Z" },
      };
      const result = yield* fetchAs("10.1010/session-confirm", () => false, undefined, [row]);
      expect(result.outcome).toMatchObject({ state: "saved", route: "university" });
      expect(session.checks).toBe(1);
    } finally {
      clearHolds();
      session.valid = false;
      session.checks = 0;
    }
  }),
);

it.effect("a university prompt still waits when a fresh check cannot confirm the session", () =>
  Effect.gen(function* () {
    clearHolds();
    try {
      const row = {
        ...university,
        signIn: { state: "signed-in" as const, at: "2026-01-01T00:00:00.000Z" },
      };
      const result = yield* fetchAs("10.1010/session-confirm-expired", () => false, undefined, [
        row,
      ]);
      expect(result.outcome).toMatchObject({
        state: "needs-you",
        needed: { kind: "sign-in", accountId: row.accountId },
      });
      expect(session.checks).toBe(1);
    } finally {
      clearHolds();
      session.checks = 0;
    }
  }),
);

it.effect("a missing link leaves the next article on the same publisher reachable", () =>
  Effect.gen(function* () {
    yield* fetchAs("10.1010/first-article-miss-x", () => false);
    const next = yield* fetchAs(
      "10.1010/second-article",
      () => false,
      undefined,
      [university],
      false,
    );
    expect(next.outcome).toMatchObject({ state: "saved", route: "publisher" });
  }),
);

it.effect("a registered PDF is tried through the browser after article routes miss", () =>
  Effect.gen(function* () {
    const got = yield* fetchAs("10.1010/registered-article-miss", () => false);
    expect(got.outcome).toMatchObject({ state: "saved" });
    expect(got.opened.at(-1)?.url).toContain("registered.pdf");
  }),
);

it.effect("a persistent university picker waits once across papers after a verified retry", () =>
  Effect.gen(function* () {
    clearHolds();
    session.valid = true;
    try {
      for (const doi of ["10.1010/session-confirm-persistent", "10.1010/session-confirm-another"]) {
        const { outcome } = yield* fetchAs(doi, () => false);
        expect(outcome).toMatchObject({
          state: "needs-you",
          needed: { kind: "sign-in", accountId: university.accountId },
        });
        expect(session.checks).toBe(1);
      }
    } finally {
      clearHolds();
      session.valid = false;
      session.checks = 0;
    }
  }),
);

it.effect("the verified retry's paywall supersedes the earlier picker", () =>
  Effect.gen(function* () {
    clearHolds();
    session.valid = true;
    try {
      const { outcome } = yield* fetchAs("10.1010/session-confirm-sale", () => false, undefined, [
        { ...university, signIn: { state: "signed-in", at: "2026-01-01T00:00:00.000Z" } },
      ]);
      expect(outcome).toMatchObject({
        state: "no-access",
        message: expect.stringContaining("subscription"),
      });
    } finally {
      clearHolds();
      session.valid = false;
      session.checks = 0;
    }
  }),
);

it.effect("a registered PDF asking for a human check pauses that profile at the publisher", () =>
  Effect.gen(function* () {
    clearHolds();
    try {
      const { outcome } = yield* fetchAs("10.1010/registered-check-article-miss", () => false);
      expect(outcome).toMatchObject({
        state: "needs-you",
        needed: { kind: "check", site: "check.example.org", profileId: "work" },
      });
    } finally {
      clearHolds();
    }
  }),
);

it.effect("uses the profile that delivered after verification while it is still eligible", () =>
  Effect.gen(function* () {
    const other = {
      ...university,
      accountId: AccountId.make("acc_other_profile"),
      details: { ...university.details, profileId: "other" },
    } as AccountSummary;
    const run = (id: string, deny = false, needed?: PaperItem["needed"]) =>
      fetchAs(
        "10.1000/" + id,
        (target) => deny && target.type === "profile" && target.profileId === "work",
        agent(id),
        [other, university],
        true,
        true,
        needed,
        "https://reader.example.net/verified-session/" + id,
      );
    const first = yield* run("first", false, {
      kind: "check",
      site: "reader.example.net",
      profileId: "work",
    });
    expect(first.outcome).toMatchObject({ state: "saved", route: "publisher" });
    const next = yield* run("next");
    expect(next.opened[0]?.profileId).toBe("work");
    const denied = yield* run("denied", true);
    expect(denied.opened.map((step) => step.profileId)).not.toContain("work");
  }),
);

it.effect.each([true, false])(
  "a sign-in handed to the asking run's person outlasts the route deadline (run known: %s)",
  (runKnown) =>
    Effect.gen(function* () {
      handoffs.length = 0;
      const requester: PaperRequester = {
        ...agent("10.77/handoff"),
        ...(runKnown ? { runId: RunId.make("run-handoff") } : {}),
      };
      const fake = fakeAccounts({ accounts: [], agentAccess: true });
      const fiber = yield* fetchOnePaper(
        { doi: "10.77/handoff" },
        requester,
        () => Effect.undefined,
      ).pipe(
        Effect.provideService(AccountsService, {
          ...fake.service,
          authorize: () => Effect.succeed({ decision: "allowed" } as const),
        }),
        Effect.provideService(AgentInvocationContext, {} as never),
        Effect.provideService(PreviewAutomationBroker, {} as never),
        Effect.provideService(HttpClient.HttpClient, {} as never),
        Effect.provideService(FileSystem.FileSystem, {} as never),
        Effect.forkChild,
      );
      for (let turn = 0; turn < 12; turn += 1) yield* TestClock.adjust("30 seconds");
      const outcome = yield* Fiber.join(fiber);
      // The original thread and run reach the sign-in, so it can find that run's person.
      expect(handoffs).toEqual([
        {
          threadId: requester.threadId,
          runId: runKnown ? RunId.make("run-handoff") : undefined,
        },
      ]);
      // regression: the 90-second route deadline cut the person's sign-in short.
      expect(outcome).toMatchObject(
        runKnown
          ? { state: "saved", route: "publisher" }
          : { state: "no-access", message: expect.stringContaining("took too long") },
      );
    }),
);

it.effect(
  "three handoffs free the workers and the same publisher, then recheck permission before resuming",
  () =>
    Effect.gen(function* () {
      handoffs.length = 0;
      yield* TestClock.adjust("2 hours");
      let withdrawn = false;
      const fetch = (site: string, paper: string) => {
        const requester = { ...agent(site + paper), runId: RunId.make("run-" + site + paper) };
        return fetchOnePaper(
          { url: "https://" + site + ".example.org/" + paper },
          requester,
          () => Effect.undefined,
        ).pipe(
          Effect.provideService(AccountsService, {
            ...fakeAccounts({ accounts: [], agentAccess: true }).service,
            authorize: () => Effect.succeed({ decision: "allowed" } as const),
            authorizeUse: () =>
              withdrawn && site === "a"
                ? Effect.fail(
                    new AccountsError({ reason: "denied", message: "Permission changed" }),
                  )
                : Effect.void,
          }),
          Effect.provideService(AgentInvocationContext, {} as never),
          Effect.provideService(PreviewAutomationBroker, {} as never),
          Effect.provideService(HttpClient.HttpClient, {} as never),
          Effect.provideService(FileSystem.FileSystem, {} as never),
          Effect.forkChild,
        );
      };
      const pending = yield* Effect.forEach(["a", "b", "c"], (site) => fetch(site, "handoff"));
      yield* TestClock.adjust("1 second");
      expect(handoffs).toHaveLength(3);
      const second = yield* fetch("a", "second-article");
      yield* TestClock.adjust("8 seconds");
      expect(second.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust("12 seconds");
      expect(second.pollUnsafe()).toBeDefined();
      expect(yield* Fiber.join(second)).toMatchObject({ state: "saved" });
      expect(pending.every((fiber) => fiber.pollUnsafe() === undefined)).toBe(true);
      withdrawn = true;
      yield* TestClock.adjust("150 seconds");
      const results = yield* Effect.forEach(pending, (fiber) => Fiber.join(fiber));
      expect(results.map((result) => result.state)).toEqual(["needs-you", "saved", "saved"]);
    }),
);

it.effect(
  "tries a free copy before waiting on a shared login and only retries passively afterward",
  () =>
    Effect.gen(function* () {
      const read = (doi: string) =>
        fetchAs(
          doi,
          () => false,
          agent(doi),
          [],
          true,
          true,
          undefined,
          "https://shared-login.example.org/article",
        );
      expect((yield* read("10.1/shared-login-free")).outcome).toMatchObject({
        state: "saved",
        route: "open-access",
        version: "accepted",
      });
      expect((yield* read("10.1/shared-login")).outcome).toMatchObject({
        state: "saved",
        route: "publisher",
      });
    }),
);

it.effect("a paper whose university couldn't be reached waits for the connection", () =>
  Effect.gen(function* () {
    clearHolds();
    // regression: the publisher's paywall made one reset on the only way in final.
    const error = yield* fetchAs("10.1/university-down", () => false).pipe(Effect.flip);
    expect(error).toMatchObject({ reason: "unavailable" });
    // Another connected university answered about the article: that answer stands.
    const answered = {
      ...university,
      accountId: AccountId.make("acc_answered"),
      name: "Answered University",
      details: {
        kind: "website",
        sites: ["paywalled.edu"],
        profileId: "work",
        institution: {
          name: "Answered University",
          entityId: "https://idp.openathens.net/paywalled",
          domain: "paywalled.edu",
        },
      },
    } as AccountSummary;
    const both = yield* fetchAs("10.1/university-down-both", () => false, undefined, [
      answered,
      university,
    ]);
    expect(both.outcome).toMatchObject({
      state: "no-access",
      message: expect.stringContaining("Answered University"),
    });
    // A publisher that refused is never asked again by itself.
    const refused = yield* fetchAs("10.1/university-down-refused", () => false);
    expect(refused.outcome).toMatchObject({ state: "no-access" });
  }),
);

it.effect("an answer at the registered PDF ends a paper whose university was lost elsewhere", () =>
  Effect.gen(function* () {
    clearHolds();
    // regression: the refusal at the second address was dropped, so the queue asked it again.
    const refused = yield* fetchAs("10.1/alternate-refused-university-down", () => false);
    expect(refused.opened.some(({ url }) => url.startsWith("https://registry.example.org"))).toBe(
      true,
    );
    expect(refused.outcome).toMatchObject({ state: "no-access" });
    // The university answered there: nothing left to wait for.
    const sold = yield* fetchAs("10.1/alternate-sold-university-down", () => false);
    expect(sold.outcome).toMatchObject({
      state: "no-access",
      message: expect.stringContaining("Hebrew University"),
    });
    // Lost there too: still the connection's.
    const lost = yield* fetchAs("10.1/alternate-lost-university-down", () => false).pipe(
      Effect.flip,
    );
    expect(lost).toMatchObject({ reason: "unavailable" });
  }),
);

it.effect("a publisher that refused stays refused after waiting for another paper's sign-in", () =>
  Effect.gen(function* () {
    clearHolds();
    const { outcome, opened: pages } = yield* fetchAs("10.1/busy-then-lost", () => false);
    // Looked at again once that sign-in ended, when only the connection was missing.
    expect(pages.filter(({ url }) => url.includes("openathens"))).toHaveLength(2);
    expect(outcome).toMatchObject({ state: "no-access" });
  }),
);
