import {
  AccountId,
  type AccountSummary,
  defaultAccountControls,
} from "@t3tools/contracts/scient/accounts";
import { ProjectId, ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import type { TaskPin } from "./AccountPersistence.ts";
import { crashSite, dueRenewals, pinWaitsOf, renewalTurn } from "./renewal.ts";

const now = Date.UTC(2026, 10, 26, 10);
const daysAgo = (days: number) =>
  DateTime.formatIso(DateTime.makeUnsafe(now - days * 24 * 60 * 60 * 1000));

const task = (id: string, fields: { enabled?: boolean; projectId?: string } = {}) => ({
  id: ScheduledTaskId.make(id),
  enabled: fields.enabled ?? true,
  projectId: ProjectId.make(fields.projectId ?? "project:a"),
});

// Each row its own login unless a test makes it a copy (`copy`).
const row = (id: string, fields: Partial<AccountSummary> = {}) =>
  ({
    accountId: AccountId.make(`acc_${id}_fixture`),
    name: id,
    details: { kind: "website", sites: ["example.com"], username: id },
    secrets: { password: { source: { type: "scient" } } },
    ...fields,
  }) as AccountSummary;
/** The same login (site and username) saved in another browser profile. */
const copy = (id: string, profileId: string, fields: Partial<AccountSummary> = {}) =>
  row(id, {
    details: { kind: "website", sites: ["example.com"], username: "someone", profileId },
    ...fields,
  } as Partial<AccountSummary>);

it("names where a turn broke in code alone, never an address its message quotes", () => {
  const secret = "https://example.test/article?private=value";
  const error = new TypeError(`Invalid URL ${secret}\n    at ${secret}\n    at /x/private.ts:1:1`);
  const site = crashSite(Cause.die(error));
  expect(site).toMatch(/^TypeError renewal\.test\.ts:\d+:\d+/u);
  expect(site).not.toContain("private");
  error.name = secret;
  expect(crashSite(Cause.die(error))).toMatch(/^Error /u);
  expect(crashSite(Cause.die(secret))).toBe("unknown");
});

describe("which sign-in Scient renews next", () => {
  it("only rows not seen for a day, used ones first, then the longest unseen", () => {
    const due = dueRenewals(
      [
        row("seen-today", { signIn: { state: "signed-in", at: daysAgo(0.5) } }),
        row("old", { signIn: { state: "signed-in", at: daysAgo(5) } }),
        row("older", { signIn: { state: "signed-in", at: daysAgo(9) } }),
        row("used", { signIn: { state: "signed-in", at: daysAgo(2) }, lastUsedAt: daysAgo(2) }),
        // An imported password nobody used is checked only on request.
        row("never-used"),
        // Google, whatever the row holds, is left to Google.
        row("google", {
          signIn: { state: "signed-in", at: daysAgo(9) },
          lastUsedAt: daysAgo(9),
          details: { kind: "website", sites: ["accounts.google.com"], username: "someone" },
        }),
      ],
      now,
      {},
    );
    expect(due.map(({ name }) => name)).toEqual(["used", "older", "old"]);
  });

  it("follows the stop's own timing: a lifted failure at once, a held row never", () => {
    const failed = row("failed", { signIn: { state: "failed", at: daysAgo(0.03) } });
    const refused = row("refused", { signIn: { state: "password-rejected", at: daysAgo(30) } });
    // Forty-odd minutes after one failure it is due, though it was seen today.
    expect(dueRenewals([failed, refused], now, {}).map(({ name }) => name)).toEqual(["failed"]);
    // Tried since that failure: it waits its day like any other row.
    expect(dueRenewals([failed], now, { [failed.accountId]: daysAgo(0.01) })).toEqual([]);
  });

  it("a stop renewal itself recorded still gets its first retry", () => {
    // The turn began, then its sign-in failed: the failure is newer than the turn.
    const failed = row("failed", { signIn: { state: "failed", at: daysAgo(0.03) } });
    expect(dueRenewals([failed], now, { [failed.accountId]: daysAgo(0.031) })).toEqual([failed]);
  });

  it("a stop on one copy of a login holds renewal of every copy", () => {
    const held = copy("held", "profile-b", { signIn: { state: "failed", at: daysAgo(0.01) } });
    // Due by its own record: last seen three days ago, and one never seen but used.
    const stale = copy("stale", "profile-a", { signIn: { state: "signed-in", at: daysAgo(3) } });
    const unseen = copy("unseen", "profile-c", { lastUsedAt: daysAgo(2) });
    // regression: renewal read each row's own record, so it visited a login the engine held.
    expect(dueRenewals([stale, unseen, held], now, {})).toEqual([]);
    // Neither a look for a task waiting on it nor a deferred look once someone is back.
    const waitingOut = { ...stale, signIn: { state: "signed-out" as const, at: daysAgo(0.5) } };
    expect(
      renewalTurn({
        accounts: [waitingOut, held],
        now,
        renewedAt: {},
        deferred: new Set([waitingOut.accountId]),
        personActive: true,
        factors: {},
        renewAutomatically: true,
        pinWaits: { [waitingOut.accountId]: daysAgo(0.1) },
      }),
    ).toEqual([]);
    // Another login on the same site keeps its own schedule.
    const other = row("other", { signIn: { state: "signed-in", at: daysAgo(3) } });
    expect(dueRenewals([other, held], now, {})).toEqual([other]);
  });

  it("a newer sign-in on another copy lifts a copy's older stop, as the engine judges it", () => {
    // Failed twice: on its own it would wait a day.
    const stopped = copy("stopped", "profile-a", {
      signIn: { state: "failed", at: daysAgo(0.04), failures: 2 },
    });
    const working = copy("working", "profile-b", {
      signIn: { state: "signed-in", at: daysAgo(0.02) },
    });
    // regression: renewal held it a day while the engine would sign it in, so its profile
    // stayed signed out after the login was known to work.
    expect(dueRenewals([stopped, working], now, {})).toEqual([stopped]);
    // Each copy's session is its own profile's: another copy's sign-in moments ago neither renews
    // nor delays a copy due its daily look.
    const stale = copy("stale", "profile-c", { signIn: { state: "signed-in", at: daysAgo(3) } });
    expect(dueRenewals([stale, working], now, {})).toEqual([stale]);
  });

  it("never looks at the same row twice in a day, across restarts", () => {
    const seen = row("seen", { signIn: { state: "unknown", at: daysAgo(3) } });
    const renewedAt = { [seen.accountId]: daysAgo(0.5) };
    expect(dueRenewals([seen], now, renewedAt)).toEqual([]);
    expect(dueRenewals([seen], now + 24 * 60 * 60 * 1000, renewedAt)).toEqual([seen]);
  });

  it("a look that finds a session ended never puts its renewal off", () => {
    const hours = (count: number) => daysAgo(count / 24);
    const login = { password: { source: { type: "scient" as const } } };
    // Renewed 25 hours ago; a look has just found it signed out, or couldn't tell.
    const ended = row("ended", { signIn: { state: "signed-out", at: hours(0.1) } });
    const unclear = row("unclear", { signIn: { state: "unknown", at: hours(0.1) } });
    const renewedAt = { [ended.accountId]: hours(25), [unclear.accountId]: hours(25) };
    // regression: that look's own time counted, so each look moved the renewal a day on.
    expect(dueRenewals([ended, unclear], now, renewedAt)).toEqual([ended, unclear]);
    // Still a day between tries, and never where the person signed out.
    expect(dueRenewals([ended], now, { [ended.accountId]: hours(23) })).toEqual([]);
    const left = row("left", { signIn: { state: "signed-out", at: hours(50), by: "action" } });
    expect(dueRenewals([left], now, {})).toEqual([]);

    // A university Scient can sign back in to alone goes first, an hour after its last renewal.
    const campus = row("campus", {
      details: {
        kind: "website",
        sites: ["example.edu"],
        username: "reader",
        institution: {
          name: "Example University",
          entityId: "https://idp.example.edu/shibboleth",
          domain: "example.edu",
        },
      },
      secrets: login,
      controls: { ...defaultAccountControls("website") },
      signIn: { state: "signed-out", at: hours(0.1) },
    });
    const overdue = row("overdue", {
      signIn: { state: "signed-in", at: daysAgo(9) },
      lastUsedAt: daysAgo(9),
    });
    const turn = (renewed: number, input: Partial<Parameters<typeof renewalTurn>[0]> = {}) =>
      renewalTurn({
        accounts: [overdue, campus],
        now,
        renewedAt: { [campus.accountId]: hours(renewed) },
        deferred: new Set<string>(),
        personActive: false,
        factors: { [campus.accountId]: "none" },
        renewAutomatically: true,
        ...input,
      }).map(({ account, lookOnly }) => [account.name, lookOnly]);
    expect(turn(2)).toEqual([
      ["campus", false],
      ["overdue", true],
    ]);
    expect(turn(0.5)).toEqual([["overdue", true]]);
    // One that may send a code, or with renewal off, keeps to its daily look.
    expect(turn(2, { factors: { [campus.accountId]: "code" } })).toEqual([["overdue", true]]);
    expect(turn(2, { renewAutomatically: false })).toEqual([["overdue", true]]);
  });

  it("shares turns between what rows are looked at for, whatever keeps coming back", () => {
    const campus = (id: string) =>
      row(id, {
        details: {
          kind: "website",
          sites: [`${id}.edu`],
          username: "reader",
          institution: { name: id, entityId: `https://idp.${id}.edu/sso`, domain: `${id}.edu` },
        },
        controls: { ...defaultAccountControls("website") },
        signIn: { state: "signed-out", at: daysAgo(0.1) },
      });
    const campuses = ["a", "b", "c", "d", "e", "f"].map(campus);
    const task = row("task", { signIn: { state: "signed-in", at: daysAgo(3) } });
    const overdue = row("overdue", { signIn: { state: "signed-in", at: daysAgo(9) } });
    // Deferred, and no look can tell, so it stays deferred.
    const unclear = row("unclear", { signIn: { state: "unknown", at: daysAgo(2) } });
    const renewedAt: Record<string, string> = {};
    let lastLane: Parameters<typeof renewalTurn>[0]["lastLane"];
    const turns = Array.from({ length: 24 }, (_, index) => {
      const at = now + index * 10 * 60 * 1000;
      const [next] = renewalTurn({
        accounts: [...campuses, task, overdue, unclear],
        now: at,
        renewedAt,
        deferred: new Set([unclear.accountId]),
        personActive: true,
        factors: Object.fromEntries(campuses.map(({ accountId }) => [accountId, "none"] as const)),
        renewAutomatically: true,
        // Tasks wait on the ended universities too.
        pinWaits: Object.fromEntries(
          [...campuses, task].map(({ accountId }) => [accountId, daysAgo(0.01)]),
        ),
        lastLane,
      });
      lastLane = next!.lane;
      renewedAt[next!.account.accountId] = DateTime.formatIso(DateTime.makeUnsafe(at));
      return next!.account.name;
    });
    // regression: ended sessions a task waits on, and a row no look settles, took every turn.
    expect(turns.slice(0, 4)).toEqual(["a", "unclear", "task", "overdue"]);
    expect(new Set(turns)).toEqual(
      new Set([...campuses, task, overdue, unclear].map(({ name }) => name)),
    );
  });

  it("with nobody at a window, signs in silently only where no code can come; the rest wait", () => {
    const signedOut = { signIn: { state: "signed-out" as const, at: daysAgo(2) } };
    // gov.il texted a code last time; `fresh` has shown nothing either way and has no key.
    const gov = row("gov", signedOut);
    const fresh = row("fresh", signedOut);
    const quiet = row("quiet", signedOut);
    const withKey = {
      ...signedOut,
      secrets: { password: { source: { type: "scient" } }, totp: { source: { type: "scient" } } },
    } as Partial<AccountSummary>;
    // `keyed` was seen signing in with its key alone; `untried` only has a key saved.
    const keyed = row("keyed", withKey);
    const untried = row("untried", withKey);
    const factors = {
      [gov.accountId]: "code",
      [quiet.accountId]: "none",
      [keyed.accountId]: "totp",
    } as const;
    const turn = (personActive: boolean, renewAutomatically = true) =>
      renewalTurn({
        accounts: [gov, fresh, quiet, keyed, untried],
        now,
        renewedAt: {},
        deferred: new Set<string>(),
        personActive,
        factors,
        renewAutomatically,
      }).map(({ account, lookOnly }) => [account.name, lookOnly]);
    // regression: every row only got a look while nobody was there, so lapsed sign-ins waited.
    expect(turn(false)).toEqual([
      ["gov", true],
      ["fresh", true],
      ["quiet", false],
      ["keyed", false],
      // regression: a saved key alone made a row quiet.
      ["untried", true],
    ]);
    expect(turn(true).every(([, lookOnly]) => lookOnly === false)).toBe(true);
    // "Renew sign-ins automatically" off: only looks, whoever is there.
    expect(turn(true, false).every(([, lookOnly]) => lookOnly === true)).toBe(true);
    // Back at a window: the row that only got a look goes first, and may sign in now.
    const looked = { ...gov, signIn: { state: "signed-out" as const, at: daysAgo(0) } };
    expect(
      renewalTurn({
        accounts: [looked],
        now,
        renewedAt: {},
        deferred: new Set([looked.accountId]),
        personActive: true,
        factors,
        renewAutomatically: true,
      }).map(({ account, lookOnly }) => [account.name, lookOnly]),
    ).toEqual([["gov", false]]);
  });

  it("never renews a row whose password the site refused, whatever it sees after", () => {
    const refused = row("refused", {
      signIn: { state: "signed-out", at: daysAgo(3) },
      secrets: { password: { source: { type: "scient" }, refusedAt: daysAgo(3) } },
    } as Partial<AccountSummary>);
    expect(
      renewalTurn({
        accounts: [refused],
        now,
        renewedAt: {},
        deferred: new Set([refused.accountId]),
        personActive: true,
        factors: {},
        renewAutomatically: true,
      }),
    ).toEqual([]);
  });

  it("only looks at a login that keeps one session, even with someone there, and keeps no reminder", () => {
    const orbit = row("orbit", {
      signIn: { state: "signed-out", at: daysAgo(2) },
      details: { kind: "website", sites: ["example.com"], username: "someone", oneSession: true },
    });
    // regression: upkeep signed in there, ending the person's own session, or asked them to.
    expect(
      renewalTurn({
        accounts: [orbit],
        now,
        renewedAt: {},
        deferred: new Set([orbit.accountId]),
        personActive: true,
        factors: {},
        renewAutomatically: true,
      }),
    ).toEqual([{ account: orbit, lookOnly: true, defers: false, lane: "due" }]);
  });

  it("looks first at a row a task waits on to reach its site, then about hourly", () => {
    // Seen signed in an hour ago, so not due its daily look; a pinned task began waiting since.
    const lab = row("lab", { signIn: { state: "signed-in", at: daysAgo(1 / 24) } });
    const old = row("old", { signIn: { state: "signed-in", at: daysAgo(3) } });
    const pin = (waitingFor: TaskPin["waitingFor"], waiting: string): TaskPin => ({
      scheduledTaskId: `task:${waitingFor}`,
      accountId: lab.accountId,
      profileId: "default" as TaskPin["profileId"],
      environmentId: "env-here",
      username: "someone",
      waiting,
      waitingFor,
    });
    expect(pinWaitsOf([pin("identity", daysAgo(0.001))], [task("task:identity")])).toEqual({});
    // A sign-in wait is the person's to answer; the latest computer or check wait counts.
    const pinWaits = pinWaitsOf(
      [pin("sign-in", daysAgo(0.001)), pin("computer", daysAgo(0.02)), pin("check", daysAgo(0.01))],
      ["task:sign-in", "task:computer", "task:check"].map((id) => task(id)),
    );
    expect(pinWaits).toEqual({ [lab.accountId]: daysAgo(0.01) });
    const turn = (renewedAt: Record<string, string>) =>
      renewalTurn({
        accounts: [old, lab],
        now,
        renewedAt,
        deferred: new Set<string>(),
        personActive: false,
        factors: {},
        renewAutomatically: true,
        pinWaits,
      }).map(({ account }) => account.name);
    // regression: the row waited its daily look, so a task waiting on it resumed up to a day late.
    expect(turn({})).toEqual(["lab", "old"]);
    // Looked at since the wait began: next after an hour, the overdue row first meanwhile.
    expect(turn({ [lab.accountId]: daysAgo(0.005) })).toEqual(["old"]);
    expect(turn({ [lab.accountId]: daysAgo(0.05) })).toEqual(["lab", "old"]);
    // A password never used here is looked at for the task that waits on it, and not typed.
    const fresh = row("fresh", {
      secrets: { password: { source: { type: "scient" } } },
    } as Partial<AccountSummary>);
    const looks = (waits: Record<string, string>) =>
      renewalTurn({
        accounts: [fresh],
        now,
        renewedAt: {},
        deferred: new Set<string>(),
        personActive: true,
        factors: {},
        renewAutomatically: true,
        pinWaits: waits,
      }).map(({ lane, lookOnly }) => [lane, lookOnly]);
    expect(looks({ [fresh.accountId]: daysAgo(0.01) })).toEqual([["pinned", true]]);
    expect(looks({})).toEqual([]);
  });
  it("asks no look for a wait its task can't replay: paused, gone, or no longer bound", () => {
    const lab = row("lab", { signIn: { state: "signed-in", at: daysAgo(1 / 24) } });
    const waits = (id: string, projectId?: string): TaskPin => ({
      scheduledTaskId: id,
      accountId: lab.accountId,
      profileId: "default" as TaskPin["profileId"],
      environmentId: "env-here",
      username: "someone",
      ...(projectId === undefined ? {} : { projectId }),
      waiting: daysAgo(0.01),
      waitingFor: "computer",
    });
    // regression: a paused task's wait kept its row in the front lane, a look every hour for a
    // replay that would never run.
    expect(
      pinWaitsOf(
        [waits("task:paused"), waits("task:gone"), waits("task:moved", "project:a")],
        [task("task:paused", { enabled: false }), task("task:moved", { projectId: "project:b" })],
      ),
    ).toEqual({});
    expect(pinWaitsOf([waits("task:on")], [task("task:on")])).toEqual({
      [lab.accountId]: daysAgo(0.01),
    });
  });

  it("gives one waited-on row a turn, and a due renewal the turn after", () => {
    const waited = ["a", "b", "c"].map((id) =>
      row(`wait-${id}`, { signIn: { state: "signed-in", at: daysAgo(1 / 24) } }),
    );
    const due = row("due", { signIn: { state: "signed-in", at: daysAgo(3) } });
    const turn = (lastLane?: "pinned") =>
      renewalTurn({
        accounts: [...waited, due],
        now,
        // b was looked at longest ago: it goes first of the waits.
        renewedAt: {
          [waited[0]!.accountId]: daysAgo(0.3),
          [waited[1]!.accountId]: daysAgo(0.5),
          [waited[2]!.accountId]: daysAgo(0.2),
        },
        deferred: new Set<string>(),
        personActive: false,
        factors: {},
        renewAutomatically: true,
        pinWaits: Object.fromEntries(waited.map((account) => [account.accountId, daysAgo(0.6)])),
        lastLane,
      }).map(({ account, lane }) => [account.name, lane] as const);
    // regression: every waited-on row came before any renewal, so a few waits took every turn.
    expect(turn()[0]).toEqual(["wait-b", "pinned"]);
    expect(turn("pinned")[0]).toEqual(["due", "due"]);
    // The turn goes to the first the person hasn't signed out of, so the others stay behind it.
    // regression: a signed-out row was the only one listed, and held up every other task's.
    expect(turn().map(([name]) => name)).toEqual(["wait-b", "wait-a", "wait-c", "due"]);
  });
});
