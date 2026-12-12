import { act, render } from "../../../test/render";
import { type ReactNode } from "react";

import {
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { projectedSubagentsToRuntime } from "@t3tools/client-runtime/state/subagentRuntime";
import { renderSubagentRosterGroup } from "./AgentSpawnRow";

type Member = Extract<OrchestrationV2TurnItem, { type: "subagent" }>;
const assignment = "# Investigate\n" + "**A very long saved assignment** ".repeat(100);
const now = DateTime.makeUnsafe("2026-10-11T12:00:00Z");
function member(id: string): Member {
  return {
    type: "subagent",
    id: TurnItemId.make(id),
    threadId: ThreadId.make("parent"),
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 0,
    status: "running",
    title: assignment,
    startedAt: now,
    completedAt: null,
    updatedAt: now,
    subagentId: NodeId.make(id),
    origin: "provider_native",
    driver: ProviderDriverKind.make("scient"),
    providerInstanceId: ProviderInstanceId.make("scient"),
    childThreadId: ThreadId.make(`child-${id}`),
    prompt: assignment,
    result: "Observed result",
    progress: "Checking the changed path",
  };
}

function fixture(
  members: Member[],
  expanded = false,
  missingRoster: boolean | ReadonlyArray<string> = false,
) {
  const onOpenThread = vi.fn();
  let expandedSpawnEntryIds = new Set(expanded ? ["group"] : []);
  const onToggleSpawnRow = vi.fn((id: string, open: boolean) => {
    expandedSpawnEntryIds = new Set(expandedSpawnEntryIds);
    if (open) expandedSpawnEntryIds.add(id);
    else expandedSpawnEntryIds.delete(id);
  });
  const render = (disclosureButton?: ReactNode) =>
    renderSubagentRosterGroup({
      disclosureButton,
      rowId: "group",
      continuesWorkLog: false,
      members,
      roster: { workflowId: null, agentTaskIds: members.map((item) => item.subagentId) },
      context: {
        expandedSpawnEntryIds,
        onToggleSpawnRow,
        onOpenThread,
        onToggleWorkEntry: vi.fn(),
        onOpenSubagents: vi.fn(),
        agentPanelModel: {
          workflows: [],
          directAgents: projectedSubagentsToRuntime(
            members
              .filter((item) =>
                typeof missingRoster === "boolean"
                  ? !missingRoster
                  : missingRoster.includes(item.subagentId),
              )
              .map((item) => ({ ...item, id: item.subagentId, model: null })),
          ),
          runningCount: 0,
          waitingCount: 0,
          idleCount: 0,
          settledCount: 0,
          totalTokens: null,
          hasAgents: true,
          liveCount: 0,
        },
      },
      LiveActivityRow: ({ label }: { label: ReactNode }) => <span>{label}</span>,
      WorkingTimer: () => <span>1s</span>,
      failedToolIconClassName: "failed",
      toolCallExpandedBodyClassName: "detail",
    });
  return { render, onOpenThread, onToggleSpawnRow };
}

it("renders missing Scient roster members from retained items without inventing a model", async () => {
  const f = fixture([member("one")], true, true);
  // Roster rows delegate navigation through onOpenThread.
  await using screen = await render(f.render(), { router: false });
  const detail = screen.container.querySelector<HTMLElement>('[role="button"]')!;
  await act(async () => detail.click());
  expect(screen.container.querySelector("pre")!.textContent).toContain(assignment);
  expect(f.onOpenThread).not.toHaveBeenCalled();
});

it("keeps retained first-seen order while a partial Scient roster catches up", async () => {
  const members = [
    { ...member("one"), title: "First child" },
    { ...member("two"), title: "Second child" },
  ];
  const knownIds = ["two"];
  const f = fixture(members, true, knownIds);
  // Roster rows delegate navigation through onOpenThread.
  await using screen = await render(f.render(), { router: false });
  const order = () =>
    [...screen.container.querySelectorAll<HTMLElement>('[role="button"]')].map(
      (row) => row.ariaLabel!.split(",")[0],
    );
  expect(order()).toEqual(["First child", "Second child"]);
  knownIds.push("one");
  await screen.rerender(f.render());
  expect(order()).toEqual(["First child", "Second child"]);
});

it("keeps the timeline's expansion control beside a collapsed direct-agent roster", async () => {
  const f = fixture([member("one"), member("two"), member("three")], false, false);
  const expand = vi.fn();
  await using screen = await render(
    f.render(
      <button type="button" aria-expanded={false} onClick={expand}>
        Show 1 more
      </button>,
    ),
    { router: false },
  );
  const button = Array.from(screen.container.querySelectorAll("button")).find(
    (item) => item.textContent === "Show 1 more",
  );
  expect(button).toBeDefined();
  await act(async () => button!.click());
  expect(expand).toHaveBeenCalledOnce();
  expect(f.onToggleSpawnRow).not.toHaveBeenCalled();
});
