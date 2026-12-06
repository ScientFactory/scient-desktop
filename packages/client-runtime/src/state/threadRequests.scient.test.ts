import {
  NodeId,
  OrchestrationV2RuntimeRequestJson,
  OrchestrationV2TurnItemJson,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { derivePendingThreadRequests } from "./threadRequests.ts";

const decodeRuntimeRequestJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(OrchestrationV2RuntimeRequestJson),
);
const decodeTurnItemJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(OrchestrationV2TurnItemJson),
);

const THREAD_ID = ThreadId.make("thread-elicitation-json");
const RUN_ID = RunId.make("run-elicitation-json");
const NODE_ID = NodeId.make("node-elicitation-json");
const PROVIDER_THREAD_ID = ProviderThreadId.make("provider-thread-elicitation-json");
const PROVIDER_TURN_ID = ProviderTurnId.make("provider-turn-elicitation-json");
const PROVIDER_SESSION_ID = ProviderSessionId.make("provider-session-elicitation-json");
const CREATED_AT = "2026-12-06T10:00:00.000Z";

function makePersistedRequest(input: {
  readonly id: string;
  readonly status?: "pending" | "resolved" | "expired" | "cancelled";
  readonly capability?: "live" | "not_resumable";
}) {
  return decodeRuntimeRequestJson(
    JSON.stringify({
      id: input.id,
      nodeId: NODE_ID,
      providerTurnId: PROVIDER_TURN_ID,
      nativeRequestRef: null,
      kind: "mcp-elicitation",
      status: input.status ?? "pending",
      responseCapability:
        input.capability === "not_resumable"
          ? { type: "not_resumable", reason: "Session disconnected." }
          : {
              type: "live",
              providerSessionId: PROVIDER_SESSION_ID,
              supportsFeedback: false,
            },
      createdAt: CREATED_AT,
      resolvedAt: input.status && input.status !== "pending" ? CREATED_AT : null,
    }),
  );
}

function makePersistedApprovalItem(input: {
  readonly id: string;
  readonly requestId: string;
  readonly prompt: string;
  readonly reason?: string;
  readonly url?: string;
  readonly elicitationId?: string;
  readonly status?: "waiting" | "completed" | "cancelled";
}) {
  return decodeTurnItemJson(
    JSON.stringify({
      id: input.id,
      threadId: THREAD_ID,
      runId: RUN_ID,
      nodeId: NODE_ID,
      providerThreadId: PROVIDER_THREAD_ID,
      providerTurnId: PROVIDER_TURN_ID,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      title: "MCP elicitation",
      type: "approval_request",
      status: input.status ?? "waiting",
      startedAt: CREATED_AT,
      completedAt: input.status && input.status !== "waiting" ? CREATED_AT : null,
      updatedAt: CREATED_AT,
      requestId: input.requestId,
      requestKind: "mcp-elicitation",
      prompt: input.prompt,
      ...(input.reason === undefined ? {} : { reason: input.reason }),
      ...(input.url === undefined ? {} : { url: input.url }),
      ...(input.elicitationId === undefined ? {} : { elicitationId: input.elicitationId }),
      options: [
        { decision: "accept", label: "Approve" },
        { decision: "decline", label: "Decline" },
      ],
    }),
  );
}

describe("derivePendingThreadRequests URL-mode MCP elicitation JSON round-trip", () => {
  it("carries url and elicitationId from persisted JSON turn items into pending approvals", () => {
    const requestId = RuntimeRequestId.make("req-url-elicit-1");
    const runtimeRequest = makePersistedRequest({ id: requestId });
    const turnItem = makePersistedApprovalItem({
      id: TurnItemId.make("item-url-elicit-1"),
      requestId,
      prompt: "Authorize your CRM account before continuing.",
      reason: "crm",
      url: "https://auth.example.com/oauth/verify?token=abc",
      elicitationId: "elicit-json-1",
    });

    const derived = derivePendingThreadRequests({
      runtimeRequests: [runtimeRequest],
      turnItems: [turnItem],
    });

    expect(derived.userInputs).toEqual([]);
    expect(derived.approvals).toHaveLength(1);
    expect(derived.approvals[0]).toMatchObject({
      requestId,
      requestKind: "mcp-elicitation",
      detail: "Authorize your CRM account before continuing.",
      reason: "crm",
      url: "https://auth.example.com/oauth/verify?token=abc",
      elicitationId: "elicit-json-1",
      responseCapability: "live",
    });
  });

  it("omits url and elicitationId for form-mode MCP elicitations and marks disconnected cards not_resumable", () => {
    const formRequestId = RuntimeRequestId.make("req-form-elicit-1");
    const deadUrlRequestId = RuntimeRequestId.make("req-url-elicit-dead");
    const cancelledRequestId = RuntimeRequestId.make("req-url-elicit-cancelled");

    const derived = derivePendingThreadRequests({
      runtimeRequests: [
        makePersistedRequest({ id: formRequestId }),
        makePersistedRequest({ id: deadUrlRequestId, capability: "not_resumable" }),
        makePersistedRequest({ id: cancelledRequestId, status: "cancelled" }),
      ],
      turnItems: [
        makePersistedApprovalItem({
          id: TurnItemId.make("item-form-elicit-1"),
          requestId: formRequestId,
          prompt: "Confirm form elicitation",
        }),
        makePersistedApprovalItem({
          id: TurnItemId.make("item-url-elicit-dead"),
          requestId: deadUrlRequestId,
          prompt: "Sign in to expired link",
          url: "http://127.0.0.1:4321/verify",
          elicitationId: "elicit-dead-1",
        }),
        makePersistedApprovalItem({
          id: TurnItemId.make("item-url-elicit-cancelled"),
          requestId: cancelledRequestId,
          prompt: "Cancelled link",
          url: "https://auth.example.com/cancelled",
          elicitationId: "elicit-cancelled-1",
          status: "cancelled",
        }),
      ],
    });

    expect(derived.approvals).toHaveLength(2);
    expect(derived.approvals[0]).toMatchObject({
      requestId: formRequestId,
      requestKind: "mcp-elicitation",
      responseCapability: "live",
    });
    expect(derived.approvals[0]?.url).toBeUndefined();
    expect(derived.approvals[0]?.elicitationId).toBeUndefined();

    expect(derived.approvals[1]).toMatchObject({
      requestId: deadUrlRequestId,
      requestKind: "mcp-elicitation",
      url: "http://127.0.0.1:4321/verify",
      elicitationId: "elicit-dead-1",
      responseCapability: "not_resumable",
    });
  });
});
