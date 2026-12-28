import { describe, expect, it } from "@effect/vitest";
import {
  connectorMark,
  type IdentityConnector,
  rowMark,
  servicesOf,
} from "@t3tools/shared/scientAccountIdentity";
import type { AccountSummary } from "@t3tools/contracts/scient/accounts";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";

import type { TaskPin } from "./AccountPersistence.ts";
import { connectorIsSomeoneElse } from "./taskPinRules.ts";
import { AWAITS_PERSON, lookClass, pinCheckFields, pinFor, pinVerdict } from "./taskPins.ts";

const PROJECT = "project-a" as ProjectId;

const row = (overrides: Record<string, unknown> = {}, details: Record<string, unknown> = {}) =>
  ({
    accountId: "acc_hours0001",
    name: "Hours",
    details: {
      kind: "website",
      sites: ["hours.example.test"],
      username: "Dana@Example.test",
      profileId: "work",
      ...details,
    },
    controls: { access: "allowed", scope: { type: "all-projects" } },
    secrets: {},
    signIn: { state: "signed-in", at: "2026-11-26T08:00:00.000Z" },
    ...overrides,
  }) as unknown as AccountSummary;

const pin = pinFor("task:hours", row(), "env-here", PROJECT)!;
const verdict = (
  account: AccountSummary | undefined,
  more: Partial<Parameters<typeof pinVerdict>[0]> = {},
) =>
  pinVerdict({
    pin,
    account,
    environmentId: "env-here",
    projectId: PROJECT,
    agentAccess: true,
    needsYou: [],
    profiles: [],
    ...more,
  }).class;

describe("pinFor", () => {
  it("refuses a sign-in with no username, whose identity a run couldn't check", () => {
    expect(pinFor("task:hours", row({}, { username: undefined }), "env-here", PROJECT)).toBe(
      undefined,
    );
  });
});

describe("pinVerdict", () => {
  it("runs only as the same sign-in, in its profile, on this computer", () => {
    expect(verdict(row(), { environmentId: "env-other" })).toBe("not-allowed");
    expect(verdict(row({}, { profileId: "home" }))).toBe("not-allowed");
    expect(verdict(row({}, { username: "someone@example.test" }))).toBe("not-allowed");
    expect(verdict(undefined)).toBe("not-allowed");
    // An email is the same sign-in whatever its case.
    expect(verdict(row({}, { username: "dana@example.test" }))).toBe("look");
  });

  it("is signed in but not allowed when the row is off or kept to other projects", () => {
    expect(verdict(row({ controls: { access: "off", scope: { type: "all-projects" } } }))).toBe(
      "not-allowed",
    );
    expect(
      verdict(
        row({ controls: { access: "allowed", scope: { type: "projects", projectIds: ["b"] } } }),
      ),
    ).toBe("not-allowed");
  });

  it("checks even a fresh session again unless the sign-in is waiting", () => {
    expect(
      verdict(row(), {
        needsYou: [
          {
            needId: "sign-in:acc_hours0001",
            name: "Hours",
            detail: "Waiting for you to sign in",
            since: "2026-11-26T11:00:00.000Z",
          },
        ],
      }),
    ).toBe("signed-out");
    expect(verdict(row({ signIn: { state: "signed-in", at: "2026-11-26T11:45:00.000Z" } }))).toBe(
      "look",
    );
  });
});

describe("lookClass", () => {
  it("tells a site it couldn't reach from a sign-out, and waits on inconclusive identity", () => {
    expect(lookClass("unknown", true)).toBe("unreachable");
    expect(lookClass("unknown", false)).toBe("not-allowed");
    // A site limiting access refused it; a sign-in that failed otherwise confirmed nothing.
    expect(lookClass("limited", false)).toBe("not-allowed");
    expect(lookClass("failed", false)).toBe("unreachable");
    expect(lookClass("needs-you", false)).toBe("signed-out");
  });
});

