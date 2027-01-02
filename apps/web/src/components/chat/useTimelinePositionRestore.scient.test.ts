import { expect, it, vi } from "vite-plus/test";
import { startTimelinePositionRestore } from "./useTimelinePositionRestore";

it("shows the saved row at its measured offset before the list finishes scrolling", () => {
  const frames: Array<() => void> = [];
  const element = {
    ownerDocument: { defaultView: { requestAnimationFrame: (fn: () => void) => frames.push(fn) } },
    scrollTop: 800,
    clientHeight: 600,
    scrollHeight: 1400,
    getBoundingClientRect: () => ({ top: 50 }),
  };
  const state = {
    data: [{ id: "answer" }],
    indexByKey: (key: string) => (key === "answer" ? 0 : undefined),
    elementAtIndex: () => ({ getBoundingClientRect: () => ({ top: 900 - element.scrollTop }) }),
  };
  const list = {
    getState: () => state,
    getScrollableNode: () => element,
    scrollToIndex: () => new Promise<void>(() => {}),
  };
  const release = vi.fn();
  const viewport = {
    scrollNode: element,
    navigate: vi.fn(),
    holdProgrammaticScroll: () => release,
    subscribe: () => vi.fn(),
  };
  const show = vi.fn();
  const positioned = vi.fn();
  type Restore = Parameters<typeof startTimelinePositionRestore>[0];
  const stop = startTimelinePositionRestore({
    list: list as unknown as Restore["list"],
    viewport: viewport as unknown as Restore["viewport"],
    listIdentityKey: "thread",
    listOpenedOn: null,
    rememberedPosition: { rowId: "answer", atEnd: false, scrollOffset: 870, offsetWithinRow: 20 },
    anchorLastUserMessage: false,
    citationPending: false,
    releaseForFind: false,
    onLeftEnd: vi.fn(),
    onAnchored: vi.fn(),
    onAligned: vi.fn(),
    onOpeningAligned: show,
    onPositioned: positioned,
  });
  // The old scroll extent clamps the saved position to the bottom.
  frames.shift()?.();
  expect(show).not.toHaveBeenCalled();
  element.scrollHeight += 300;
  element.scrollTop = 870;
  frames.shift()?.();
  expect(show).toHaveBeenCalledOnce();
  expect(positioned).not.toHaveBeenCalled();
  expect(release).not.toHaveBeenCalled();
  stop();
  expect(release).toHaveBeenCalledOnce();
});
