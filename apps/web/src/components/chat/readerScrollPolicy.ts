import { type MessagesTimelineRow, resolveTimelineIsAtEnd } from "./MessagesTimeline.logic";
import {
  getRowBottom,
  type RememberedTimelinePosition,
  type TimelineListMeasurementState,
} from "./timelineScrollAnchoring";
import type { RunId } from "@t3tools/contracts/baseSchemas";

/** Exclude reserved anchor padding when deciding whether real content is below the reader. */
function withRealTimelineEnd<T extends TimelineListMeasurementState>(
  state: T | undefined,
  composerInset: number,
): T | undefined {
  if (!state) return state;
  const bottom = getRowBottom(state, state.data.length - 1);
  return bottom === null ? state : { ...state, contentLength: bottom + composerInset };
}

/** Where a row's readable content ends; trailing file lists and controls come after it. */
const READING_END_SELECTOR = '[data-reading-end], [data-user-message-body="true"]';

/** Rows that only show that the agent is busy; they are not content to read. */
const INDICATOR_ROW_KINDS: ReadonlySet<MessagesTimelineRow["kind"]> = new Set([
  "working",
  "thinking",
  "worktree-setup",
  "assistant-meta",
]);

/**
 * Unread content ends at an unfinished turn's latest content, excluding busy indicators. After
 * normal completion it ends at the answer/plan; trailing tools, changed files, and later user
 * messages must not keep it unread.
 */
function readingEndRowIndex(rows: readonly MessagesTimelineRow[], turnUnfinished = false): number {
  if (turnUnfinished) {
    // The last row that isn't a busy indicator: the turn's latest content,
    // or your latest message when nothing has arrived after it yet.
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const row = rows[index];
      if (row && !INDICATOR_ROW_KINDS.has(row.kind)) return index;
    }
    return -1;
  }
  const isAnswer = (row: MessagesTimelineRow | undefined) =>
    row?.kind === "proposed-plan" || (row?.kind === "message" && row.message.role === "assistant");
  let promptIndex = -1;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index];
    if (row?.kind === "message" && row.message.role === "user") {
      promptIndex = index;
      break;
    }
  }
  // The completed latest turn's own answer, or its latest content if it
  // wrote none: both are new below your message.
  let turnContent = -1;
  for (let index = rows.length - 1; index > promptIndex; index -= 1) {
    const row = rows[index];
    if (isAnswer(row)) return index;
    if (turnContent < 0 && row && !INDICATOR_ROW_KINDS.has(row.kind)) turnContent = index;
  }
  if (turnContent >= 0) return turnContent;
  // Nothing after your latest message: the latest answer above it, or your
  // message itself before any answer exists.
  for (let index = promptIndex - 1; index >= 0; index -= 1) if (isAnswer(rows[index])) return index;
  return promptIndex;
}

/** A reader can be caught up while the composer still covers the actions.
 * Offer navigation without moving their reading position or marking text unread. */
export function answerActionsBelow(
  rows: readonly MessagesTimelineRow[],
  state: TimelineListMeasurementState & {
    readonly elementAtIndex: (index: number) => Element | null | undefined;
  },
  viewport: HTMLElement,
  inset: number,
): boolean {
  if (viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 1) return false;
  const index = readingEndRowIndex(rows);
  const row = rows[index];
  if (row?.kind !== "message" || row.message.role !== "assistant") return false;
  // Trailing work can move the actions to a standalone row.
  const actionIndex = row.assistantMetaBelow
    ? rows.findLastIndex(
        (candidate) =>
          candidate.kind === "assistant-meta" && candidate.message.id === row.message.id,
      )
    : index;
  if (actionIndex < 0) return false;
  const element = state.elementAtIndex(actionIndex);
  if (!element?.isConnected) {
    // Tall trailing work can keep that row out of the page. The list knows where it starts, not
    // its size, which was never measured.
    const top = state.positionAtIndex(actionIndex);
    return top !== undefined && top > viewport.scrollTop + viewport.clientHeight - inset;
  }
  const actions = element.querySelector("[data-assistant-actions]");
  if (!actions) return false;
  return (
    actions.getBoundingClientRect().bottom >
    viewport.getBoundingClientRect().top + viewport.clientHeight - inset + 1
  );
}

