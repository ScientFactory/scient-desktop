import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderThreadId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { OrchestrationV2ProviderThread } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import type { Thread } from "../types";
import { makeThreadFixture, makeThreadProjectionFixture } from "../test-fixtures";
import {
  deriveLockedProvider,
  presentThreadShellFromProjection,
  resolveForkTargetAfterAttempt,
  resolveNextProviderStatus,
  shouldOpenProactiveTurnDiff,
  shouldRefocusComposerOnWindowFocus,
} from "./ChatView.logic";

it("takes the agent picked for the next message over the one a started thread ran on", () => {
  const status = (id: string) =>
    ({ instanceId: ProviderInstanceId.make(id) }) as Partial<ServerProvider> as ServerProvider;
  const [ran, picked] = [status("scient"), status("claude")];
  expect(resolveNextProviderStatus([ran, picked], picked.instanceId, ran)).toBe(picked);
  expect(resolveNextProviderStatus([ran, picked], null, ran)).toBe(ran);
  expect(resolveNextProviderStatus([], picked.instanceId, null)).toBeUndefined();
});

const environmentId = EnvironmentId.make("environment-local");
const threadId = ThreadId.make("thread-1");
const now = "2026-03-29T00:00:00.000Z";

function makeThread(overrides: Partial<Thread> = {}): Thread {
  return makeThreadFixture({
    id: threadId,
    environmentId,
    projectId: ProjectId.make("project-1"),
    title: "Thread",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    runtime: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
    latestRun: null,
    branch: null,
    worktreePath: null,
    ...overrides,
  });
}

const completedTurn = {
  runId: RunId.make("turn-1"),
  status: "completed" as const,
  requestedAt: now,
  startedAt: "2026-03-29T00:00:01.000Z",
  completedAt: "2026-03-29T00:00:10.000Z",
  assistantMessageId: null,
};

// T3 dropped the case that exercised these triggers; they still decide when Scient opens the
// PR and diff panels on its own.
describe("proactive panel triggers", () => {
  const run = RunId.make("run-1");
  const other = RunId.make("run-2");
  it.each([
    { name: "a completed turn first seen settled", previous: undefined, opens: true },
    { name: "the completed turn that was running", previous: run, opens: true },
    { name: "a different turn than the one running", previous: other, opens: false },
    { name: "a turn still running", previous: run, running: run, opens: false },
    { name: "a turn that has not completed", previous: run, completed: false, opens: false },
    { name: "no settled turn", previous: run, settled: null, opens: false },
  ])("opens the diff for $name: $opens", (row) => {
    expect(
      shouldOpenProactiveTurnDiff({
        previousRunningTurnId: row.previous,
        runningTurnId: row.running ?? null,
        settledTurnId: row.settled === null ? null : run,
        turnCompleted: row.completed ?? true,
      }),
    ).toBe(row.opens);
  });
});

describe("resolveForkTargetAfterAttempt", () => {
  const attemptedTarget = { messageId: "message-1" };

  it("preserves the attempted target when the fork fails before acceptance", () => {
    expect(resolveForkTargetAfterAttempt(attemptedTarget, attemptedTarget, "not-accepted")).toBe(
      attemptedTarget,
    );
  });

  it("clears the attempted target once the fork is accepted", () => {
    expect(resolveForkTargetAfterAttempt(attemptedTarget, attemptedTarget, "accepted")).toBeNull();
  });

  it("does not clear a newer target when an older attempt completes", () => {
    const newerTarget = { messageId: "message-2" };
    expect(resolveForkTargetAfterAttempt(newerTarget, attemptedTarget, "accepted")).toBe(
      newerTarget,
    );
  });
});

