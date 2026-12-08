/**
 * A pinned scheduled task whose run waited runs once more per sign-in seen working here after the
 * wait began, marked used on the pin (`replayedFor`) before the run. The gate settles the wait. A
 * paused task, even one paused as its replay starts, keeps it until turned back on. Pins whose
 * task is gone are dropped.
 */
import { ScheduledTaskId, type AccountSummary } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { ScheduledTaskService } from "../../scheduledTasks/ScheduledTaskService.ts";
import { forkParked } from "../../serverActivation.ts";
import type { TaskPin } from "./AccountPersistence.ts";
import { AccountsService } from "./AccountsService.ts";
import { pinBinds, samePin } from "./taskPinRules.ts";

/** The latest moment a waiting pin's evidence is used up to: its wait start, or a replay's sign-in. */
const usedUpTo = (pin: TaskPin & { readonly waiting: string }) =>
  Math.max(
    Date.parse(pin.waiting),
    pin.replayedFor === undefined ? Number.NEGATIVE_INFINITY : Date.parse(pin.replayedFor),
  );

/** Waiting pins whose sign-in was seen signed in after the wait began and after any replay used. */
const resumablePins = (
  pins: ReadonlyArray<TaskPin>,
  accounts: ReadonlyArray<Pick<AccountSummary, "accountId" | "signIn">>,
) =>
  pins.flatMap((pin) => {
    const signIn = accounts.find((row) => row.accountId === pin.accountId)?.signIn;
    return pin.waiting !== undefined &&
      signIn?.state === "signed-in" &&
      Date.parse(signIn.at) > usedUpTo({ ...pin, waiting: pin.waiting })
      ? [{ pin, at: signIn.at }]
      : [];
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
    const resume = Effect.fn("TaskResume.resume")(function* (
      rows: ReadonlyArray<AccountSummary>,
      woken: "sign-in" | "scheduler",
    ) {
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
      for (const { pin, at } of resumablePins(pins, rows)) {
        if (woken === "sign-in" && busy.has(pin.scheduledTaskId)) continue;
        busy.delete(pin.scheduledTaskId);
        const task = tasksById.get(pin.scheduledTaskId);
        // Paused, or no longer bound by this pin: its gate settles nothing, so it keeps the wait
        // and the sign-in stays unused for when it is turned back on.
        if (task === undefined || !task.enabled || !pinBinds(pin, task.projectId)) continue;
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
        // Compare-and-set, back as this pass read it: the claim, or, inside the replay's own run
        // slot, the wait its gate settled for a run that then found the task paused.
        const unclaim = (orSettled: boolean) =>
          accounts
            .updateTaskPin(pin.scheduledTaskId, (current) => {
              if (current === undefined) return current;
              const settled = orSettled && current.waiting === undefined && samePin(current, pin);
              if (!settled && !stillAs(current, at)) return current;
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
          .replay(ScheduledTaskId.make(pin.scheduledTaskId), unclaim(true))
          .pipe(Effect.orElseSucceed(() => "refused" as const));
        if (ran !== "busy") continue;
        busy.add(pin.scheduledTaskId);
        yield* unclaim(false);
      }
    });
    // A sign-in seen, or a scheduler change such as a run ending, which frees a replay it refused.
    const wakes = Stream.merge(
      accounts.changes.pipe(Stream.map((snapshot) => [snapshot.accounts, "sign-in"] as const)),
      tasks.subscribeList().pipe(
        // A run ending may come with nobody there: a store whose key would ask stays closed.
        Stream.filterEffect(() =>
          accounts.openWithoutPrompt.pipe(Effect.orElseSucceed(() => false)),
        ),
        Stream.mapEffect(() =>
          accounts.snapshot.pipe(
            Effect.map((snapshot) => [snapshot.accounts, "scheduler"] as const),
            Effect.orElseSucceed(() => [[], "scheduler"] as const),
          ),
        ),
        Stream.catch(() => Stream.empty),
      ),
    );
    yield* forkParked(
      wakes.pipe(Stream.runForEach(([rows, woken]) => resume(rows, woken).pipe(Effect.ignore))),
    );
  }),
);
