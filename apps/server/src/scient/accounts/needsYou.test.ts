import { AccountId, type AccountSummary } from "@t3tools/contracts/scient/accounts";
import { expect, it } from "vite-plus/test";
import { withNeedsYouSettled } from "./needsYou.ts";

const at = "2026-11-26T10:00:00.000Z";
const id = AccountId.make("acc_needs_fixture");
const need = { needId: `sign-in:${id}`, name: "Row", detail: "Sign in", accountId: id, since: at };
const other = { needId: "connector:x", name: "Connector", detail: "Reconnect", since: at };
const rows = (signIn?: AccountSummary["signIn"]) => [
  { summary: { accountId: id, ...(signIn ? { signIn } : {}) } as AccountSummary },
];

it("drops an entry once its row is removed or seen signed in, and keeps the rest", () => {
  const waiting = { accounts: rows({ state: "signed-out", at }), needsYou: [need, other] };
  expect(withNeedsYouSettled(waiting)).toBe(waiting);
  expect(withNeedsYouSettled({ ...waiting, accounts: [] }).needsYou).toEqual([other]);
  expect(
    withNeedsYouSettled({ ...waiting, accounts: rows({ state: "signed-in", at, by: "look" }) })
      .needsYou,
  ).toEqual([other]);
});

it("keeps a task's own entry only while its pin waits for this computer or a check", () => {
  const pin = { scheduledTaskId: "task:hours", accountId: id, profileId: "default" };
  const task = { ...need, needId: "scheduled-task:task:hours" };
  const state = (more: Record<string, unknown>) => ({
    accounts: rows({ state: "signed-in", at, by: "look" }),
    needsYou: [task, other],
    taskPins: [{ ...pin, environmentId: "env", username: "u", ...more }],
  });
  for (const waitingFor of ["computer", "check", "identity"])
    expect(withNeedsYouSettled(state({ waiting: at, waitingFor })).needsYou).toEqual([task, other]);
  // One held while its task is saved doesn't read: it says nothing of the wait.
  const held = { ...state({}), taskPins: [{ scheduledTaskId: pin.scheduledTaskId }] };
  expect(withNeedsYouSettled(held).needsYou).toEqual([task, other]);
  // Settled, now a sign-in's wait (its own entry asks), or unpinned: the entry goes.
  expect(withNeedsYouSettled(state({})).needsYou).toEqual([other]);
  expect(withNeedsYouSettled(state({ waiting: at })).needsYou).toEqual([other]);
  expect(withNeedsYouSettled({ ...state({}), taskPins: [] }).needsYou).toEqual([other]);
});
