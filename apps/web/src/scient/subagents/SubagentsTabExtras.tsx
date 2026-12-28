import { useAtomValue } from "@effect/atom-react";
import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import {
  formatSubagentTokenCount,
  projectedSubagentsToRuntime,
  type RuntimeSubagent,
} from "@t3tools/client-runtime/state/subagentRuntime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import { T, useGT } from "gt-react";
import { Braces, X } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import { deriveAgentPanelModel } from "~/scient/chat/useAgentPanelModel";
import { orchestrationEnvironment } from "~/state/orchestration";

/** The reasoning effort and tokens a subagent reported, which its provider may leave out. */
export interface SubagentReport {
  readonly effort: string | null;
  readonly tokens: number | undefined;
}

export function subagentReport(
  subagent: OrchestrationV2Subagent | RuntimeSubagent | null | undefined,
): SubagentReport | null {
  if (subagent == null) return null;
  const runtime = "usage" in subagent ? subagent : projectedSubagentsToRuntime([subagent])[0];
  const effort = runtime?.effort ?? null;
  const tokens = runtime?.usage?.totalTokens;
  return effort === null && tokens === undefined ? null : { effort, tokens };
}

/** A row's reported effort and tokens, after a separator when other details precede them. */
export function SubagentRowReport(props: {
  readonly report: SubagentReport;
  readonly separated: boolean;
}) {
  const gt = useGT();
  const { effort, tokens } = props.report;
  return (
    <span className="shrink-0 tabular-nums">
      {props.separated ? "· " : null}
      {effort}
      {effort !== null && tokens !== undefined ? " · " : null}
      {tokens === undefined
        ? null
        : gt({
            context: "token count, abbreviated",
          })`${{ tokens: formatSubagentTokenCount(tokens) }} tok`}
    </span>
  );
}

/** Every token this thread's subagents reported, counting a workflow by its members. */
export function SubagentsTokenTotal(props: {
  readonly projection: Pick<ThreadStructure, "subagents" | "turnItems" | "visibleTurnItems"> | null;
}) {
  const gt = useGT();
  const totalTokens = deriveAgentPanelModel(props.projection).totalTokens;
  if (totalTokens === null) return null;
  return (
    <span className="shrink-0 font-mono tabular-nums">
      Σ{" "}
      {gt({
        context: "token count, abbreviated",
      })`${{ tokens: formatSubagentTokenCount(totalTokens) }} tok`}
    </span>
  );
}

/** A workflow's script: a toggle in its expanded rows, and the script beneath it once open. */
export function WorkflowScriptToggle(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly workflow: RuntimeSubagent;
  readonly indent: string;
}) {
  const [open, setOpen] = useState(false);
  const scriptPath = props.workflow.runHandles?.scriptPath;
  if (props.workflow.historical || scriptPath === undefined) return null;
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        style={{ paddingInlineStart: props.indent }}
        className={cn(
          "flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-md pe-2 text-start font-mono text-2xs text-muted-foreground hover:bg-accent/50 hover:text-foreground",
          open && "text-foreground",
        )}
      >
        <Braces aria-hidden className="size-3 shrink-0" />
        <T context="workflow script">script</T>
      </button>
      {open ? (
        <WorkflowScriptView
          environmentId={props.environmentId}
          threadId={props.threadId}
          scriptPath={scriptPath}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

function WorkflowScriptView({
  environmentId,
  threadId,
  scriptPath,
  onClose,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  scriptPath: string;
  onClose: () => void;
}) {
  const gt = useGT();
  const result = useAtomValue(
    orchestrationEnvironment.workflowScript({ environmentId, input: { threadId, scriptPath } }),
  );
  return (
    <div className="mx-1.5 mb-1 rounded-md border border-border/60 bg-background/60">
      <div className="flex items-center gap-2 border-b border-border/50 px-2 py-1">
        <Braces aria-hidden className="size-3 text-muted-foreground" />
        <span className="truncate font-mono text-3xs text-muted-foreground">
          {scriptPath.split("/").at(-1)}
        </span>
        <Button
          size="icon-micro"
          variant="ghost-muted"
          onClick={onClose}
          aria-label={gt`Close script`}
          className="ms-auto"
        >
          <X aria-hidden className="size-3" />
        </Button>
      </div>
      <div className="max-h-72 overflow-auto p-2">
        {result._tag === "Success" ? (
          <pre className="whitespace-pre-wrap break-words font-mono text-2xs leading-relaxed text-foreground/90">
            {result.value.contents}
            {result.value.truncated ? `\n${gt`… (truncated)`}` : ""}
          </pre>
        ) : result._tag === "Failure" ? (
          <p className="text-xs text-destructive-foreground">
            <T>Could not load the script.</T>
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            <T>Loading…</T>
          </p>
        )}
      </div>
    </div>
  );
}
