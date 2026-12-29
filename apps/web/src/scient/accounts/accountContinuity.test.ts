import { expect, it } from "vite-plus/test";
import {
  AccountId,
  defaultAccountControls,
  type AccountSummary,
  type AccountNeedsYou,
} from "@t3tools/contracts/scient/accounts";
import { ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import type { ConnectorSummary } from "@t3tools/contracts/scient/extensions";
import { browserProfileTarget, connectionRepairs, waitingTasksByNeed } from "./accountContinuity";
import { activeAccountRequests } from "./accountRequests";

const accountId = AccountId.make("acc_example01");
const since = "2026-12-29T10:10:00.000Z";
const signIn: AccountNeedsYou = {
  needId: "sign-in:" + accountId,
  accountId,
  action: "sign-in",
  since,
  name: "Library",
  detail: "Sign in",
};
const task = (name: string) => ({ id: ScheduledTaskId.make(name), title: "Same title" });

it("attaches each waiting job once, with an exact target and no resurrected request", () => {
  const tasks = [task("a"), task("b"), task("c"), task("d")];
  const waiting = (scheduledTaskId: string) => ({
    scheduledTaskId,
    accountId,
    waiting: since,
    mark: "mark",
    anyWay: false,
  });
  const pins = [
    waiting("a"),
    waiting("b"),
    { ...waiting("c"), waiting: undefined },
    { ...waiting("d"), accountId: AccountId.make("acc_example02") },
    waiting("unreadable"),
  ];
  const specific = { ...signIn, needId: "scheduled-task:b", action: undefined };
  const links = waitingTasksByNeed(pins, tasks, [signIn, specific]);
  expect(links.get(signIn.needId)).toEqual([tasks[0]]);
  expect(links.get(specific.needId)).toEqual([tasks[1]]);
  expect(waitingTasksByNeed(pins, tasks, [])).toEqual(new Map());
  expect(waitingTasksByNeed(pins, [], [signIn])).toEqual(new Map());
});

it("keeps unknown and intentional sign-outs quiet, separates addresses and scopes a profile link to its computer", () => {
  const profiles = [{ id: "common", name: "Work" }];
  const account = (username: string, sign: AccountSummary["signIn"]): AccountSummary => ({
    name: "Google",
    accountId: AccountId.make("acc_" + username.padStart(10, "0")),
    details: {
      kind: "website",
      username: username + "@example.org",
      sites: ["google.com"],
      profileId: "common",
    },
    controls: defaultAccountControls("website"),
    status: "ready",
    secrets: {},
    signIn: sign,
    createdAt: since,
    updatedAt: since,
  });
  const out = { state: "signed-out", at: since } as const;
  const accounts = [
    account("check", { state: "unknown", at: since }),
    account("off", { ...out, by: "action" }),
    account("other", out),
    account("other", { state: "signed-in", at: since }),
    account("needed", out),
    { ...account("busy", out), accountId },
  ];
  expect(connectionRepairs({ accounts, needsYou: [signIn] }, profiles, []).google).toEqual([
    { profile: profiles[0], missing: ["needed@example.org"] },
  ]);
  expect(connectionRepairs({ accounts }, [], []).google).toEqual([]);
  expect(browserProfileTarget("a", "b:c")).not.toBe(browserProfileTarget("a:b", "c"));
});

it("limits repair suggestions to enabled connectors that have no outstanding card", () => {
  const connectors = [
    { connectorId: "A", enabled: true, status: "needs-auth" },
    { connectorId: "B", enabled: true, status: "needs-credential" },
    { connectorId: "C", enabled: false, status: "needs-auth" },
    { connectorId: "D", enabled: true, status: "connected" },
  ] as unknown as ConnectorSummary[];
  expect(
    connectionRepairs({ accounts: [], needsYou: [{ ...signIn, connectorId: "A" }] }, [], connectors)
      .connectors,
  ).toEqual([connectors[1]]);
});

it("badges a library request even without other alerts and clears it as downloads resume", () => {
  const busy = { root: "p1", waiting: 1, saved: 0, failed: 0, paused: [], requests: [] };
  const blocked = {
    ...busy,
    root: "p2",
    requests: [{ kind: "sign-in" as const, accountId, count: 1 }],
  };
  const active = activeAccountRequests({ approvals: [], paperQueues: [busy, blocked] });
  expect(active.hasRequests).toBe(true);
  expect(active.queues).toEqual([blocked]);
  expect(activeAccountRequests({ approvals: [], paperQueues: [busy] }).hasRequests).toBe(false);
});

it("badges pending choices and honors the same protocol as the request list", () => {
  const older = { approvals: [], accountsProtocol: 1, needsYou: [signIn] };
  expect(activeAccountRequests(older).hasRequests).toBe(false);
  expect(activeAccountRequests({ ...older, accountsProtocol: 2 }).hasRequests).toBe(true);
  expect(
    activeAccountRequests({
      approvals: [],
      pendingSecrets: [{ pendingId: "entry", kind: "password", site: "example.org", since }],
    }).hasRequests,
  ).toBe(true);
});