describe("pinCheckFields", () => {
  it.each([
    [{ found: "worked", looked: true }, true, { outcome: "pass", verdict: "worked", looked: true }],
    [{ found: "signed-out" }, false, { outcome: "fail", verdict: "signed_out", looked: false }],
    [{ found: AWAITS_PERSON }, false, { outcome: "fail", verdict: "awaits_person", looked: false }],
    // Unpinned while it was checked: the run goes ahead.
    [{ found: "unpinned" }, true, { outcome: "skipped", verdict: "not_allowed", looked: false }],
    // A failed check lets the run go as if unpinned, whatever it found before failing.
    [
      { found: "worked", errored: true },
      true,
      { outcome: "error", verdict: "internal_error", looked: false },
    ],
  ] as const)("reads %o (run goes: %s) as %o", (check, runProceeds, expected) => {
    expect(pinCheckFields(check, runProceeds)).toEqual({ ...expected, runProceeds });
  });
});

describe("connectorIsSomeoneElse", () => {
  const drive = {
    connectorId: "con_drive0001",
    displayName: "Drive",
    url: "https://mcp.example.org",
    auth: { type: "oauth", usesOwnClient: false },
    authRevision: 3,
    enabled: true,
  } as unknown as IdentityConnector;
  it("uses Source Control's reported login at the pinned service even before sorting", () => {
    const website = row({}, { sites: ["github.com"], username: "Ada" });
    const task = pinFor("task:source", website, "env-here", PROJECT)!;
    const refuses = (account: string, host = "github.com") =>
      connectorIsSomeoneElse(
        task,
        { accounts: [website], accountSets: undefined },
        {
          ...drive,
          auth: { type: "source-control", host, account },
        },
      );
    expect(refuses("bob")).toBe(true);
    expect(refuses("ada")).toBe(false);
    expect(refuses("bob", "other.test")).toBe(false);
  });
  const noa = row({ accountId: "acc_noa000001" }, { username: "noa@example.test" });
  const elsewhere = row(
    { accountId: "acc_else00001" },
    { username: "noa@other.test", sites: ["other.test"] },
  );
  // Her own username, at another tenant of the same service.
  const tenant = row(
    { accountId: "acc_tenant001" },
    { loginUrl: "https://example.test/login?org=other" },
  );
  const refused = (
    account: AccountSummary | undefined,
    authRevision = 3,
    of: TaskPin | "unreadable" = pin,
    chosen: ReadonlyArray<AccountSummary> = [row()],
    toolsRevision?: number,
  ) =>
    connectorIsSomeoneElse(
      of,
      {
        accounts: [...chosen, noa, elsewhere, tenant],
        accountSets: account && [
          {
            services: servicesOf([account]),
            ways: [
              { way: { type: "account", accountId: account.accountId }, as: rowMark(account) },
              {
                way: { type: "connector", connectorId: drive.connectorId },
                as: connectorMark(drive, []),
              },
            ],
          },
        ],
      },
      { ...drive, authRevision, toolsRevision },
    );

  it("refuses only what the person said is another account of that service, as it is now", () => {
    expect(refused(undefined)).toBe(false);
    expect(refused(row())).toBe(false);
    expect(refused(noa)).toBe(true);
    expect(refused(tenant)).toBe(true);
    // Another service's account says nothing of this one.
    expect(refused(elsewhere)).toBe(false);
    // Signed in again, it may be anyone, so not even who it was. Its sign-in gone frees it neither.
    expect([refused(noa, 4), refused(row(), 4)]).toEqual([true, true]);
    // regression: restarted, or listing other tools, it was taken for signed in again.
    expect([refused(noa, 4, pin, [row()], 1), refused(row(), 4, pin, [row()], 1)]).toEqual([
      true,
      false,
    ]);
    const gone = { accountId: "acc_gone00001" };
    expect(refused(row(gone, { username: "noa@example.test" }))).toBe(true);
    expect(refused(row(gone, { username: "noa@other.test", sites: ["other.test"] }))).toBe(false);
    // Its own sign-in gone, or someone else's by now, a run going on still is who it was.
    expect(refused(noa, 3, pin, [])).toBe(true);
    expect(refused(noa, 3, pin, [row({}, { username: "noa@example.test" })])).toBe(true);
    // One sign-in in two profiles, which the person said are two people.
    const copy = row({ accountId: "acc_copy00001" }, { profileId: "work" as never });
    expect(refused(copy, 3, pin, [row(), copy])).toBe(true);
    // Its own row gone, whose the connector is can't be told from its name.
    expect(refused(copy, 3, pin, [copy])).toBe(true);
    // Any service the sign-in opens counts, whichever it names first.
    for (const sites of [
      ["hours.example.test", "campus.test"],
      ["campus.test", "hours.example.test"],
    ]) {
      const both = row({}, { sites });
      const its = pinFor("task:hours", both, "env-here", PROJECT)!;
      expect([refused(noa, 3, its, [both]), refused(both, 3, its, [both])]).toEqual([true, false]);
      const hers = row({ accountId: "acc_gone00001" }, { sites, username: "noa@campus.test" });
      expect(refused(hers)).toBe(true);
    }
    // Microsoft's addresses are one service, its older sign-in host included.
    const old = row({}, { sites: ["login.windows.net"] });
    const bob = row(
      { accountId: "acc_bob000001" },
      { sites: ["login.microsoftonline.com"], username: "noa" },
    );
    const itsPin = pinFor("task:hours", old, "env-here", PROJECT)!;
    expect(refused(bob, 3, itsPin, [old, bob])).toBe(true);
    // Whose the task is can't be read: only one nobody said anything of is let through.
    expect(refused(row(), 3, "unreadable")).toBe(true);
    expect(refused(undefined, 3, "unreadable")).toBe(false);
    // A saved sign-in it uses is held to the pin on each request, whatever was said of it.
    const linked = (account: AccountSummary, of: TaskPin | "unreadable" = pin) =>
      connectorIsSomeoneElse(
        of,
        { accounts: [row(), noa, elsewhere] },
        { ...drive, usesAccounts: [account.accountId] },
      );
    expect([row(), noa, elsewhere].map((account) => linked(account))).toEqual([false, true, true]);
    expect(linked(row(), "unreadable")).toBe(true);
  });

  it("holds one nobody sorted to every key it sends", () => {
    const key = (accountId: string) =>
      ({
        accountId,
        name: accountId,
        details: { kind: "api-key", sites: [], auth: { type: "bearer" } },
        controls: { access: "allowed", scope: { type: "all-projects" } },
        secrets: { token: { source: { type: "scient" }, hint: "1111" } },
      }) as unknown as AccountSummary;
    const [mine, hers] = [key("acc_keymine01"), key("acc_keyhers01")];
    const together = (...rows: ReadonlyArray<AccountSummary>) => ({
      services: servicesOf(rows),
      ways: rows.map((each) => ({
        way: { type: "account" as const, accountId: each.accountId },
        as: rowMark(each),
      })),
    });
    const sends = (keys: ReadonlyArray<AccountSummary>, ...sets: ReturnType<typeof together>[]) =>
      connectorIsSomeoneElse(
        pin,
        { accounts: [row(), noa, mine, hers], accountSets: sets },
        { ...drive, usesAccounts: keys.map(({ accountId }) => accountId) },
      );
    expect(sends([mine, hers])).toBe(false);
    expect(sends([hers], together(noa, hers))).toBe(true);
    expect(sends([mine], together(noa, hers))).toBe(false);
    expect(sends([mine], together(row(), mine), together(noa, hers))).toBe(false);
    // regression: with a second key beside it, the one put with her was never asked about.
    expect(sends([mine, hers], together(noa, hers))).toBe(true);
    expect(sends([mine, hers], together(row(), mine), together(noa, hers))).toBe(true);
    expect(sends([mine, hers], together(row(), mine, hers))).toBe(false);
  });
});
