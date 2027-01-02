import { AnalysisRunId } from "@t3tools/contracts/scientAnalysis";
import { ComputeExecutionId, ComputeSessionId } from "@t3tools/contracts/scient-compute";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T } from "gt-react";
import type { ReactNode } from "react";
import { Button } from "~/components/ui/button";
import { useClientSettings } from "~/hooks/useSettings";
import { formatReceiptDateTime } from "~/timestampFormat";
import { computeEnvironment } from "~/state/compute";
import { analysisEnvironment } from "~/state/analysis";
import { useEnvironmentQuery } from "~/state/query";

import { ComputeOutputBlock } from "./ComputeOutputBlock";
import { RunOutputView } from "./ComputeBatchResults";
import { openComputeHistoryRun } from "./computeHistoryFocus";
import { ComputeRunEntry } from "./ComputeRunEntry";
import { readComputeToolActivity } from "./computeToolRunProjection";

export function ComputeToolActivity(props: {
  readonly threadRef: ScopedThreadRef;
  readonly cwd: string | undefined;
  readonly input: unknown;
  readonly output: unknown;
  readonly status: OrchestrationV2TurnItem["status"];
  readonly outputPending?: boolean;
  readonly createdAt?: string | undefined;
  readonly images?: ReactNode;
}) {
  const { threadRef, cwd } = props;
  const { environmentId } = threadRef;
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const activity = readComputeToolActivity(props.input, props.output);
  const row = useEnvironmentQuery(
    cwd &&
      activity.session &&
      activity.run &&
      activity.session.length <= 128 &&
      activity.run.length <= 128
      ? computeEnvironment.runHistory({
          environmentId,
          input: {
            cwd,
            limit: 1,
            sessionId: ComputeSessionId.make(activity.session),
            executionId: ComputeExecutionId.make(activity.run),
          },
        })
      : null,
  );
  const file = useEnvironmentQuery(
    cwd && activity.file && activity.run && !activity.session && activity.run.length <= 128
      ? analysisEnvironment.run({
          environmentId,
          input: { cwd, runId: AnalysisRunId.make(activity.run) },
        })
      : null,
  );
  const run = row.data?.runs[0];
  const events = useEnvironmentQuery(
    cwd && run ? computeEnvironment.events({ environmentId, input: { cwd } }) : null,
  );
  const fileRun = file.data;
  if (cwd && (run || fileRun)) {
    const executionId = run?.execution.request.executionId;
    const sessionId = run?.session.sessionId;
    const execution =
      executionId && sessionId
        ? (events.data?.executions.get(sessionId)?.get(executionId) ?? run?.execution)
        : undefined;
    const submittedAt = execution?.request.submittedAt ?? fileRun?.receipt.startedAt;
    const target =
      executionId && sessionId
        ? { threadRef, cwd, sessionId, executionId }
        : fileRun
          ? { threadRef, cwd, fileRunId: fileRun.receipt.runId }
          : null;
    return (
      <div className="ms-7 space-y-2 py-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {submittedAt ? (
            <time dateTime={submittedAt} className="text-xs text-muted-foreground tabular-nums">
              {formatReceiptDateTime(submittedAt, timestampFormat)}
            </time>
          ) : null}
          {target ? (
            <Button
              variant="ghost-muted"
              focus="edge"
              size="compact"
              onClick={() => openComputeHistoryRun(target)}
            >
              <T>Open in Compute history</T>
            </Button>
          ) : null}
        </div>
        {run && execution ? (
          <ComputeRunEntry
            cwd={cwd}
            environmentId={environmentId}
            threadRef={threadRef}
            session={run.session}
            execution={execution}
            live={events.data?.outputs.get(`${sessionId}/${executionId}`)}
            rehydrationToken={null}
            newest={false}
            fresh={run.session.lifetime === "fresh"}
            includeSourcePath
            runtimeInspection={null}
            historyDetail
            codeInitiallyOpen
          />
        ) : fileRun ? (
          <RunOutputView run={fileRun} runtimeLabel={fileRun.runtime.label} threadRef={threadRef} />
        ) : null}
      </div>
    );
  }
  const output =
    activity.output ?? (props.status === "failed" ? activity.failureReason : undefined);
  return (
    <div className="ms-7 space-y-2 py-2 text-xs">
      {props.createdAt ? (
        <time dateTime={props.createdAt} className="block text-muted-foreground tabular-nums">
          {formatReceiptDateTime(props.createdAt, timestampFormat)}
        </time>
      ) : null}
      <p className="text-muted-foreground">
        {props.outputPending || row.isPending || file.isPending ? (
          <T>Loading run…</T>
        ) : (
          <T>Run details unavailable</T>
        )}
      </p>
      {output ? (
        <ComputeOutputBlock copy={() => ({ text: output })}>
          <pre className="whitespace-pre-wrap break-words font-mono">{output}</pre>
        </ComputeOutputBlock>
      ) : null}
      {props.images}
      {activity.code ? (
        <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words font-mono">
          {activity.code}
        </pre>
      ) : null}
    </div>
  );
}
