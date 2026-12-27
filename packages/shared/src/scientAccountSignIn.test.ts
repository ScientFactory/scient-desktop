import { AccountId, type AccountSummary } from "@t3tools/contracts/scient/accounts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import {
  attemptKeys,
  hasSavedSignIn,
  hujiTabLogin,
  automaticSignInBlocks,
  type AutomaticSignInCaller,
  refusalCounts,
  pageIdentityContradicts,
  signInChoiceLabels,
  signInHeld,
  signInHoldEnds,
  signInsForPage,
  signInsForTab,
  signsInAlone,
} from "./scientAccountSignIn.ts";

type SignInFacts = Parameters<typeof automaticSignInBlocks>[0];

const id = (name: string) => AccountId.make(`acc_${name.padEnd(8, "_")}`);

const row = (
  accountId: string,
  details: Partial<Extract<AccountSummary["details"], { kind: "website" }>>,
  password = true,
) =>
  ({
    accountId: id(accountId),
    details: { kind: "website", sites: ["https://example.com"], username: "ada", ...details },
    secrets: password ? { password: {} } : {},
  }) as unknown as AccountSummary;

describe("sign-in choices on a tab", () => {
  it("offers a tab only its profile's sign-ins, and labels choices that share a username", () => {
    const rows = [
      row("main", { profileId: "default" }),
      row("work", { profileId: "work" }),
      row("work-tenant", { profileId: "work", loginUrl: "https://example.com/t/acme/login" }),
      row("session", { profileId: "work", origin: "browser-session", username: undefined }, false),
    ];
    const ids = (profileId: string) =>
      signInsForTab(rows, "https://example.com/x", profileId).map((row) =>
        row.accountId.slice(4).replace(/_+$/, ""),
      );
    // Main's password is never offered in a Work tab, nor Work's in Main.
    expect(ids("work").toSorted()).toEqual(["work", "work-tenant"]);
    expect(ids("default")).toEqual(["main"]);
    // A profile with none of its own gets another profile's only when there is one.
    expect(ids("other")).toEqual([]);
    expect(signInsForTab(rows.slice(0, 1), "https://example.com/x", "other")).toHaveLength(1);
    expect(signInsForPage(rows.slice(0, 1), "https://example.com/x", "other")).toHaveLength(1);
    const labels = signInChoiceLabels(signInsForTab(rows, "https://example.com/x", "work"));
    expect(new Set(labels.values()).size).toBe(2);
    expect(labels.get(id("work-tenant"))).toBe("ada · example.com/t/acme/login");
    expect(signInChoiceLabels([rows[0]!]).get(id("main"))).toBe("ada");
  });

  it("keeps a selected login in its profile, including an unassigned login in Main", () => {
    const url = "https://example.com/login";
    const personal = row("personal", { profileId: "default" });
    const shared = row("shared", {});
    const other = row("other", { profileId: "work" });
    const rows = [personal, shared, other];
    expect(signInsForPage(rows, url, "default")).toEqual([personal]);
    expect(signInsForPage(rows, url, "default", { expected: shared.accountId })).toEqual([shared]);
    expect(signInsForPage(rows, url, "default", { expected: other.accountId })).toEqual([]);
    expect(signInsForPage(rows, url, "default", { expected: id("gone") })).toEqual([]);
  });

  it("treats a page as the wrong account only when it names somebody else", () => {
    expect(pageIdentityContradicts("ada@lab.org", "bob@lab.org")).toBe(true);
    expect(pageIdentityContradicts("ada", "bob")).toBe(true);
    for (const [saved, seen] of [
      ["Ada@Lab.org", "ada@lab.org"],
      ["Ada", "ada"],
      // A site that accepts an email can still show the username.
      ["ada@lab.org", "ada"],
      ["ada", undefined],
      ["ada", " "],
      [undefined, "bob"],
    ])
      expect(pageIdentityContradicts(saved, seen)).toBe(false);
  });

  it("keys attempts by the login identity: one key per login, tenants and other users apart", () => {
    const rows = [
      row("bare", { sites: ["example.com"], username: "Ada@Lab.org" }),
      row("chain", {
        sites: ["https://example.com", "https://login.example.com"],
        loginUrl: "https://login.example.com/",
        username: "ada@lab.org",
      }),
      row("acme", { loginUrl: "https://example.com/t/acme" }),
      row("other", { loginUrl: "https://example.com/t/other" }),
      row("caps", { loginUrl: "https://example.com/t/acme", username: "Ada" }),
    ];
    const keyOf = attemptKeys(rows);
    const key = (name: string) => keyOf(rows.find((row) => row.accountId === id(name))!);
    // Copies of one login share one attempt and one fallback, whichever site each names first.
    expect(key("bare")).toBe(key("chain"));
    expect(new Set(["acme", "other", "caps", "bare"].map(key)).size).toBe(4);
  });

  it("keys a university's routes by its membership: one lock and one fallback", () => {
    const huji = {
      name: "Hebrew University",
      entityId: "https://idp.huji.ac.il/oa",
      domain: "huji.ac.il",
    };
    const rows = [
      row("directory", {
        sites: ["https://idp.cc.huji.ac.il"],
        institution: huji,
        username: undefined,
      }),
      row("library", {
        sites: ["huji.ac.il"],
        proxyUrl: "https://go.openathens.net/redirector/huji.ac.il?url={url}",
        username: "Corcos.Yaacov",
      }),
      row("proxy", {
        sites: ["huji.ac.il"],
        proxyUrl: "https://ezproxy.huji.ac.il/login?url={url}",
        username: "Corcos.Yaacov",
      }),
    ];
    const keyOf = attemptKeys(rows);
    const key = (name: string) => keyOf(rows.find((row) => row.accountId === id(name))!);
    expect(key("library")).toBe(key("directory"));
    expect(key("proxy")).toBe(key("directory"));
    // A username's case doesn't make another membership, as the Library menu shows it, while
    // another username at the same university does.
    const caps = row("caps", {
      sites: ["huji.ac.il"],
      institution: huji,
      username: "corcos.yaacov",
    });
    const withCaps = attemptKeys([...rows, caps]);
    expect(withCaps(caps)).toBe(withCaps(rows[1]!));
    const staff = row("staff", {
      sites: ["huji.ac.il"],
      institution: huji,
      username: "staff.member",
    });
    const withStaff = attemptKeys([...rows, staff]);
    expect(withStaff(rows[1]!)).toBe(key("library"));
    expect(withStaff(staff)).not.toBe(withStaff(rows[1]!));
    // Rows a directory entity ties to one university share its key, whatever their domains name.
    const vendor = row("vendor", {
      sites: ["https://login.vendor-idp.com"],
      institution: { ...huji, domain: "vendor-idp.com" },
      username: "Corcos.Yaacov",
    });
    const withVendor = attemptKeys([...rows, vendor]);
    expect(withVendor(vendor)).toBe(withVendor(rows[1]!));
  });
});

