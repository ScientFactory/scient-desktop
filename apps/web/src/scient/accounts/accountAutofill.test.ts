import {
  ACCOUNT_CONNECTION_THREAD,
  ACCOUNTS_PROTOCOL_12,
  AccountId,
} from "@t3tools/contracts/scient/accounts";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import type {
  DesktopCapturedSignIn,
  DesktopHujiIdTyped,
  DesktopLoginForm,
  DesktopSignInPage,
  DesktopSubmitAnswer,
} from "@t3tools/contracts/scient/desktopAccountsBridge";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { watchAccountAutofill } from "./accountAutofill";
import type { CookieMetadata } from "./sessionDetection";

const origin = "https://shop.example.com";
const environmentId = EnvironmentId.make("environment-fixture");
const tabId = JSON.stringify([environmentId, "thread-fixture", 1, "tab-fixture"]);

/** The saved login the snapshot lists: ada's, with no sign-in seen yet. */
const preview = vi.hoisted(() => ({ owner: undefined as string | undefined }));
const listed = vi.hoisted(() => ({
  accounts: [] as unknown[],
  protocol: 3,
  attempts: [] as unknown[],
}));
// Mocks are hoisted above the imports, so each factory loads what it needs itself.
vi.mock("./accountsState", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  return {
    accountsState: {
      snapshot: () =>
        Atom.make(() =>
          AsyncResult.success({
            accounts: listed.accounts,
            agentAccess: true,
            accountsProtocol: listed.protocol,
            attempts: listed.attempts,
            profiles: [],
          }),
        ),
      readSnapshot: "readSnapshot",
      fillValues: "fillValues",
      rememberHujiId: "rememberHujiId",
      signInSeen: "signInSeen",
      tabCode: "tabCode",
    },
  };
});
/** Each tab's close, as the preview store reports it. */
const closeTab = vi.hoisted(() => new Map<string, () => void>());
vi.mock("~/previewStateStore", () => ({
  readThreadPreviewState: () => ({
    sessions: preview.owner ? { "tab-fixture": { automationOwner: preview.owner } } : {},
  }),
  whenPreviewTabClosed: (_ref: unknown, tabId: string, action: () => void) => {
    closeTab.set(tabId, action);
    return () => closeTab.delete(tabId);
  },
}));
vi.mock("~/rpc/atomRegistry", () => ({ appAtomRegistry: { get: () => undefined } }));
vi.mock("~/state/threads", () => ({
  environmentThreadShells: { threadShellAtom: () => undefined },
}));
/**
 * What reached the server, by command; each fill hands out the next of `passwords`. The site's
 * budget is the server's: here, a submit by itself until a refused or limited sign-in.
 */
const server = vi.hoisted(() => ({
  sent: [] as Array<[string, unknown]>,
  /** The login's username as the server has it now. */
  username: "ada",
  passwords: [] as string[],
  otp: undefined as string | undefined,
  fills: 0,
  failed: false,
  /** HUJI's PIN and current code, one per fill of its page, while the login's codes are proven. */
  hujiCodes: [] as string[],
  /** The HUJI login's saved ID, as the server gives it now: none before one is saved. */
  hujiId: "000000018" as string | undefined,
  hujiUsername: "ada@mail.huji.ac.il",
  hujiPeriod: 60,
  /** The code given once the queue is empty: the same period's, read again. */
  hujiCodeAgain: undefined as string | undefined,
}));
vi.mock("@t3tools/client-runtime/state/runtime", async (importOriginal) => {
  const { AsyncResult } = await import("effect/reactivity");
  return {
    ...(await importOriginal<object>()),
    runAtomCommand: async (
      _registry: unknown,
      command: string,
      args: { input: { autoSubmit?: true; outcome?: string; origin?: string; hujiTab?: true } },
    ) => {
      server.sent.push([command, args.input]);
      if (command === "signInSeen" && args.input.outcome !== "signed-in") server.failed = true;
      if (command === "fillValues" && args.input.hujiTab) {
        const hujiCode = server.hujiCodes.shift() ?? server.hujiCodeAgain;
        return AsyncResult.success({
          username: server.hujiUsername,
          ...(server.hujiId === undefined ? {} : { hujiId: server.hujiId }),
          ...(hujiCode ? { hujiCode, hujiPeriod: server.hujiPeriod } : {}),
        });
      }
      if (command !== "fillValues") return AsyncResult.success({});
      const turn = server.fills++;
      const password = server.passwords[Math.min(turn, server.passwords.length - 1)]!;
      return AsyncResult.success({
        username: server.username,
        password,
        attempt: `attempt-${turn + 1}`,
        ...(server.otp ? { otp: server.otp } : {}),
        ...(args.input.autoSubmit && !server.failed ? { submit: true } : {}),
      });
    },
  };
});

