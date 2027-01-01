import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import {
  canApplySendAnchor,
  readerAtReadingEnd,
  readingEndGapWithinAllowance,
  readingIdentity,
  resolveReadingRow,
} from "./readerScrollPolicy";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

function message(
  id: string,
  run: string,
  role: "user" | "assistant" = "assistant",
): MessagesTimelineRow {
  return {
    kind: "message",
    id: `message:${id}`,
    createdAt: "2026-09-29T00:00:00Z",
    message: {
      id: MessageId.make(id),
      runId: RunId.make(run),
      role,
      text: id,
      createdAt: "2026-09-29T00:00:00Z",
      updatedAt: "2026-09-29T00:00:00Z",
      streaming: false,
    },
    showAssistantMeta: false,
    showAssistantCopyButton: false,
    assistantCopyStreaming: false,
  };
}
const position = {
  rowId: "working-indicator-row",
  turnId: "run-a",
  offsetWithinRow: 180,
  scrollOffset: 5200,
  atEnd: false,
  neighborMessageIds: ["prompt-a"],
};

describe("reader-owned scrolling", () => {
  it("invalidates a send placement after manual navigation or a thread switch", () => {
    const intent = {
      atEnd: true,
      threadKey: "a",
      currentThreadKey: "a",
      navigationGeneration: 4,
      currentNavigationGeneration: 4,
    };
    expect(canApplySendAnchor(intent)).toBe(true);
    expect(canApplySendAnchor({ ...intent, currentNavigationGeneration: 5 })).toBe(false);
    expect(canApplySendAnchor({ ...intent, currentThreadKey: "b" })).toBe(false);
    expect(canApplySendAnchor({ ...intent, atEnd: false })).toBe(false);
  });

  it("never restores a reused working indicator in a later run", () => {
    const rows: MessagesTimelineRow[] = [
      message("prompt-a", "run-a", "user"),
      message("answer-a", "run-a"),
      message("prompt-b", "run-b", "user"),
      { kind: "working", id: "working-indicator-row", createdAt: null },
    ];
    expect(resolveReadingRow(rows, position, true)).toEqual({ index: 1, exact: false });
    const saved = readingIdentity(rows, 3, RunId.make("run-b"));
    expect(saved?.rowId).toBe("");
    // `turnId` is the persisted field name; the timeline itself is keyed on runs.
    expect(saved?.turnId).toBe("run-b");
  });

  it("waits for paged-out content instead of using a stale absolute offset", () => {
    const rows = [message("recent", "run-z")];
    expect(resolveReadingRow(rows, position, false)).toBeNull();
    expect(resolveReadingRow([message("answer-a", "run-a"), ...rows], position, false)).toEqual({
      index: 0,
      exact: false,
    });
  });

  it("preserves message identity across optimistic acknowledgement and render-wrapper changes", () => {
    const rows = [message("same", "acknowledged-run")];
    expect(
      resolveReadingRow(rows, { ...position, rowId: "optimistic", messageId: "same" }, false),
    ).toEqual({ index: 0, exact: true });
  });
});

describe("the reading end's allowance", () => {
  afterEach(() => vi.unstubAllGlobals());

  // An answer 1000px tall whose text has 30px lines: its last three, 90px, may be hidden.
  const body = {};
  const element = {
    isConnected: true,
    querySelectorAll: (selector: string) => (selector === ".chat-markdown" ? [body] : []),
  } as unknown as Element;
  const stateHiding = (hidden: number) => ({
    data: [message("prompt", "run", "user"), message("answer", "run")],
    scroll: 600 - hidden,
    scrollLength: 500,
    positionAtIndex: (index: number) => (index === 0 ? 0 : 100),
    sizeAtIndex: (index: number) => (index === 0 ? 100 : 1000),
    elementAtIndex: (index: number) => (index === 1 ? element : undefined),
  });

  it.each([
    { hidden: -200, atEnd: true, reads: 0 },
    { hidden: 40, atEnd: true, reads: 0 },
    { hidden: 41, atEnd: true, reads: 1 },
    { hidden: 90, atEnd: true, reads: 1 },
    { hidden: 91, atEnd: false, reads: 1 },
  ])("with $hidden px hidden is $atEnd after $reads style reads", ({ hidden, atEnd, reads }) => {
    const readStyle = vi.fn(() => ({ lineHeight: "30px" }));
    vi.stubGlobal("getComputedStyle", readStyle);
    expect(readerAtReadingEnd(stateHiding(hidden), 0)).toBe(atEnd);
    expect(readStyle).toHaveBeenCalledTimes(reads);
    readStyle.mockClear();
    expect(readingEndGapWithinAllowance(hidden, stateHiding(hidden))).toBe(atEnd);
    expect(readStyle).toHaveBeenCalledTimes(reads);
  });
});
