import type { LegendListRef } from "@legendapp/list/react";
import { type RefObject, useLayoutEffect } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../../test/render";
import { type TimelineFollowPolicy, useTimelineFollow } from "./useTimelineFollow";

type Follow = ReturnType<typeof useTimelineFollow>;

function list() {
  const node = document.createElement("div");
  const scrollToEnd = vi.fn(async () => {});
  return {
    scrollToEnd,
    ref: {
      current: {
        getScrollableNode: () => node,
        getState: () => ({
          data: ["sent-now", "kept-from-before"].map((id) => ({
            kind: "message",
            message: { id },
          })),
          scroll: 0,
          scrollLength: 600,
        }),
        scrollToIndex: async () => {},
        scrollToEnd,
        scrollToOffset: async () => {},
        cancelScroll: () => {},
      } as unknown as LegendListRef,
    } as RefObject<LegendListRef | null>,
  };
}

function Probe({
  legendListRef,
  policy,
  onFollow,
  threadKey = "thread",
}: {
  legendListRef: RefObject<LegendListRef | null>;
  policy: TimelineFollowPolicy;
  onFollow: (follow: Follow) => void;
  threadKey?: string;
}) {
  const follow = useTimelineFollow({
    legendListRef,
    composerTimelineInset: 0,
    routeThreadKey: threadKey,
    activeThreadKey: threadKey,
    isServerThread: false,
    detailLoaded: false,
    conversationRows: [],
    workRows: [],
    threadStatus: "live",
    activeActivityRun: null,
    activeRunningTurnId: null,
    timelineEntries: [],
    timelineAnchorMessageId: null,
    setTimelineAnchor: () => {},
    policy,
  });
  useLayoutEffect(() => onFollow(follow));
  return null;
}

async function renderFollow(policy: TimelineFollowPolicy) {
  const target = list();
  const follow: { current: Follow | null } = { current: null };
  const probe = (threadKey?: string) => (
    <Probe
      legendListRef={target.ref}
      policy={policy}
      onFollow={(next) => {
        follow.current = next;
      }}
      {...(threadKey ? { threadKey } : {})}
    />
  );
  const screen = await render(probe(), { router: false });
  return {
    screen,
    follow,
    scrollToEnd: target.scrollToEnd,
    showThread: (threadKey: string) => screen.rerender(probe(threadKey)),
  };
}

describe("useTimelineFollow policy", () => {
  it("drops a scroll to end requested in a thread the reader has left", async () => {
    const onScrolledToEnd = vi.fn();
    const { screen, follow, scrollToEnd, showThread } = await renderFollow({ onScrolledToEnd });
    await using _screen = screen;
    using _timers = fakeTimers();
    await act(() => follow.current!.scrollToEnd(true));
    await showThread("another-thread");
    await act(() => vi.advanceTimersByTime(100));
    expect(scrollToEnd).not.toHaveBeenCalled();
    expect(onScrolledToEnd).toHaveBeenCalledExactlyOnceWith(false);
  });
});
