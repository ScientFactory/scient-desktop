// oxlint-disable effecttsgo/node-builtin-import -- A task's id uses the operating system CSPRNG.
import { AccountsError, type AccountSummary } from "@t3tools/contracts/scient/accounts";
import {
  type EnvironmentId,
  type ProjectId,
  ScheduledTaskId,
} from "@t3tools/contracts/baseSchemas";
import { SCHEDULED_TASK_CHANGED_ELSEWHERE } from "@t3tools/contracts/scient/scheduledTaskRevision";
import {
  ScheduledTaskError,
  type ScheduledTaskUpsertInput,
} from "@t3tools/contracts/scheduledTask";
import { choiceMark } from "@t3tools/shared/scientAccountIdentity";
import * as NodeCrypto from "node:crypto";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  scheduledTaskIdForCommand,
  ScheduledTaskService,
} from "../../scheduledTasks/ScheduledTaskService.ts";
import type { TaskPin } from "./AccountPersistence.ts";
import { AccountsService } from "./AccountsService.ts";
import { pinBinds, pinMark, samePin, stillPinned } from "./taskPinRules.ts";
import { LettingGo, pinFor } from "./taskPins.ts";

const fail = (reason: AccountsError["reason"], message: string) =>
  new AccountsError({ reason, message });

const schedulerHere = Effect.serviceOption(ScheduledTaskService).pipe(
  Effect.flatMap((scheduler) =>
    Option.isNone(scheduler)
      ? fail("unavailable", "Scheduled tasks aren't available on this computer.")
      : Effect.succeed(scheduler.value),
  ),
);

/** What a task's pin was: `unreadable` says nothing of whose it is. */
type Before = TaskPin | "unreadable" | undefined;

/** Whether `before` already runs the task with this sign-in, as it is now. */
const alreadyAs = (before: Before, account: AccountSummary): before is TaskPin =>
  before !== undefined && before !== "unreadable" && stillPinned(before, account);

/**
 * The pin a task gets to run as `account`, or why it can't. One it already runs with changes only
 * how: a run still waiting for that sign-in goes on waiting.
 */
const pinOf = Effect.fnUntraced(function* (
  task: {
    readonly id: string;
    readonly projectId: ProjectId;
    readonly schedule: { readonly type: string };
  },
  account: AccountSummary,
  environmentId: EnvironmentId,
  only: boolean,
  before: Before,
) {
  // A webhook's deliveries can't be replayed once a signed-out run skipped one.
  if (task.schedule.type === "webhook")
    return yield* fail(
      "invalid-input",
      "A webhook task can't be pinned: its deliveries can't wait for a sign-in.",
    );
  if (account.details.kind !== "website")
    return yield* fail("invalid-input", "Pin a task to a website or university sign-in.");
  const pin = pinFor(task.id, account, environmentId, task.projectId, only);
  if (pin === undefined)
    return yield* fail(
      "invalid-input",
      `${account.name} has no username yet, so its identity can't be checked. Check it first.`,
    );
  if (!alreadyAs(before, account) || before.environmentId !== environmentId) return pin;
  const { anyWay: _how, ...kept } = before;
  return { ...kept, ...pin };
});

/** The task's pin as its person sees it: its `mark`, or null for none. */
const markNow = Effect.fn("AccountsTasks.markNow")(function* (scheduledTaskId: string) {
  const { taskPins } = yield* (yield* AccountsService).snapshot;
  return taskPins?.find((pin) => pin.scheduledTaskId === scheduledTaskId)?.mark ?? null;
});

/**
 * Saves a scheduled task and the account it runs as, or neither: no run starts in between, and a
 * save the scheduler refuses, such as one over newer settings, leaves the account it had. Until
 * both are in, its pin says no account, so a stop half way leaves the task waiting to be pinned.
 */
