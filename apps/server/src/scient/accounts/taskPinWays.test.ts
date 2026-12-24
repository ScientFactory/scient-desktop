import { describe, expect, it } from "@effect/vitest";
import { AccountId } from "@t3tools/contracts/scient/accounts";
import { BrowserProfileId } from "@t3tools/contracts/browserProfile";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { rowMark } from "@t3tools/shared/scientAccountIdentity";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { PreviewAutomationBroker } from "../../mcp/PreviewAutomationBroker.ts";
import { makeHarness, website } from "./Accounts.testkit.ts";
import { AccountsService, type AccountsServiceShape } from "./AccountsService.ts";
import { otherWays, stillPinned, WAY_GONE } from "./taskPinRules.ts";
import { pinFor, ScheduledRunGate, scheduledRunGateLayer } from "./taskPins.ts";

const TASK = "task:hours";
const projectId = ProjectId.make("project:test");
const task = {
  id: TASK,
  title: "Hours",
  projectId,
  threadId: ThreadId.make("thread:hours"),
} as unknown as Pick<ScheduledTask, "id" | "projectId" | "threadId" | "title">;
const scope = { projectId, unattended: true, scheduledTaskId: TASK };

/** Who each profile's browser is signed in as; `null` shows a sign-in page. */
type SignedIn = Record<string, string | null>;

/** A browser whose profiles hold `signedIn`; keeps the profiles opened and what it was told. */
const browser = (signedIn: SignedIn, onOpen: (profileId: string) => void = () => {}) => {
  const opened: string[] = [];
  const operations: string[] = [];
  const urls: string[] = [];
  const service = PreviewAutomationBroker.of({
    connect: () => Effect.succeed(Stream.empty),
    focusHost: () => Effect.void,
    respond: () => Effect.void,
    invoke: <A>(request: Parameters<PreviewAutomationBroker["Service"]["invoke"]>[0]) =>
      Effect.sync(() => {
        operations.push(request.operation);
        if (request.operation === "open") {
          const { profileId, url } = request.input as { profileId: string; url: string };
          opened.push(profileId);
          urls.push(url);
          onOpen(profileId);
          return { tabId: `tab-${profileId}`, tabs: [] } as A;
        }
        if (request.operation === "accountCookies") return [] as A;
        if (request.operation !== "evaluate") return { tabId: "tab", tabs: [] } as A;
        const who = signedIn[request.tabId!.slice("tab-".length)] ?? null;
        return {
          finalUrl: who === null ? "https://example.com/login" : "https://example.com/",
          title: "",
          passwordField: who === null,
          deniedText: false,
          ...(who === null ? { signInLink: true } : { signOutLink: true, identity: who }),
        } as A;
      }),
  });
  return { service, opened, operations, urls };
};

const gateOf = (accounts: AccountsServiceShape, broker: PreviewAutomationBroker["Service"]) =>
  Layer.build(
    scheduledRunGateLayer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(AccountsService, accounts),
          Layer.succeed(ServerEnvironment, {
            getEnvironmentId: Effect.succeed(EnvironmentId.make("env-here")),
          } as unknown as ServerEnvironment["Service"]),
          Layer.succeed(PreviewAutomationBroker, broker),
        ),
      ),
    ),
  ).pipe(Effect.map(Context.get(ScheduledRunGate)));

