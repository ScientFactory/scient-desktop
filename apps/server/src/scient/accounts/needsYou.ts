import type { AccountNeedsYou, AccountSummary } from "@t3tools/contracts/scient/accounts";

import { readTaskPins, taskNeedId, waitReason } from "./taskPinRules.ts";

/** The entry asking the person to replace an API key its services refused. */
export const keyNeedId = (accountId: string) => `key:${accountId}`;

/**
 * Entries whose item is gone or done leave with it: a removed row takes its entries, a row seen
 * signed in, by a look or a sign-in, settles its `sign-in:` entry, a key no longer refused (it
 * worked, or a new value replaced it) settles its `key:` entry, and a task's own entry lasts only
 * while its pin waits for this computer or a check.
 */
export function withNeedsYouSettled<
  S extends {
    readonly accounts: ReadonlyArray<{ readonly summary: AccountSummary }>;
    readonly needsYou?: ReadonlyArray<AccountNeedsYou> | undefined;
    readonly keyRefusals?: ReadonlyArray<{ readonly accountId: string }> | undefined;
    readonly taskPins?: ReadonlyArray<unknown> | undefined;
  },
>(state: S): S {
  if (!state.needsYou?.length) return state;
  const rows = new Map(state.accounts.map(({ summary }) => [summary.accountId, summary]));
  const { pins, unreadable } = readTaskPins(state.taskPins);
  const taskWaits = new Set(
    [
      ...pins.filter((pin) => {
        const reason = waitReason(pin);
        return reason === "computer" || reason === "check" || reason === "identity";
      }),
      // One that doesn't read, as while its task is being saved, says nothing of its wait.
      ...unreadable,
    ].map((pin) => taskNeedId(pin.scheduledTaskId)),
  );
  const kept = state.needsYou.filter((need) => {
    if (need.needId.startsWith(taskNeedId("")) && !taskWaits.has(need.needId)) return false;
    if (need.accountId === undefined) return true;
    const row = rows.get(need.accountId);
    if (row === undefined) return false;
    if (need.needId === `sign-in:${need.accountId}`) return row.signIn?.state !== "signed-in";
    if (need.needId !== keyNeedId(need.accountId)) return true;
    return need.reviewKey
      ? !!state.keyRefusals?.some((entry) => entry.accountId === need.accountId)
      : row.signIn?.state === "failed";
  });
  return kept.length === state.needsYou.length ? state : { ...state, needsYou: kept };
}
