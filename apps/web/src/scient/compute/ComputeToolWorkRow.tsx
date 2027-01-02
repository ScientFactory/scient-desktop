import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { useGT, useMessages } from "gt-react";
import { ChevronRight, CircleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { WorkLogButton, WorkLogDetails } from "~/components/chat/WorkLog";
import { RelativeTime } from "~/components/RelativeTime";
import { Spinner } from "~/components/ui/spinner";
import { cn } from "~/lib/utils";

import { ComputeRunParameters } from "./ComputeTruncatedText";
import { computeSourceLanguageForId } from "./computeSourceLanguage";
import { computeExecutionStatusLabel } from "./computeResultPresentation";
import { computeToolRunStatus, readComputeToolActivity } from "./computeToolRunProjection";

export function ComputeToolWorkRow(props: {
  readonly item: Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }>;
  readonly timestamp: string;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly icon: ReactNode;
  readonly failed?: boolean;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { item } = props;
  const activity = readComputeToolActivity(item.input, item.output);
  const status = computeToolRunStatus(props.failed ? "failed" : item.status, activity.status);
  const label = item.toolName?.endsWith("scient_compute_output")
    ? gt`Read Compute output`
    : activity.file
      ? gt`Ran ${{ file: activity.file }}`
      : item.toolName?.endsWith("scient_compute_run_file")
        ? gt`Ran a project file`
        : gt`Ran ${{ language: computeLanguageLabel(activity.language) }}`;
  const outcome =
    status === null ? null : computeExecutionStatusLabel({ status, queuePosition: null }, messages);
  const busy = status === "running" || status === "submitting" || status === "interrupting";
  const failed = status === "failed" || status === "lost";
  return (
    <>
      <WorkLogButton
        surface="disclosure"
        aria-expanded={props.expanded}
        icon={props.icon}
        onClick={props.onToggle}
        label={
          <span className="block min-w-0">
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate text-sm font-medium text-foreground">{label}</span>
              {outcome !== null ? (
                <span
                  className={cn(
                    "flex shrink-0 items-center gap-1 text-xs text-muted-foreground",
                    status === "succeeded" && "sr-only",
                  )}
                >
                  {failed ? (
                    <CircleAlert className="size-3.5 text-destructive" aria-hidden />
                  ) : null}
                  {busy ? <Spinner size="xs" role="presentation" aria-hidden /> : null}
                  {outcome}
                </span>
              ) : null}
            </span>
            <ComputeRunParameters parameters={activity.parameters} />
          </span>
        }
        trailing={
          <span className="flex shrink-0 items-center gap-2 pe-2 text-xs text-muted-foreground tabular-nums">
            <RelativeTime timestamp={props.timestamp} />
            <ChevronRight aria-hidden className={cn("size-3.5", props.expanded && "rotate-90")} />
          </span>
        }
      />
      {props.expanded ? <WorkLogDetails kind="panel">{props.children}</WorkLogDetails> : null}
    </>
  );
}

function computeLanguageLabel(language: string | undefined) {
  const id = language?.toLowerCase() ?? "python";
  const normalized = id === "py" ? "python" : id === "jl" ? "julia" : id;
  return computeSourceLanguageForId(normalized).displayName;
}