/** One account signed in to in two profiles, and the task running as it from the first. */
const twoWays = Effect.fn("twoWays")(function* (
  options: {
    readonly only?: boolean;
    readonly password?: boolean;
    readonly second?: Record<string, unknown>;
  } = {},
) {
  const { service } = yield* makeHarness();
  const saved = Effect.fnUntraced(function* (profileId: string, details = {}, password = false) {
    // A session with nothing saved to type, unless the second is given its password.
    const { accountId } = yield* service.save({
      ...website(),
      ...(password ? {} : { secrets: {} }),
      details: {
        ...website().details,
        profileId: BrowserProfileId.make(profileId),
        ...details,
      },
    } as Parameters<typeof service.save>[0]);
    yield* service.setControls({ target: { type: "account", accountId }, access: "allowed" });
    return accountId;
  });
  const first = yield* saved("first");
  const second = yield* saved("second", options.second, options.password);
  const row = (accountId: AccountId) =>
    Effect.map(service.snapshot, ({ accounts }) =>
      accounts.find((item) => item.accountId === accountId)!,
    );
  const pin = pinFor(TASK, yield* row(first), "env-here", projectId, options.only)!;
  yield* service.updateTaskPin(TASK, () => pin);
  const uses = (accountId: AccountId, profileId: string) =>
    Effect.all([
      service.authorizeUse(scope, { type: "account", accountId }),
      service.authorizeUse(scope, {
        type: "profile",
        profileId: BrowserProfileId.make(profileId),
      }),
    ]).pipe(
      Effect.as("yes"),
      Effect.catch((error) => Effect.succeed(error.message)),
    );
  const now = Effect.map(service.taskPins, ([only]) => only);
  return { service, first, second, row, uses, now };
});

const ME = "synthetic-user";