/** How many of the answer's last lines may be hidden while the reader counts as at the end. */
const READING_END_HIDDEN_LINES = 3;
/** The tolerance never falls below the timeline's inherited 40px end band. */
const READING_END_MIN_ALLOWANCE_PX = 40;

/**
 * How far below the visible area the answer's text may end while the reader
 * still counts as at the end: its last three lines, in its own line height
 * so it holds at any text size. With no answer yet, the inherited 40px band.
 */
function readingEndAllowance(
  state: {
    readonly data: readonly unknown[];
    readonly elementAtIndex?: (index: number) => Element | null | undefined;
  },
  turnUnfinished = false,
): number {
  if (!state.data) return READING_END_MIN_ALLOWANCE_PX;
  const rows = state.data as readonly MessagesTimelineRow[];
  const index = readingEndRowIndex(rows, turnUnfinished);
  // Before any answer exists, the end is the reader's own message and keeps
  // the inherited band.
  const row = rows[index];
  if (row?.kind === "message" && row.message.role === "user") return READING_END_MIN_ALLOWANCE_PX;
  const element = index < 0 ? undefined : state.elementAtIndex?.(index);
  const bodies = element?.isConnected ? element.querySelectorAll(".chat-markdown") : [];
  const body = bodies.length > 0 ? bodies[bodies.length - 1] : undefined;
  const lineHeight = body ? Number.parseFloat(getComputedStyle(body).lineHeight) : Number.NaN;
  return Number.isFinite(lineHeight) && lineHeight > 0
    ? Math.max(READING_END_MIN_ALLOWANCE_PX, lineHeight * READING_END_HIDDEN_LINES)
    : READING_END_MIN_ALLOWANCE_PX;
}

/**
 * Whether a gap from `readingEndGapOnScreen` still counts as at the end. The line height costs a
 * style read on every scrolled frame and can only widen the allowance, so it is read only for a gap
 * that the minimum does not already cover.
 */
export function readingEndGapWithinAllowance(
  gap: number,
  state: Parameters<typeof readingEndAllowance>[0],
): boolean {
  return gap <= READING_END_MIN_ALLOWANCE_PX || gap <= readingEndAllowance(state);
}

/**
 * How far the end of the last message's text sits below the visible area
 * above the composer, measured on screen (negative when it is in view). Uses
 * the rendered rows directly, so it holds while the list's own position
 * bookkeeping catches up. Null when that row is not rendered.
 */
export function readingEndGapOnScreen(
  state: {
    readonly data: readonly unknown[];
    readonly elementAtIndex?: (index: number) => Element | null | undefined;
  },
  viewport: Element,
  composerInset: number,
  turnUnfinished = false,
): number | null {
  if (!state.data) return null;
  const index = readingEndRowIndex(state.data as readonly MessagesTimelineRow[], turnUnfinished);
  if (index < 0) return null;
  const element = state.elementAtIndex?.(index);
  if (!element?.isConnected) return null;
  const markers = element.querySelectorAll(READING_END_SELECTOR);
  const end = (markers.length > 0 ? markers[markers.length - 1]! : element).getBoundingClientRect()
    .bottom;
  const view = viewport.getBoundingClientRect();
  return end - (view.top + viewport.clientHeight - composerInset);
}

/**
 * How far the text end moved for a reader resting at it: the less of its move on screen and in
 * the content. A scroll the record has not seen yet shifts only the first, and content above that
 * the list already compensated for shifts only the second; neither is growth to follow.
 */