export const saveTaskAs = Effect.fn("AccountsTasks.saveTaskAs")(function* (input: {
  readonly task: ScheduledTaskUpsertInput;
  readonly account: AccountSummary | undefined;
  readonly environmentId: EnvironmentId;
  readonly only: boolean;
  /** The pin this replaces (`AccountTaskPin.mark`), null for none. */
  readonly was: string | null;
  /** Who the sign-in was when the person chose it (`choiceMark`); none when they chose nothing. */
  readonly as?: string | undefined;
}) {
  const accounts = yield* AccountsService;
  const scheduler = yield* schedulerHere;
  const id =
    input.task.id ??
    (input.task.commandId
      ? scheduledTaskIdForCommand(input.task.commandId)
      : ScheduledTaskId.make(`scheduled-task:${NodeCrypto.randomUUID()}`));
  const task = { ...input.task, id };
  const save = scheduler.upsert(task);
  const set = (pin: TaskPin | "held" | undefined) =>
    accounts.updateTaskPin(id, () => pin, { dropUnreadable: true });
  return yield* accounts.withTaskEdit(
    id,
    Effect.gen(function* () {
      const changed = new ScheduledTaskError({
        message: "The account this task runs as changed meanwhile. Review it and save again.",
        taskId: id,
        reason: SCHEDULED_TASK_CHANGED_ELSEWHERE,
      });
      if ((yield* markNow(id)) !== input.was) return yield* changed;
      const before = yield* accounts.taskPinOf(id);
      const saveThen = Effect.fnUntraced(function* (next: TaskPin | undefined) {
        yield* set("held");
        const saved = yield* save.pipe(
          Effect.onError(() =>
            before === "unreadable" ? Effect.void : set(before).pipe(Effect.ignore),
          ),
        );
        yield* set(next);
        return saved;
      });
      if (input.account === undefined)
        return yield* before === undefined
          ? save
          : saveThen(undefined).pipe(Effect.provideService(LettingGo, id));
      if (input.as === undefined && !alreadyAs(before, input.account))
        // Nobody said this is who it should be by now: its runs stop, and say why.
        return before === undefined ? yield* changed : yield* save;
      if (input.as !== undefined && input.as !== choiceMark(input.account)) return yield* changed;
      const next = yield* pinOf(task, input.account, input.environmentId, input.only, before);
      if (before !== "unreadable" && before && samePin(before, next)) return yield* save;
      return yield* saveThen(next);
    }).pipe(Effect.uninterruptible),
  );
});

/**
 * Sets the account a scheduled task runs as, or with no `account` lets it run as before. The
 * task's trigger read and the pin written as one edit, never across a trigger change.
 */
export const pinTask = Effect.fn("AccountsTasks.pinTask")(function* (input: {
  readonly scheduledTaskId: string;
  readonly account: AccountSummary | undefined;
  readonly environmentId: EnvironmentId;
  readonly only: boolean;
  /** The pin this replaces (`AccountTaskPin.mark`), null for none. An agent's says nothing. */
  readonly was?: string | null | undefined;
  /** Who the sign-in was when the person chose it (`choiceMark`); none keeps who it runs as. */
  readonly as?: string | undefined;
  /** Undo: the `mark` the pin had, so it never goes to who the sign-in is by now. */
  readonly undo?: string | undefined;
  /** An agent reaches its own project's tasks, and no pin another project made. */
  readonly by?: { readonly projectId: ProjectId | undefined };
}) {
  const accounts = yield* AccountsService;
  const { scheduledTaskId, account, by } = input;
  return yield* accounts.withTaskEdit(
    scheduledTaskId,
    Effect.gen(function* () {
      const task = (yield* (yield* schedulerHere)
        .list()
        .pipe(
          Effect.mapError(() => fail("unavailable", "Scheduled tasks couldn't be read.")),
        )).tasks.find((candidate) => candidate.id === scheduledTaskId);
      if (task === undefined || (by && task.projectId !== by.projectId))
        return yield* fail(
          "not-found",
          by
            ? "Use a scheduledTaskId of this project's from list_scheduled_tasks."
            : "This scheduled task no longer exists.",
        );
      let foreign = false;
      const changed = fail("conflict", "This changed since. The task was left as it is.");
      if (input.was !== undefined && (yield* markNow(scheduledTaskId)) !== input.was)
        return yield* changed;
      // Another project's pin is that project's, checked in the same locked write.
      const write = (next: TaskPin | undefined) =>
        accounts
          .updateTaskPin(
            scheduledTaskId,
            (current) => {
              foreign =
                by !== undefined && current !== undefined && !pinBinds(current, by.projectId);
              return foreign ? current : next;
            },
            // The person's own unpin also clears a pin that can't be read.
            { dropUnreadable: by === undefined },
          )
          .pipe(
            Effect.andThen(
              Effect.suspend(() =>
                foreign ? fail("denied", "That task is pinned from another project.") : Effect.void,
              ),
            ),
          );
      if (account === undefined) {
        yield* write(undefined);
        return { message: "Unpinned: the task runs as it did before." };
      }
      const before = yield* accounts.taskPinOf(scheduledTaskId);
      const next = yield* pinOf(task, account, input.environmentId, input.only, before);
      const asSeen =
        by !== undefined ||
        (input.undo !== undefined
          ? input.undo === pinMark(next)
          : input.as !== undefined
            ? input.as === choiceMark(account)
            : alreadyAs(before, account));
      if (!asSeen) return yield* changed;
      yield* write(next);
      return {
        message: `Pinned: each run ${
          input.only ? "uses only" : "runs as this account, with"
        } ${account.name}, in its profile on this computer, and checks it first.${
          input.only
            ? ""
            : " When that sign-in doesn't work, a run uses another saved one of the same account that does."
        }`,
      };
    }),
  );
});