describe("a task's other ways into its account", () => {
  it.effect("runs on another signed-in profile, and on that one alone", () =>
    Effect.gen(function* () {
      const { service, first, second, uses, now } = yield* twoWays();
      const { service: broker, opened } = browser({ first: null, second: ME });
      const gate = yield* gateOf(service, broker);
      expect(yield* gate.beforeRun(task)).toBeUndefined();
      expect(opened).toEqual(["first", "second"]);
      expect(yield* now).toMatchObject({ accountId: first, using: { accountId: second } });
      expect(yield* uses(second, "second")).toBe("yes");
      // Never a mix, nor the one that didn't work.
      expect(yield* uses(first, "first")).toContain("pinned");
      expect(yield* uses(second, "first")).toContain("pinned browser profile");
    }).pipe(Effect.scoped),
  );

  it.effect("looks at the other one where the chosen one is, whichever site it names first", () =>
    Effect.gen(function* () {
      const [portal, tasks] = ["https://portal.example.com", "https://example.com"];
      const loginUrl = "https://example.com/login";
      const { service, first, row } = yield* twoWays({
        second: { sites: [portal, tasks], loginUrl },
      });
      const { name, details } = yield* row(first);
      yield* service.save({
        accountId: first,
        name,
        secrets: {},
        details: { ...details, sites: [tasks, portal], loginUrl } as typeof details,
      });
      const pin = pinFor(TASK, yield* row(first), "env-here", projectId)!;
      yield* service.updateTaskPin(TASK, () => pin);
      const { service: broker, urls } = browser({ first: null, second: ME });
      const gate = yield* gateOf(service, broker);
      expect(yield* gate.beforeRun(task)).toBeUndefined();
      expect(urls.map((url) => new URL(url).origin)).toEqual([tasks, tasks]);
    }).pipe(Effect.scoped),
  );

  it.effect("only looks at the other one, even with a password to sign it in with", () =>
    Effect.gen(function* () {
      const { service, first } = yield* twoWays({ password: true });
      const { service: broker, opened, operations } = browser({ first: null, second: null });
      const gate = yield* gateOf(service, broker);
      expect(yield* gate.beforeRun(task)).toContain("signed out");
      expect(opened).toEqual(["first", "second"]);
      expect(operations.filter((name) => /fill|type|press|click|submit/iu.test(name))).toEqual([]);
      expect((yield* service.snapshot).needsYou?.map(({ accountId }) => accountId)).toEqual([
        first,
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("goes back to the chosen sign-in once it works, and waits when none does", () =>
    Effect.gen(function* () {
      const { service, first, second, uses, now } = yield* twoWays();
      const signedIn: SignedIn = { first: null, second: ME };
      const gate = yield* gateOf(service, browser(signedIn).service);
      expect(yield* gate.beforeRun(task)).toBeUndefined();
      signedIn["first"] = ME;
      expect(yield* gate.beforeRun(task)).toBeUndefined();
      expect((yield* now)?.using).toBeUndefined();
      expect(yield* uses(first, "first")).toBe("yes");
      expect(yield* uses(second, "second")).toContain("pinned");
      signedIn["first"] = signedIn["second"] = null;
      expect(yield* gate.beforeRun(task)).toContain("signed out");
      expect(yield* now).toMatchObject({ last: "signed-out", waitingFor: "sign-in" });
    }).pipe(Effect.scoped),
  );

  it.effect("a later check that fails moves no run that is going to a sign-in nobody checked", () =>
    Effect.gen(function* () {
      const { service, first, second, uses, now } = yield* twoWays();
      const signedIn: SignedIn = { first: null, second: ME };
      const gate = yield* gateOf(service, browser(signedIn).service);
      expect(yield* gate.beforeRun(task)).toBeUndefined();
      signedIn["first"] = signedIn["second"] = "someone-else";
      expect(yield* gate.beforeRun(task)).toBeTypeOf("string");
      expect(yield* now).toMatchObject({ using: { accountId: second } });
      expect(yield* uses(first, "first")).toContain("pinned");
      expect(yield* uses(second, "second")).toBe("yes");
    }).pipe(Effect.scoped),
  );

  it.effect("never runs as whoever else is signed in there", () =>
    Effect.gen(function* () {
      for (const signedIn of [
        { first: null, second: "someone-else" },
        // Someone else in the chosen profile stops it, whoever is in the other.
        { first: "someone-else", second: ME },
      ] satisfies SignedIn[]) {
        const { service, now } = yield* twoWays();
        const gate = yield* gateOf(service, browser(signedIn).service);
        expect(yield* gate.beforeRun(task)).toBeTypeOf("string");
        expect((yield* now)?.using).toBeUndefined();
      }
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    ["locked to one sign-in", { only: true }],
    ["another username", { second: { username: "noa" } }],
    ["no username", { second: { username: undefined } }],
    ["another site", { second: { sites: ["https://other.example.com"] } }],
    ["another tenant", { second: { loginUrl: "https://example.com/acme" } }],
    ["another tenant's host", { second: { loginUrl: "https://south.example.com/" } }],
  ] as const)("looks nowhere else: %s", ([, options]) =>
    Effect.gen(function* () {
      const { service } = yield* twoWays(options);
      const { service: broker, opened } = browser({ first: null, second: ME });
      const gate = yield* gateOf(service, broker);
      expect(yield* gate.beforeRun(task)).toContain("signed out");
      expect(opened).toEqual(["first"]);
    }).pipe(Effect.scoped),
  );

  it.effect("opens no profile and uses no sign-in the person closed to agents", () =>
    Effect.gen(function* () {
      const { service, second } = yield* twoWays();
      const account = { type: "account" as const, accountId: second };
      const profile = { type: "profile" as const, profileId: BrowserProfileId.make("second") };
      const { service: broker, opened } = browser({ first: null, second: ME });
      const gate = yield* gateOf(service, broker);
      const refused = Effect.gen(function* () {
        opened.length = 0;
        expect(yield* gate.beforeRun(task)).toContain("signed out");
        expect(opened).not.toContain("second");
      });
      yield* service.setControls({ target: account, access: "off" });
      yield* refused;
      yield* service.setControls({ target: account, access: "ask" });
      yield* refused;
      // Approved for the task's project, it is as good as allowed.
      yield* service.setControls({ target: account, access: "ask", allowedProjects: [projectId] });
      expect(yield* gate.beforeRun(task)).toBeUndefined();
      yield* service.setControls({ target: account, access: "allowed" });
      yield* service.setControls({ target: profile, access: "off" });
      yield* refused;
      yield* service.setControls({ target: profile, access: "allowed" });
      expect(yield* gate.beforeRun(task)).toBeUndefined();
      // Closed while the run goes: refused, never moved to the sign-in that didn't work.
      yield* service.setControls({ target: account, access: "off" });
      for (const profileId of ["first", "second"])
        expect(
          (yield* service
            .authorizeUse(scope, { type: "profile", profileId: BrowserProfileId.make(profileId) })
            .pipe(Effect.flip)).message,
        ).toBe(WAY_GONE);
    }).pipe(Effect.scoped),
  );

  it.effect("uses the other way when the chosen one works in a profile closed to agents", () =>
    Effect.gen(function* () {
      const { service, first, second, uses, now } = yield* twoWays();
      yield* service.setControls({
        target: { type: "profile", profileId: BrowserProfileId.make("first") },
        access: "off",
      });
      const signedIn: SignedIn = { first: ME, second: ME };
      const { service: broker, opened } = browser(signedIn);
      const gate = yield* gateOf(service, broker);
      expect(yield* gate.beforeRun(task)).toBeUndefined();
      expect(yield* now).toMatchObject({ using: { accountId: second } });
      expect(yield* uses(second, "second")).toBe("yes");
      // With no other, or locked to it, the task stops.
      signedIn["second"] = null;
      expect(yield* gate.beforeRun(task)).toContain("a browser profile this task can't use");
      yield* service.updateTaskPin(TASK, (pin) => ({ ...pin!, anyWay: undefined }));
      expect(yield* gate.beforeRun(task)).toContain("a browser profile this task can't use");
      // Nor where agents ask first: nobody is there to answer.
      const target = { type: "account" as const, accountId: first };
      yield* service.setControls({
        target: { type: "profile", profileId: BrowserProfileId.make("first") },
        access: "allowed",
      });
      yield* service.setControls({ target, access: "ask" });
      expect(yield* gate.beforeRun(task)).toContain("asks before agents use it");
      expect(opened).not.toContain("first");
    }).pipe(Effect.scoped),
  );

  it.effect("a way closed, or the task locked, while it is looked at lets nothing through", () =>
    Effect.gen(function* () {
      const { service, first, second, now } = yield* twoWays();
      const changes = [
        service.setControls({ target: { type: "account", accountId: second }, access: "off" }),
        service.updateTaskPin(TASK, (pin) => {
          const { anyWay: _any, ...locked } = pin!;
          return locked;
        }),
      ];
      for (const change of changes) {
        yield* service.setControls({
          target: { type: "account", accountId: second },
          access: "allowed",
        });
        const { service: broker } = browser({ first: null, second: ME });
        const gate = yield* gateOf(service, {
          ...broker,
          invoke: (request) =>
            broker
              .invoke(request)
              .pipe(
                Effect.tap(() =>
                  request.operation === "open" &&
                  (request.input as { profileId: string }).profileId === "second"
                    ? change.pipe(Effect.orDie)
                    : Effect.void,
                ),
              ) as never,
        });
        expect(yield* gate.beforeRun(task)).toBeTypeOf("string");
        expect(yield* now).toMatchObject({ accountId: first });
        expect((yield* now)?.using).toBeUndefined();
      }
    }).pipe(Effect.scoped),
  );

  /** The chosen sign-in removed while the task waits for it, and the person was asked. */
  const removedWhileWaiting = Effect.fnUntraced(function* (
    service: AccountsServiceShape,
    first: AccountId,
  ) {
    const waiting = { waiting: "2026-11-01T07:00:00.000Z", waitingFor: "sign-in" as const };
    yield* service.updateTaskPin(TASK, (pin) => ({ ...pin!, ...waiting }));
    yield* service.setNeedsYou({
      needId: `sign-in:${first}`,
      name: "Hours",
      detail: "Waiting for you to sign in",
      action: "sign-in",
      accountId: first,
    });
    yield* service.remove(first);
    return { needsYou: (yield* service.snapshot).needsYou, pin: (yield* service.taskPins)[0] };
  });

  it.effect("moves with the account when its chosen sign-in is removed", () =>
    Effect.gen(function* () {
      const { service, first, second, uses } = yield* twoWays();
      const { needsYou, pin } = yield* removedWhileWaiting(service, first);
      expect(pin).toMatchObject({ accountId: second, profileId: "second", anyWay: true });
      // Nobody has looked at the one it waits for now, so that is what it waits for.
      expect(pin).toMatchObject({ waitingFor: "check" });
      expect(needsYou).toMatchObject([{ needId: `scheduled-task:${TASK}`, accountId: second }]);
      // One already seen signed out is asked for by name.
      const out = yield* twoWays();
      yield* out.service.recordCheck(out.second, { state: "signed-out" });
      const asked = yield* removedWhileWaiting(out.service, out.first);
      expect(asked.pin).toMatchObject({ accountId: out.second, waitingFor: "sign-in" });
      expect(asked.needsYou).toMatchObject([{ needId: `sign-in:${out.second}` }]);
      // Moved, not checked: a run going on doesn't follow it there.
      expect(yield* uses(second, "second")).toBe(WAY_GONE);
      const gate = yield* gateOf(service, browser({ second: ME }).service);
      expect(yield* gate.beforeRun(task)).toBeUndefined();
      expect(yield* uses(second, "second")).toBe("yes");
      // Nor to a profile that sign-in was given after its run was checked on it.
      const given = yield* twoWays();
      const signedIn: SignedIn = { first: null, second: ME, third: "someone-else" };
      const its = yield* gateOf(given.service, browser(signedIn).service);
      expect(yield* its.beforeRun(task)).toBeUndefined();
      const { details, name } = yield* given.row(given.second);
      yield* given.service.save({
        accountId: given.second,
        name,
        secrets: {},
        details: { ...details, profileId: BrowserProfileId.make("third") } as typeof details,
      });
      expect(yield* given.uses(given.second, "third")).toBe(WAY_GONE);
      yield* given.service.remove(given.first);
      expect(yield* given.uses(given.second, "third")).toBe(WAY_GONE);
      // Its last way gone, the task stops rather than running as nobody.
      yield* service.remove(second);
      expect(yield* gate.beforeRun(task)).toBe("Its sign-in was removed.");
    }).pipe(Effect.scoped),
  );

  it.effect("keeps a locked task on a removed sign-in, stopped", () =>
    Effect.gen(function* () {
      const { service, first, now } = yield* twoWays({ only: true });
      yield* service.remove(first);
      expect((yield* now)?.accountId).toBe(first);
    }).pipe(Effect.scoped),
  );

  it.effect("uses what the person put together, and not what they set apart", () =>
    Effect.gen(function* () {
      const idp = { sites: ["example.com"], username: "dana@example.com" };
      const { service, first, second, row, now } = yield* twoWays({ second: idp });
      const { service: broker, opened } = browser({ first: null, second: "dana@example.com" });
      const gate = yield* gateOf(service, broker);
      expect(yield* gate.beforeRun(task)).toContain("signed out");
      const [one, two] = [
        { type: "account" as const, accountId: first },
        { type: "account" as const, accountId: second },
      ];
      const as = [
        { way: one, as: rowMark(yield* row(first)) },
        { way: two, as: rowMark(yield* row(second)) },
      ];
      yield* service.sort({ ways: [one, two], sets: [{ ways: as }], was: [] });
      expect(yield* gate.beforeRun(task)).toBeUndefined();
      expect((yield* now)?.using?.accountId).toBe(second);
      yield* service.sort({ ways: [two], sets: [{ ways: [as[1]!] }], was: [{ ways: as }] });
      // An Undo of the first sorting would lose the second: it changes nothing.
      const late = service.sort({ ways: [one, two], sets: [], was: [{ ways: as }] });
      expect((yield* late.pipe(Effect.flip)).reason).toBe("conflict");
      const apart = [{ ways: [as[0]!] }, { ways: [as[1]!] }];
      expect((yield* service.snapshot).accountSets).toEqual(apart);
      opened.length = 0;
      expect(yield* gate.beforeRun(task)).toContain("signed out");
      expect(opened).not.toContain("second");
      yield* service.sort({ ways: [one, two], sets: [], was: apart });
      expect((yield* service.snapshot).accountSets).toBeUndefined();
    }).pipe(Effect.scoped),
  );

  it.effect("offers no sign-in that is another person's, project's, site's or tenant's", () =>
    Effect.gen(function* () {
      const { first, second, row, now } = yield* twoWays();
      const pin = (yield* now)!;
      const [chosen, other] = [yield* row(first), yield* row(second)];
      const site = (account: typeof chosen, details: Record<string, unknown>) =>
        ({ ...account, details: { ...account.details, ...details } }) as typeof chosen;
      const said = (...rows: Array<typeof chosen>) => [
        {
          ways: rows.map((item) => ({
            way: { type: "account" as const, accountId: item.accountId },
            as: rowMark(item),
          })),
        },
      ];
      const offered = (rows: Array<typeof chosen>, sets = said(...rows)) =>
        otherWays(pin, { accounts: rows, accountSets: sets }).map(({ accountId }) => accountId);
      expect(offered([chosen, other])).toEqual([second]);
      // Both rows now are someone else, who is not who the task was given.
      expect(
        offered([chosen, other].map((item) => site(item, { username: "someone-else" }))),
      ).toEqual([]);
      // Google's own session: its state is what Google last said, which no look can renew.
      const google = [chosen, other].map((item) => site(item, { sites: ["google.com"] }));
      expect(
        otherWays(pinFor(TASK, google[0]!, "env-here", projectId)!, { accounts: google }),
      ).toEqual([]);
      const elsewhere = {
        type: "projects" as const,
        projectIds: [ProjectId.make("project:other")],
      };
      expect(
        offered([chosen, { ...other, controls: { ...other.controls, scope: elsewhere } }]),
      ).toEqual([]);
      // The same person elsewhere, as they said; the task's own site isn't signed in to there.
      expect(offered([chosen, site(other, { sites: ["https://other.example.org"] })])).toEqual([]);
      // Each address is a tenant of its own, none included.
      const at = [
        undefined,
        "https://example.com/acme",
        "https://example.com/?org=acme",
        "https://example.com/?org=other",
        "https://example.com/#/acme",
        "https://south.example.com/acme",
      ].map((loginUrl) => site(chosen, { loginUrl }));
      for (const pinned of at) {
        const kept = pinFor(TASK, pinned, "env-here", projectId)!;
        expect(at.filter((now) => stillPinned(kept, now))).toEqual([pinned]);
      }
      // Its username at another tenant too: a look at the site can't say whose session it opened.
      const [north, copy] = [at[2]!, site(other, { loginUrl: "https://example.com/?org=acme" })];
      const south = {
        ...at[3]!,
        accountId: AccountId.make("acc_south001"),
      };
      const waysOf = (rows: Array<typeof chosen>, sets?: ReturnType<typeof said>) =>
        otherWays(pinFor(TASK, north, "env-here", projectId)!, {
          accounts: rows,
          accountSets: sets,
        }).length;
      expect(waysOf([north, copy])).toBe(1);
      expect(waysOf([north, copy, south])).toBe(0);
      expect(waysOf([north, copy, { ...at[0]!, accountId: south.accountId }])).toBe(0);
      // So could one whose site holds the other's, or lies under it.
      for (const [mine, its] of [
        ["example.com", "https://portal.example.com"],
        ["https://portal.example.com", "example.com"],
        // Two Microsoft addresses, both checked on the one account page.
        ["https://login.microsoftonline.com", "https://www.office.com"],
      ]) {
        const rows = [chosen, other].map((item) => site(item, { sites: [mine] }));
        const saved = { ...site(chosen, { sites: [its] }), accountId: south.accountId };
        const ways = (accounts: Array<typeof chosen>) =>
          otherWays(pinFor(TASK, rows[0]!, "env-here", projectId)!, { accounts }).length;
        const far = site(saved, { sites: ["https://example.org"] });
        expect([ways(rows), ways([...rows, saved]), ways([...rows, far])]).toEqual([1, 0, 1]);
      }
      // So does the other one's own name for it.
      const alias = site(copy, { username: "dana" });
      const other2 = site(south, { username: "dana" });
      expect(waysOf([north, alias], said(north, alias))).toBe(1);
      expect(waysOf([north, alias, other2], said(north, alias))).toBe(0);
      // Unless the person said that is the same account.
      expect(waysOf([north, copy, south], said(north, copy, south))).toBeGreaterThan(0);
      // It may open more sites than it did, not others.
      const { sites } = chosen.details as { readonly sites: ReadonlyArray<string> };
      expect(stillPinned(pin, site(chosen, { sites: [...sites, "https://a.example"] }))).toBe(true);
      expect(stillPinned(pin, site(chosen, { sites: ["https://a.example"] }))).toBe(false);
      // A pin made before addresses were kept names none.
      const { address: _address, ...older } = pin;
      expect(at.every((now) => stillPinned(older, now))).toBe(true);
    }).pipe(Effect.scoped),
  );
});
