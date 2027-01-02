import type { LegendListRef } from "@legendapp/list/react";
import { CHAT_LIST_ANCHOR_OFFSET } from "@t3tools/shared/chatList";
import { observeResize } from "~/lib/observeResize";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import type { RememberedTimelinePosition } from "./timelineScrollAnchoring";
import type { TimelineViewport } from "./timelineViewport";

// A streaming reply moves the end every frame, so the target may never hold
// still. Past this many frames the list's own end maintenance takes over.
const SETTLE_MAX_FRAMES = 60;

/**
 * Index and end scrolling start from estimated row sizes, so they can stop
 * short of a tall row. Corrects against the DOM until the viewport holds the
 * target for two layout frames, the frame budget runs out, the caller cancels,
 * or the target disappears. Resolves whether the target held still.
 */
export function settleListScroll(
  list: Pick<LegendListRef, "getScrollableNode" | "scrollToOffset">,
  target: (element: HTMLElement) => number | undefined,
  isCancelled: () => boolean,
  onAligned?: () => void,
): Promise<boolean> {
  return new Promise((resolve) => {
    // A cancelled caller's list may already be unmounted.
    if (isCancelled()) return resolve(false);
    const view = list.getScrollableNode()?.ownerDocument.defaultView ?? window;
    let stableFrames = 0;
    let frames = 0;
    const reconcile = () => {
      if (isCancelled()) return resolve(false);
      const element = list.getScrollableNode();
      const offset = element ? target(element) : undefined;
      frames += 1;
      if (!element || offset === undefined || frames > SETTLE_MAX_FRAMES) return resolve(false);
      if (Math.abs(element.scrollTop - offset) > 1) {
        stableFrames = 0;
        // The next frame checks again: the list's promise need not settle while the end moves.
        void list.scrollToOffset({ offset, animated: false });
        view.requestAnimationFrame(reconcile);
        return;
      }
      if (stableFrames === 0) onAligned?.();
      stableFrames += 1;
      if (stableFrames >= 2) resolve(true);
      else view.requestAnimationFrame(reconcile);
    };
    view.requestAnimationFrame(reconcile);
  });
}

export const measuredEndOffset = (element: HTMLElement) =>
  element.scrollHeight - element.clientHeight;

export interface TimelineRowTarget {
  readonly rowId: string;
  readonly offsetWithinRow: number;
}

/** The scroll offset that puts the target row where it belongs, before clamping to the end. */
function rowTargetOffset(
  list: Pick<LegendListRef, "getState">,
  element: HTMLElement,
  target: TimelineRowTarget,
): number | undefined {
  const state = list.getState();
  const rowIndex = state.indexByKey(target.rowId);
  const row = rowIndex === undefined ? undefined : state.elementAtIndex(rowIndex);
  if (!row) return undefined;
  return Math.max(
    0,
    element.scrollTop +
      row.getBoundingClientRect().top -
      element.getBoundingClientRect().top +
      target.offsetWithinRow,
  );
}

export const lastUserMessageRowIndex = (rows: ReadonlyArray<MessagesTimelineRow>) =>
  rows.findLastIndex((row) => row.kind === "message" && row.message.role === "user");

/**
 * Where a thread opens: the remembered reading position, else (when enabled)
 * the last user message at the top, else the end.
 * @public SCIENT-FORK: Scient's timeline reaches this through startTimelinePositionRestore.
 */
export function resolveTimelineOpeningTarget(
  rows: ReadonlyArray<MessagesTimelineRow>,
  position: RememberedTimelinePosition | undefined,
  anchorLastUserMessage: boolean,
): { readonly index: number; readonly rowId: string; readonly offsetWithinRow: number } | null {
  if (position?.atEnd === false) {
    return {
      index: rows.findIndex((row) => row.id === position.rowId),
      rowId: position.rowId,
      offsetWithinRow: position.offsetWithinRow,
    };
  }
  const index = anchorLastUserMessage ? lastUserMessageRowIndex(rows) : -1;
  const row = rows[index];
  return row ? { index, rowId: row.id, offsetWithinRow: -CHAT_LIST_ANCHOR_OFFSET } : null;
}