const form = (documentId: string): DesktopLoginForm => ({
  tabId,
  profileId: "default",
  url: origin,
  pageUrl: `${origin}/login`,
  documentId,
  userEdited: false,
  hasPassword: true,
  hasValues: false,
  boxes: [],
});
/** The site's own session cookie (named as one): positive evidence (`signInEvidence`). */
const session: CookieMetadata = { domain: "shop.example.com", httpOnly: true, name: "session_id" };
/** The desktop's answer to the first document's own submit request. */
const answered = (answer: Partial<DesktopSubmitAnswer>): DesktopSubmitAnswer => ({
  documentId: "doc-1",
  status: 200,
  formGone: true,
  refusal: false,
  leftOrigin: false,
  ...answer,
});

/** The person's tab: what it shows and its cookies, its fills recorded. */
function shopTab() {
  const state = {
    shows: form("doc-1") as DesktopLoginForm | null,
    page: { state: "login", url: `${origin}/login` } as DesktopSignInPage,
    /** None: the desktop couldn't read them. */
    cookies: [] as CookieMetadata[] | null,
    /** The page took nothing: the person typed there. */
    refuseFills: false,
    /** How long the page takes to fill, in ms. */
    fillTakes: 0,
    /** Fills the page refuses next, one each. */
    refuseNext: 0,
    /** Fills wait for this: the page busy. */
    fillGate: undefined as Promise<void> | undefined,
  };
  const fills: Array<Record<string, unknown>> = [];
  let report: (shown: DesktopLoginForm) => void = () => undefined;
  let captured: (capture: DesktopCapturedSignIn) => void = () => undefined;
  let typedId: (typed: DesktopHujiIdTyped) => void = () => undefined;
  vi.stubGlobal("window", {
    desktopBridge: {
      accounts: {
        originBoundFill: true,
        onLoginFormDetected: (listener: typeof report) => {
          report = listener;
          return () => undefined;
        },
        onSignInCaptured: (listener: typeof captured) => {
          captured = listener;
          return () => undefined;
        },
        onHujiIdTyped: (listener: typeof typedId) => {
          typedId = listener;
          return () => undefined;
        },
        loginForm: async () => state.shows,
        signInPage: async () => state.page,
        cookieMetadata: async () => {
          if (state.cookies === null) throw new Error("Synthetic cookie read failure");
          return state.cookies;
        },
        fill: async (input: Record<string, unknown>) => {
          // Time passes while the page fills: the clock alone moves, no timer fires.
          if (state.fillTakes > 0) vi.setSystemTime(Date.now() + state.fillTakes);
          if (state.fillGate) await state.fillGate;
          fills.push(input);
          if (state.refuseNext > 0) {
            state.refuseNext--;
            return false;
          }
          if (state.refuseFills) return false;
          return input["submit"] ? "submitted" : true;
        },
      },
    },
  });
  const stop = watchAccountAutofill(AtomRegistry.make(), environmentId);
  return {
    state,
    fills,
    stop,
    /** HUJI accepted the `hujiId` the person typed with `email` beside it. */
    typesHujiId: async (typed: Partial<DesktopHujiIdTyped>) => {
      typedId({
        tabId,
        profileId: "default",
        url: "https://idp.cc.huji.ac.il",
        hujiId: "000000018",
        email: "ada@mail.huji.ac.il",
        ...typed,
      });
      await vi.advanceTimersByTimeAsync(0);
    },
    /** The page shows `shown` (a new document's form) and reports it. */
    shows: async (shown: DesktopLoginForm) => {
      state.shows = shown;
      report(shown);
      await vi.advanceTimersByTimeAsync(0);
    },
    capture: (capture: Partial<DesktopCapturedSignIn>) =>
      captured({
        tabId,
        profileId: "default",
        url: origin,
        path: "/login",
        step: "password",
        username: "ada",
        password: "",
        usernameFrom: "form",
        ...capture,
      } as DesktopCapturedSignIn),
  };
}
const results = () =>
  server.sent.filter(([command]) => command === "signInSeen").map(([, input]) => input);

beforeEach(() => {
  vi.useFakeTimers();
  server.passwords = ["working-A"];
});

