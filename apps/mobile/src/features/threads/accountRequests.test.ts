import {
  ACCOUNTS_PROTOCOL_2,
  AccountId,
  type AccountsSnapshot,
} from "@t3tools/contracts/scient/accounts";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import { accountRequestsIn, needSignIn, repairableKey } from "./accountRequests";

const chat = ThreadId.make("thread-chat");
const renewal = ThreadId.make("thread-renewal");
const handoff = (threadId: ThreadId) => ({
  handoffId: `handoff-${threadId}`,
  threadId,
  accountId: AccountId.make("acc_fixture1"),
  accountName: "Fixture",
  site: "example.com",
  tabId: "tab-fixture",
  kind: "code" as const,
  startedAt: "2026-11-26T10:00:00.000Z",
  expiresAt: "2026-11-26T10:03:00.000Z",
});
const snapshot = {
  accountsProtocol: ACCOUNTS_PROTOCOL_2,
  approvals: [],
  handoffs: [handoff(chat), handoff(renewal)],
  needsYou: [
    {
      needId: "sign-in:a",
      name: "Fixture",
      detail: "Sign in again.",
      since: "2026-11-26T10:00:00.000Z",
    },
  ],
} as unknown as AccountsSnapshot;

it("puts a sign-in waiting with no chat on the phone's list, not in a chat", () => {
  const outside = accountRequestsIn(snapshot, { outside: new Set([chat]) });
  // Renewal's wait has no chat the phone lists; the Needs-you entry has none at all.
  expect(outside.handoffs.map(({ threadId }) => threadId)).toEqual([renewal]);
  expect(outside.needs).toHaveLength(1);
  const inChat = accountRequestsIn(snapshot, { threadId: chat });
  expect(inChat.handoffs.map(({ threadId }) => threadId)).toEqual([chat]);
  expect(inChat.needs).toEqual([]);
});

it("starts the person's sign-in from the phone, beside its chat or on its own", () => {
  const need = {
    needId: "sign-in:acc_fixture1",
    name: "Fixture",
    detail: "Waiting for you to sign in",
    action: "sign-in" as const,
    accountId: AccountId.make("acc_fixture1"),
    since: "2026-11-26T10:00:00.000Z",
  };
  expect(needSignIn({ ...need, threadId: chat }, { outside: new Set() })).toEqual({
    accountId: need.accountId,
    threadId: chat,
  });
  // A scheduled run's wait has no chat: the sign-in still starts, and its steps show here.
  expect(needSignIn(need, { outside: new Set() })?.threadId).toBe("scient-accounts-phone");
  expect(needSignIn({ ...need, action: "allow" }, { threadId: chat })).toBeUndefined();
});

it("only offers direct replacement for a rejected, unmirrored Scient key on a compatible server", () => {
  const accountId = AccountId.make("acc_fixture1");
  const need = { ...snapshot.needsYou![0]!, accountId, needId: `key:${accountId}` };
  const row = {
    accountId,
    details: { kind: "api-key" },
    secrets: { token: { source: { type: "scient" } } },
  };
  const data = { ...snapshot, accountsProtocol: 6, accounts: [row] } as unknown as AccountsSnapshot;
  expect(repairableKey(need, data)?.accountId).toBe(accountId);
  expect(repairableKey({ ...need, reviewKey: true }, data)).toBeUndefined();
  expect(repairableKey(need, { ...data, accountsProtocol: 5 })).toBeUndefined();
  expect(
    repairableKey(need, {
      ...data,
      accounts: [
        {
          ...data.accounts[0]!,
          secrets: {
            token: {
              source: { type: "scient" },
              copies: [{ type: "keychain", service: "synthetic", account: "test" }],
            },
          },
        },
      ],
    }),
  ).toBeUndefined();
});

it("offers only bound paper sign-ins on Home and keeps the original chat and grant scope", () => {
  const accountId = AccountId.make("acc_fixture1");
  const requests = [
    { kind: "sign-in", site: "Library", accountId, count: 1 },
    { kind: "sign-in", site: "Gone", accountId: AccountId.make("acc_gone0001"), count: 1 },
    { kind: "access", site: "Library", accountId, count: 1 },
    { kind: "university", count: 1 },
    { kind: "terms", site: "publisher.example", count: 1 },
  ];
  const data = {
    ...snapshot,
    accounts: [{ accountId }],
    paperQueues: [
      { root: "a", requests, threadId: chat },
      { root: "b", requests },
      { root: "c", requests, threadId: renewal },
    ],
  } as unknown as AccountsSnapshot;
  expect(
    accountRequestsIn(data, { outside: new Set([chat]) }).papers.map((p) => [
      p.root,
      p.request.kind,
      p.threadId,
    ]),
  ).toEqual([
    ["b", "sign-in", "scient-accounts-phone"],
    ["c", "sign-in", renewal],
  ]);
  expect(
    accountRequestsIn(data, { threadId: chat }).papers.map((p) => [
      p.root,
      p.request.kind,
      p.threadId,
    ]),
  ).toEqual([
    ["a", "sign-in", chat],
    ["a", "access", chat],
  ]);
  expect(accountRequestsIn({ ...data, paperQueues: [] }, { outside: new Set() }).papers).toEqual(
    [],
  );
});

it("only opens supported publisher steps for this conversation and profile", () => {
  const data = {
    ...snapshot,
    supportsPaperHandoff: true,
    paperQueues: [
      {
        threadId: chat,
        root: "project",
        requests: [
          { kind: "check", site: "one.example", profileId: "one", count: 2, tabId: "tab" },
          { kind: "terms", site: "two.example", count: 3 },
        ],
      },
    ],
  } as unknown as AccountsSnapshot;
  expect(accountRequestsIn(data, { threadId: chat }).publisherSteps).toEqual([
    {
      root: "project",
      count: 2,
      publisher: { kind: "check", site: "one.example", profileId: "one", tabId: "tab" },
    },
  ]);
  expect(accountRequestsIn(data, { outside: new Set([chat]) }).publisherSteps).toEqual([]);
  expect(
    accountRequestsIn({ ...data, supportsPaperHandoff: false }, { threadId: chat }).publisherSteps,
  ).toEqual([]);
});
