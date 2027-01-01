import type { TimelineEntry } from "../../session-logic";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

/** Window-local reading receipts. Old history is a baseline, not newly unread. */
export interface UnreadTimelineMessages {
  known: Set<string>;
  unread: Set<string>;
  newestCreatedAt: string;
  /** The entries last recorded here. Weak: a receipt must not keep a closed thread's text. */
  recorded?: {
    readonly entries: WeakRef<readonly TimelineEntry[]>;
    readonly countable: WeakRef<ReadonlySet<string>>;
  };
}

const threads = new Map<string, UnreadTimelineMessages>();

/**
 * `countable` holds each response's latest assistant message (see
 * `deriveTerminalAssistantMessageIds`). A response counts once: the progress
 * notes an agent writes between tool calls are each the latest message when
 * they arrive, and stop counting as soon as a later message supersedes them.
 */
export function updateUnreadMessages(
  previous: UnreadTimelineMessages | undefined,
  messages: readonly { id: string; role: string; createdAt: string }[],
  countable?: ReadonlySet<string>,
): UnreadTimelineMessages {
  const state = previous ?? {
    known: new Set<string>(),
    unread: new Set<string>(),
    newestCreatedAt: "",
  };
  const baseline = state.newestCreatedAt;
  for (const message of messages) {
    if (!state.known.has(message.id)) {
      if (
        previous &&
        message.role === "assistant" &&
        message.createdAt >= baseline &&
        (!countable || countable.has(message.id))
      )
        state.unread.add(message.id);
      state.known.add(message.id);
    }
    if (message.createdAt > state.newestCreatedAt) state.newestCreatedAt = message.createdAt;
  }
  if (countable) for (const id of state.unread) if (!countable.has(id)) state.unread.delete(id);
  return state;
}

/**
 * Runs on every scrolled frame, so entries already recorded are not read again: recording the same
 * ones twice changes nothing. The mark lives on the thread's shared state, so another timeline
 * recording other entries for the thread makes the next call record these again.
 */
export function unreadMessagesForThread(
  key: string,
  entries: readonly TimelineEntry[],
  countable: ReadonlySet<string>,
) {
  let state = threads.get(key);
  if (
    !state ||
    state.recorded?.entries.deref() !== entries ||
    state.recorded.countable.deref() !== countable
  ) {
    const messages = entries.flatMap((entry) => (entry.kind === "message" ? [entry.message] : []));
    state = updateUnreadMessages(state, messages, countable);
    state.recorded = { entries: new WeakRef(entries), countable: new WeakRef(countable) };
  }
  threads.delete(key);
  threads.set(key, state);
  if (threads.size > 100) threads.delete(threads.keys().next().value!);
  return state;
}

/** Count only messages below the viewport; seeing any part records a reading receipt. */
export function countUnreadBelow(
  state: UnreadTimelineMessages,
  bounds: readonly { id: string; top: number; bottom: number }[],
  viewportTop: number,
  viewportBottom: number,
) {
  let count = 0;
  for (const message of bounds) {
    if (!state.unread.has(message.id)) continue;
    if (message.top < viewportBottom && message.bottom > viewportTop)
      state.unread.delete(message.id);
    else if (message.top >= viewportBottom) count++;
  }
  return count;
}

/** `countUnreadBelow` for the listed rows, measuring only the unread ones. */
export function countUnreadRowsBelow(
  unread: UnreadTimelineMessages,
  rows: readonly MessagesTimelineRow[],
  state: {
    readonly scroll: number;
    readonly positionAtIndex: (index: number) => number | undefined;
    readonly sizeAtIndex: (index: number) => number | undefined;
    readonly elementAtIndex: (index: number) => Element | null | undefined;
  },
  viewport: HTMLElement,
  composerInset: number,
): number {
  if (unread.unread.size === 0) return 0;
  const viewportTop = viewport.getBoundingClientRect().top;
  const bounds = rows.flatMap((row, index) => {
    if (row.kind !== "message" || row.message.role !== "assistant") return [];
    if (!unread.unread.has(row.message.id)) return [];
    const measured = state.elementAtIndex(index)?.getBoundingClientRect();
    const top = measured?.top ?? viewportTop + (state.positionAtIndex(index) ?? 0) - state.scroll;
    return [
      {
        id: row.message.id,
        top,
        bottom: measured?.bottom ?? top + (state.sizeAtIndex(index) ?? 0),
      },
    ];
  });
  return countUnreadBelow(
    unread,
    bounds,
    viewportTop,
    viewportTop + viewport.clientHeight - composerInset,
  );
}
