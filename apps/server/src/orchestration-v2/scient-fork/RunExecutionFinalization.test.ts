import {
  EventId,
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ProviderTurn,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import {
  abandonedCommittedRootTurn,
  isCommittedRootProviderTurn,
} from "./RunExecutionFinalization.ts";

const startedAt = DateTime.makeUnsafe("2026-07-01T00:00:00.000Z");
const completedAt = DateTime.makeUnsafe("2026-07-01T00:01:00.000Z");
const driver = ProviderDriverKind.make("codex");
const threadId = ThreadId.make("thread:root");
const runId = RunId.make("run:root");
const nodeId = NodeId.make("node:root");
const attemptId = RunAttemptId.make("attempt:root");
const providerThreadId = ProviderThreadId.make("provider-thread:root");
const providerInstanceId = ProviderInstanceId.make("codex");

const receipt: OrchestrationV2ProviderTurn = {
  id: ProviderTurnId.make("provider-turn:root"),
  providerThreadId,
  nodeId,
  runAttemptId: attemptId,
  nativeTurnRef: null,
  ordinal: 2,
  status: "running",
  nativeAcceptance: "accepted",
  acceptedAt: startedAt,
  startedAt,
  completedAt: null,
};

describe("isCommittedRootProviderTurn", () => {
  const owner = {
    run: { id: runId, threadId, providerInstanceId },
    rootNode: { id: nodeId },
    providerThread: { id: providerThreadId },
    session: { driver },
    attemptId,
  } as Parameters<typeof isCommittedRootProviderTurn>[1];
  const stored = {
    id: EventId.make("event:committed-root"),
    type: "provider-turn.updated",
    threadId,
    runId,
    nodeId,
    driver,
    providerInstanceId,
    occurredAt: startedAt,
    payload: receipt,
  } satisfies OrchestrationV2DomainEvent;

  it("accepts only a stored row of this exact root attempt", () => {
    assert.isTrue(isCommittedRootProviderTurn(stored, owner, receipt.id));
    assert.isFalse(isCommittedRootProviderTurn(stored, owner, null));
  });

  it.each<[string, OrchestrationV2DomainEvent]>([
    ["thread", { ...stored, threadId: ThreadId.make("thread:other") }],
    ["run", { ...stored, runId: RunId.make("run:other") }],
    ["node", { ...stored, nodeId: NodeId.make("node:other") }],
    ["instance", { ...stored, providerInstanceId: ProviderInstanceId.make("other") }],
    ["driver", { ...stored, driver: ProviderDriverKind.make("claudeAgent") }],
    ["turn", { ...stored, payload: { ...receipt, id: ProviderTurnId.make("turn:other") } }],
    ["payload node", { ...stored, payload: { ...receipt, nodeId: NodeId.make("node:other") } }],
    [
      "attempt",
      { ...stored, payload: { ...receipt, runAttemptId: RunAttemptId.make("attempt:other") } },
    ],
    [
      "provider thread",
      { ...stored, payload: { ...receipt, providerThreadId: ProviderThreadId.make("other") } },
    ],
  ])("refuses a stored row of another %s", (_, event) => {
    assert.isFalse(isCommittedRootProviderTurn(event, owner, receipt.id));
  });
});

describe("abandonedCommittedRootTurn", () => {
  const repair = (status: OrchestrationV2ProviderTurn["status"], overrides = {}) =>
    abandonedCommittedRootTurn({
      receipt: { ...receipt, status },
      observed: null,
      interrupted: true,
      completedAt,
      ...overrides,
    });

  it.each(["pending", "running"] as const)(
    "fails a committed %s receipt, keeping its facts",
    (status) => {
      assert.deepEqual(repair(status), { ...receipt, status: "failed", completedAt });
    },
  );

  it.each(["completed", "failed", "interrupted", "cancelled"] as const)(
    "never rewrites a committed %s receipt",
    (status) => {
      assert.isUndefined(repair(status));
    },
  );

  it("repairs nothing without a receipt or a confirmed interrupt", () => {
    assert.isUndefined(repair("running", { receipt: null }));
    assert.isUndefined(repair("running", { interrupted: false }));
  });

  it("takes the outcome the provider reported for the same turn only", () => {
    const observed = {
      ...receipt,
      status: "interrupted" as const,
      completedAt: startedAt,
      acceptedAt: completedAt,
    };
    assert.deepEqual(repair("running", { observed }), {
      ...receipt,
      status: "interrupted",
      completedAt: startedAt,
    });
    for (const other of [
      { id: ProviderTurnId.make("turn:other") },
      { nodeId: NodeId.make("node:other") },
      { providerThreadId: ProviderThreadId.make("other") },
      { runAttemptId: RunAttemptId.make("attempt:other") },
      { status: "running" as const },
    ]) {
      assert.equal(repair("running", { observed: { ...observed, ...other } })?.status, "failed");
    }
  });
});
