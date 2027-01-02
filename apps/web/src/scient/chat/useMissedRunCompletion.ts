import { requestThreadSnapshot } from "@t3tools/client-runtime/state/scient-thread-snapshot-requests";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useEffect, useRef } from "react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadStateAtom } from "~/state/threads";

import { missedRunEnding, type OpenRunState } from "./missedRunEnding";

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
export function useMissedRunCompletion(
  input: OpenRunState & { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
) {
  const { environmentId, threadId } = input;
  const missedEnding = missedRunEnding(input);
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
