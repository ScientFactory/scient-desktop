import { act as _fixtureAct, render as _fixtureRender } from "../../../test/render";
import "../../index.css";
import {
  CheckpointId,
  CheckpointScopeId,
  EnvironmentId,
  MessageId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import type { LegendListRef } from "@legendapp/list/react";
import { createRef } from "react";

import { expect, it, vi } from "vite-plus/test";
import { page } from "vitest/browser";
import { MessagesTimeline } from "./MessagesTimeline";
import { deriveTimelineEntriesFromVisibleTurnItems } from "../../session-logic";
import type { ScientPendingApproval } from "../../scient/chat/ApprovalResponseError";

const env = EnvironmentId.make("issue-presentation-fixture");

it("keeps a successful answer clean and puts retry feedback on its approval", async () => {
  await using _fixture = _createFixture();

  await page.viewport(1000, 800);
  const host = document.createElement("div");
  Object.assign(host.style, {
    width: "900px",
    height: "650px",
    display: "flex",
    flexDirection: "column",
    background: "white",
    color: "black",
  });
  document.body.append(host);
  const root = _fixture.stack.use(await _fixtureRender(null, { container: host, router: false }));
  const date = DateTime.makeUnsafe("2026-09-29T00:00:00.000Z");
  const threadId = ThreadId.make("fixture-thread");
  const runId = RunId.make("fixture-run");
  const itemBase = {
    threadId,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    status: "completed" as const,
    title: null,
    startedAt: date,
    completedAt: date,
    updatedAt: date,
  };
  const items: ReadonlyArray<OrchestrationV2TurnItem> = [
    {
      ...itemBase,
      id: TurnItemId.make("user"),
      ordinal: 0,
      type: "user_message",
      messageId: MessageId.make("user"),
      inputIntent: "turn_start",
      text: "hey, are you there?",
      attachments: [],
      createdBy: "user",
      creationSource: "web",
    },
    {
      ...itemBase,
      id: TurnItemId.make("capture-failure"),
      ordinal: 1,
      status: "failed",
      title:
        "VCS process failed in GitVcsDriver.checkpoints.captureCheckpoint: git status (/example/project) exited with 1 - Changed files exceed the checkpoint capture size limit (512 MiB per file, 1 GiB total).",
      type: "checkpoint",
      checkpointId: CheckpointId.make("capture-failure"),
      scopeId: CheckpointScopeId.make("fixture-scope"),
      files: [],
    },
    {
      ...itemBase,
      id: TurnItemId.make("answer"),
      ordinal: 2,
      type: "assistant_message",
      messageId: MessageId.make("answer"),
      text: "Here. What do you need?",
      streaming: false,
    },
  ];
  const approval: ScientPendingApproval = {
    requestId: RuntimeRequestId.make("approval"),
    responseCapability: "live",
    requestKind: "command",
    createdAt: DateTime.formatIso(date),
    detail: "git status",
    responseError: "Approval could not be sent. Try again.",
  };
  try {
    await _fixtureAct(
      async () =>
        await root.rerender(
          <div style={{ height: "500px" }}>
            <MessagesTimeline
              emptyPlaceholderInset={0}
              {..._fixture.base}
              routeThreadKey="fixture"
              pendingApprovals={[approval]}
              canOperateThread
              onRespondToApproval={() => Promise.resolve()}
              timelineEntries={deriveTimelineEntriesFromVisibleTurnItems({
                optimisticMessages: [],
                visibleTurnItems: items.map((item, position) => ({
                  position,
                  visibility: "local",
                  sourceThreadId: threadId,
                  sourceItemId: item.id,
                  item,
                })),
              })}
            />
          </div>,
        ),
    );
    await vi.waitFor(() => {
      expect(host.textContent).toContain("Here. What do you need?");
      expect(host.querySelector('[role="alert"]')?.textContent).toBe(
        "Approval could not be sent. Try again.",
      );
    });
    if (import.meta.env.VITE_SCIENT_ISSUE_SCREENSHOT) {
      await page.screenshot({ path: import.meta.env.VITE_SCIENT_ISSUE_SCREENSHOT, element: host });
    }
    expect(host.textContent).not.toContain("VCS process failed");
  } finally {
    await root.unmount();
    host.remove();
  }
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  const listRef = createRef<LegendListRef>();
  const base = {
    listRef,
    isWorking: false,
    activeTurnStartedAt: null,
    latestRun: null,
    runningRunId: null,
    turnDiffSummaries: [],
    onOpenThread: () => {},
    onForkFromRun: () => Promise.resolve(),
    supportsConversationRollback: false,
    onRevertToTurnCount: () => {},
    isRevertingCheckpoint: false,
    onImageExpand: () => {},
    activeThreadEnvironmentId: env,
    markdownCwd: undefined,
    resolvedTheme: "light" as const,
    timestampFormat: "locale" as const,
    workspaceRoot: undefined,
    runs: [],
    providerStatuses: [],
    anchorMessageId: null,
    onAnchorReady: () => {},
    onAnchorSizeChanged: () => {},
    contentInsetEndAdjustment: 100,
    onIsAtEndChange: vi.fn(),
  };
  return {
    listRef,
    base,
    stack,
    cleanup,
    async [Symbol.asyncDispose]() {
      try {
        await cleanup.disposeAsync();
      } finally {
        await stack.disposeAsync();
      }
    },
  };
}
type _Fixture = ReturnType<typeof _createFixture>;
