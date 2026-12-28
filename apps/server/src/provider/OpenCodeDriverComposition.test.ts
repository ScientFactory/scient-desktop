import { assert, it } from "@effect/vitest";
import {
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  OrchestrationV2ProviderTurn,
  OrchestrationV2ProviderThread,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ProviderAdapterTurnStartError } from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import { mapOpenCodeTurnStartError } from "./OpenCodeDriverComposition.ts";

const decodeProviderThread = Schema.decodeSync(OrchestrationV2ProviderThread);
const decodeProviderTurn = Schema.decodeSync(OrchestrationV2ProviderTurn);

it("preserves an OpenCode native turn receipt through app start-error mapping", () => {
  const driver = ProviderDriverKind.make("opencode");
  const threadId = ThreadId.make("thread:opencode-receipt");
  const providerThreadId = ProviderThreadId.make("provider-thread:opencode-receipt");
  const runId = RunId.make("run:opencode-receipt");
  const providerThread = decodeProviderThread({
    id: providerThreadId,
    driver,
    providerInstanceId: ProviderInstanceId.make("opencode"),
    providerSessionId: null,
    appThreadId: threadId,
    ownerNodeId: null,
    nativeThreadRef: null,
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: null,
    lastRunOrdinal: null,
    handoffIds: [],
    forkedFrom: null,
    createdAt: DateTime.makeUnsafe("2026-10-09T00:00:00.000Z"),
    updatedAt: DateTime.makeUnsafe("2026-10-09T00:00:00.000Z"),
  });
  const receipt = decodeProviderTurn({
    id: ProviderTurnId.make("provider-turn:opencode-receipt"),
    providerThreadId,
    nodeId: NodeId.make("node:opencode-receipt"),
    runAttemptId: RunAttemptId.make("attempt:opencode-receipt"),
    nativeTurnRef: null,
    ordinal: 1,
    status: "running",
    nativeAcceptance: "accepted",
    startedAt: null,
    completedAt: null,
  });
  const nativeError = new ProviderAdapterTurnStartError({
    driver,
    threadId,
    providerThreadId,
    runId,
    providerTurn: receipt,
  });

  const mapped = mapOpenCodeTurnStartError({ threadId, providerThread, runId }, nativeError);
  assert.strictEqual(mapped, nativeError);
  assert.deepStrictEqual(mapped.providerTurn, receipt);
});