afterEach(() => {
  listed.protocol = 3;
  closeTab.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  server.sent = [];
  server.username = "ada";
  server.fills = 0;
  server.failed = false;
  server.otp = undefined;
  server.hujiCodes = [];
  server.hujiId = "000000018";
  server.hujiUsername = "ada@mail.huji.ac.il";
  server.hujiPeriod = 60;
  server.hujiCodeAgain = undefined;
  listed.attempts = [];
  preview.owner = undefined;
});
listed.accounts = [
  {
    accountId: AccountId.make("acc_shop_ada01"),
    name: "Shop",
    updatedAt: "2026-11-26T10:00:00.000Z",
    details: { kind: "website", sites: ["shop.example.com"], username: "ada" },
    secrets: { password: { source: { type: "scient" } } },
  },
];

it("preserves automatic sign-in for a legacy library login without a fixed profile", async () => {
  const before = listed.accounts;
  listed.accounts = [
    {
      accountId: AccountId.make("acc_university1"),
      name: "Example",
      details: {
        kind: "website",
        sites: [origin],
        username: "ada",
        proxyUrl: "https://shop.example.com/login?url={url}",
      },
      secrets: { password: { source: { type: "scient" } } },
    },
  ];
  try {
    listed.protocol = 13;
    const tab = shopTab();
    await tab.shows({ ...form("legacy"), profileId: "lab" });
    expect(tab.fills.at(-1)).toMatchObject({ submit: true });
    expect(server.sent[0]?.[1]).not.toHaveProperty("tab.universityProfileId");
  } finally {
    listed.accounts = before;
  }
});

it("binds a university fill to the actual journal profile on supporting servers", async () => {
  const before = listed.accounts;
  listed.accounts = [
    {
      accountId: AccountId.make("acc_university1"),
      name: "Example",
      details: {
        kind: "website",
        profileId: "default",
        sites: [origin],
        username: "ada",
        institution: {
          name: "Example",
          domain: "example.com",
          entityId: "https://example.com/sso",
        },
        universityProfiles: ["lab"],
      },
      secrets: { password: { source: { type: "scient" } } },
    },
  ];
  try {
    listed.protocol = 13;
    const tab = shopTab();
    await tab.shows({ ...form("journal"), profileId: "lab" });
    expect(server.sent).toContainEqual([
      "fillValues",
      expect.objectContaining({
        autoSubmit: true,
        tab: expect.objectContaining({ universityProfileId: "lab" }),
      }),
    ]);
    listed.protocol = 12;
    const other = shopTab();
    await other.shows({ ...form("legacy"), profileId: "lab" });
    expect(other.fills.at(-1)).not.toHaveProperty("submit");
  } finally {
    listed.accounts = before;
  }
});

it("proves a sign-in only by its own request's answer and the site's new session cookie", async () => {
  server.passwords = ["took-B"];
  // Past every box with a new session cookie, but no answer to this submit's request (a cookie
  // another tab set, a challenge page), or one the page loaded as an HTTP error: no proof.
  for (const [submitted, failed] of [
    [undefined, false],
    [answered({}), true],
  ] as const) {
    const tab = shopTab();
    await tab.shows(form("doc-1"));
    expect(tab.fills.at(-1)).toMatchObject({ password: "took-B", submit: true });
    tab.state.shows = null;
    tab.state.page = {
      state: "done",
      url: `${origin}/home`,
      ...(submitted ? { submitted } : {}),
      ...(failed ? { failed: true } : {}),
    };
    tab.state.cookies = [session];
    await vi.advanceTimersByTimeAsync(10_000);
  }
  expect(results()).toEqual([]);
  const tab = shopTab();
  await tab.shows(form("doc-1"));
  tab.state.shows = null;
  tab.state.page = { state: "done", url: `${origin}/home`, submitted: answered({}) };
  tab.state.cookies = [session];
  await vi.advanceTimersByTimeAsync(10_000);
  expect(results()).toEqual([
    { accountId: "acc_shop_ada01", outcome: "signed-in", attempt: "attempt-3" },
  ]);
});

it("types the next password into the form that comes back, after its refusal, for the person", async () => {
  listed.protocol = 6;
  server.passwords = ["never-took-B", "working-A"];
  const tab = shopTab();
  await tab.shows(form("doc-1"));
  // The form comes back at once, before any result: it waits.
  await tab.shows(form("doc-2"));
  expect(tab.fills).toHaveLength(1);
  // The page right after the request still shows the form and says the password was wrong.
  tab.state.page = {
    state: "login",
    url: `${origin}/login`,
    submitted: answered({ formGone: false, refusal: true }),
  };
  await vi.advanceTimersByTimeAsync(10_000);
  expect(results()).toEqual([
    {
      accountId: "acc_shop_ada01",
      outcome: "password-rejected",
      explicit: true,
      attempt: "attempt-1",
    },
  ]);
  listed.protocol = 3;
  expect(tab.fills[1]).toMatchObject({ documentId: "doc-2", password: "working-A" });
  expect(tab.fills[1]).not.toHaveProperty("submit");
});