describe("a refused password", () => {
  const nowMs = Date.parse("2026-12-08T08:00:14.000Z");
  const silent = { explicit: false, nowMs };
  const worked = { verifiedAt: "2026-12-08T07:00:00.000Z" };
  it("is doubted once while it worked lately, on any copy, and counts the next time", () => {
    expect(refusalCounts([worked], silent)).toBe(false);
    expect(refusalCounts([{}, worked], silent)).toBe(false);
    expect(refusalCounts([worked, { doubtedAt: "2026-12-08T07:30:00.000Z" }], silent)).toBe(true);
  });
  it("counts at once when it never worked, worked long ago, or the page said it refused", () => {
    expect(refusalCounts([undefined], silent)).toBe(true);
    expect(refusalCounts([{}], silent)).toBe(true);
    expect(refusalCounts([{ verifiedAt: "2026-10-01T07:00:00.000Z" }], silent)).toBe(true);
    expect(refusalCounts([worked], { explicit: true, nowMs })).toBe(true);
  });
});

describe("signing in alone", () => {
  it("uses the verified HUJI method independently of a rejected website password", () => {
    const at = "2026-12-01T00:00:00.000Z";
    const field = { source: { type: "scient" as const } };
    const codes = {
      ...row("legacy", {
        username: "123456789",
        sites: ["huji.ac.il", "https://idp.cc.huji.ac.il"],
        institution: {
          name: "HUJI",
          domain: "huji.ac.il",
          entityId: "https://idp.cc.huji.ac.il/entity",
        },
        hujiOtp: 60,
      }),
      secrets: {
        hujiKey: { ...field, verifiedAt: at },
        hujiPin: field,
        password: { ...field, refusedAt: at },
      },
      signIn: { state: "password-rejected" as const, at },
    };
    expect(hasSavedSignIn(codes)).toBe(true);
    const context = {
      rows: [codes],
      renewAutomatically: true,
      factor: "none" as const,
      nowMs: Date.parse(at),
    };
    expect(signsInAlone(codes, context)).toBe(true);
    expect(
      automaticSignInBlocks({
        ...context,
        account: codes,
        newest: codes.signIn,
        oneSession: false,
        caller: "tab",
      }),
    ).toContain("password-rejected");
  });
  it("holds a refused HUJI key even without generic TOTP and leaves a typed code transient", () => {
    const signIn = { state: "code-rejected" as const, at: "2026-12-01T00:00:00.000Z" };
    const later = Date.parse("2026-12-03T00:00:00.000Z");
    const saved = { signIn, secrets: { hujiKey: { source: { type: "scient" as const } } } };
    expect(signInHeld(saved, later)).toBe(true);
    expect(signInHoldEnds(saved)).toBeUndefined();
    expect(signInHeld({ signIn }, later)).toBe(false);
  });
  it("answers a recorded 2FA step only while its key is still saved", () => {
    const context = { renewAutomatically: true, factor: "totp" as const, nowMs: 0 };
    const withKey = {
      ...row("lab", {}),
      secrets: { password: {}, totp: {} },
    } as unknown as AccountSummary;
    expect(signsInAlone(withKey, { ...context, rows: [withKey] })).toBe(true);
    const keyCleared = row("lab", {});
    expect(signsInAlone(keyCleared, { ...context, rows: [keyCleared] })).toBe(false);
    expect(signsInAlone(keyCleared, { ...context, factor: "none", rows: [keyCleared] })).toBe(true);
  });
});

