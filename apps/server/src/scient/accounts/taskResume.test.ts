import { describe, expect, it } from "@effect/vitest";
import { ScheduledTaskError, type AccountsSnapshot, type ScheduledTask } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";

import { ScheduledTaskService } from "../../scheduledTasks/ScheduledTaskService.ts";
import { CredentialAnalytics } from "../../telemetry/CredentialAnalytics.ts";
import type { TaskPin } from "./AccountPersistence.ts";
import { fakeAccounts } from "./Accounts.testkit.ts";
import { AccountsService } from "./AccountsService.ts";
import { taskResumeLayer } from "./taskResume.ts";

const WAITED = "2026-11-26T11:00:00.000Z";
const pin = (scheduledTaskId: string, waiting = true): TaskPin => ({
  scheduledTaskId,
  accountId: "acc_hours0001" as TaskPin["accountId"],
  profileId: "work" as TaskPin["profileId"],
  environmentId: "env-here",
  username: "dana@example.test",
  ...(waiting ? { waiting: WAITED } : {}),
});

/**
 * Two changes in Accounts, each with the row seen signed in at `at` (the second as the replay's own
 * write publishes it), and the scheduler's answer: busy, or a run whose gate leaves the pin as
 * `gate` makes it. Returns the runs both passes made. Called again on the same pins: a restart.
 */
const resumeOnce = Effect.fn("resumeOnce")(function* (
  pins: Map<string, TaskPin>,
  at: string,
  scheduler: {
    readonly busy: boolean;
    readonly enabled?: boolean;
    readonly listed?: ReadonlyArray<string>;
    readonly gate?: (current: TaskPin) => TaskPin;
    /** Tasks whose stored pin can't be read; a drop takes one off. */
    readonly unreadable?: string[];
    /** Unreadable pins dropped, by task. */
    readonly dropped?: string[];
  },
) {
  const ran: string[] = [];
  const passed = yield* Deferred.make<ReadonlyArray<string>>();
  let reads = 0;
  const seen = {
    accounts: [{ accountId: "acc_hours0001", signIn: { state: "signed-in", at } }],
  } as unknown as AccountsSnapshot;
  const accounts = AccountsService.of({
    ...fakeAccounts({}).service,
    // Passes run one at a time: the third change's read of the pins means the first two are done.
    changes: Stream.make(seen, seen, seen),
    taskPins: Effect.suspend(() =>
      ++reads === 3 ? Deferred.succeed(passed, [...ran]) : Effect.void,
    ).pipe(Effect.map(() => [...pins.values()])),
    unreadableTaskPins: Effect.sync(() => [...(scheduler.unreadable ?? [])]),
    updateTaskPin: (id, update, options) =>
      Effect.sync(() => {
        const at = scheduler.unreadable?.indexOf(id) ?? -1;
        if (options?.dropUnreadable === true && at >= 0) {
          scheduler.unreadable!.splice(at, 1);
          scheduler.dropped?.push(id);
        }
        const next = update(pins.get(id));
        if (next === undefined) pins.delete(id);
        else pins.set(id, next);
      }),
  });
  const tasks = Layer.mock(ScheduledTaskService)({
    subscribeList: () => Stream.empty,
    list: () =>
      Effect.succeed({
        tasks: (scheduler.listed ?? ["task:hours"]).map((id) => ({
          id,
          enabled: scheduler.enabled ?? true,
        })) as unknown as Array<ScheduledTask>,
      }),
    replay: (id) =>
      Effect.sync(() => {
        ran.push(id);
        if (scheduler.busy) return "busy" as const;
        const current = pins.get(id);
        if (current !== undefined && scheduler.gate !== undefined)
          pins.set(id, scheduler.gate(current));
        return "ran" as const;
      }),
  });
  return yield* Effect.gen(function* () {
    yield* Layer.build(taskResumeLayer);
    return yield* Deferred.await(passed);
  }).pipe(Effect.provideService(AccountsService, accounts), Effect.provide(tasks), Effect.scoped);
});

/** The gate on a run that goes through: it settles the wait. */
const goesThrough = ({ waiting: _settled, waitingFor: _why, ...rest }: TaskPin): TaskPin => ({
  ...rest,
  last: "worked",
});