export function restingEndGrowth(
  resting: { readonly gap: number; readonly contentEnd: number },
  gap: number,
  scrollTop: number,
): number {
  return Math.min(gap - resting.gap, gap + scrollTop - resting.contentEnd);
}

/**
 * Only the reading end decides whether the reader is at bottom; trailing tools, changed files,
 * timestamps, and busy indicators must not. Use the last non-padding row until measurements exist.
 */
function withReadingEnd<
  T extends TimelineListMeasurementState & {
    readonly elementAtIndex?: (index: number) => Element | null | undefined;
  },
>(state: T | undefined, composerInset: number, turnUnfinished = false): T | undefined {
  if (!state?.data) return state;
  const index = readingEndRowIndex(state.data as readonly MessagesTimelineRow[], turnUnfinished);
  const top = index < 0 ? undefined : state.positionAtIndex(index);
  const bottom = index < 0 ? null : getRowBottom(state, index);
  if (top === undefined || bottom === null) return withRealTimelineEnd(state, composerInset);
  const element = state.elementAtIndex?.(index);
  const markers = element?.isConnected ? element.querySelectorAll(READING_END_SELECTOR) : [];
  const marker = markers.length > 0 ? markers[markers.length - 1] : undefined;
  const end =
    element && marker
      ? top + marker.getBoundingClientRect().bottom - element.getBoundingClientRect().top
      : bottom;
  return { ...state, contentLength: Math.min(end, bottom) + composerInset };
}

/**
 * Whether the latest turn is unfinished: it runs, or it ended interrupted or
 * with an error. Its latest content is then the reading end. A fork, a revert
 * or a send being set up alone does not make it so.
 */
export function latestTurnUnfinished(
  runningRunId: string | null,
  latestRunStatus: string | undefined,
): boolean {
  return runningRunId !== null || latestRunStatus === "interrupted" || latestRunStatus === "failed";
}

/**
 * Whether the reader is at the end: the end's text is in view, except at
 * most its last three lines (see readingEndRowIndex: an unfinished turn's
 * latest content, otherwise the latest turn's answer). The one rule for
 * the end control, sending, navigation and saved positions.
 */
export function readerAtReadingEnd<
  T extends TimelineListMeasurementState & {
    readonly elementAtIndex?: (index: number) => Element | null | undefined;
  },
>(state: T | undefined, composerInset: number, turnUnfinished = false): boolean | undefined {
  if (!state) return undefined;
  const end = withReadingEnd(state, composerInset, turnUnfinished);
  // As in readingEndGapWithinAllowance: only a wider allowance can change a "no".
  const withinMinimum = resolveTimelineIsAtEnd(end, READING_END_MIN_ALLOWANCE_PX);
  return withinMinimum === false
    ? resolveTimelineIsAtEnd(end, readingEndAllowance(state, turnUnfinished))
    : withinMinimum;
}

export function canApplySendAnchor(input: {
  atEnd: boolean;
  threadKey: string;
  currentThreadKey: string;
  navigationGeneration: number;
  currentNavigationGeneration: number;
}) {
  return (
    input.atEnd &&
    input.threadKey === input.currentThreadKey &&
    input.navigationGeneration === input.currentNavigationGeneration
  );
}

/**
 * Persisted anchoring still calls the field turnId, but the timeline is keyed by runId. Store and
 * compare run IDs consistently without changing that persisted shape.
 */
function readingRowRunId(row: MessagesTimelineRow): string | undefined {
  if ("message" in row) return row.message.runId ?? undefined;
  if ("runId" in row) return row.runId ?? undefined;
  if (row.kind === "work-live") return row.entry.runId ?? undefined;
  if (row.kind === "work") return row.groupedEntries[0]?.runId ?? undefined;
  return undefined;
}

function isDurableRow(row: MessagesTimelineRow) {
  return row.kind !== "working" && row.kind !== "thinking" && row.kind !== "worktree-setup";
}

