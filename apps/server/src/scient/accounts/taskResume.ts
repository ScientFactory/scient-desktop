/**
 * A pinned scheduled task whose run waited runs once more per sign-in seen working here after the
 * wait began, marked used on the pin (`replayedFor`) before the run. The gate settles the wait. A
 * paused task, even one paused as its replay starts, keeps it until turned back on. Pins whose
 * task is gone are dropped.
 */
import { ScheduledTaskId, type AccountSummary } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { ScheduledTaskService } from "../../scheduledTasks/ScheduledTaskService.ts";
import { forkParked } from "../../serverActivation.ts";
import { accountCredential } from "../../telemetry/AccountCredentialAnalytics.ts";
import {
  withCredentialAnalytics,
  type CredentialEvents,
} from "../../telemetry/CredentialAnalytics.ts";
import type { TaskPin } from "./AccountPersistence.ts";
import { AccountsService } from "./AccountsService.ts";
import { otherWays, pinBinds, type PinnedAmong } from "./taskPinRules.ts";

/** The latest moment a waiting pin's evidence is used up to: its wait start, or a replay's sign-in. */
const usedUpTo = (pin: TaskPin & { readonly waiting: string }) =>
  Math.max(
    Date.parse(pin.waiting),
    pin.replayedFor === undefined ? Number.NEGATIVE_INFINITY : Date.parse(pin.replayedFor),
  );

/**
 * Waiting pins with a way into their account seen signed in after the wait began and after any
 * replay used, by the newest such moment.
 */
export const resumablePins = (pins: ReadonlyArray<TaskPin>, among: PinnedAmong) =>
  pins.flatMap((pin) => {
    if (pin.waiting === undefined) return [];
    const after = usedUpTo({ ...pin, waiting: pin.waiting });
    const seen = [
      ...among.accounts.filter((row) => row.accountId === pin.accountId),
      ...otherWays(pin, among),
    ]
      .flatMap(({ signIn }) =>
        signIn?.state === "signed-in" && (pin.waitingFor !== "identity" || signIn.by === "action")
          ? [signIn.at]
          : [],
      )
      .filter((at) => Date.parse(at) > after)
      .toSorted((a, b) => Date.parse(b) - Date.parse(a))[0];
    return seen === undefined ? [] : [{ pin, at: seen }];
  });

