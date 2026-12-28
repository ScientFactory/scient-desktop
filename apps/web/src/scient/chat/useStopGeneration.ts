import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import { useRef, useState } from "react";

import { showStreamedAnswersNow } from "~/components/chat/useStreamingBlockEntrance";

interface StopRequest {
  readonly targetKey: string;
}

/** Acknowledges Stop for its captured thread/attempt while the server finishes cancellation. */
export function useStopGeneration(input: {
  readonly threadKey: string | null;
  readonly runId: RunId | null;
  readonly canInterrupt: boolean;
  readonly projection: Pick<ThreadStructure, "runs" | "turnItems"> | null;
  readonly operation: () => Promise<boolean | undefined>;
}) {
  const run = input.projection?.runs.find((run) => run.id === input.runId);
  const ownedRunId = run?.id;
  const rootNodeId = run?.rootNodeId;
  const turnItems = input.projection?.turnItems;
  const targetKey =
    input.canInterrupt && input.threadKey !== null
      ? JSON.stringify([input.threadKey, input.runId, run?.activeAttemptId ?? null])
      : null;
  const [requested, setRequested] = useState<StopRequest | null>(null);
  const submitting = useRef<StopRequest | null>(null);
  const serverRequested = (() => {
    if (ownedRunId === undefined || turnItems === undefined) return false;
    let requested = false;
    for (const item of turnItems) {
      if (item.runId !== ownedRunId || item.nodeId !== rootNodeId || item.status === "cancelled")
        continue;
      if (item.type === "run_interrupt_result") return false;
      if (item.type === "run_interrupt_request") requested = true;
    }
    return requested;
  })();

  const [previousTargetKey, setPreviousTargetKey] = useState(targetKey);
  if (previousTargetKey !== targetKey) {
    setPreviousTargetKey(targetKey);
    setRequested((previous) => (previous?.targetKey === targetKey ? previous : null));
  }

  const onInterrupt = async () => {
    if (targetKey === null || submitting.current?.targetKey === targetKey) return;
    // What has arrived shows at once; the cut-off answer is not typed out.
    showStreamedAnswersNow();
    const request = { targetKey };
    submitting.current = request;
    setRequested(request);
    const clearOwnedRequest = () =>
      setRequested((current) => (current === request ? null : current));
    try {
      if ((await input.operation()) !== true) clearOwnedRequest();
    } catch (error) {
      clearOwnedRequest();
      if (submitting.current === request) submitting.current = null;
      throw error;
    }
    if (submitting.current === request) submitting.current = null;
  };
  return {
    isStopping: targetKey !== null && (requested?.targetKey === targetKey || serverRequested),
    onInterrupt,
  };
}