/** Render-only indicators belong to their run, never to a reusable UI row ID. */
export function readingIdentity(
  rows: readonly MessagesTimelineRow[],
  index: number,
  runningRunId?: RunId | null,
) {
  const row = rows[index];
  if (!row) return null;
  const neighbors: Array<{ id: string; runId: RunId | null }> = [];
  for (let distance = 0; neighbors.length < 8 && distance < rows.length; distance++) {
    for (const i of distance === 0 ? [index] : [index - distance, index + distance]) {
      const candidate = rows[i];
      if (candidate?.kind === "message")
        neighbors.push({ id: candidate.message.id, runId: candidate.message.runId });
    }
  }
  const runId =
    readingRowRunId(row) ??
    (!isDurableRow(row) ? runningRunId : undefined) ??
    neighbors.find((neighbor) => neighbor.runId)?.runId ??
    undefined;
  return {
    rowId: isDurableRow(row) ? row.id : "",
    ...("message" in row ? { messageId: row.message.id } : {}),
    // `turnId` is the persisted field name timelineScrollAnchoring still owns;
    // the value it carries is the row's run id (see readingRowRunId).
    ...(runId ? { turnId: runId } : {}),
    ...("createdAt" in row && row.createdAt ? { createdAt: row.createdAt } : {}),
    neighborMessageIds: neighbors.slice(0, 8).map((neighbor) => neighbor.id),
  };
}

/** Exact content first; a missing render wrapper can fall back within its run. */
export function resolveReadingRow(
  rows: readonly MessagesTimelineRow[],
  position: RememberedTimelinePosition,
  allowNeighbor: boolean,
): { index: number; exact: boolean } | null {
  let index = rows.findIndex(
    (row) =>
      isDurableRow(row) &&
      (position.messageId
        ? "message" in row && row.message.id === position.messageId
        : row.id === position.rowId &&
          (!position.turnId || readingRowRunId(row) === position.turnId)),
  );
  if (index >= 0) return { index, exact: true };
  if (position.turnId) {
    // Prefer the final answer to a disappearing working indicator, then the prompt/fold.
    // Earlier answers of the run can stay visible, so take the run's last one.
    index = rows.findLastIndex(
      (row) =>
        row.kind === "message" &&
        row.message.role === "assistant" &&
        readingRowRunId(row) === position.turnId,
    );
    if (index < 0)
      index = rows.findIndex(
        (row) => isDurableRow(row) && readingRowRunId(row) === position.turnId,
      );
    if (index >= 0) return { index, exact: false };
  }
  if (allowNeighbor) {
    for (const id of position.neighborMessageIds ?? []) {
      index = rows.findIndex((row) => row.kind === "message" && row.message.id === id);
      if (index >= 0) return { index, exact: false };
    }
  }
  return null;
}

/**
 * Whether the thread's latest prompt just arrived for a reader at the end of the same thread: a new
 * prompt from anywhere, or one already listed that V2 now reports delivered from the queue (its
 * delivery can arrive before this window learns its send was queued). A thread's first listing is
 * not an arrival.
 */
export function shouldFollowArrivedPrompt(input: {
  previous: { threadKey: string | null; id: string | null; delivered: boolean } | null;
  threadKey: string | null;
  latestPromptId: string | null;
  /** The latest prompt is a queued prompt the server delivered. */
  delivered: boolean;
  readerAtEnd: boolean;
}) {
  const { previous } = input;
  return (
    input.latestPromptId !== null &&
    previous !== null &&
    previous.threadKey === input.threadKey &&
    previous.id !== null &&
    (previous.id !== input.latestPromptId || (input.delivered && !previous.delivered)) &&
    input.readerAtEnd
  );
}

/** A thread returned to mid-history starts away from the end, so its end control shows at once. */
export function savedPositionIsAtEnd(position: { readonly atEnd?: boolean } | null | undefined) {
  return position?.atEnd !== false;
}
