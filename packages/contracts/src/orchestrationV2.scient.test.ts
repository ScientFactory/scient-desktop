import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { ProviderCitationPresentation } from "./providerCitationPresentation.ts";
import { describe, expect, it } from "@effect/vitest";
import { ProviderInstanceId, ProviderSessionId, ProviderThreadId } from "./index.ts";
import {
  OrchestrationV2CheckpointScope,
  OrchestrationV2CheckpointScopeJson,
  OrchestrationV2Command,
  OrchestrationV2GetWorktreeThreadIdsInput,
  OrchestrationV2DroidHeldSteer,
  OrchestrationV2Notification,
  OrchestrationV2ProviderTurn,
  OrchestrationV2ProviderTurnJson,
  OrchestrationV2TurnItem,
  OrchestrationV2TurnItemJson,
  OrchestrationV2ThreadLaunchInput,
} from "./orchestrationV2.ts";

const isCitationPresentation = Schema.is(ProviderCitationPresentation);
const decodeCitationPresentation = Schema.decodeUnknownOption(ProviderCitationPresentation);
const now = DateTime.makeUnsafe("2026-04-20T00:00:00.000Z");
const forkTypeJsonCodec = Schema.toCodecJson(OrchestrationV2TurnItem);
const encodeForkTypeJson = Schema.encodeSync(forkTypeJsonCodec);
const decodeForkTypeJson = Schema.decodeUnknownSync(forkTypeJsonCodec);
const encodeUnknownForkTypeJson = Schema.encodeUnknownSync(forkTypeJsonCodec);
const encodeUnknownForkJson = Schema.encodeUnknownSync(OrchestrationV2TurnItemJson);
const decodeOrchestrationV2Command = Schema.decodeUnknownSync(OrchestrationV2Command);
const isOrchestrationV2Command = Schema.is(OrchestrationV2Command);
const decodeOrchestrationV2TurnItem = Schema.decodeUnknownSync(OrchestrationV2TurnItem);
const decodeOrchestrationV2TurnItemJson = Schema.decodeUnknownSync(OrchestrationV2TurnItemJson);
const encodeOrchestrationV2TurnItemJson = Schema.encodeSync(OrchestrationV2TurnItemJson);
const providerTurnCodec = Schema.toCodecJson(OrchestrationV2ProviderTurn);
const decodeEffortTurn = Schema.decodeUnknownSync(providerTurnCodec);
const decodeEffortTurnJson = Schema.decodeUnknownSync(OrchestrationV2ProviderTurnJson);
const oldEffortTurn = {
  id: "observed-effort-turn",
  providerThreadId: "observed-effort-thread",
  nodeId: "observed-effort-root",
  runAttemptId: null,
  nativeTurnRef: null,
  ordinal: 1,
  status: "completed",
  startedAt: null,
  completedAt: null,
};
const decodeDroidHeldSteer = Schema.decodeUnknownSync(OrchestrationV2DroidHeldSteer);
const droidHeldSteerJson = Schema.fromJsonString(OrchestrationV2DroidHeldSteer);
const encodeDroidHeldSteerJson = Schema.encodeSync(droidHeldSteerJson);
const decodeDroidHeldSteerJson = Schema.decodeSync(droidHeldSteerJson);

