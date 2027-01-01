import {
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProviderTurn } from "@t3tools/contracts/orchestrationV2";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import { abandonedCommittedRootTurn } from "./RunExecutionFinalization.ts";

const startedAt = DateTime.makeUnsafe("2026-07-01T00:00:00.000Z");
const completedAt = DateTime.makeUnsafe("2026-07-01T00:01:00.000Z");
const nodeId = NodeId.make("node:root");
const attemptId = RunAttemptId.make("attempt:root");
const providerThreadId = ProviderThreadId.make("provider-thread:root");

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
