import type { ThreadSyncError, ThreadSyncPhase } from "@t3tools/client-runtime/state/threads";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { type ComponentProps, useLayoutEffect } from "react";
import { useDelayedStatus } from "../../hooks/useDelayedStatus";
import { useIncrementalTimelineEntries } from "../../hooks/useIncrementalTimelineEntries";
import type { TimelineEntriesInput, TimelineEntry } from "../../session-logic";
import {
  useThreadCatchingUp,
  useThreadNodes,
  useTimelineVisibleTurnItems,
} from "../../state/entities";
import {
  peekRememberedThreadTimeline,
  rememberReadyThreadTimeline,
  resolveThreadSwitchTimeline,
  timelineHasEphemeralPreviewUrls,
} from "../ChatView.logic";
import { FileLinkOpenerContext } from "../files/fileLinkOpener";
import { openFileLinkFromChat } from "../files/FilePreviewDialog";
import { MessagesTimeline } from "./MessagesTimeline";
import { ThreadSyncStatus } from "./ThreadNow";

/**
 * The timeline with the streamed text. ChatView reads the thread through its quiet
 * atoms, which hold through text deltas; this reads the live turn items, so a
 * reasoning delta re-renders the timeline without re-rendering ChatView. Streamed
 * assistant text reaches only its own row, through useAssistantMessageText.
 */
export function ThreadTimeline({
  threadDetailRef,
  entriesInput,
  draftEntries,
  activeThreadKey,
  syncStatus,
  detailLoading,
  ...timelineProps
}: Omit<ComponentProps<typeof MessagesTimeline>, "timelineEntries" | "syncing" | "footerStatus"> & {
  /** Null until the thread's detail may load; see resolveThreadDetailRef. */
  threadDetailRef: ScopedThreadRef | null;
  /** Without the nodes: every tool call replaces them, so the timeline reads them itself. */
  entriesInput: Omit<TimelineEntriesInput, "visibleTurnItems" | "nodes">;
  /** A local draft's optimistic rows; null for a server thread. */
  draftEntries: ReadonlyArray<TimelineEntry> | null;
  activeThreadKey: string | null;
  syncStatus: {
    readonly key: string;
    readonly phase: ThreadSyncPhase | null;
    readonly loadError: ThreadSyncError | null;
    readonly hidden: boolean;
  };
  detailLoading: boolean;
}) {
  // SCIENT-FORK:START — status deadlines must not render the whole chat screen.
  // Keep the timers mounted across the empty-to-populated list transition, even
  // while a landing fork hides the status until its rows are positioned.
  const { key, phase, hidden, loadError } = syncStatus;
  const syncing = phase !== null;
  const loading = useDelayedStatus(key, phase === "loading" ? phase : null);
  const catchingUp = useDelayedStatus(key, phase === "syncing" ? phase : null, 2_000);
  const shownPhase = hidden ? null : (loading ?? catchingUp);
  // SCIENT-FORK:END
  const visibleTurnItems = useTimelineVisibleTurnItems(threadDetailRef);
  const nodes = useThreadNodes(threadDetailRef);
  // A thread reopened from memory reads "live" until its sync answers, so `syncing` misses it.
  // Only a working thread follows its end smoothly, so only that one listens.
  const awaitingSync = useThreadCatchingUp(timelineProps.isWorking ? threadDetailRef : null);
  const remembered = peekRememberedThreadTimeline<ReadonlyArray<TimelineEntry>>(activeThreadKey);
  const serverEntries = useIncrementalTimelineEntries(
    activeThreadKey,
    {
      ...entriesInput,
      nodes,
      visibleTurnItems,
    },
    remembered,
  );
  const entries = draftEntries ?? serverEntries;
  const displayedEntries = resolveThreadSwitchTimeline({
    loading: entries.length === 0 && syncing,
    activeThreadKey,
    nextEntries: entries,
    rememberedForActive: remembered,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stores the committed ready timeline in the module-level cache used during thread switches
  useLayoutEffect(() => {
    if (detailLoading || entries.length === 0 || timelineHasEphemeralPreviewUrls(entries)) {
      return;
    }
    rememberReadyThreadTimeline({ threadKey: activeThreadKey, entries });
  }, [activeThreadKey, detailLoading, entries]);
  return (
    <FileLinkOpenerContext value={openFileLinkFromChat}>
      <MessagesTimeline
        {...timelineProps}
        syncing={syncing}
        footerStatus={
          shownPhase === null ? null : <ThreadSyncStatus phase={shownPhase} loadError={loadError} />
        }
        awaitingSync={awaitingSync}
        timelineEntries={displayedEntries}
      />
    </FileLinkOpenerContext>
  );
}