describe("portable message fork boundary compatibility", () => {
  it("rejects message boundaries carrying execution authority in Type and JSON", () => {
    const item = {
      id: "portable-fork-boundary",
      threadId: "portable-child",
      type: "fork",
      runId: null,
      nodeId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 3,
      status: "completed",
      title: null,
      startedAt: null,
      completedAt: null,
      updatedAt: now,
      source: { type: "message", threadId: "source", messageId: "answer", position: "after" },
      targetThreadId: "portable-child",
    };
    for (const ownership of [
      { runId: "live-run" },
      { nodeId: "live-node" },
      { providerThreadId: "live-provider-thread" },
      { providerThreadId: null },
      { providerTurnId: "live-provider-turn" },
      { nativeItemRef: { driver: "codex", nativeId: "live-native-item", strength: "strong" } },
    ]) {
      expect(() => decodeOrchestrationV2TurnItem({ ...item, ...ownership })).toThrow();
      expect(() => encodeUnknownForkTypeJson({ ...item, ...ownership })).toThrow();
      expect(() => encodeUnknownForkJson({ ...item, ...ownership })).toThrow();
      expect(() =>
        decodeOrchestrationV2TurnItemJson({
          ...item,
          updatedAt: DateTime.formatIso(now),
          ...ownership,
        }),
      ).toThrow();
    }
  });
  it("keeps ordinary and malformed marker notices inert", () => {
    const notice = {
      id: "malformed-fork-notice",
      threadId: "portable-child",
      type: "system_notice",
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed",
      title: null,
      startedAt: null,
      completedAt: null,
      updatedAt: "2026-04-20T00:00:00.000Z",
      message: "Ordinary notice",
    };
    for (const extra of [
      {},
      {
        forkBoundary: {
          source: { type: "message", threadId: "source" },
          targetThreadId: "portable-child",
        },
      },
      {
        runId: "active-run",
        forkBoundary: {
          source: { type: "message", threadId: "source", messageId: "message", position: "after" },
          targetThreadId: "portable-child",
        },
      },
    ]) {
      expect(decodeOrchestrationV2TurnItemJson({ ...notice, ...extra }).type).toBe("system_notice");
    }
  });
});

it("preserves provider-initiated work identity without admitting an internal command from a client", () => {
  const notification = {
    source: {
      kind: "provider_work",
      workId: "extension-work-1",
      providerThreadId: ProviderThreadId.make("native-thread:work"),
      providerSessionId: ProviderSessionId.make("session:work"),
      modelSelection: { instanceId: ProviderInstanceId.make("pi"), model: "fixture-model" },
      runtimePolicy: {
        runtimeMode: "approval-required",
        interactionMode: "plan",
        cwd: "/synthetic/project",
      },
    },
    outcome: "updated",
    summary: "Provider started work",
  } as const;
  const codec = Schema.fromJsonString(OrchestrationV2Notification);
  const encoded = Schema.encodeSync(codec)(notification);
  expect(Schema.decodeSync(codec)(encoded)).toEqual(notification);
  expect(
    isOrchestrationV2Command({
      type: "provider-work.admit",
      commandId: "command:work",
      messageId: "message:work",
      threadId: "thread:work",
      providerThreadId: "native-thread:work",
      providerSessionId: "session:work",
      providerInstanceId: "pi",
      driver: "pi",
      workId: "extension-work-1",
      modelSelection: notification.source.modelSelection,
      runtimePolicy: notification.source.runtimePolicy,
      detail: "Provider started work",
    }),
  ).toBe(false);
});

describe("inert fork initialization handoff provenance", () => {
  const handoff = {
    id: "copied-handoff",
    threadId: "grand",
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed",
    title: "Translated copy",
    startedAt: now,
    completedAt: now,
    updatedAt: now,
    inheritedFrom: {
      threadId: "child",
      itemId: "original-handoff",
      runId: "child-run",
      status: "completed",
    },
    type: "handoff",
    contextHandoffId: "initialization-context",
    fromProviderThreadIds: [],
    toProviderThreadId: "historical-provider",
    fromProviderInstanceIds: [],
    toProviderInstanceId: "omp",
    strategy: "full_thread_summary",
  };
  const proof = {
    transferId: "fork-transfer",
    contextHandoffId: "initialization-context",
    threadId: "child",
    runId: "child-run",
  };
  it("preserves causal IDs in Type and JSON codecs without restoring live ownership", () => {
    const item = decodeOrchestrationV2TurnItem({
      ...handoff,
      forkInitialization: proof,
    });
    expect(decodeForkTypeJson(encodeForkTypeJson(item))).toEqual(item);
    const json = encodeOrchestrationV2TurnItemJson(item);
    expect(decodeOrchestrationV2TurnItemJson(json)).toEqual(item);
    expect(item.runId).toBeNull();
    expect(item.nativeItemRef).toBeNull();
    expect(json).toHaveProperty("forkInitialization", proof);
  });
});