it("waits on the same document's redrawn form, then replaces only Scient's refused typing", async () => {
  server.passwords = ["never-took-B", "working-A"];
  const tab = shopTab();
  await tab.shows(form("doc-1"));
  // The same document draws its form again, Scient's password still in it: waits for the result.
  await tab.shows({ ...form("doc-1"), hasValues: true });
  expect(tab.fills).toHaveLength(1);
  tab.state.page = {
    state: "login",
    url: `${origin}/login`,
    submitted: answered({ formGone: false, refusal: true }),
  };
  await vi.advanceTimersByTimeAsync(10_000);
  expect(tab.fills[1]).toMatchObject({
    documentId: "doc-1",
    password: "working-A",
    passwordExpected: "never-took-B",
  });
  expect(tab.fills[1]).not.toHaveProperty("submit");
  // Asked for as the person's to submit: no submit by itself is even requested.
  const asked = server.sent.filter(([command]) => command === "fillValues").map(([, sent]) => sent);
  expect(asked).toEqual([
    expect.objectContaining({ autoSubmit: true }),
    expect.not.objectContaining({ autoSubmit: true }),
  ]);
  // Values the person typed in the redrawn form are never replaced.
  await tab.shows({ ...form("doc-1"), hasValues: true, userEdited: true });
  expect(tab.fills).toHaveLength(2);
});

it("fills the password beside the page's own username, only for that login, for the person", async () => {
  const before = listed.accounts;
  const login = (accountId: string, username: string, password = true) => ({
    accountId: AccountId.make(accountId),
    name: "Shop",
    details: { kind: "website", sites: ["shop.example.com"], username },
    secrets: password ? { password: { source: { type: "scient" } } } : {},
  });
  // A password step as Microsoft opens it: the email in a box out of sight, the password empty.
  const step = (documentId: string, prefilledUsername?: string): DesktopLoginForm => ({
    ...form(documentId),
    hasValues: true,
    boxes: [{ email: false, minLength: -1, maxLength: -1, pattern: "" }],
    ...(prefilledUsername === undefined ? {} : { prefilledUsername }),
  });
  try {
    server.username = "ada@example.com";
    listed.accounts = [
      login("acc_shop_grace1", "grace@example.com"),
      login("acc_shop_ada001", "ada@example.com"),
      login("acc_shop_linus1", "linus@example.com", false),
    ];
    const tab = shopTab();
    // regression: any value on the page left the empty password box empty.
    await tab.shows(step("doc-1", "Ada@Example.com"));
    expect(server.sent).toEqual([
      ["fillValues", expect.objectContaining({ accountId: "acc_shop_ada001" })],
    ]);
    expect(tab.fills).toEqual([
      expect.objectContaining({ usernameExpected: "Ada@Example.com", password: "working-A" }),
    ]);
    // The page's username stays as it is, and a page asking for only a password is never sent.
    expect(tab.fills[0]).not.toHaveProperty("username");
    // The site's one saved login is still the person's to send there.
    listed.accounts = [login("acc_shop_ada001", "ada@example.com")];
    const only = shopTab();
    await only.shows(step("doc-2", "ada@example.com"));
    expect(only.fills).toHaveLength(1);
    expect(only.fills[0]).not.toHaveProperty("submit");
    expect(server.sent.at(-1)?.[1]).not.toHaveProperty("autoSubmit");
    // The login was given another username since this app listed it: its password is that one's.
    server.username = "bob@example.com";
    const edited = shopTab();
    await edited.shows(step("doc-2b", "ada@example.com"));
    // Nor without a password: it was removed meanwhile.
    server.username = "ada@example.com";
    server.passwords = [];
    await edited.shows(step("doc-2c", "ada@example.com"));
    expect(edited.fills).toEqual([]);
    // Another person's username, a login with no password, one the person typed, or a page an
    // older desktop reports without its username: no value is even read.
    listed.accounts = [
      login("acc_shop_ada001", "ada@example.com"),
      login("acc_shop_linus1", "linus@example.com", false),
    ];
    server.sent = [];
    const none = shopTab();
    await none.shows(step("doc-3", "bob@example.com"));
    await none.shows(step("doc-3b", " ada@example.com "));
    await none.shows(step("doc-4", "linus@example.com"));
    await none.shows({ ...step("doc-5", "ada@example.com"), userEdited: true });
    await none.shows(step("doc-6"));
    expect(server.sent).toEqual([]);
    expect(none.fills).toEqual([]);
  } finally {
    listed.accounts = before;
  }
});

