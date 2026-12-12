import type { OmpAwaitedJob } from "effect-omp-rpc/schema";

import type { NativeBackgroundJob } from "../../orchestration-v2/Adapters/NativeSessionAdapterV2.ts";

/**
 * The jobs Scient Agent's next turn waits on, as the thread shows them: "Waiting · <command>".
 * Subagents (`task` jobs) are left out: the subagent frames already show each one.
 */
export function ompBackgroundJobs(jobs: ReadonlyArray<OmpAwaitedJob>): NativeBackgroundJob[] {
  return jobs.flatMap((job): NativeBackgroundJob[] => {
    if (job.type === "task") return [];
    const label = job.label.trim();
    const description = job.intent?.trim() || label;
    return [
      {
        kind: job.type === "bash" ? "command" : "background_task",
        taskId: job.id,
        ...(job.type === "bash" && label ? { command: label } : {}),
        ...(description ? { description } : {}),
      },
    ];
  });
}
