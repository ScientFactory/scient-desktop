import {
  AccountsError,
  type AccountSummary,
  type EnvironmentId,
  type ProjectId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { ScheduledTaskService } from "../../scheduledTasks/ScheduledTaskService.ts";
import type { TaskPin } from "./AccountPersistence.ts";
import { AccountsService } from "./AccountsService.ts";
import { pinBinds } from "./taskPinRules.ts";
import { pinFor } from "./taskPins.ts";

const fail = (reason: AccountsError["reason"], message: string) =>
  new AccountsError({ reason, message });

/**
 * Sets the account a scheduled task runs as, or with no `account` lets it run as before. The
 * task's trigger read and the pin written as one edit, never across a trigger change.
 */
export const pinTask = Effect.fn("AccountsTasks.pinTask")(function* (input: {
  readonly scheduledTaskId: string;
  readonly account: AccountSummary | undefined;
  readonly environmentId: EnvironmentId;
  readonly only: boolean;
  /** Only while the task runs as no account. */
  readonly ifUnpinned?: boolean;
  /** An agent reaches its own project's tasks, and no pin another project made. */
  readonly by?: { readonly projectId: ProjectId | undefined };
}) {
  const accounts = yield* AccountsService;
  const { scheduledTaskId, account, by } = input;
  return yield* accounts.withTaskEdit(
    scheduledTaskId,
    Effect.gen(function* () {
      const scheduler = yield* Effect.serviceOption(ScheduledTaskService);
      if (Option.isNone(scheduler))
        return yield* fail("unavailable", "Scheduled tasks aren't available on this computer.");
      const task = (yield* scheduler.value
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
      let taken = false;
      // Another project's pin is that project's, checked in the same locked write.
      const write = (next: TaskPin | undefined) =>
        accounts
          .updateTaskPin(
            scheduledTaskId,
            (current) => {
              foreign =
                by !== undefined && current !== undefined && !pinBinds(current, by.projectId);
              taken = input.ifUnpinned === true && current !== undefined;
              return foreign || taken ? current : next;
            },
            // The person's own unpin also clears a pin that can't be read.
            { dropUnreadable: by === undefined },
          )
          .pipe(
            Effect.andThen(
              Effect.suspend(() =>
                foreign
                  ? fail("denied", "That task is pinned from another project.")
                  : taken
                    ? fail("conflict", "This task runs as an account again. It was left as it is.")
                    : Effect.void,
              ),
            ),
          );
      if (account === undefined) {
        yield* write(undefined);
        return { message: "Unpinned: the task runs as it did before." };
      }
      // A webhook's deliveries can't be replayed once a signed-out run skipped one.
      if (task.schedule.type === "webhook")
        return yield* fail(
          "invalid-input",
          "A webhook task can't be pinned: its deliveries can't wait for a sign-in.",
        );
      if (account.details.kind !== "website")
        return yield* fail("invalid-input", "Pin a task to a website or university sign-in.");
      const pin = pinFor(scheduledTaskId, account, input.environmentId, task.projectId, input.only);
      if (pin === undefined)
        return yield* fail(
          "invalid-input",
          `${account.name} has no username yet, so its identity can't be checked. Check it first.`,
        );
      yield* write(pin);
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