it("reports a silent return as a failed sign-in only to servers that support it", async () => {
  server.passwords = ["never-took-B"];
  for (const [protocol, status] of [
    [6, 200],
    [6, 503],
    [5, 200],
  ] as const) {
    listed.protocol = protocol;
    const tab = shopTab();
    await tab.shows(form("doc-1"));
    tab.state.shows = form("doc-2");
    tab.state.page = {
      state: "login",
      url: `${origin}/login`,
      submitted: answered({ formGone: false, status }),
    };
    await vi.advanceTimersByTimeAsync(10_000);
    server.failed = false;
  }
  listed.protocol = 3;
  expect(results()).toEqual([
    { accountId: "acc_shop_ada01", outcome: "failed", attempt: "attempt-1" },
  ]);
});

it("never takes the form back as refused when the cookies couldn't be read", async () => {
  server.passwords = ["never-took-B"];
  const tab = shopTab();
  await tab.shows(form("doc-1"));
  tab.state.cookies = null;
  tab.state.shows = form("doc-2");
  tab.state.page = {
    state: "login",
    url: `${origin}/login`,
    submitted: answered({ formGone: false, status: 200 }),
  };
  await vi.advanceTimersByTimeAsync(10_000);
  expect(results()).toEqual([]);
});

it("takes a 429, or a page saying so, as the site limiting sign-ins, never as a refusal", async () => {
  server.passwords = ["never-took-B"];
  for (const [limited, status] of [
    [true, 200],
    [false, 429],
  ] as const) {
    const tab = shopTab();
    await tab.shows(form("doc-1"));
    tab.state.shows = form("doc-2");
    tab.state.page = {
      state: "login",
      url: `${origin}/login`,
      ...(limited ? { limited } : {}),
      submitted: answered({ formGone: false, refusal: true, status }),
    };
    await vi.advanceTimersByTimeAsync(10_000);
    server.failed = false;
  }
  expect(results()).toEqual([
    { accountId: "acc_shop_ada01", outcome: "limited", attempt: "attempt-1" },
    { accountId: "acc_shop_ada01", outcome: "limited", attempt: "attempt-2" },
  ]);
});

it("answers the person's own submit only for the username and password Scient typed", async () => {
  // A form on another page: typed, not sent (its address isn't a sign-in page's).
  const elsewhere = { ...form("doc-1"), pageUrl: `${origin}/account` };
  for (const [username, answeredCount] of [
    ["bea", 0],
    ["ada", 1],
  ] as const) {
    const tab = shopTab();
    await tab.shows(elsewhere);
    expect(tab.fills).toMatchObject([{ password: "working-A" }]);
    expect(tab.fills[0]).not.toHaveProperty("submit");
    tab.capture({ username, password: "working-A" });
    tab.state.page = {
      state: "login",
      url: origin,
      submitted: answered({ formGone: false, refusal: true }),
    };
    tab.state.shows = form("doc-2");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(results()).toHaveLength(answeredCount);
  }
  expect(results()).toEqual([
    { accountId: "acc_shop_ada01", outcome: "password-rejected", attempt: "attempt-2" },
  ]);
});

const code: DesktopLoginForm = { ...form("doc-2"), hasPassword: false, code: true };

it("hands a code step to the server at once, even while a submit awaits its result, never filling it", async () => {
  const tab = shopTab();
  await tab.shows(form("doc-1"));
  tab.state.page = { state: "code", url: `${origin}/verify` };
  // A server that can't answer it is never asked.
  await tab.shows(code);
  expect(server.sent.some(([command]) => command === "tabCode")).toBe(false);
  listed.protocol = 4;
  await tab.shows(code);
  // The sign-in form showed in this tab a moment before: the box is that sign-in's.
  expect(server.sent.filter(([command]) => command === "tabCode")).toEqual([
    ["tabCode", { threadId: "thread-fixture", tabId: "tab-fixture", origin, evidence: "sign-in" }],
  ]);
  expect(tab.fills).toHaveLength(1);
});

