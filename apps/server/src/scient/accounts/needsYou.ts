import type { AccountNeedsYou, AccountSummary } from "@t3tools/contracts";

import { readTaskPins, taskNeedId, waitReason } from "./taskPinRules.ts";

/**
 * Entries whose item is gone or done leave with it: a removed row takes its entries, a row seen
 * signed in, by a look or a sign-in, settles its `sign-in:` entry, and a task's own entry lasts
 * only while its pin waits for this computer or a check.
 */
export function withNeedsYouSettled<
  S extends {
    readonly accounts: ReadonlyArray<{ readonly summary: AccountSummary }>;
    readonly needsYou?: ReadonlyArray<AccountNeedsYou> | undefined;
    readonly taskPins?: ReadonlyArray<unknown> | undefined;
  },
>(state: S): S {
  if (!state.needsYou?.length) return state;
  const rows = new Map(state.accounts.map(({ summary }) => [summary.accountId, summary]));
  const taskWaits = new Set(
    readTaskPins(state.taskPins)
      .pins.filter((pin) => {
        const reason = waitReason(pin);
        return reason === "computer" || reason === "check";
      })
      .map((pin) => taskNeedId(pin.scheduledTaskId)),
  );
  const kept = state.needsYou.filter((need) => {
    if (need.needId.startsWith(taskNeedId("")) && !taskWaits.has(need.needId)) return false;
    if (need.accountId === undefined) return true;
    const row = rows.get(need.accountId);
    return (
      row !== undefined &&
      !(need.needId === `sign-in:${need.accountId}` && row.signIn?.state === "signed-in")
    );
  });
  return kept.length === state.needsYou.length ? state : { ...state, needsYou: kept };
}
