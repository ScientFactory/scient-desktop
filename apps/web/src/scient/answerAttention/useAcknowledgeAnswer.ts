import { useAtomValue } from "@effect/atom-react";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";
import type { EnvironmentThread } from "@t3tools/client-runtime/state/shell";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { latestCompletedAnswerFromProjection } from "@t3tools/shared/scientCompletedAnswer";
import { useEffect, useRef } from "react";
import { environmentCatalog } from "../../connection/catalog";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { useUiStateStore } from "../../uiStateStore";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

const NO_SESSION_GENERATION = Atom.make(0);

/** Only loaded completed answers in a visible, focused conversation are read. */
export function useAcknowledgeAnswer(thread: EnvironmentThread | null | undefined): void {
  const projection = thread?.projection ?? null;
  const runs = projection?.runs;
  const messages = projection?.messages;
  const nodes = projection?.nodes;
  const answer =
    runs && messages && nodes
      ? latestCompletedAnswerFromProjection({ runs, messages, nodes })
      : null;
  // Opening an empty conversation establishes visited metadata without consuming
  // a future answer or a still-loading completion.
  const watermark =
    answer?.completedAt ??
    (projection?.runs.length === 0 ? DateTime.formatIso(projection.thread.createdAt) : null);
  const threadId = projection?.thread.id;
  const environmentId = thread?.environmentId;
  const visitedAt = projection?.thread.lastVisitedAt;
  const key =
    threadId && environmentId ? scopedThreadKey(scopeThreadRef(environmentId, threadId)) : null;
  const visit = useAtomCommand(threadEnvironment.visit, { reportFailure: false });
  // A failed visit also retries once the environment reconnects.
  const sessionGeneration = useAtomValue(
    environmentId === undefined
      ? NO_SESSION_GENERATION
      : environmentCatalog.sessionGenerationAtom(environmentId),
  );
  // A thread pop-out is viewed through its own window, so its focus and visibility count.
  const view = useOwnerWindow();
  const dispatched = useRef<{ readonly key: string } | null>(null);
  const selectedKey = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the visit-acknowledgement RPC in step with window focus and document visibilitychange listeners until unmount
  useEffect(() => {
    if (selectedKey.current !== key) {
      selectedKey.current = key;
      dispatched.current = null;
    }
    if (!key) return;
    if (!threadId || !environmentId || !watermark) return;
    const dispatchKey = `${key}:${answer?.messageId ?? "empty"}:${watermark}`;
    const acknowledge = () => {
      if (view.document.visibilityState !== "visible" || !view.document.hasFocus()) return;
      if (dispatched.current?.key === dispatchKey) return;
      const dispatch = { key: dispatchKey };
      dispatched.current = dispatch;
      useUiStateStore.getState().markThreadVisited(key, watermark);
      if (
        visitedAt !== undefined &&
        (visitedAt === null || DateTime.toEpochMillis(visitedAt) < Date.parse(watermark))
      ) {
        void visit({ environmentId, input: { threadId, visitedAt: watermark } }).then((result) => {
          // Retry only on a later focus/visibility signal, not an effect loop.
          if (result._tag === "Failure" && dispatched.current === dispatch)
            dispatched.current = null;
        });
      }
    };
    acknowledge();
    view.addEventListener("focus", acknowledge);
    view.document.addEventListener("visibilitychange", acknowledge);
    return () => {
      view.removeEventListener("focus", acknowledge);
      view.document.removeEventListener("visibilitychange", acknowledge);
    };
  }, [
    key,
    threadId,
    environmentId,
    watermark,
    answer?.messageId,
    visitedAt,
    visit,
    view,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a new session retries a visit the last one refused.
    sessionGeneration,
  ]);
}