/**
 * Scrolls a newly shown thread back to where the user left it, to its last
 * user message, or to its end, and reports the thread positioned once the
 * target row settles. Any navigation on the viewport cancels it where it is.
 * Returns the cancel for the operation's owner.
 */
export function startTimelinePositionRestore({
  list,
  viewport,
  listIdentityKey,
  listOpenedOn,
  rememberedPosition: position,
  anchorLastUserMessage,
  citationPending,
  releaseForFind,
  resolveRow = (rows, position) => {
    const index = rows.findIndex((row) => row.id === position.rowId);
    return index < 0 ? null : { index, offsetWithinRow: position.offsetWithinRow };
  },
  onLeftEnd,
  onAnchored,
  onAligned,
  onOpeningAligned, // SCIENT-FORK: reveal an aligned opening while the list scroll is pending.
  onPositioned,
  onUnsettled,
}: {
  readonly list: LegendListRef;
  readonly viewport: TimelineViewport;
  readonly listIdentityKey: string;
  /** The identity the mounted list opened on, until it shows another; see nextListOpening. */
  readonly listOpenedOn: string | null;
  readonly rememberedPosition: RememberedTimelinePosition | undefined;
  /**
   * Open at the last user message instead of the end. Follow lets go: content
   * that grows later (an image loading, a stream) must not carry it off the top.
   */
  readonly anchorLastUserMessage: boolean;
  readonly onLeftEnd: () => void;
  /** The user message landed; holdTimelineRowTarget keeps it there. */
  readonly onAnchored: (target: TimelineRowTarget) => void;
  /** The target row first sits where it belongs; the settle may still confirm it. */
  readonly onAligned: () => void;
  /** SCIENT-FORK: uncover an ordinary opening without ending the restore. */
  readonly onOpeningAligned?: (() => void) | undefined;
  readonly citationPending: boolean;
  /**
   * Find was open when the list started showing the thread. Opening find is
   * navigation, so follow lets go; the thread still opens where it was left,
   * and MessagesTimeline holds find's reveal until this reports it positioned.
   */
  readonly releaseForFind: boolean;
  /** Where the remembered position is in the shown rows; by default its saved row. */
  readonly resolveRow?: (
    rows: ReadonlyArray<MessagesTimelineRow>,
    position: RememberedTimelinePosition,
  ) => { readonly index: number; readonly offsetWithinRow: number } | null;
  readonly onPositioned: (identity: string) => void;
  /** The list never held still on the target within the frame budget. */
  readonly onUnsettled?: (identity: string) => void;
}): () => void {
  if (citationPending) {
    // The citation scroll owns positioning once the list has mounted.
    onPositioned(listIdentityKey);
    return () => {};
  }
  let cancelled = false;
  const rows = list.getState().data as ReadonlyArray<MessagesTimelineRow>;
  // SCIENT-FORK:START — a remembered row is found through resolveRow.
  const remembered = position?.atEnd === false ? resolveRow(rows, position) : undefined;
  const target =
    position?.atEnd === false
      ? {
          index: remembered?.index ?? -1,
          rowId: (remembered && rows[remembered.index]?.id) ?? position.rowId,
          offsetWithinRow: remembered?.offsetWithinRow ?? position.offsetWithinRow,
        }
      : resolveTimelineOpeningTarget(rows, position, anchorLastUserMessage);
  // SCIENT-FORK:END
  const anchorsUserMessage = target !== null && position?.atEnd !== false;
  const index = target?.index ?? -1;
  // Reading history or finding: follow lets go before the restore claims the viewport.
  if (position?.atEnd === false || releaseForFind) viewport.navigate({ releasesFollow: true });
  const releaseScrollHold = viewport.holdProgrammaticScroll();
  const stop = () => {
    cancelled = true;
    releaseScrollHold();
    unsubscribe();
  };
  const unsubscribe = viewport.subscribe(() => {
    if (cancelled) return;
    stop();
    void list.scrollToOffset({ offset: viewport.scrollNode.scrollTop, animated: false });
    onPositioned(listIdentityKey);
  });
  const finish = () => {
    stop();
    onAligned();
    const element = list.getScrollableNode();
    if (anchorsUserMessage && target && element) {
      viewport.navigate({ releasesFollow: true });
      if (Math.abs(element.scrollTop - measuredEndOffset(element)) > 1) onLeftEnd();
      // Find moves to its result next; holding the message would pull the view back.
      if (!releaseForFind) onAnchored(target);
    }
    onPositioned(listIdentityKey);
  };
  const scrolling =
    target !== null
      ? index >= 0
        ? list.scrollToIndex({
            index,
            animated: false,
            viewPosition: 0,
            viewOffset: -target.offsetWithinRow,
          })
        : list.scrollToOffset({ offset: position?.scrollOffset ?? 0, animated: false })
      : // initialScrollAtEnd measured this target; scrollToEnd would replace it with an estimate.
        listOpenedOn === listIdentityKey && !anchorLastUserMessage
        ? undefined
        : // Let Legend commit its measured extent before it dispatches the end scroll.
          Promise.resolve().then(() =>
            cancelled ? undefined : list.scrollToEnd({ animated: false }),
          );
  const settlesAtEnd = target === null && scrolling !== undefined;
  // SCIENT-FORK:START — Legend can reach the right position several frames before it
  // resolves the scroll. Check for a measured match before the scroll settles.
  // Only lift the cover. The restore still owns scrolling, cancellation and saving.
  const view = viewport.scrollNode.ownerDocument.defaultView;
  if (onOpeningAligned && view && (settlesAtEnd || index >= 0)) {
    let remaining = 4;
    const checkOpening = () => {
      if (cancelled) return;
      const element = list.getScrollableNode();
      const state = list.getState();
      if (element !== viewport.scrollNode || state.data !== rows || !element.clientHeight) return;
      const offset = target
        ? rowTargetOffset(list, element, target)
        : state.elementAtIndex(rows.length - 1)
          ? measuredEndOffset(element)
          : undefined;
      if (offset !== undefined && Math.abs(element.scrollTop - offset) <= 1) {
        onOpeningAligned();
        return;
      }
      if (--remaining > 0) view.requestAnimationFrame(checkOpening);
    };
    view.requestAnimationFrame(checkOpening);
  }
  // SCIENT-FORK:END
  void Promise.resolve(scrolling).then(async () => {
    if (cancelled) return;
    let settled = true;
    if (settlesAtEnd) {
      settled = await settleListScroll(list, measuredEndOffset, () => cancelled);
    } else if (target !== null && index >= 0) {
      // Keep the target row mounted until its measured position and the DOM agree.
      settled = await settleListScroll(
        list,
        (element) => {
          const offset = rowTargetOffset(list, element, target);
          return offset === undefined ? undefined : Math.min(offset, measuredEndOffset(element));
        },
        () => cancelled,
        onAligned,
      );
    }
    if (cancelled) return;
    if (!settled) onUnsettled?.(listIdentityKey);
    finish();
  });
  return stop;
}