it("hands a code box with no sign-in seen to the server with no evidence, for its page to prove", async () => {
  listed.protocol = 4;
  const tab = shopTab();
  tab.state.page = { state: "code", url: `${origin}/verify` };
  await tab.shows(code);
  // A box marked for a one-time code is a sign-in's by its own word.
  await tab.shows({ ...code, documentId: "doc-3", oneTimeCode: true });
  // A sign-in form long ago in the tab is no evidence either.
  await tab.shows(form("doc-4"));
  vi.advanceTimersByTime(6 * 60_000);
  await tab.shows({ ...code, documentId: "doc-5" });
  expect(server.sent.filter(([command]) => command === "tabCode").map(([, sent]) => sent)).toEqual([
    { threadId: "thread-fixture", tabId: "tab-fixture", origin },
    { threadId: "thread-fixture", tabId: "tab-fixture", origin, evidence: "one-time-code" },
    { threadId: "thread-fixture", tabId: "tab-fixture", origin },
  ]);
});

it("forgets a tab's sign-in form once the tab closes", async () => {
  listed.protocol = 4;
  const tab = shopTab();
  await tab.shows(form("doc-1"));
  closeTab.get("tab-fixture")!();
  tab.state.page = { state: "code", url: `${origin}/verify` };
  await tab.shows(code);
  expect(server.sent.filter(([command]) => command === "tabCode").map(([, sent]) => sent)).toEqual([
    { threadId: "thread-fixture", tabId: "tab-fixture", origin },
  ]);
});

it("leaves a code box beside the password to Scient's own sign-in in that tab", async () => {
  server.otp = "123456";
  const tab = shopTab();
  await tab.shows(form("doc-1"));
  expect(tab.fills[0]).toMatchObject({ password: "working-A", otp: "123456" });
  preview.owner = "synthetic";
  await tab.shows({
    ...form("doc-2"),
    tabId: JSON.stringify([environmentId, ACCOUNT_CONNECTION_THREAD, 1, "tab-fixture"]),
  });
  // regression: a connection's tab got the code typed here, beside the sign-in answering it.
  expect(tab.fills[1]).toMatchObject({ password: "working-A" });
  expect(tab.fills[1]).not.toHaveProperty("otp");
  expect(tab.fills[1]).not.toHaveProperty("submit");
});