export const taskResumeLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const accounts = yield* AccountsService;
    const tasks = yield* ScheduledTaskService;
    /**
     * Tasks whose replay the scheduler refused as already running, which may be a run still in its
     * gate. Their claim is undone, so only a scheduler change (such as that run ending) retries
     * them: the claim and undo's own Accounts changes don't.
     */
    const busy = new Set<string>();
    /** Each wait's last reported outcome: a replay refused or busy again says nothing new. */
    const reported = new Map<string, string>();
    /** The waiting work a sign-in's return tried, and how long it had waited. */
    const resumed = Effect.fn("TaskResume.resumed")(function* (
      pin: TaskPin,
      rows: ReadonlyArray<AccountSummary>,
      outcome: CredentialEvents["credential.resumed"]["outcome"],
    ) {
      const key = `${outcome}:${pin.waiting}`;
      if (reported.get(pin.scheduledTaskId) === key) return;
      if (outcome === "ran" || outcome === "dropped") reported.delete(pin.scheduledTaskId);
      else reported.set(pin.scheduledTaskId, key);
      const row = rows.find((account) => account.accountId === pin.accountId);
      const credential = row === undefined ? undefined : accountCredential(row);
      if (credential === undefined) return;
      const since = Date.parse(pin.waiting ?? "");
      const now = yield* Clock.currentTimeMillis;
      yield* withCredentialAnalytics((credentials) =>
        credentials.record("credential.resumed", credential, {
          outcome,
          ...(Number.isFinite(since) ? { waitMs: Math.max(0, now - since) } : {}),
        }),
      );
    }, Effect.ignoreCause());
    const resume = Effect.fn("TaskResume.resume")(function* (
      among: PinnedAmong,
      woken: "sign-in" | "scheduler",
    ) {
      const rows = among.accounts;
      // Pins before tasks: a pin is written only for a task that exists, so one seen here whose
      // task the later list lacks was deleted, never one not yet listed.
      const pins = yield* accounts.taskPins;
      const unreadable = yield* accounts.unreadableTaskPins;
      if (pins.length === 0 && unreadable.length === 0) return;
      const tasksById = new Map(
        (yield* tasks.list()).tasks.map((task) => [task.id as string, task] as const),
      );
      for (const pin of pins)
        if (!tasksById.has(pin.scheduledTaskId))
          yield* accounts.updateTaskPin(pin.scheduledTaskId, () => undefined);
      // A pin that can't be read names its task; once that task is gone, nothing it blocks is left.
      for (const taskId of new Set(unreadable))
        if (!tasksById.has(taskId))
          yield* accounts.updateTaskPin(taskId, (current) => current, { dropUnreadable: true });
      for (const taskId of busy)
        if (!pins.some((pin) => pin.scheduledTaskId === taskId && pin.waiting !== undefined))
          busy.delete(taskId);
      // A sign-in not yet used, on any wake: a paused task turned back on is a scheduler change.
      for (const { pin, at } of resumablePins(pins, among)) {
        if (woken === "sign-in" && busy.has(pin.scheduledTaskId)) continue;
        busy.delete(pin.scheduledTaskId);
        const task = tasksById.get(pin.scheduledTaskId);
        // Paused, or no longer bound by this pin: its gate settles nothing, so it keeps the wait
        // and the sign-in stays unused for when it is turned back on.
        if (task === undefined) {
          yield* resumed(pin, rows, "dropped");
          continue;
        }
        if (!task.enabled || !pinBinds(pin, task.projectId)) continue;
        // The sign-in is marked used before the run, only if the pin is still as read: a replay
        // that waits again, a restart or an unrelated change never replays on it again.
        const stillAs = (
          current: TaskPin | undefined,
          replayedFor: string | undefined,
        ): current is TaskPin =>
          current !== undefined &&
          current.waiting === pin.waiting &&
          current.replayedFor === replayedFor;
        let claimed = false;
        yield* accounts
          .updateTaskPin(pin.scheduledTaskId, (current) => {
            if (!stillAs(current, pin.replayedFor)) return current;
            claimed = true;
            return { ...current, replayedFor: at };
          })
          .pipe(Effect.catch(() => Effect.sync(() => void (claimed = false))));
        if (!claimed) continue;
        // Compare-and-set, back as this pass read it: the claim undone. A wait the replay's gate
        // settled for a run that then found the task paused, the gate puts back first.
        const unclaim = accounts
          .updateTaskPin(pin.scheduledTaskId, (current) => {
            if (!stillAs(current, at)) return current;
            const { waiting: _wait, waitingFor: _why, replayedFor: _claim, ...rest } = current;
            const { waiting, waitingFor, replayedFor } = pin;
            return {
              ...rest,
              ...(waiting === undefined ? {} : { waiting }),
              ...(waitingFor === undefined ? {} : { waitingFor }),
              ...(replayedFor === undefined ? {} : { replayedFor }),
            };
          })
          .pipe(Effect.ignore);
        // A run it starts passes the gate, which settles the wait or keeps it when the run waits
        // again. A refusal waits for the next sign-in. Paused, even after this pass listed it, the
        // sign-in goes back unused for the change that turns it back on; "busy" may be a run still
        // in its gate, so it goes back for the scheduler change that frees it.
        const ran = yield* tasks
          .replay(ScheduledTaskId.make(pin.scheduledTaskId), unclaim)
          .pipe(Effect.orElseSucceed(() => "refused" as const));
        if (ran !== "paused") yield* resumed(pin, rows, ran);
        if (ran !== "busy") continue;
        busy.add(pin.scheduledTaskId);
        yield* unclaim;
      }
    });
    // A sign-in seen, or a scheduler change such as a run ending, which frees a replay it refused.
    const wakes = Stream.merge(
      accounts.changes.pipe(Stream.map((snapshot) => [snapshot, "sign-in"] as const)),
      tasks.subscribeList().pipe(
        // A run ending may come with nobody there: a store whose key would ask stays closed.
        Stream.filterEffect(() =>
          accounts.openWithoutPrompt.pipe(Effect.orElseSucceed(() => false)),
        ),
        Stream.mapEffect(() =>
          accounts.snapshot.pipe(
            Effect.map((snapshot) => [snapshot, "scheduler"] as const),
            Effect.orElseSucceed(() => [{ accounts: [] }, "scheduler"] as const),
          ),
        ),
        Stream.catch(() => Stream.empty),
      ),
    );
    yield* forkParked(
      wakes.pipe(Stream.runForEach(([among, woken]) => resume(among, woken).pipe(Effect.ignore))),
    );
  }),
);
