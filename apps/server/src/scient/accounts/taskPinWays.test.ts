import { describe, expect, it } from "@effect/vitest";
import {
  type AccountId,
  BrowserProfileId,
  EnvironmentId,
  ProjectId,
  type ScheduledTask,
  ThreadId,
} from "@t3tools/contracts";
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
  const service = PreviewAutomationBroker.of({
    connect: () => Effect.succeed(Stream.empty),
    focusHost: () => Effect.void,
    respond: () => Effect.void,
    invoke: <A>(request: Parameters<PreviewAutomationBroker["Service"]["invoke"]>[0]) =>
      Effect.sync(() => {
        operations.push(request.operation);
        if (request.operation === "open") {
          const { profileId } = request.input as { profileId: string };
          opened.push(profileId);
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
  return { service, opened, operations };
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
  options: { readonly only?: boolean; readonly second?: Record<string, unknown> } = {},
) {
  const { service } = yield* makeHarness();
  const saved = Effect.fnUntraced(function* (profileId: string, details = {}) {
    // A session with nothing saved to type: a look can only find it, never renew it.
    const { accountId } = yield* service.save({
      ...website(),
      secrets: {},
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
  const second = yield* saved("second", options.second);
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
      const { service: broker, opened, operations } = browser({ first: null, second: ME });
      const gate = yield* gateOf(service, broker);
      expect(yield* gate.beforeRun(task)).toBeUndefined();
      expect(opened).toEqual(["first", "second"]);
      // Only looked at: nothing was typed, filled or submitted anywhere.
      expect(operations.filter((name) => /fill|type|press|click|submit/iu.test(name))).toEqual([]);
      expect(yield* now).toMatchObject({ accountId: first, using: { accountId: second } });
      expect(yield* uses(second, "second")).toBe("yes");
      // Never a mix, nor the one that didn't work.
      expect(yield* uses(first, "first")).toContain("pinned");
      expect(yield* uses(second, "first")).toContain("pinned browser profile");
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

  it.effect("never runs as whoever else is signed in there", () =>
    Effect.gen(function* () {
      const { service, now } = yield* twoWays();
      for (const signedIn of [
        { first: null, second: "someone-else" },
        { first: "someone-else", second: "someone-else" },
      ] satisfies SignedIn[]) {
        const gate = yield* gateOf(service, browser(signedIn).service);
        expect(yield* gate.beforeRun(task)).toBeTypeOf("string");
        expect((yield* now)?.using).toBeUndefined();
      }
      // The wrong person in the chosen profile doesn't stop the right one in the other.
      const gate = yield* gateOf(service, browser({ first: "someone-else", second: ME }).service);
      expect(yield* gate.beforeRun(task)).toBeUndefined();
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    ["locked to one sign-in", { only: true }],
    ["another username", { second: { username: "noa" } }],
    ["no username", { second: { username: undefined } }],
    ["another site", { second: { sites: ["https://other.example.com"] } }],
    ["another tenant", { second: { loginUrl: "https://example.com/acme" } }],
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

  it.effect("moves with the account when its chosen sign-in is removed", () =>
    Effect.gen(function* () {
      const { service, first, second, now } = yield* twoWays();
      yield* service.remove(first);
      expect(yield* now).toMatchObject({ accountId: second, profileId: "second", anyWay: true });
      const gate = yield* gateOf(service, browser({ second: ME }).service);
      expect(yield* gate.beforeRun(task)).toBeUndefined();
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
      yield* service.sort({ ways: [one, two], sets: [{ ways: as }] });
      expect(yield* gate.beforeRun(task)).toBeUndefined();
      expect((yield* now)?.using?.accountId).toBe(second);
      yield* service.sort({ ways: [two], sets: [{ ways: [as[1]!] }] });
      expect((yield* service.snapshot).accountSets).toEqual([{ ways: [as[1]] }]);
      opened.length = 0;
      expect(yield* gate.beforeRun(task)).toContain("signed out");
      expect(opened).not.toContain("second");
      yield* service.sort({ ways: [two], sets: [] });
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
      const elsewhere = {
        type: "projects" as const,
        projectIds: [ProjectId.make("project:other")],
      };
      expect(
        offered([chosen, { ...other, controls: { ...other.controls, scope: elsewhere } }]),
      ).toEqual([]);
      // The same person elsewhere, as they said; the task's own site isn't signed in to there.
      expect(offered([chosen, site(other, { sites: ["https://other.example.org"] })])).toEqual([]);
      const acme = site(chosen, { loginUrl: "https://example.com/acme" });
      const acmePin = pinFor(TASK, acme, "env-here", projectId)!;
      expect(stillPinned(acmePin, acme)).toBe(true);
      expect(stillPinned(acmePin, site(acme, { loginUrl: "https://example.com/other" }))).toBe(
        false,
      );
    }).pipe(Effect.scoped),
  );
});