describe("HUJI's sign-in in the person's own tab", () => {
  const at = "2026-12-18T00:00:00.000Z";
  const field = { source: { type: "scient" } };
  /** The university connected in Main, with HUJI's code setup. */
  const university = (proven: boolean) => ({
    accountId: AccountId.make("acc_huji_ada01"),
    name: "Hebrew University of Jerusalem",
    updatedAt: at,
    details: {
      kind: "website",
      sites: ["huji.ac.il", "https://idp.cc.huji.ac.il"],
      institution: { name: "HUJI", domain: "huji.ac.il", entityId: "https://idp.cc.huji.ac.il/e" },
      profileId: "default",
      username: "ada@mail.huji.ac.il",
      hujiOtp: 60,
    },
    secrets: {
      hujiId: field,
      hujiPin: field,
      hujiKey: proven ? { ...field, verifiedAt: at } : field,
    },
  });
  /** Moodle's sign-in, opened in another profile than the one the university was connected in. */
  const huji = (documentId: string, hujiStep: "sms" | "otp" = "sms"): DesktopLoginForm => ({
    ...form(documentId),
    profileId: "lab",
    url: "https://idp.cc.huji.ac.il",
    pageUrl: "https://idp.cc.huji.ac.il/simplesaml/module.php/hujicc/login?AuthState=x",
    hasPassword: false,
    hujiStep,
    boxes: [
      { email: false, minLength: 9, maxLength: 9, pattern: "" },
      { email: true, minLength: -1, maxLength: -1, pattern: "" },
    ],
  });
  const shop = listed.accounts;
  beforeEach(() => {
    listed.protocol = ACCOUNTS_PROTOCOL_12;
  });
  afterEach(() => {
    listed.accounts = shop;
  });

  // regression: 0.6.42 filled nothing on Moodle's sign-in, whose tabs ask for an ID and a code.
  it("fills the ID and email on the texted-code tab, in any profile, without proven codes", async () => {
    listed.accounts = [university(false)];
    const tab = shopTab();
    await tab.shows(huji("doc-1"));
    expect(server.sent).toEqual([["fillValues", expect.objectContaining({ hujiTab: true })]]);
    expect(tab.fills).toEqual([
      expect.objectContaining({
        expectedOrigin: "https://idp.cc.huji.ac.il",
        automatic: true,
        hujiStep: "sms",
        hujiId: "000000018",
        hujiEmail: "ada@mail.huji.ac.il",
      }),
    ]);
    for (const key of ["username", "otherUsername", "password", "submit", "hujiCode"])
      expect(tab.fills[0]).not.toHaveProperty(key);
  });

  it("puts proven codes in With OTP beside the ID, fresh each period while still Scient's", async () => {
    listed.accounts = [university(true)];
    // A second into a period: each 61 seconds below crosses exactly one period's end.
    vi.setSystemTime(60_000 * 1000 + 1_000);
    server.hujiCodes = ["000011112222", "000033334444", "000055556666"];
    const tab = shopTab();
    // On the texted-code tab the code goes along: the desktop chooses With OTP with it.
    await tab.shows(huji("doc-1"));
    expect(tab.fills.at(-1)).toMatchObject({ hujiStep: "sms", hujiCode: "000011112222" });
    await tab.shows(huji("doc-1", "otp"));
    expect(tab.fills.at(-1)).toMatchObject({
      hujiStep: "otp",
      hujiId: "000000018",
      hujiCode: "000033334444",
    });
    expect(tab.fills.at(-1)).not.toHaveProperty("submit");
    // The next period's code replaces only the one Scient typed.
    await vi.advanceTimersByTimeAsync(61_000);
    expect(tab.fills.at(-1)).toMatchObject({
      hujiCode: "000055556666",
      hujiCodeExpected: "000033334444",
    });
    // While the page takes none (the texted-code tab shows, or the person typed), Scient's own
    // code stays the one expected; back on With OTP, the current code replaces it at once.
    tab.state.refuseFills = true;
    server.hujiCodes = ["000077778888"];
    await vi.advanceTimersByTimeAsync(61_000);
    expect(tab.fills.at(-1)).toMatchObject({ hujiCodeExpected: "000055556666" });
    tab.state.refuseFills = false;
    server.hujiCodes = ["000099990000"];
    await tab.shows({ ...huji("doc-1", "otp"), hasValues: true });
    expect(tab.fills.at(-1)).toMatchObject({
      hujiCode: "000099990000",
      hujiCodeExpected: "000055556666",
    });
    // Another ID saved meanwhile is another person: no code of theirs beside this one's ID.
    server.hujiId = "000000026";
    server.hujiCodes = ["000012121212"];
    const count = tab.fills.length;
    await vi.advanceTimersByTimeAsync(5 * 61_000);
    expect(tab.fills).toHaveLength(count);
    expect(server.hujiCodes).toEqual([]);
  });

  it("refreshes a code at its own period's end, however long the page took to fill", async () => {
    listed.accounts = [university(true)];
    vi.setSystemTime(60_000 * 1000 + 59_990);
    server.hujiCodes = ["000011112222", "000033334444"];
    const tab = shopTab();
    tab.state.fillTakes = 20;
    await tab.shows(huji("doc-1", "otp"));
    expect(tab.fills.at(-1)).toMatchObject({ hujiCode: "000011112222" });
    // Read at :59.990, filled at :00.010: the next comes half a second into the new period.
    await vi.advanceTimersByTimeAsync(600);
    expect(tab.fills.at(-1)).toMatchObject({
      hujiCode: "000033334444",
      hujiCodeExpected: "000011112222",
    });
  });

  it("fills nothing when the login read is no longer the person chosen", async () => {
    listed.accounts = [university(false)];
    server.hujiUsername = "bo@mail.huji.ac.il";
    const tab = shopTab();
    await tab.shows(huji("doc-1"));
    expect(server.sent).toHaveLength(1);
    expect(tab.fills).toEqual([]);
  });

  it("keeps a return to With OTP that comes while a refresh is out, and reads at once", async () => {
    listed.accounts = [university(true)];
    vi.setSystemTime(60_000 * 1000);
    server.hujiCodes = ["000011112222", "000033334444", "000055556666"];
    const tab = shopTab();
    await tab.shows(huji("doc-1", "otp"));
    // At the period's end the page is busy, then refuses: the texted-code tab shows.
    let release = () => {};
    tab.state.fillGate = new Promise<void>((settled) => (release = settled));
    tab.state.refuseNext = 1;
    await vi.advanceTimersByTimeAsync(60_600);
    // The person comes back meanwhile; the refused fill settles after.
    await tab.shows({ ...huji("doc-1", "otp"), hasValues: true });
    tab.state.fillGate = undefined;
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(tab.fills.at(-1)).toMatchObject({
      hujiCode: "000055556666",
      hujiCodeExpected: "000011112222",
    });
  });

  it("follows a replaced setup's period, and returns to the tab cost no refreshes", async () => {
    listed.accounts = [university(true)];
    vi.setSystemTime(60_000 * 1000);
    server.hujiCodes = ["000011112222"];
    server.hujiCodeAgain = "000011112222";
    const tab = shopTab();
    await tab.shows(huji("doc-1", "otp"));
    for (let turn = 0; turn < 12; turn++)
      await tab.shows({ ...huji("doc-1", "otp"), hasValues: true });
    expect(tab.fills).toHaveLength(1);
    // The same ID's new setup counts every 30 seconds: its next code comes on that beat.
    server.hujiPeriod = 30;
    server.hujiCodes = ["000033334444"];
    server.hujiCodeAgain = undefined;
    await vi.advanceTimersByTimeAsync(60_600);
    expect(tab.fills.at(-1)).toMatchObject({ hujiCode: "000033334444" });
    server.hujiCodes = ["000055556666"];
    await vi.advanceTimersByTimeAsync(30_000);
    expect(tab.fills.at(-1)).toMatchObject({
      hujiCode: "000055556666",
      hujiCodeExpected: "000033334444",
    });
  });

  it("refreshes within ten periods only, and never beside another person's username", async () => {
    listed.accounts = [university(true)];
    vi.setSystemTime(60_000 * 1000);
    server.hujiCodes = Array.from({ length: 15 }, (_, turn) => String(100_000 + turn));
    const tab = shopTab();
    await tab.shows(huji("doc-1", "otp"));
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    // The code filled first and nine fresher ones: the tenth period ends the refresh.
    expect(tab.fills).toHaveLength(10);
    // The same ID saved under another username meanwhile: no fresher code.
    server.hujiCodes = ["000011112222", "000033334444"];
    const other = shopTab();
    await other.shows(huji("doc-2", "otp"));
    server.hujiUsername = "bo@mail.huji.ac.il";
    await vi.advanceTimersByTimeAsync(61_000);
    expect(other.fills).toHaveLength(1);
  });

  it("stops refreshing once the watcher stops", async () => {
    listed.accounts = [university(true)];
    server.hujiCodes = ["000011112222"];
    const tab = shopTab();
    await tab.shows(huji("doc-1", "otp"));
    tab.stop();
    server.hujiCodes = ["000033334444"];
    const reads = server.sent.length;
    await vi.advanceTimersByTimeAsync(5 * 61_000);
    expect(server.sent).toHaveLength(reads);
    expect(tab.fills).toHaveLength(1);
  });

  it("fills the email alone before an ID is saved, and keeps the ID the person types", async () => {
    listed.accounts = [university(false)];
    server.hujiId = undefined;
    const tab = shopTab();
    await tab.shows(huji("doc-1", "otp"));
    expect(tab.fills).toEqual([]);
    await tab.shows(huji("doc-2"));
    expect(tab.fills).toEqual([
      expect.objectContaining({ hujiStep: "sms", hujiEmail: "ada@mail.huji.ac.il" }),
    ]);
    expect(tab.fills[0]).not.toHaveProperty("hujiId");
    server.sent = [];
    await tab.typesHujiId({ email: "ada@mail.huji.ac.il", profileId: "lab" });
    expect(server.sent).toEqual([
      [
        "rememberHujiId",
        {
          origin: "https://idp.cc.huji.ac.il",
          id: "000000018",
          email: "ada@mail.huji.ac.il",
        },
      ],
    ]);
    // Never from incognito or an agent's tab.
    server.sent = [];
    await tab.typesHujiId({ profileId: INCOGNITO_BROWSER_PROFILE_ID });
    preview.owner = "synthetic";
    await tab.typesHujiId({});
    preview.owner = undefined;
    expect(server.sent).toEqual([]);
  });

  it("asks nothing of a server too old to give the ID", async () => {
    listed.accounts = [university(true)];
    listed.protocol = ACCOUNTS_PROTOCOL_12 - 1;
    const tab = shopTab();
    await tab.shows(huji("doc-1"));
    expect(server.sent).toEqual([]);
    expect(tab.fills).toEqual([]);
  });

  it("leaves HUJI's tabs alone in an agent's tab and once the person typed", async () => {
    listed.accounts = [university(true)];
    const tab = shopTab();
    preview.owner = "synthetic";
    await tab.shows(huji("doc-1"));
    preview.owner = undefined;
    await tab.shows({ ...huji("doc-2"), userEdited: true });
    await tab.shows({ ...huji("doc-3"), hasValues: true });
    expect(server.sent).toEqual([]);
    expect(tab.fills).toEqual([]);
  });
});
