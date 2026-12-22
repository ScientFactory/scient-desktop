import type { AccountsSnapshot, AccountSummary } from "@t3tools/contracts";
import { universityGroups } from "@t3tools/shared/scientUniversityGroups";
import { describe, expect, it } from "vite-plus/test";
import {
  failedSaying,
  holdEnds,
  readyDetail,
  READY_DETAIL,
  UNIVERSITY_STATUS_LABELS,
  lastEndOf,
  openSignOut,
  signingIn,
  unclearedHost,
  recentEnd,
  shownUniversities,
  signInRow,
  universityStatus,
  universityWaiting,
} from "./universityView";

const row = (accountId: string, signIn?: AccountSummary["signIn"]) =>
  ({
    accountId,
    name: "Hebrew University",
    details: {
      kind: "website",
      sites: ["huji.ac.il"],
      institution: {
        name: "HUJI",
        entityId: "https://idp.huji.ac.il/openathens",
        domain: "huji.ac.il",
      },
    },
    secrets: {},
    ...(signIn ? { signIn } : {}),
  }) as unknown as AccountSummary;
const group = (...rows: AccountSummary[]) => universityGroups(rows)[0]!;
const end = (
  outcome: NonNullable<AccountsSnapshot["signInEnds"]>[number]["outcome"],
  at: string,
) => ({
  accountId: "acc_huji" as AccountSummary["accountId"],
  outcome,
  at,
});