/**
 * Images and other late content resize rows after the restore landed: a short
 * reply grows until the target is reachable, and the list header can grow above
 * it. Keeps the target row in place until the reader navigates. Returns the stop.
 */
export function holdTimelineRowTarget({
  list,
  viewport,
  target,
  onDone,
}: {
  readonly list: LegendListRef;
  readonly viewport: TimelineViewport;
  readonly target: TimelineRowTarget;
  readonly onDone: () => void;
}): () => void {
  const element = list.getScrollableNode();
  const content = element?.firstElementChild;
  if (!element || !content) {
    onDone();
    return () => {};
  }
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    stopObserving();
    unsubscribe();
  };
  const done = () => {
    stop();
    onDone();
  };
  const unsubscribe = viewport.subscribe(done);
  // The items and footer resize before the content container reflects it.
  const stopObserving = observeResize([content, ...content.children], () => {
    const offset = rowTargetOffset(list, element, target);
    if (offset === undefined) return done();
    const reachable = Math.min(offset, measuredEndOffset(element));
    if (Math.abs(reachable - element.scrollTop) <= 1) return;
    const releaseScrollHold = viewport.holdProgrammaticScroll();
    void list.scrollToOffset({ offset: reachable, animated: false }).then(releaseScrollHold);
  });
  return stop;
}