describe("taskResumeLayer", () => {
  it.effect("runs a waiting task once on a newer sign-in; its run settles the wait", () =>
    Effect.gen(function* () {
      const pins = new Map([["task:hours", pin("task:hours")]]);
      expect(
        yield* resumeOnce(pins, "2026-11-26T12:00:00.000Z", { busy: false, gate: goesThrough }),
      ).toEqual(["task:hours"]);
      expect(pins.get("task:hours")?.waiting).toBeUndefined();
    }),
  );

  it.effect("keeps the wait when the replay waits again, and never replays on that sign-in", () =>
    Effect.gen(function* () {
      const pins = new Map([
        ["task:hours", { ...pin("task:hours"), waitingFor: "computer" as const }],
      ]);
      // The gate found the site out of reach again: it keeps the wait from its first run.
      const waitsAgain = (current: TaskPin): TaskPin => ({ ...current, last: "unreachable" });
      const seenAt = "2026-11-26T12:00:00.000Z";
      // regression: the gate's write of the same wait woke the resume, which replayed on the same
      // sign-in again: a run, and a visit to the site, on every change until the site answered.
      expect(yield* resumeOnce(pins, seenAt, { busy: false, gate: waitsAgain })).toEqual([
        "task:hours",
      ]);
      // regression: the replay cleared the wait the gate had just kept, losing the next replay.
      expect(pins.get("task:hours")).toMatchObject({
        waiting: WAITED,
        waitingFor: "computer",
        replayedFor: seenAt,
      });
      // A restart reads the sign-in as used.
      expect(yield* resumeOnce(pins, seenAt, { busy: false, gate: waitsAgain })).toEqual([]);
      // A newer one replays it again, once.
      expect(
        yield* resumeOnce(pins, "2026-11-26T13:00:00.000Z", { busy: false, gate: waitsAgain }),
      ).toEqual(["task:hours"]);
    }),
  );

  it.effect("keeps the wait when the scheduler can't run it yet", () =>
    Effect.gen(function* () {
      const pins = new Map([["task:hours", pin("task:hours")]]);
      // regression: the wait was cleared before a run the scheduler refused, losing the replay.
      expect(yield* resumeOnce(pins, "2026-11-26T12:00:00.000Z", { busy: true })).toEqual([
        "task:hours",
      ]);
      expect(pins.get("task:hours")?.waiting).toBe(WAITED);
      // regression: a refused replay used up the sign-in, so after a restart nothing replayed it.
      expect(pins.get("task:hours")?.replayedFor).toBeUndefined();
      expect(
        yield* resumeOnce(pins, "2026-11-26T12:00:00.000Z", { busy: false, gate: goesThrough }),
      ).toEqual(["task:hours"]);
    }),
  );

  it.effect("never runs a paused task; it keeps its wait", () =>
    Effect.gen(function* () {
      const pins = new Map([["task:hours", pin("task:hours")]]);
      // regression: Run now skips the paused check, so a sign-in ran a task the person paused.
      expect(
        yield* resumeOnce(pins, "2026-11-26T12:00:00.000Z", { busy: false, enabled: false }),
      ).toEqual([]);
      expect(pins.get("task:hours")?.waiting).toBe(WAITED);
    }),
  );

  it.effect("replays a paused task on the scheduler change that turns it back on", () =>
    Effect.gen(function* () {
      const pins = new Map([["task:hours", pin("task:hours")]]);
      const ran: string[] = [];
      let enabled = false;
      const listedPaused = yield* Deferred.make<void>();
      const replayed = yield* Deferred.make<void>();
      const switched = yield* Queue.unbounded<void>();
      const row = {
        accountId: "acc_hours0001",
        signIn: { state: "signed-in", at: "2026-11-26T12:00:00.000Z" },
      };
      const accounts = AccountsService.of({
        ...fakeAccounts({}).service,
        changes: Stream.make({ accounts: [row] } as unknown as AccountsSnapshot),
        snapshot: Effect.succeed({ accounts: [row] } as never),
        taskPins: Effect.sync(() => [...pins.values()]),
        updateTaskPin: (id, update) =>
          Effect.sync(() => {
            const next = update(pins.get(id));
            if (next === undefined) pins.delete(id);
            else pins.set(id, next);
          }),
      });
      const tasks = Layer.mock(ScheduledTaskService)({
        subscribeList: () => Stream.fromQueue(switched).pipe(Stream.as({ tasks: [] } as never)),
        list: () =>
          Effect.sync(() => ({
            tasks: [{ id: "task:hours", enabled }] as unknown as Array<ScheduledTask>,
          })).pipe(
            Effect.tap(() => (enabled ? Effect.void : Deferred.succeed(listedPaused, undefined))),
          ),
        replay: (id) =>
          Effect.sync(() => ran.push(id)).pipe(
            Effect.andThen(Deferred.succeed(replayed, undefined)),
            Effect.as("ran" as const),
          ),
      });
      yield* Effect.gen(function* () {
        yield* Layer.build(taskResumeLayer);
        yield* Deferred.await(listedPaused);
        // regression: turned back on, it waited for the next Accounts change, maybe days.
        enabled = true;
        yield* Queue.offer(switched, undefined);
        yield* Deferred.await(replayed);
      }).pipe(
        Effect.provideService(AccountsService, accounts),
        Effect.provide(tasks),
        Effect.scoped,
      );
      expect(ran).toEqual(["task:hours"]);
      expect(pins.get("task:hours")?.replayedFor).toBe("2026-11-26T12:00:00.000Z");
    }),
  );

  it.effect("replays a task refused as running, then paused, once it is turned back on", () =>
    Effect.gen(function* () {
      const pins = new Map([["task:hours", pin("task:hours")]]);
      const ran: string[] = [];
      let enabled = true;
      let busy = true;
      const refused = yield* Deferred.make<void>();
      const listedPaused = yield* Deferred.make<void>();
      const replayed = yield* Deferred.make<void>();
      const switched = yield* Queue.unbounded<void>();
      const row = {
        accountId: "acc_hours0001",
        signIn: { state: "signed-in", at: "2026-11-26T12:00:00.000Z" },
      };
      const accounts = AccountsService.of({
        ...fakeAccounts({}).service,
        changes: Stream.make({ accounts: [row] } as unknown as AccountsSnapshot),
        snapshot: Effect.succeed({ accounts: [row] } as never),
        taskPins: Effect.sync(() => [...pins.values()]),
        updateTaskPin: (id, update) =>
          Effect.sync(() => {
            const next = update(pins.get(id));
            if (next === undefined) pins.delete(id);
            else pins.set(id, next);
          }),
      });
      const tasks = Layer.mock(ScheduledTaskService)({
        subscribeList: () => Stream.fromQueue(switched).pipe(Stream.as({ tasks: [] } as never)),
        list: () =>
          Effect.sync(() => ({
            tasks: [{ id: "task:hours", enabled }] as unknown as Array<ScheduledTask>,
          })).pipe(
            Effect.tap(() => (enabled ? Effect.void : Deferred.succeed(listedPaused, undefined))),
          ),
        replay: (id) =>
          Effect.suspend(() => {
            ran.push(id);
            if (!busy) {
              pins.set(id, goesThrough(pins.get(id)!));
              return Deferred.succeed(replayed, undefined).pipe(Effect.as("ran" as const));
            }
            busy = false;
            return Deferred.succeed(refused, undefined).pipe(Effect.as("busy" as const));
          }),
      });
      yield* Effect.gen(function* () {
        yield* Layer.build(taskResumeLayer);
        yield* Deferred.await(refused);
        enabled = false;
        yield* Queue.offer(switched, undefined);
        yield* Deferred.await(listedPaused);
        // regression: pausing forgot the refused replay while its sign-in stayed used, so turning
        // the task back on replayed nothing.
        enabled = true;
        yield* Queue.offer(switched, undefined);
        yield* Deferred.await(replayed);
      }).pipe(
        Effect.provideService(AccountsService, accounts),
        Effect.provide(tasks),
        Effect.scoped,
      );
      expect(ran).toEqual(["task:hours", "task:hours"]);
      expect(pins.get("task:hours")?.waiting).toBeUndefined();
    }),
  );

  it.effect(
    "drops a pin that can't be read once its task is gone, never one whose task is here",
    () =>
      Effect.gen(function* () {
        const pins = new Map<string, TaskPin>();
        const dropped: string[] = [];
        const unreadable = ["task:hours", "task:gone"];
        yield* resumeOnce(pins, "2026-11-26T12:00:00.000Z", { busy: false, unreadable, dropped });
        // regression: an unreadable pin outlived its task forever.
        expect(dropped).toEqual(["task:gone"]);
        expect(unreadable).toEqual(["task:hours"]);
      }),
  );

  it.effect("drops the pins of deleted tasks on every pass, waiting or not", () =>
    Effect.gen(function* () {
      const pins = new Map([
        ["task:hours", pin("task:hours", false)],
        ["task:gone", pin("task:gone", false)],
      ]);
      expect(yield* resumeOnce(pins, "2026-11-26T12:00:00.000Z", { busy: false })).toEqual([]);
      expect([...pins.keys()]).toEqual(["task:hours"]);
    }),
  );

  it.effect("tries a refused replay again when the scheduler's run ends", () =>
    Effect.gen(function* () {
      const pins = new Map([["task:hours", pin("task:hours")]]);
      const ran: string[] = [];
      let busy = true;
      const refused = yield* Deferred.make<void>();
      const settled = yield* Deferred.make<void>();
      const ended = yield* Queue.unbounded<void>();
      const accounts = AccountsService.of({
        ...fakeAccounts({}).service,
        changes: Stream.make({
          accounts: [
            {
              accountId: "acc_hours0001",
              signIn: { state: "signed-in", at: "2026-11-26T12:00:00.000Z" },
            },
          ],
        } as unknown as AccountsSnapshot),
        snapshot: Effect.succeed({
          accounts: [
            {
              accountId: "acc_hours0001",
              signIn: { state: "signed-in", at: "2026-11-26T12:00:00.000Z" },
            },
          ],
        } as never),
        taskPins: Effect.sync(() => [...pins.values()]),
        updateTaskPin: (id, update) =>
          Effect.sync(() => {
            const next = update(pins.get(id));
            if (next === undefined) pins.delete(id);
            else pins.set(id, next);
          }),
      });
      const tasks = Layer.mock(ScheduledTaskService)({
        subscribeList: () => Stream.fromQueue(ended).pipe(Stream.as({ tasks: [] } as never)),
        list: () =>
          Effect.succeed({
            tasks: [{ id: "task:hours", enabled: true }] as unknown as Array<ScheduledTask>,
          }),
        replay: (id) =>
          Effect.suspend(() => {
            ran.push(id);
            if (!busy) {
              pins.set(id, goesThrough(pins.get(id)!));
              return Deferred.succeed(settled, undefined).pipe(Effect.as("ran" as const));
            }
            busy = false;
            return Deferred.succeed(refused, undefined).pipe(Effect.as("busy" as const));
          }),
      });
      yield* Effect.gen(function* () {
        yield* Layer.build(taskResumeLayer);
        yield* Deferred.await(refused);
        // regression: a replay refused while the task ran waited for the next sign-in, forever.
        yield* Queue.offer(ended, undefined);
        yield* Deferred.await(settled);
      }).pipe(
        Effect.provideService(AccountsService, accounts),
        Effect.provide(tasks),
        Effect.scoped,
      );
      expect(ran).toEqual(["task:hours", "task:hours"]);
      expect(pins.get("task:hours")?.waiting).toBeUndefined();
    }),
  );

  it.effect(
    "never retries a replay the scheduler refused for another reason on its own changes",
    () =>
      Effect.gen(function* () {
        const pins = new Map([["task:hours", pin("task:hours")]]);
        const ran: string[] = [];
        const refused = yield* Deferred.make<void>();
        const looked = yield* Deferred.make<void>();
        const changed = yield* Queue.unbounded<void>();
        const row = {
          accountId: "acc_hours0001",
          signIn: { state: "signed-in", at: "2026-11-26T12:00:00.000Z" },
        };
        let snapshots = 0;
        const accounts = AccountsService.of({
          ...fakeAccounts({}).service,
          changes: Stream.make({ accounts: [row] } as unknown as AccountsSnapshot),
          // Read once per scheduler change: the second read is the second change, handled.
          snapshot: Effect.suspend(() =>
            ++snapshots === 2 ? Deferred.succeed(looked, undefined) : Effect.void,
          ).pipe(Effect.as({ accounts: [row] } as never)),
          taskPins: Effect.sync(() => [...pins.values()]),
          updateTaskPin: (id, update) =>
            Effect.sync(() => {
              const next = update(pins.get(id));
              if (next === undefined) pins.delete(id);
              else pins.set(id, next);
            }),
        });
        const tasks = Layer.mock(ScheduledTaskService)({
          subscribeList: () => Stream.fromQueue(changed).pipe(Stream.as({ tasks: [] } as never)),
          list: () =>
            Effect.succeed({
              tasks: [{ id: "task:hours", enabled: true }] as unknown as Array<ScheduledTask>,
            }),
          // The run is reserved, then its record can't be written: a list change, every time.
          replay: (id) =>
            Effect.suspend(() => {
              ran.push(id);
              return Deferred.succeed(refused, undefined).pipe(
                Effect.andThen(
                  Effect.fail(
                    new ScheduledTaskError({ message: "Could not record schedule task run." }),
                  ),
                ),
              );
            }),
        });
        yield* Effect.gen(function* () {
          yield* Layer.build(taskResumeLayer);
          yield* Deferred.await(refused);
          yield* Queue.offer(changed, undefined);
          yield* Queue.offer(changed, undefined);
          yield* Deferred.await(looked);
        }).pipe(
          Effect.provideService(AccountsService, accounts),
          Effect.provide(tasks),
          Effect.scoped,
        );
        // regression: each list change the failed run made replayed it again.
        expect(ran).toEqual(["task:hours"]);
        expect(pins.get("task:hours")?.waiting).toBe(WAITED);
      }),
  );

  it.effect("reads nothing from Accounts on a scheduler change while its store would ask", () =>
    Effect.gen(function* () {
      let open = false;
      /** Each ask, and whether the store could open without the person then. */
      const asks: boolean[] = [];
      const read = yield* Deferred.make<ReadonlyArray<boolean>>();
      const accounts = AccountsService.of({
        ...fakeAccounts({}).service,
        changes: Stream.never,
        openWithoutPrompt: Effect.sync(() => {
          asks.push(open);
          const was = open;
          // The person opens Accounts before the next change.
          open = true;
          return was;
        }),
        snapshot: Effect.suspend(() => Deferred.succeed(read, [...asks])).pipe(
          Effect.as({ accounts: [] } as never),
        ),
      });
      const tasks = Layer.mock(ScheduledTaskService)({
        // Two runs end: one before the person opens Accounts, one after.
        subscribeList: () => Stream.make([], []) as never,
        list: () => Effect.succeed({ tasks: [] }),
      });
      yield* Effect.gen(function* () {
        yield* Layer.build(taskResumeLayer);
        // regression: the first change read Accounts, asking for the keychain with nobody there.
        expect(yield* Deferred.await(read)).toEqual([false, true]);
      }).pipe(
        Effect.provideService(AccountsService, accounts),
        Effect.provide(tasks),
        Effect.scoped,
      );
    }),
  );

  it.effect("counts the replay a sign-in's return ran, and how long its task waited", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-11-26T13:00:00.000Z"));
      const pins = new Map([["task:hours", pin("task:hours")]]);
      const recorded: Array<readonly [string, unknown, unknown]> = [];
      const settled = yield* Deferred.make<void>();
      const accounts = AccountsService.of({
        ...fakeAccounts({}).service,
        changes: Stream.make({
          accounts: [
            {
              accountId: "acc_hours0001",
              details: { kind: "website", sites: ["https://hours.example.org"] },
              signIn: { state: "signed-in", at: "2026-11-26T12:00:00.000Z" },
            },
          ],
        } as unknown as AccountsSnapshot),
        taskPins: Effect.sync(() => [...pins.values()]),
        updateTaskPin: (id, update) => Effect.sync(() => void pins.set(id, update(pins.get(id))!)),
      });
      const tasks = Layer.mock(ScheduledTaskService)({
        subscribeList: () => Stream.empty,
        list: () =>
          Effect.succeed({
            tasks: [{ id: "task:hours", enabled: true }] as unknown as Array<ScheduledTask>,
          }),
        replay: () => Effect.succeed("ran" as const),
      });
      const credentials = Layer.mock(CredentialAnalytics)({
        record: (name, credential, fields) =>
          Effect.sync(() => void recorded.push([name, credential, fields])).pipe(
            Effect.andThen(Deferred.succeed(settled, undefined)),
          ),
      });
      yield* Effect.gen(function* () {
        yield* Layer.build(taskResumeLayer);
        yield* Deferred.await(settled);
      }).pipe(
        Effect.provideService(AccountsService, accounts),
        Effect.provide(Layer.merge(tasks, credentials)),
        Effect.scoped,
      );
      expect(recorded).toEqual([
        [
          "credential.resumed",
          { kind: "website", id: "acc_hours0001", site: "https://hours.example.org" },
          { outcome: "ran", waitMs: 2 * 3_600_000 },
        ],
      ]);
    }),
  );
});