describe("the one rule for automatic sign-ins", () => {
  const nowMs = Date.parse("2026-12-08T12:00:00.000Z");
  const ago = (minutes: number) =>
    DateTime.formatIso(DateTime.makeUnsafe(nowMs - minutes * 60_000));
  const blocks = (
    caller: AutomaticSignInCaller,
    facts: Partial<Parameters<typeof automaticSignInBlocks>[0]> = {},
  ) =>
    automaticSignInBlocks({
      account: {},
      newest: undefined,
      oneSession: false,
      renewAutomatically: true,
      caller,
      nowMs,
      ...facts,
    });

  it("lets every caller sign in a login nothing holds", () => {
    for (const caller of ["tab", "attended", "unattended"] as const)
      expect(blocks(caller, { newest: { state: "signed-out", at: ago(1) } })).toEqual([]);
  });

  it("holds a refusal for everyone; a step that needs someone only with nobody there", () => {
    const refused = {
      secrets: { password: { refusedAt: ago(90) } },
    } as unknown as SignInFacts["account"];
    for (const caller of ["tab", "attended", "unattended"] as const)
      expect(blocks(caller, { account: refused })).toEqual(["password-rejected"]);
    const waiting = { newest: { state: "needs-you" as const, at: ago(5) } };
    expect(blocks("unattended", waiting)).toEqual(["needs-you"]);
    expect(blocks("tab", waiting)).toEqual([]);
    expect(blocks("attended", waiting)).toEqual([]);
    // A failure lifts after its half hour, for every caller at once.
    const failed = { state: "failed" as const, at: ago(20) };
    expect(blocks("tab", { newest: failed })).toEqual(["failed"]);
    expect(blocks("tab", { newest: { ...failed, at: ago(31) } })).toEqual([]);
  });

  it("keeps one session from the tab and nobody-there callers; an agent in a chat asks", () => {
    expect(blocks("tab", { oneSession: true })).toEqual(["one-session"]);
    expect(blocks("unattended", { oneSession: true })).toEqual(["one-session"]);
    expect(blocks("attended", { oneSession: true })).toEqual([]);
  });

  it("stops every caller with the switch off or after the person's own sign-out", () => {
    const signedOut = {
      account: { signIn: { state: "signed-out" as const, at: ago(1), by: "action" as const } },
    };
    for (const caller of ["tab", "attended", "unattended"] as const) {
      expect(blocks(caller, { renewAutomatically: false })).toEqual(["renewal-off"]);
      expect(blocks(caller, signedOut)).toEqual(["signed-out"]);
    }
  });

  it("shares the site's hour between the tab and nobody-there callers, in order", () => {
    expect(blocks("unattended", { siteBudget: "site-busy" })).toEqual(["site-busy"]);
    expect(blocks("tab", { siteBudget: "site-failed" })).toEqual(["site-failed"]);
    expect(blocks("attended", { siteBudget: "site-failed" })).toEqual([]);
    expect(
      blocks("unattended", {
        newest: { state: "limited", at: ago(5) },
        oneSession: true,
        renewAutomatically: false,
        siteBudget: "site-failed",
      }),
    ).toEqual(["limited", "one-session", "renewal-off", "site-failed"]);
  });
});