describe("inert citation presentation bounds", () => {
  const valid = {
    format: "codex-private-v1",
    sources: [{ id: "s", url: "https://example.test", title: "Study" }],
  };
  it("accepts an empty recognized scope and rejects oversized or untrusted fields", () => {
    expect(isCitationPresentation(valid)).toBe(true);
    expect(isCitationPresentation({ format: "codex-private-v1", sources: [] })).toBe(true);
    for (const value of [
      { ...valid, sources: Array.from({ length: 129 }, () => valid.sources[0]) },
      { ...valid, sources: [{ ...valid.sources[0], id: "x".repeat(257) }] },
      { ...valid, sources: [{ ...valid.sources[0], url: "x".repeat(32769) }] },
      { ...valid, sources: [{ ...valid.sources[0], title: "x".repeat(1025) }] },
      { ...valid, format: "arbitrary-provider" },
      { ...valid, sources: [{ id: "s", url: { toString: () => "https://example.test" } }] },
    ])
      expect(decodeCitationPresentation(value)._tag).toBe("None");
  });
});

describe("optional observed native root effort", () => {
  it("keeps transport undefined distinct from a typed JSON clear", () => {
    expect(
      decodeEffortTurn({ ...oldEffortTurn, observedEffort: null }).observedEffort,
    ).toBeUndefined();
    expect(() => decodeEffortTurnJson({ ...oldEffortTurn, observedEffort: null })).toThrow();
  });
});

describe("Droid held admission contract", () => {
  it("round-trips captured intent without native readiness authority and keeps its command server-only", () => {
    const held = decodeDroidHeldSteer({
      revision: "revision",
      messageId: "message",
      sourceAttemptId: "attempt",
      sourceRootNodeId: "root",
      sourceProviderTurnId: "turn",
      sourceProviderSessionId: "session",
      modelSelection: { instanceId: "droid", model: "model", options: [] },
      runtimePolicy: {
        cwd: "/captured",
        runtimeMode: "full-access",
        interactionMode: "plan",
        reasoningEffort: "high",
      },
      phase: "pre_admission",
      admissionLease: "descriptive-lease",
    });
    const encoded = encodeDroidHeldSteerJson(held);
    expect(decodeDroidHeldSteerJson(encoded)).toEqual(held);
    expect(() =>
      decodeOrchestrationV2Command({
        type: "droid-steer.admission",
        commandId: "claim",
        threadId: "thread",
        runId: "run",
        revision: "revision",
        operation: "complete",
        lease: "descriptive-lease",
      }),
    ).toThrow();
  });
});

const checkpointScopeCodec = Schema.toCodecJson(OrchestrationV2CheckpointScope);
const decodeCheckpointScope = Schema.decodeSync(checkpointScopeCodec);
const encodeCheckpointScope = Schema.encodeSync(checkpointScopeCodec);
const decodeCheckpointScopeJson = Schema.decodeSync(OrchestrationV2CheckpointScopeJson);
const decodeWorktreeThreadIdsInput = Schema.decodeSync(OrchestrationV2GetWorktreeThreadIdsInput);
const launchInputCodec = Schema.toCodecJson(OrchestrationV2ThreadLaunchInput);
const decodeLaunchInput = Schema.decodeUnknownSync(launchInputCodec);
const encodeLaunchInput = Schema.encodeSync(launchInputCodec);
const commandCodec = Schema.toCodecJson(OrchestrationV2Command);
const decodeCommandJson = Schema.decodeUnknownSync(commandCodec);
const encodeCommandJson = Schema.encodeSync(commandCodec);