describe("the Library's word on a university", () => {
  it("ends every press in its outcome, from the server, on every window", () => {
    const huji = group(row("acc_huji", { state: "signed-out", at: "2026-11-25T18:00:00.000Z" }));
    const before = { signInEnds: [] };
    const pressed = { lastEnd: lastEndOf(huji, before) };
    expect(universityStatus(huji, before, pressed, false)).toBe("signing-in");
    // The attempt ended: the same answer on this window, a reloaded one and another one.
    const after = { signInEnds: [end("needs-you", "2026-11-25T18:34:02.000Z")] };
    expect(universityStatus(huji, after, pressed, false)).toBe("needs-you");
    expect(universityStatus(huji, after, undefined, false)).toBe("needs-you");
  });

  it("lets a later look replace an attempt's end, and keeps a sign-out the person chose", () => {
    const seenLater = group(
      row("acc_huji", { state: "signed-in", at: "2026-11-25T19:00:00.000Z" }),
    );
    const ended = { signInEnds: [end("timed-out", "2026-11-25T18:34:02.000Z")] };
    expect(universityStatus(seenLater, ended, undefined, false)).toBe("signed-in");
    const out = group(
      row("acc_huji", { state: "signed-out", at: "2026-11-25T19:00:00.000Z", by: "action" }),
    );
    expect(universityStatus(out, ended, undefined, false)).toBe("signed-out");
    // Until every target of its sign-out is cleared, it says so and Sign out stays on offer.
    const clearing = {
      ...ended,
      universitySignOuts: [
        {
          opId: "op-1",
          seq: 1,
          accountIds: [out.rows[0]!.accountId],
          pending: [{ profileId: "default", site: "proxy.library-vendor.com" }],
        },
      ],
    };
    expect(universityStatus(out, clearing, undefined, false)).toBe("sign-out-unfinished");
    expect(unclearedHost(openSignOut(out, clearing))).toBe("proxy.library-vendor.com");
    // A sign-in paused at a code runs no more: the university isn't "signing in".
    const paused = {
      attempts: [
        {
          attemptId: "a",
          threadId: "t",
          tabId: "tab",
          accountId: out.rows[0]!.accountId,
          state: "pending" as const,
        },
      ],
    } as unknown as Parameters<typeof signingIn>[1];
    expect(signingIn(out, paused)).toBe(false);
    expect(universityWaiting("signed-out")).toBe(false);
  });

  it("shows what the site said to a failed press, until something newer is seen", () => {
    const huji = group(row("acc_huji", { state: "signed-out", at: "2026-12-08T07:00:00.000Z" }));
    const failed = {
      signInEnds: [
        {
          ...end("failed", "2026-12-08T08:00:14.000Z"),
          siteSaid: { host: "idp.cc.huji.ac.il", text: "Incorrect username or password." },
        },
      ],
    };
    expect(universityStatus(huji, failed, undefined, false)).toBe("failed");
    expect(failedSaying(huji, failed)).toBe("idp.cc.huji.ac.il: “Incorrect username or password.”");
    // Nothing said, or a look since: no words.
    expect(failedSaying(huji, { signInEnds: [end("failed", "2026-12-08T08:00:14.000Z")] })).toBe(
      undefined,
    );
    const seenSince = group(
      row("acc_huji", { state: "signed-in", at: "2026-12-08T08:01:19.000Z" }),
    );
    expect(failedSaying(seenSince, failed)).toBe(undefined);
  });

  it("says Ready while Scient can sign in again by itself, Sign in needed only when it can't", () => {
    const now = Date.parse("2026-12-08T09:00:00.000Z");
    const ended = { state: "signed-out", at: "2026-12-08T07:00:00.000Z" } as const;
    const saved = (signIn?: AccountSummary["signIn"]) =>
      ({
        ...row("acc_huji", signIn),
        secrets: { password: { source: { type: "scient" } } },
      }) as AccountSummary;
    const able = { renewAutomatically: true, signInFactors: { acc_huji: "none" as const } };
    const status = (huji: AccountSummary, snapshot: object) =>
      universityStatus(group(huji), { signInEnds: [], ...snapshot }, undefined, false, now);
    expect(status(saved(ended), able)).toBe("ready");
    const base = row("acc_huji", ended);
    if (base.details.kind !== "website") throw new Error("fixture");
    const field = { source: { type: "scient" as const } };
    const codes = {
      ...base,
      details: {
        ...base.details,
        sites: ["huji.ac.il", "https://idp.cc.huji.ac.il"],
        hujiOtp: 60 as const,
      },
      secrets: { hujiId: field, hujiPin: field, hujiKey: { ...field, verifiedAt: ended.at } },
    };
    expect(status(codes, able)).toBe("ready");
    expect(
      status({ ...codes, secrets: { ...codes.secrets, password: field, hujiKey: field } }, able),
    ).toBe("sign-in-needed");
    expect(status(codes, { ...able, renewAutomatically: false })).toBe("sign-in-needed");
    expect(status(codes, { ...able, signInFactors: { acc_huji: "code" } })).toBe("sign-in-needed");
    expect(signInRow(group(row("acc_other", ended), codes))).toBe(codes);
    expect(readyDetail(group(saved(ended)), { signInEnds: [] })).toBe(READY_DETAIL);
    expect(universityWaiting("ready")).toBe(false);
    // The saved 2FA key answers the second step by itself; with the key cleared, the person does.
    const totp = { ...able, signInFactors: { acc_huji: "totp" as const } };
    const keyed = saved(ended);
    const withKey = {
      ...keyed,
      secrets: { ...keyed.secrets, totp: keyed.secrets.password },
    } as AccountSummary;
    expect(status(withKey, totp)).toBe("ready");
    expect(status(saved(ended), totp)).toBe("sign-in-needed");
    // A texted code, an unknown second step, no saved password or renewal off: the person.
    expect(status(saved(ended), { ...able, signInFactors: { acc_huji: "code" } })).toBe(
      "sign-in-needed",
    );
    expect(status(saved(ended), { renewAutomatically: true })).toBe("sign-in-needed");
    expect(status(row("acc_huji", ended), able)).toBe("sign-in-needed");
    expect(status(saved(ended), { ...able, renewAutomatically: false })).toBe("sign-in-needed");
    // A refused password, or a failure still within its hold, stops it.
    const refused = {
      ...saved({ state: "password-rejected", at: "2026-12-08T08:00:14.000Z" }),
    } as AccountSummary;
    expect(status(refused, able)).toBe("sign-in-needed");
    const failedNow = saved({ state: "failed", at: "2026-12-08T08:50:00.000Z" });
    const attemptEnded = {
      ...able,
      signInEnds: [
        {
          ...end("failed", "2026-12-08T08:50:00.000Z"),
          siteSaid: { host: "idp.cc.huji.ac.il", text: "Service unavailable." },
        },
      ],
    };
    expect(status(failedNow, attemptEnded)).toBe("failed");
    // Ready again once that hold ends, when the screen looks again, the failure beside it.
    expect(holdEnds({ accounts: [failedNow] })).toEqual([Date.parse("2026-12-08T09:20:00.000Z")]);
    const later = Date.parse("2026-12-08T09:21:00.000Z");
    expect(universityStatus(group(failedNow), attemptEnded, undefined, false, later)).toBe("ready");
    expect(readyDetail(group(failedNow), attemptEnded)).toBe(UNIVERSITY_STATUS_LABELS.failed);
    expect(failedSaying(group(failedNow), attemptEnded)).toBe(
      "idp.cc.huji.ac.il: “Service unavailable.”",
    );
    // A refusal waits for a new password, however long ago it ended.
    const refusedEnd = { ...able, signInEnds: [end("failed", "2026-12-08T08:00:14.000Z")] };
    expect(universityStatus(group(refused), refusedEnd, undefined, false, later)).toBe("failed");
    // The login's newer failure on a copy in another profile holds it, as the engine reads it.
    const copy = (signIn: AccountSummary["signIn"], extra: object = {}) =>
      ({
        ...saved(signIn),
        accountId: "acc_huji_b",
        details: { ...saved().details, profileId: "profile-b", ...extra },
      }) as AccountSummary;
    const accounts = (other: AccountSummary) => ({ ...able, accounts: [saved(ended), other] });
    expect(status(saved(ended), accounts(copy(failedNow.signIn)))).toBe("sign-in-needed");
    expect(status(saved(ended), accounts(copy(ended)))).toBe("ready");
    // A copy that keeps one session stops Scient signing in by itself.
    expect(status(saved(ended), accounts(copy(ended, { oneSession: true })))).toBe(
      "sign-in-needed",
    );
    // Signed in stays Signed in; signed out on purpose stays signed out.
    expect(status(saved({ state: "signed-in", at: "2026-12-08T08:01:19.000Z" }), able)).toBe(
      "signed-in",
    );
    expect(status(saved({ ...ended, by: "action" }), able)).toBe("signed-out");
  });

  it("says Ready only once the login's hour has passed, as the engine refuses until then", () => {
    const failed = {
      ...row("acc_huji", { state: "failed", at: "2026-12-08T08:29:00.000Z" }),
      secrets: { password: { source: { type: "scient" } } },
    } as AccountSummary;
    const snapshot = {
      renewAutomatically: true,
      signInFactors: { acc_huji: "none" as const },
      signInEnds: [end("failed", "2026-12-08T08:29:00.000Z")],
      signInHours: [
        {
          accountId: failed.accountId,
          block: "site-failed" as const,
          until: "2026-12-08T09:29:00.000Z",
        },
      ],
    };
    const at = (iso: string) =>
      universityStatus(group(failed), snapshot, undefined, false, Date.parse(iso));
    // 31 minutes on, the failure's own half hour has lifted, but a paper would still be refused.
    expect(at("2026-12-08T09:00:00.000Z")).toBe("failed");
    expect(holdEnds({ accounts: [failed], ...snapshot })).toContain(
      Date.parse("2026-12-08T09:29:00.000Z"),
    );
    expect(at("2026-12-08T09:30:00.000Z")).toBe("ready");
    expect(readyDetail(group(failed), snapshot)).toBe(UNIVERSITY_STATUS_LABELS.failed);
    // The login's own tab submit not yet settled leaves Ready: the person's tab settles it.
    const signedOut = {
      ...failed,
      signIn: { state: "signed-out", at: "2026-12-08T08:00:00.000Z" },
    } as AccountSummary;
    const busy = {
      ...snapshot,
      signInEnds: [],
      signInHours: [{ ...snapshot.signInHours[0]!, block: "site-busy" as const }],
    };
    const now = Date.parse("2026-12-08T09:00:00.000Z");
    expect(universityStatus(group(signedOut), busy, undefined, false, now)).toBe("ready");
  });

  it("signs in through the row with the saved password, and keeps a sibling's failed try in view", () => {
    const directory = row("acc_huji", { state: "signed-in", at: "2026-11-25T10:00:00.000Z" });
    const legacy = {
      ...row("acc_huji_library", { state: "needs-you", at: "2026-11-25T18:34:01.000Z" }),
      details: {
        kind: "website",
        sites: ["huji.ac.il"],
        proxyUrl: "https://go.openathens.net/redirector/huji.ac.il?url={url}",
      },
      secrets: { password: { source: { type: "scient" } } },
    } as unknown as AccountSummary;
    const huji = group(directory, legacy);
    expect(signInRow(huji).accountId).toBe("acc_huji_library");
    const failed = {
      signInEnds: [{ ...end("failed", "2026-11-25T18:34:02.000Z"), accountId: legacy.accountId }],
    };
    expect(universityStatus(huji, failed, undefined, false)).toBe("signed-in");
    expect(recentEnd(huji, failed)).toBe("failed");
    // A newer look at the sibling says nothing about the library row's failed try.
    const lookedAgain = group(
      { ...directory, signIn: { state: "signed-in", at: "2026-11-25T19:00:00.000Z" } },
      legacy,
    );
    expect(recentEnd(lookedAgain, failed)).toBe("failed");
  });

  it("groups only against a server that speaks it; an older one keeps a line per row", () => {
    const accounts = [row("acc_huji"), { ...row("acc_huji_library"), name: "HUJI library" }];
    expect(shownUniversities({ accounts, accountsProtocol: 2 })).toHaveLength(1);
    expect(shownUniversities({ accounts })).toHaveLength(2);
  });
});
