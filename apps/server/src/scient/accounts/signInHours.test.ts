import { describe, expect, it } from "@effect/vitest";
import { AccountId, type AccountSummary } from "@t3tools/contracts/scient/accounts";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { AccountsState, emptyState } from "./AccountPersistence.ts";
import { ATTEMPT_FOR_MS, FAILURE_WINDOW_MS, loginHours, tabHour } from "./signInHours.ts";

const NOW = Date.parse("2026-12-08T12:00:00.000Z");
const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
const encodeState = Schema.encodeSync(AccountsState);
const decodeState = Schema.decodeSync(AccountsState);
const login = (
  name: string,
  details: Partial<Extract<AccountSummary["details"], { kind: "website" }>> = {},
  signIn?: AccountSummary["signIn"],
) =>
  ({
    accountId: AccountId.make(`acc_${name.padEnd(8, "_")}`),
    details: { kind: "website", sites: ["https://example.com"], username: "ada", ...details },
    secrets: { password: {} },
    ...(signIn ? { signIn } : {}),
  }) as unknown as AccountSummary;
const stateOf = (
  rows: ReadonlyArray<AccountSummary>,
  ledger: Pick<AccountsState, "signInFailures" | "autoSubmits">,
) => ({ accounts: rows.map((summary) => ({ summary })), ...ledger });

describe("loginHours", () => {
  it("holds nothing for Scient's sign-ins on a record older builds wrote; the tab keeps the site", () => {
    const decoded = decodeState({
      ...encodeState(emptyState),
      signInFailures: [{ site: "example.com", at: iso(NOW - 60_000) }],
    });
    const rows = [login("home")];
    const state = stateOf(rows, decoded);
    expect(loginHours(state, NOW)(rows[0]!.accountId)).toBeUndefined();
    expect(tabHour(state, "https://example.com", NOW)).toBe("site-failed");
  });

  it("holds every copy of the login, in any profile, though its copies regrouped since", () => {
    const work = login("work", { profileId: "work" });
    const home = login("home", { profileId: "default" });
    // Recorded when Work's copy was the login's only row, under the key it had then.
    const state = stateOf([home, work], {
      signInFailures: [
        {
          site: "example.com",
          at: iso(NOW - 60_000),
          accountId: work.accountId,
          key: `login|${work.accountId}`,
          outcome: "password-rejected",
        },
      ],
    });
    const hourOf = loginHours(state, NOW);
    expect(hourOf(home.accountId)).toEqual({
      block: "site-failed",
      until: NOW - 60_000 + FAILURE_WINDOW_MS,
    });
    expect(hourOf(work.accountId)).toEqual(hourOf(home.accountId));
  });

  it("names the later end when a failure and the login's own unsettled tab submit both hold it", () => {
    const row = login("home");
    const failedAt = NOW - 50 * 60_000;
    const sentAt = NOW - 5 * 60_000;
    const state = stateOf([row], {
      signInFailures: [
        { site: "example.com", at: iso(failedAt), accountId: row.accountId, outcome: "failed" },
      ],
      autoSubmits: [
        { site: "example.com", at: iso(sentAt), attempt: "a1", accountId: row.accountId },
      ],
    });
    expect(loginHours(state, NOW)(row.accountId)).toEqual({
      block: "site-failed",
      until: sentAt + ATTEMPT_FOR_MS,
    });
  });

  it("builds every login's hour in one pass over the rows", () => {
    // Each row read counts; looking up every login's hour must not read all rows per login.
    const reads = (count: number) => {
      let total = 0;
      const rows = Array.from({ length: count }, (_, index) => {
        const row = login(`n${index}`, {
          sites: [`https://login.site${index % 400}.org`],
          username: `user${index}`,
        });
        const { details } = row;
        return Object.defineProperty(row, "details", {
          get: () => {
            total += 1;
            return details;
          },
        });
      });
      const state = stateOf(rows, {
        signInFailures: rows.slice(0, 50).map((row, index) => ({
          site: `site${index}.org`,
          at: iso(NOW - 60_000),
          accountId: row.accountId,
          outcome: index % 2 ? "limited" : "password-rejected",
        })),
        autoSubmits: rows.slice(50, 100).map((row, index) => ({
          site: `site${index}.org`,
          at: iso(NOW - 60_000),
          attempt: `a${index}`,
          accountId: row.accountId,
        })),
      });
      const hourOf = loginHours(state, NOW);
      const held = rows.filter((row) => hourOf(row.accountId) !== undefined).length;
      expect(held).toBeGreaterThan(100);
      return total;
    };
    // About 11 reads a row; a lookup that reads every row again would be 2,000 a row.
    expect(reads(2000)).toBeLessThan(2000 * 20);
  });
});