describe("worktree paths with edge whitespace", () => {
  // Imported sessions can live in `/repo/feature `; trimming names its sibling `/repo/feature`.
  const literal = "/repo/feature ";
  const scope = {
    id: "checkpoint-scope:thread:t:name:root-workspace-v1-digest",
    threadId: "t",
    runId: "run",
    nodeId: "node",
    parentScopeId: null,
    providerThreadId: null,
    kind: "root_run",
    ordinalWithinParent: 0,
    advancesAppRunCount: true,
    cwd: literal,
    createdAt: "2026-12-13T00:00:00.000Z",
  } as const;

  it("keeps a checkpoint scope's workspace through a stored round trip", () => {
    const decoded = decodeCheckpointScope(scope);
    expect(decoded.cwd).toBe(literal);
    expect(decodeCheckpointScope(encodeCheckpointScope(decoded)).cwd).toBe(literal);
    expect(decodeCheckpointScopeJson(scope).cwd).toBe(literal);
    expect(() => decodeCheckpointScope({ ...scope, cwd: " " })).toThrow();
  });

  it("asks which threads use the worktree as written", () => {
    expect(decodeWorktreeThreadIdsInput({ worktreePath: literal })).toEqual({
      worktreePath: literal,
    });
    expect(() => decodeWorktreeThreadIdsInput({ worktreePath: " " })).toThrow();
  });

  it("launches a new thread on an existing worktree as written", () => {
    const input = {
      commandId: "command:new-thread-on-branch",
      projectId: "project",
      title: "New thread",
      modelSelection: { instanceId: "codex", model: "gpt-5.4" },
      runtimeMode: "full-access",
      interactionMode: "default",
      workspaceStrategy: { type: "existing_worktree", worktreePath: literal, branch: "feature" },
      createdBy: "user",
    };
    const launch = decodeLaunchInput(input);
    expect(launch.workspaceStrategy).toEqual({
      type: "existing_worktree",
      worktreePath: literal,
      branch: "feature",
    });
    expect(decodeLaunchInput(encodeLaunchInput(launch)).workspaceStrategy).toEqual(
      launch.workspaceStrategy,
    );
    expect(() =>
      decodeLaunchInput({
        ...input,
        workspaceStrategy: { type: "existing_worktree", worktreePath: " " },
      }),
    ).toThrow();
  });

  it("launches a worktree with tracked folders as written", () => {
    const input = {
      commandId: "command:new-thread-tracked-folders",
      projectId: "project",
      title: "New thread",
      modelSelection: { instanceId: "codex", model: "gpt-5.4" },
      runtimeMode: "full-access",
      interactionMode: "default",
      workspaceStrategy: {
        type: "worktree",
        baseRef: "main",
        repositories: [{ path: literal }, { path: literal.trim() }],
      },
      createdBy: "user",
    };
    const launch = decodeLaunchInput(input);
    expect(launch.workspaceStrategy).toEqual(input.workspaceStrategy);
    expect(decodeLaunchInput(encodeLaunchInput(launch)).workspaceStrategy).toEqual(
      input.workspaceStrategy,
    );
  });

  it("keeps the worktree as written in commands that bind or expect it", () => {
    const commands = [
      {
        type: "thread.create",
        commandId: "create",
        threadId: "thread",
        projectId: "project",
        title: "Thread",
        modelSelection: { instanceId: "codex", model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: "feature",
        worktreePath: literal,
        createdBy: "user",
        creationSource: "web",
      },
      {
        type: "thread.metadata.update",
        commandId: "update",
        threadId: "thread",
        worktreePath: literal,
        expectedWorktreePath: literal,
      },
      {
        type: "thread.pull-request.sync",
        commandId: "sync",
        threadId: "thread",
        projectId: "project",
        snapshotSequence: 1,
        expected: {
          workspaceRoot: "/repo",
          branch: "feature",
          worktreePath: literal,
          linkedPullRequest: null,
          branchPullRequest: null,
        },
        branchPullRequest: null,
      },
    ];
    for (const command of commands) {
      const decoded = decodeCommandJson(command);
      expect(decoded).toMatchObject(
        command.type === "thread.pull-request.sync"
          ? { expected: { worktreePath: literal } }
          : { worktreePath: literal },
      );
      expect(decodeCommandJson(encodeCommandJson(decoded))).toEqual(decoded);
      if ("expectedWorktreePath" in command) {
        expect(decoded).toMatchObject({ expectedWorktreePath: literal });
      }
    }
  });
});
