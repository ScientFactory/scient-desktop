import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";

export interface OpenRunState {
  /** The run the chat shows as active, while its subscription is live. */
  readonly openRunId: RunId | null;
  /** The runs the chat knows. */
  readonly runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "ordinal" | "status">>;
  /** The sidebar's view of the thread. */
  readonly shell: Pick<EnvironmentThreadShell, "latestRun" | "runtime"> | null;
}

/**
 * Names the ending that the sidebar knows and the chat missed, or null when it missed none.
 * The name covers one ending: a retry can reuse the run's id and end again.
 */
export function missedRunEnding({ openRunId, runs, shell }: OpenRunState): string | null {
  const shellRun = shell?.latestRun;
  const knownRun = runs.find((run) => run.id === shellRun?.runId);
  const openOrdinal = runs.find((run) => run.id === openRunId)?.ordinal ?? 0;
  // The sidebar knows the chat's open run or a later one, such as a queued message that has run
  // since. An older latest run is a sidebar that is itself behind. A queued run can move after the
  // runs started ahead of it, so its known ordinal proves nothing.
  return openRunId !== null &&
    shellRun &&
    (shell?.runtime?.activeRunId ?? null) === null &&
    (knownRun === undefined ||
      knownRun.ordinal >= openOrdinal ||
      (knownRun.status === "queued" && shellRun.status !== "queued"))
    ? `${openRunId}:${shellRun.runId}:${shellRun.status}:${shellRun.completedAt}`
    : null;
}
