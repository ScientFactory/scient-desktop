import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { requestThreadSnapshot } from "@t3tools/client-runtime/state/scient-thread-snapshot-requests";
import type { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import { useEffect, useRef } from "react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadStateAtom } from "~/state/threads";

/** Time for a completion already on its way to reach the open chat. */
const FIRST_ATTEMPT_MS = 1000;
/** Time for the resumed subscription to replay what the chat missed. */
const SECOND_ATTEMPT_MS = 2000;

/**
 * Recovers an open chat that still shows a run the server has ended. The sidebar and the chat
 * have separate subscriptions, so one can learn of the ending while the other does not. The chat
 * first resumes from its own cursor. If that brings nothing, the ending lies behind the cursor,
 * and the chat loads a fresh snapshot. Neither attempt marks the run as ended itself.
 */
export function useMissedRunCompletion(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** The run the chat shows as active, while its subscription is live. */
  readonly openRunId: RunId | null;
  /** The runs the chat knows. */
  readonly runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "ordinal" | "status">>;
  /** The sidebar's view of the thread. */
  readonly shell: Pick<EnvironmentThreadShell, "latestRun" | "runtime"> | null;
}) {
  const { environmentId, threadId, openRunId, runs, shell } = input;
  const shellRun = shell?.latestRun;
  const knownRun = runs.find((run) => run.id === shellRun?.runId);
  const openOrdinal = runs.find((run) => run.id === openRunId)?.ordinal ?? 0;
  // The sidebar has no active run although it knows the chat's open run or a later one, such as
  // a queued message that has run since. An older latest run is a sidebar that is itself behind.
  // A queued run can move after the runs started ahead of it, so its known ordinal proves nothing.
  // The name covers one ending: a retry can reuse the run's id and end again.
  const missedEnding =
    openRunId !== null &&
    shellRun &&
    (shell?.runtime?.activeRunId ?? null) === null &&
    (knownRun === undefined ||
      knownRun.ordinal >= openOrdinal ||
      (knownRun.status === "queued" && shellRun.status !== "queued"))
      ? `${openRunId}:${shellRun.runId}:${shellRun.status}:${shellRun.completedAt}`
      : null;
  const recovery = useRef({ ending: "", attempts: 0 });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resubscribes the open detail stream when its run's ending never arrives
  useEffect(() => {
    if (missedEnding === null) return;
    if (recovery.current.ending !== missedEnding)
      recovery.current = { ending: missedEnding, attempts: 0 };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attemptAfter = (delay: number) => {
      if (recovery.current.attempts >= 2) return;
      timer = setTimeout(() => {
        recovery.current.attempts += 1;
        if (recovery.current.attempts === 2) requestThreadSnapshot({ environmentId, threadId });
        appAtomRegistry.refresh(environmentThreadStateAtom(environmentId, threadId));
        attemptAfter(SECOND_ATTEMPT_MS);
      }, delay);
    };
    attemptAfter(recovery.current.attempts === 0 ? FIRST_ATTEMPT_MS : SECOND_ATTEMPT_MS);
    return () => clearTimeout(timer);
  }, [environmentId, threadId, missedEnding]);
}