describe("deriveLockedProvider for forks", () => {
  // The V2 shell's successor to the V1 `forkLineage` marker.
  const forkLineage = {
    rootThreadId: threadId,
    parentThreadId: ThreadId.make("origin-thread"),
    relationshipToParent: "fork" as const,
  };
  const forkBaselineRun = {
    ...completedTurn,
    assistantMessageId: MessageId.make("fork-baseline-assistant"),
  };
  const lockedProviderFor = (overrides: Partial<Thread>) =>
    deriveLockedProvider({
      providers: [],
      thread: makeThread(overrides),
      selectedProvider: null,
      threadProvider: "codex",
    });
  it("leaves a pristine fork unlocked before its first provider turn", () => {
    expect(lockedProviderFor({ lineage: forkLineage, latestRun: forkBaselineRun })).toBeNull();
  });
  it("leaves an empty-baseline fork unlocked before its first provider turn", () => {
    // The fork inherited a transcript but no baseline run of its own, so it is
    // still provider-unbound even though it reads as started.
    expect(lockedProviderFor({ lineage: forkLineage, latestRun: null, itemCount: 2 })).toBeNull();
  });
  it("keeps ordinary sessionless conversation history locked", () => {
    expect(lockedProviderFor({ latestRun: completedTurn })).toBe("codex");
  });

  it("locks a fork after its first provider session starts", () => {
    expect(
      lockedProviderFor({
        lineage: forkLineage,
        latestRun: forkBaselineRun,
        activeProviderThreadId: ProviderThreadId.make("provider-after-baseline"),
        runtime: {
          status: "completed",
          providerName: "claudeAgent",
          providerInstanceId: ProviderInstanceId.make("claudeAgent"),
          activeRunId: null,
          lastError: null,
          updatedAt: "2026-03-29T00:00:10.000Z",
        },
      }),
    ).toBe("claudeAgent");
  });

  it("fails closed when a sessionless fork has advanced beyond its baseline", () => {
    // Past the baseline the fork has bound its own provider thread, so the
    // provider is no longer selectable; it falls back to the thread's provider.
    expect(
      lockedProviderFor({
        lineage: forkLineage,
        latestRun: { ...completedTurn, assistantMessageId: MessageId.make("post-fork-assistant") },
        activeProviderThreadId: ProviderThreadId.make("provider-after-baseline"),
      }),
    ).toBe("codex");
  });
});

describe("shouldRefocusComposerOnWindowFocus", () => {
  it("preserves a focused MATH-FIELD inside an editor even when it is not contenteditable", () => {
    const mathField = {
      tagName: "MATH-FIELD",
      isContentEditable: false,
      getAttribute: () => null,
      closest: (selector: string) =>
        selector.includes('[contenteditable="true"]') ? ({} as Element) : null,
    };
    expect(shouldRefocusComposerOnWindowFocus(mathField, null)).toBe(false);
  });
});

describe("presentThreadShellFromProjection", () => {
  it("keeps canonical chronological provider history and the active goal for direct links", () => {
    const base = makeThreadProjectionFixture();
    const root = (id: string, instanceId: string, createdAt: string) =>
      OrchestrationV2ProviderThread.make({
        id: ProviderThreadId.make(id),
        driver: ProviderDriverKind.make("codex"),
        providerInstanceId: ProviderInstanceId.make(instanceId),
        providerSessionId: null,
        appThreadId: base.thread.id,
        ownerNodeId: null,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: null,
        lastRunOrdinal: null,
        handoffIds: [],
        forkedFrom: null,
        pendingBackgroundTasks: [],
        contextUsage: null,
        nativeMetadata: null,
        goal: null,
        createdAt: DateTime.makeUnsafe(createdAt),
        updatedAt: base.updatedAt,
      });
    const latest = {
      ...root("latest", "latest-instance", "2026-01-03T00:00:00Z"),
      goal: { objective: "Finish the report", status: "active" as const },
    };
    const providerThreads = [
      latest,
      root("b", "same-time-instance", "2026-01-01T00:00:00Z"),
      root("a", "first-instance", "2026-01-01T00:00:00Z"),
      root("repeat", "first-instance", "2026-01-02T00:00:00Z"),
      {
        ...root("child", "child-instance", "2025-12-31T00:00:00Z"),
        ownerNodeId: NodeId.make("child-node"),
      },
      {
        ...root("foreign", "foreign-instance", "2025-12-31T00:00:00Z"),
        appThreadId: ThreadId.make("another-thread"),
      },
    ];
    const originalOrder = providerThreads.map((thread) => thread.id);
    const projection = {
      ...base,
      thread: { ...base.thread, activeProviderThreadId: latest.id },
      providerThreads,
    };
    const live = {
      updatedAt: base.updatedAt,
      lastVisitedAt: null,
      latestRun: null,
      runtime: null,
      itemCount: projection.turnItems.length,
      visibleItemCount: projection.visibleTurnItems.length,
    };
    const shell = presentThreadShellFromProjection(environmentId, base.thread.id, projection, live);
    expect(shell.providerInstanceHistory).toEqual([
      "first-instance",
      "same-time-instance",
      "latest-instance",
    ]);
    expect(shell.goal).toBe(latest.goal);
    expect(providerThreads.map((thread) => thread.id)).toEqual(originalOrder);
    expect(
      presentThreadShellFromProjection(
        environmentId,
        base.thread.id,
        { ...projection, thread: { ...projection.thread, activeProviderThreadId: null } },
        live,
      ).goal,
    ).toBeNull();
  });
});