describe("HUJI in every profile", () => {
  const at = "2026-12-18T00:00:00.000Z";
  const field = { source: { type: "scient" as const } };
  const huji = {
    sites: ["huji.ac.il", "https://idp.cc.huji.ac.il"],
    institution: { name: "HUJI", domain: "huji.ac.il", entityId: "https://idp.cc.huji.ac.il/e" },
  };
  const proven = { hujiId: field, hujiPin: field, hujiKey: { ...field, verifiedAt: at } };
  const unproven = { hujiId: field, hujiPin: field, hujiKey: field };
  /** A HUJI login saved in `profileId`, as `username` when it has one. */
  const login = (
    id: string,
    profileId: string,
    secrets: object,
    username: string | null = "ada@mail.huji.ac.il",
  ) =>
    ({
      // The fixture's default username is cleared for a row saved without one.
      ...row(id, { ...huji, profileId, username: username ?? undefined, hujiOtp: 60 }),
      secrets,
    }) as unknown as AccountSummary;
  // The university connected in Main, with its proven code setup and no password.
  const connected = login("uni", "default", proven);
  // Another profile's older copy from HUJI's page: a password row, no code setup.
  const older = row("older", {
    sites: ["https://idp.cc.huji.ac.il"],
    profileId: "lab",
    username: "ada@mail.huji.ac.il",
  });

  it("fills a tab in any profile with the connection's ID, email and proven codes", () => {
    for (const profileId of ["default", "lab", "fresh"])
      expect(hujiTabLogin([connected, older], profileId)).toEqual({
        account: connected,
        codes: true,
        email: "ada@mail.huji.ac.il",
      });
    // Unproven or refused codes: the ID and email alone. A password row isn't a HUJI login.
    expect(hujiTabLogin([login("u", "default", unproven)], "lab")?.codes).toBe(false);
    const refused = { ...proven, hujiKey: { ...field, verifiedAt: at, refusedAt: at } };
    expect(hujiTabLogin([login("r", "default", refused)], "lab")?.codes).toBe(false);
    expect(hujiTabLogin([older], "lab")).toBeUndefined();
    // A username that isn't a HUJI address fills no email box.
    expect(hujiTabLogin([login("n", "default", proven, "000000018")], "lab")?.email).toBe(
      undefined,
    );
  });

  it("never mixes two people's logins: codes come only with the same saved username", () => {
    const bo = (secrets: object, username: string | null = null) =>
      login("bo", "lab", secrets, username);
    // The lab's own person, unproven, refused or with a password alone: never Main's codes.
    for (const own of [
      bo(unproven, "bo@mail.huji.ac.il"),
      bo({ ...proven, hujiKey: { ...field, verifiedAt: at, refusedAt: at } }, "bo@mail.huji.ac.il"),
      bo({ password: field }, "bo@mail.huji.ac.il"),
    ])
      expect(hujiTabLogin([connected, own], "lab")).toEqual({
        account: own,
        codes: false,
        email: "bo@mail.huji.ac.il",
      });
    // Rows without a username say nothing of whose they are: each profile keeps its own.
    for (const [local, other] of [
      [bo(unproven), login("main", "default", proven, null)],
      [bo(unproven), connected],
      [bo(unproven, "bo@mail.huji.ac.il"), login("main", "default", proven, null)],
    ] as const) {
      expect(hujiTabLogin([other, local], "lab")).toMatchObject({ account: local, codes: false });
      // A fresh profile can't tell the two apart: nothing fills.
      expect(hujiTabLogin([other, local], "fresh")).toBeUndefined();
    }
    // The same username in the lab: Main's proven codes go in, and the lab's own email.
    expect(hujiTabLogin([connected, bo(unproven, "ada@mail.huji.ac.il")], "lab")).toEqual({
      account: connected,
      codes: true,
      email: "ada@mail.huji.ac.il",
    });
    // Two people saved in a fresh profile's view: nothing fills.
    expect(hujiTabLogin([connected, bo(proven, "bo@mail.huji.ac.il")], "fresh")).toBeUndefined();
    // A profile signing in to HUJI's page as somebody else, by a password saved there: not Main's
    // login. One saved without a username says nothing; other profiles still get Main's.
    const plain = (username?: string) =>
      row("plain", { sites: ["https://idp.cc.huji.ac.il"], profileId: "lab", username });
    expect(hujiTabLogin([connected, plain("bo@mail.huji.ac.il")], "lab")).toBeUndefined();
    expect(hujiTabLogin([connected, plain("bo@mail.huji.ac.il")], "fresh")?.account).toBe(
      connected,
    );
    expect(hujiTabLogin([connected, plain()], "lab")?.account).toBe(connected);
  });
});
