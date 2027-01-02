import { LiveActivityRow, WorkingTimer } from "./TimelineWorkGroupRows";
import { toolCallExpandedBodyClassName } from "./TimelineWorkEntryRow";
import { failedToolIconClassName } from "./TimelineToolActivityIcon";
import {
  renderSubagentRosterGroup,
  subagentGroupRoster,
} from "~/scient/presentation/AgentSpawnRow";
import { useGT } from "gt-react";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { WorkLogBlock } from "./WorkLog";
import { use } from "react";
import { V2LifecycleRow } from "./V2LifecycleRow";
import { FeedbackRequestCard } from "./FeedbackRequestCard";
import { HandoffRequestCard } from "./HandoffRequestCard";
import { LinkRequestCard } from "./LinkRequestCard";
import { SecretRequestCard } from "./SecretRequestCard";
import { TimelineRowCtx, type TimelineRow } from "./timelineRowContext";
import { RoomMessageRow } from "~/scient/room/RoomMessageRow";

export function V2EventTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "event" }> }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const { item } = row.projectedItem;
  // Without a thread behind the view, as on a guest page, its requests are answered elsewhere.
  const visibility = ctx.threadRef === null ? "inherited" : row.projectedItem.visibility;
  const retryRunId =
    visibility === "local" &&
    item.type === "run_interrupt_result" &&
    item.runId !== null &&
    ctx.retryableWorkspacePreparationRunIds.has(item.runId)
      ? item.runId
      : null;
  if (item.type === "subagent") {
    const disclosure = row.agentDisclosure;
    const Chevron = disclosure?.expanded ? ChevronUpIcon : ChevronDownIcon;
    const disclosureButton = disclosure ? (
      <button
        type="button"
        aria-expanded={disclosure.expanded}
        data-scroll-anchor-ignore
        onClick={() => ctx.onToggleWorkGroup(disclosure.groupId, row.id)}
        className="ms-7 flex min-h-6 cursor-pointer select-none items-center gap-1 rounded-md px-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
      >
        {disclosure.expanded ? gt`Show less` : gt`Show ${{ count: disclosure.count }} more`}
        <Chevron aria-hidden className="size-3.5 shrink-0" />
      </button>
    ) : null;
    const members = (row.subagents ?? [row.projectedItem]).flatMap(({ item }) =>
      item.type === "subagent" ? [item] : [],
    );
    if (
      members.length > 1 ||
      ctx.agentPanelModel.workflows.some((group) => group.workflow.id === item.subagentId)
    ) {
      // SCIENT-FORK:START — a group the agent panel knows renders as one spawn row.
      const roster =
        subagentGroupRoster(ctx.agentPanelModel, members) ??
        (members.length > 0 && members.every((member) => member.driver === "scient")
          ? { workflowId: null, agentTaskIds: members.map((member) => member.subagentId) }
          : null);
      if (roster) {
        return renderSubagentRosterGroup({
          rowId: row.id,
          continuesWorkLog: row.continuesWorkLog,
          members,
          roster,
          context: ctx,
          disclosureButton,
          LiveActivityRow,
          WorkingTimer,
          failedToolIconClassName,
          toolCallExpandedBodyClassName,
        });
      }
      // SCIENT-FORK:END
    }

    return (
      <WorkLogBlock continues={row.continuesWorkLog}>
        {(row.subagents ?? [row.projectedItem]).map(({ item: child }) => (
          <V2LifecycleRow
            key={child.id}
            environmentId={ctx.activeThreadEnvironmentId}
            item={child}
            runs={ctx.runs}
            onOpenThread={ctx.onOpenThread}
          />
        ))}
        {disclosureButton}
      </WorkLogBlock>
    );
  }
  // SCIENT-FORK:START — thread rooms.
  if (item.type === "room_message")
    return <RoomMessageRow item={item} readOnly={visibility === "inherited"} />;
  // SCIENT-FORK:END
  if (item.type === "secret_request") {
    return (
      <SecretRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }
  if (item.type === "feedback_request") {
    return (
      <FeedbackRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }
  if (item.type === "handoff_request") {
    return (
      <HandoffRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }
  if (item.type === "link_request") {
    return (
      <LinkRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }
  const lifecycleRow = (
    <V2LifecycleRow
      environmentId={ctx.activeThreadEnvironmentId}
      item={item}
      resourceSummary={row.resourceSummary}
      stoppedBy={row.stoppedBy}
      runs={ctx.runs}
      onOpenThread={ctx.onOpenThread}
      onRetryWorkspacePreparation={
        retryRunId === null ? undefined : () => ctx.onRetryWorkspacePreparation?.(retryRunId)
      }
    />
  );
  return item.type === "run_interrupt_result" ? (
    <WorkLogBlock continues={row.continuesWorkLog}>{lifecycleRow}</WorkLogBlock>
  ) : (
    lifecycleRow
  );
}
