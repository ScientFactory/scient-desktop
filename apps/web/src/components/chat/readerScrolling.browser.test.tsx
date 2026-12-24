import {
  fakeTimers,
  act as _fixtureAct,
  render as _fixtureRender,
  type Screen,
} from "../../../test/render";
import { waitForTestReceipt } from "../../../test/receipt";
import { advanceTestClock } from "../../../test/testClock";
import { randomUUID } from "~/lib/utils";
import "../../index.css";
import { EnvironmentId, MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import type { LegendListRef } from "@legendapp/list/react";
import { createRef } from "react";

import { expect, it, vi, type TestContext } from "vite-plus/test";
import { commands } from "vite-plus/test/browser";
import { MessagesTimeline } from "./MessagesTimeline";
import { measuredEndOffset } from "./useTimelinePositionRestore";
import { readTimelinePosition, rememberTimelinePosition } from "./timelineScrollAnchoring";

const env = EnvironmentId.make("scroll-geometry-tests");
const date = "2026-09-29T00:00:00.000Z";
function entry(index: number, text = `Message ${index}\n\n${"Readable paragraph. ".repeat(28)}`) {
  return {
    kind: "message" as const,
    id: `entry-${index}`,
    createdAt: date,
    message: {
      id: MessageId.make(`message-${index}`),
      role: "user" as const,
      text,
      runId: RunId.make(`run-${index}`),
      createdAt: date,
      updatedAt: date,
      streaming: false,
    },
  };
}

/** Legend's receipt needs scheduled work; waitFor drives the owned clock while it is pending. */
async function scroll(operation: () => Promise<void>) {
  let receipt!: Promise<void>;
  await _fixtureAct(() => {
    receipt = operation();
  });
  await vi.waitFor(() => receipt);
}

async function advanceClock(_fixture: _Fixture, ms = 64) {
  await advanceTestClock(_fixture.signal, ms);
}
async function mountHost(_fixture: _Fixture) {
  if (!_fixture.host) {
    _fixture.host = document.createElement("div");
    Object.assign(_fixture.host.style, { width: "720px", height: "600px" });
    document.body.append(_fixture.host);
    // No routed controls are exercised in this measured viewport fixture.
    _fixture.root0 = _fixture.stack.use(
      await _fixtureRender(null, { container: _fixture.host, router: false }),
    );
    _fixture.timers ??= _fixture.stack.use(fakeTimers());
  }
}
async function render(
  _fixture: _Fixture,
  key: string,
  entries: React.ComponentProps<typeof MessagesTimeline>["timelineEntries"],
  extra: Partial<React.ComponentProps<typeof MessagesTimeline>> = {},
) {
  await mountHost(_fixture);
  await _fixtureAct(
    async () =>
      await _fixture.root0!.rerender(
        <MessagesTimeline
          emptyPlaceholderInset={0}
          {..._fixture.base}
          routeThreadKey={key}
          timelineEntries={[...entries]}
          {...extra}
        />,
      ),
  );
}
async function _cleanupFixture0(_fixture: _Fixture) {
  await _fixture.root0?.unmount();
  _fixture.host?.remove();
  _fixture.root0 = undefined;
  _fixture.host = undefined;
}

it("holds a measured viewport through repeated appended rows and completion", async (context) => {
  await using _fixture = _createFixture(context);
  _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

  const entries = Array.from({ length: 20 }, (_, i) => entry(i));
  await render(_fixture, "geometry:stream", entries);
  await vi.waitFor(() => {
    expect(_fixture.listRef.current?.getScrollableNode()?.scrollTop ?? 0).toBeGreaterThan(0);
  });
  // Opening a thread holds the end until its rows stop growing; a position is
  // saved only once that is done. Only then is the reader moved up, or the
  // opening's own settling would take them back to the end.
  await vi.waitFor(() => {
    expect(readTimelinePosition("geometry:stream")).toBeDefined();
  });
  await advanceClock(_fixture);
  const node = _fixture.listRef.current!.getScrollableNode()!;
  await scroll(() => _fixture.listRef.current!.scrollToOffset({ offset: 300, animated: false }));
  // The virtual clock cannot flush Chromium's pending native scroll event.
  node.dispatchEvent(new Event("scroll"));
  await advanceClock(_fixture);
  const original = node.scrollTop;
  // The reader really is away from the end, reading at 300.
  expect(Math.abs(original - 300)).toBeLessThanOrEqual(1);
  const saved = readTimelinePosition("geometry:stream")!;
  expect(saved.messageId).toBeDefined();
  expect(saved.scrollOffset).toBeCloseTo(original, 0);
  const grown = [...entries, ...Array.from({ length: 25 }, (_, i) => entry(20 + i))];
  for (const rows of [grown.slice(0, 21), grown]) {
    await render(_fixture, "geometry:stream", rows, { isWorking: true });
    await advanceClock(_fixture, 32);
    expect(Math.abs(node.scrollTop - original)).toBeLessThanOrEqual(1);
    const state = _fixture.listRef.current!.getState();
    expect(state.endBuffered).toBeLessThan(rows.length - 1);
  }
  await render(_fixture, "geometry:stream", grown, { isWorking: false });
  await advanceClock(_fixture);
  expect(Math.abs(node.scrollTop - original)).toBeLessThanOrEqual(1);
  expect(readTimelinePosition("geometry:stream")).toMatchObject({
    rowId: saved.rowId,
    messageId: saved.messageId,
    offsetWithinRow: saved.offsetWithinRow,
  });
});

it("restores the same message after switching threads with a saved at-end position", async (context) => {
  await using _fixture = _createFixture(context);
  _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

  const entries = Array.from({ length: 15 }, (_, i) => entry(i));
  await render(_fixture, "geometry:a", entries);
  await vi.waitFor(() => {
    expect(readTimelinePosition("geometry:a")?.messageId).toBeDefined();
  });
  const saved = readTimelinePosition("geometry:a")!;
  await render(
    _fixture,
    "geometry:b",
    Array.from({ length: 4 }, (_, i) => entry(i + 100)),
  );
  await vi.waitFor(() => {
    expect(readTimelinePosition("geometry:b")).toBeDefined();
  });
  await render(_fixture, "geometry:a", [
    ...entries,
    ...Array.from({ length: 10 }, (_, i) => entry(i + 15)),
  ]);
  await vi.waitFor(() => {
    expect(readTimelinePosition("geometry:a")?.messageId).toBe(saved.messageId);
  });
  await advanceClock(_fixture, 96);
  const node = _fixture.listRef.current!.getScrollableNode()!;
  await vi.waitFor(() => {
    expect(
      (() => {
        const live = _fixture.listRef.current!.getState();
        const i = live.data.findIndex(
          (row: { message?: { id: string } }) => row.message?.id === saved.messageId,
        );
        const el = live.elementAtIndex(i);
        return el
          ? Math.abs(
              node.getBoundingClientRect().top -
                el.getBoundingClientRect().top -
                saved.offsetWithinRow,
            )
          : Infinity;
      })(),
    ).toBeLessThanOrEqual(2);
  });
});

it("captures the last scroll before an immediate thread switch", async (context) => {
  await using _fixture = _createFixture(context);
  _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

  const entries = Array.from({ length: 20 }, (_, i) => entry(i));
  await render(_fixture, "geometry:quick-switch", entries);
  await vi.waitFor(() => {
    expect(readTimelinePosition("geometry:quick-switch")).toBeDefined();
  });
  await scroll(() => _fixture.listRef.current!.scrollToOffset({ offset: 300, animated: false }));
  await advanceClock(_fixture);
  const node = _fixture.listRef.current!.getScrollableNode()!;
  // No timer, polling, or animation frame between this gesture and navigation.
  node.scrollTop += 35;
  node.dispatchEvent(new Event("scroll"));
  const expectedOffset = node.scrollTop;
  await render(_fixture, "geometry:quick-other", [entry(100)]);
  await advanceClock(_fixture, 128);
  await render(_fixture, "geometry:quick-switch", entries);
  await advanceClock(_fixture, 256);
  expect(_fixture.listRef.current!.getScrollableNode()!.scrollTop).toBeCloseTo(expectedOffset, 0);
});

it("flushes the latest captured position on pagehide before the storage debounce", async (context) => {
  await using _fixture = _createFixture(context);
  _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

  await render(
    _fixture,
    "geometry:pagehide",
    Array.from({ length: 20 }, (_, i) => entry(i)),
  );
  await vi.waitFor(() => {
    expect(readTimelinePosition("geometry:pagehide")).toBeDefined();
  });
  await scroll(() => _fixture.listRef.current!.scrollToOffset({ offset: 300, animated: false }));
  await advanceClock(_fixture);
  const node = _fixture.listRef.current!.getScrollableNode()!;
  node.scrollTop += 35;
  node.dispatchEvent(new Event("scroll"));
  window.dispatchEvent(new Event("pagehide"));
  const records = JSON.parse(sessionStorage.getItem("scient:timeline-reading-position:v1")!);
  const saved = records.find(([key]: [string]) => key === "geometry:pagehide")[1];
  const receipt = readTimelinePosition("geometry:pagehide")!;
  expect(receipt.scrollOffset).toBe(node.scrollTop);
  expect(saved.rowId).toBe(receipt.rowId);
  expect(saved.offsetWithinRow).toBe(receipt.offsetWithinRow);
});

it("waits for older history before restoring a saved reading message", async (context) => {
  await using _fixture = _createFixture(context);
  _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

  const old = entry(7);
  rememberTimelinePosition("geometry:paged", {
    rowId: old.id,
    messageId: old.message.id,
    // The persisted field is still named `turnId`; the timeline is keyed on runs.
    ...(old.message.runId ? { turnId: old.message.runId } : {}),
    offsetWithinRow: 0,
    scrollOffset: 8000,
    atEnd: false,
  });
  const recent = Array.from({ length: 10 }, (_, i) => entry(i + 30));
  const load = vi.fn();
  await render(_fixture, "geometry:paged", recent, {
    loadEarlier: { loading: false, cursor: "page-2", onLoadEarlier: load },
  });
  await vi.waitFor(() => {
    expect(load.mock.calls.length).toBe(1);
  });
  await advanceClock(_fixture);
  expect(readTimelinePosition("geometry:paged")?.messageId).toBe(old.message.id);
  await render(_fixture, "geometry:paged", [
    ...Array.from({ length: 30 }, (_, i) => entry(i)),
    ...recent,
  ]);
  await vi.waitFor(() => {
    expect(
      (() => {
        const state = _fixture.listRef.current!.getState();
        const index = state.data.findIndex(
          (row: { message?: { id: string } }) => row.message?.id === old.message.id,
        );
        const element = state.elementAtIndex(index);
        const node = _fixture.listRef.current!.getScrollableNode()!;
        return element
          ? Math.abs(element.getBoundingClientRect().top - node.getBoundingClientRect().top)
          : Infinity;
      })(),
    ).toBeLessThanOrEqual(2);
  });
});

it("manual navigation cancels restoration while history is still loading", async (context) => {
  await using _fixture = _createFixture(context);
  _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

  rememberTimelinePosition("geometry:cancel", {
    rowId: "gone",
    messageId: "message-1",
    turnId: "run-1",
    offsetWithinRow: 0,
    scrollOffset: 9000,
    atEnd: false,
  });
  const recent = Array.from({ length: 15 }, (_, i) => entry(i + 50));
  const load = vi.fn();
  await render(_fixture, "geometry:cancel", recent, {
    loadEarlier: { loading: false, cursor: "older", onLoadEarlier: load },
  });
  await vi.waitFor(() => {
    expect(load.mock.calls.length).toBe(1);
  });
  await advanceClock(_fixture);
  const node = _fixture.listRef.current!.getScrollableNode()!;
  node.dispatchEvent(new WheelEvent("wheel", { deltaY: 200, bubbles: true }));
  await scroll(() => _fixture.listRef.current!.scrollToOffset({ offset: 350, animated: false }));
  await advanceClock(_fixture);
  const before = _fixture.listRef.current!.getState();
  const rowIndex = before.data.findIndex(
    (row: { message?: { id: string } }) => row.message?.id === "message-51",
  );
  const original = before.elementAtIndex(rowIndex)!.getBoundingClientRect().top;
  await render(_fixture, "geometry:cancel", recent, { loadEarlier: null });
  await advanceClock(_fixture, 160);
  expect(
    Math.abs(
      _fixture.listRef.current!.getState().elementAtIndex(rowIndex)!.getBoundingClientRect().top -
        original,
    ),
  ).toBeLessThanOrEqual(1);
  await vi.waitFor(() => {
    expect(readTimelinePosition("geometry:cancel")?.messageId).not.toBe("message-1");
  });
});

it("keeps the saved reading position while a send is being placed", async (context) => {
  await using _fixture = _createFixture(context);
  _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

  const entries = Array.from({ length: 20 }, (_, i) => entry(i));
  await render(_fixture, "geometry:single-writer", entries);
  await vi.waitFor(() => {
    expect(readTimelinePosition("geometry:single-writer")?.messageId).toBeDefined();
  });
  await advanceClock(_fixture);
  const saved = readTimelinePosition("geometry:single-writer")!;
  // While the placement is in flight, scrolling saves nothing: the record that
  // names its message stays (no raw record without one replaces it).
  await render(_fixture, "geometry:single-writer", entries, { timelinePositioningPending: true });
  await scroll(() => _fixture.listRef.current!.scrollToOffset({ offset: 300, animated: false }));
  _fixture.listRef.current!.getScrollableNode()!.dispatchEvent(new Event("scroll"));
  await advanceClock(_fixture, 96);
  expect(readTimelinePosition("geometry:single-writer")).toEqual(saved);
  // Once it is done, the reader's place is saved again, by message.
  await render(_fixture, "geometry:single-writer", entries, { timelinePositioningPending: false });
  _fixture.listRef.current!.getScrollableNode()!.dispatchEvent(new Event("scroll"));
  await vi.waitFor(() => {
    expect(readTimelinePosition("geometry:single-writer")?.offsetWithinRow).not.toBe(
      saved.offsetWithinRow,
    );
  });
  expect(readTimelinePosition("geometry:single-writer")?.messageId).toBeDefined();
});

it("reveals a growing answer only until its start reaches the top margin", async (context) => {
  await using _fixture = _createFixture(context);
  _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

  const entries = Array.from({ length: 10 }, (_, i) => entry(i));
  await render(_fixture, "geometry:bounded", entries);
  await vi.waitFor(() => {
    expect(readTimelinePosition("geometry:bounded")).toBeDefined();
  });
  const node = _fixture.listRef.current!.getScrollableNode()!;
  const initial = node.scrollTop;
  const answer = entry(20);
  const extra = { readingFollowPromptId: entries[9]!.message.id };
  const grow = (paragraphs: number, streaming = true) =>
    render(
      _fixture,
      "geometry:bounded",
      [
        ...entries,
        {
          ...answer,
          message: {
            ...answer.message,
            role: "assistant",
            streaming,
            text:
              "Beginning of the answer." +
              "\n\nA readable paragraph that grows below the beginning. ".repeat(paragraphs),
          },
        },
      ],
      extra,
    );
  const answerTop = () => {
    const state = _fixture.listRef.current!.getState();
    const index = state.data.findIndex(
      (row: { message?: { id: string } }) => row.message?.id === answer.message.id,
    );
    return (
      state.elementAtIndex(index)!.getBoundingClientRect().top - node.getBoundingClientRect().top
    );
  };
  await grow(2);
  await vi.waitFor(() => {
    expect(node.scrollTop).toBeGreaterThan(initial);
    expect(answerTop()).toBeGreaterThan(25);
  });
  await grow(40);
  await vi.waitFor(() => expect(answerTop()).toBeLessThanOrEqual(25));
  expect(answerTop()).toBeGreaterThanOrEqual(23);
  const capped = node.scrollTop;
  await grow(120);
  await advanceClock(_fixture, 192);
  expect(Math.abs(node.scrollTop - capped)).toBeLessThanOrEqual(1);
  expect(answerTop()).toBeGreaterThanOrEqual(23);
  expect(answerTop()).toBeLessThanOrEqual(25);
  await grow(120, false);
  await advanceClock(_fixture, 192);
  expect(Math.abs(node.scrollTop - capped)).toBeLessThanOrEqual(1);
});

it("manual scrolling cancels limited answer following without rearming it", async (context) => {
  await using _fixture = _createFixture(context);
  _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

  const entries = Array.from({ length: 10 }, (_, i) => entry(i));
  await render(_fixture, "geometry:bounded-cancel", entries);
  await vi.waitFor(() => {
    expect(readTimelinePosition("geometry:bounded-cancel")).toBeDefined();
  });
  const node = _fixture.listRef.current!.getScrollableNode()!;
  const answer = {
    ...entry(20),
    message: {
      ...entry(20).message,
      role: "assistant" as const,
      streaming: true,
      text: "Beginning.",
    },
  };
  // A streaming answer belongs to a working run. On an idle thread, a reader
  // still within the end's last lines is kept at the end instead, which is
  // not the follow this test is about.
  const extra = { readingFollowPromptId: entries[9]!.message.id, isWorking: true };
  await render(_fixture, "geometry:bounded-cancel", [...entries, answer], extra);
  await advanceClock(_fixture, 48);
  node.dispatchEvent(new WheelEvent("wheel", { deltaY: -80, bubbles: true }));
  await scroll(() =>
    _fixture.listRef.current!.scrollToOffset({ offset: node.scrollTop - 80, animated: false }),
  );
  await advanceClock(_fixture, 48);
  const original = node.scrollTop;
  await render(
    _fixture,
    "geometry:bounded-cancel",
    [
      ...entries,
      { ...answer, message: { ...answer.message, text: "Long answer.\n\n".repeat(300) } },
    ],
    extra,
  );
  await advanceClock(_fixture, 192);
  expect(Math.abs(node.scrollTop - original)).toBeLessThanOrEqual(1);
});

it("retains the reading position when the same thread briefly has no loaded rows", async (context) => {
  await using _fixture = _createFixture(context);
  _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

  const entries = Array.from({ length: 20 }, (_, i) => entry(i));
  await render(_fixture, "geometry:reload-window", entries);
  await vi.waitFor(() => {
    expect(readTimelinePosition("geometry:reload-window")).toBeDefined();
  });
  await scroll(() => _fixture.listRef.current!.scrollToOffset({ offset: 900, animated: false }));
  await vi.waitFor(() => {
    expect(readTimelinePosition("geometry:reload-window")?.scrollOffset).toBeGreaterThan(800);
  });
  const saved = readTimelinePosition("geometry:reload-window")!;
  await render(_fixture, "geometry:reload-window", [], { positionHistoryLoading: true });
  await advanceClock(_fixture);
  await render(_fixture, "geometry:reload-window", entries);
  await vi.waitFor(() => {
    expect(
      (() => {
        const list = _fixture.listRef.current!;
        const state = list.getState();
        const index = state.data.findIndex(
          (row: { message?: { id: string } }) => row.message?.id === saved.messageId,
        );
        const element = state.elementAtIndex(index);
        return element
          ? Math.abs(
              list.getScrollableNode()!.getBoundingClientRect().top -
                element.getBoundingClientRect().top -
                saved.offsetWithinRow,
            )
          : Infinity;
      })(),
    ).toBeLessThanOrEqual(2);
  });
});

it("leaves a scroll without reader input where it is while a fresh open settles at the end", async (context) => {
  await using _fixture = _createFixture(context);
  _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

  const key = `geometry:open-settling-scroll:${randomUUID()}`;
  const onPositioned = vi.fn();
  // The watcher knows an offset only from a scroll event, which the browser fires a frame after
  // scrollTop moves: the reader's move is made once it has seen the opening leave the top.
  await mountHost(_fixture);
  const nativeScrolledDown = Promise.withResolvers<void>();
  const onNativeScroll = (event: Event) => {
    const scroller = _fixture.listRef.current?.getScrollableNode();
    if (event.isTrusted && scroller && event.target === scroller && scroller.scrollTop > 0) {
      _fixture.host?.removeEventListener("scroll", onNativeScroll, { capture: true });
      // A promise resolved in capture can resume before the restore watcher sees the offset.
      // Listen on the scroller after the watcher's listener to acknowledge the same event.
      scroller.addEventListener("scroll", () => nativeScrolledDown.resolve(), { once: true });
    }
  };
  _fixture.host!.addEventListener("scroll", onNativeScroll, { capture: true });
  _fixture.cleanup.defer(() =>
    _fixture.host?.removeEventListener("scroll", onNativeScroll, { capture: true }),
  );
  await render(
    _fixture,
    key,
    Array.from({ length: 30 }, (_, i) => entry(i)),
    { onPositionedThreadKeyChange: onPositioned },
  );
  const node = _fixture.listRef.current!.getScrollableNode()!;
  await vi.waitFor(() => {
    expect(node.scrollTop).toBeGreaterThan(0);
  });
  // Not with vi.waitFor, which moves the fake clock 50 ms per poll: a scroll event a busy runner
  // delivers late would let the opening settle before the reader moves.
  await waitForTestReceipt(_fixture.signal, nativeScrolledDown.promise);
  expect(onPositioned).not.toHaveBeenCalledWith(key);
  // A screen reader moving to the first heading scrolls with no wheel, touch, press or key.
  node.scrollTop = 0;
  node.dispatchEvent(new Event("scroll"));
  await vi.waitFor(() => {
    expect(onPositioned).toHaveBeenCalledWith(key);
  });
  await advanceClock(_fixture, 256);
  expect(node.scrollTop).toBe(0);
});

/** Whether the timeline is covered while an opening is positioned. */
function timelineCovered(node: HTMLElement) {
  return (
    node
      .closest("[data-assistant-citation-viewport]")
      ?.querySelector("[data-timeline-opening-cover]") != null
  );
}

it("keeps an opening covered while its history loads, then shows it at its end", async (context) => {
  await using _fixture = _createFixture(context);
  _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

  await render(
    _fixture,
    "geometry:opening-a",
    Array.from({ length: 20 }, (_, i) => entry(i)),
  );
  await vi.waitFor(() => {
    expect(readTimelinePosition("geometry:opening-a")).toBeDefined();
  });
  const node = _fixture.listRef.current!.getScrollableNode()!;
  // Sampled at each DOM change and scroll: once the new thread's rows are shown, it is
  // covered or at its end, never at the previous thread's offset.
  const shownAwayFromEnd: number[] = [];
  const sample = () => {
    if (!_fixture.host?.textContent?.includes("Message 229") || timelineCovered(node)) return;
    const shortfall = Math.round(measuredEndOffset(node) - node.scrollTop);
    if (shortfall > 1) shownAwayFromEnd.push(shortfall);
  };
  const commits = new MutationObserver(sample);
  commits.observe(_fixture.host!, { subtree: true, childList: true, attributes: true });
  node.addEventListener("scroll", sample);
  _fixture.cleanup.defer(() => {
    commits.disconnect();
    node.removeEventListener("scroll", sample);
  });

  const opening = Array.from({ length: 30 }, (_, i) => entry(i + 200));
  // The new thread's rows are already there (cached) while its history still loads.
  await render(_fixture, "geometry:opening-b", opening, { positionHistoryLoading: true });
  expect(_fixture.host!.textContent).toContain("Message 229");
  expect(timelineCovered(node)).toBe(true);
  await advanceClock(_fixture, 256);
  expect(timelineCovered(node)).toBe(true);

  await render(_fixture, "geometry:opening-b", opening);
  await vi.waitFor(() => {
    expect(timelineCovered(node)).toBe(false);
  });
  expect(Math.round(measuredEndOffset(node) - node.scrollTop)).toBeLessThanOrEqual(1);
  expect(shownAwayFromEnd).toEqual([]);
});

it("shows an opening that never reports positioned after a second, and hides the next one again", async (context) => {
  await using _fixture = _createFixture(context);
  _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

  const stalled = Array.from({ length: 30 }, (_, i) => entry(i));
  await render(_fixture, "geometry:opening-stalled", stalled, { positionHistoryLoading: true });
  const node = _fixture.listRef.current!.getScrollableNode()!;
  expect(timelineCovered(node)).toBe(true);
  await advanceClock(_fixture, 1000);
  await vi.waitFor(() => {
    expect(timelineCovered(node)).toBe(false);
  });

  // The expiry belonged to that opening: visiting another thread and coming back hides again.
  await render(
    _fixture,
    "geometry:opening-other",
    Array.from({ length: 4 }, (_, i) => entry(i + 300)),
  );
  await vi.waitFor(() => {
    expect(timelineCovered(node)).toBe(false);
  });
  await render(_fixture, "geometry:opening-stalled", stalled, { positionHistoryLoading: true });
  expect(timelineCovered(node)).toBe(true);
});

it("lets a wheel over a covered opening take over where the reader is", async (context) => {
  await using _fixture = _createFixture(context);
  _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

  const key = `geometry:opening-wheel:${randomUUID()}`;
  const onPositioned = vi.fn();
  await render(
    _fixture,
    key,
    Array.from({ length: 30 }, (_, i) => entry(i + 400)),
    { positionHistoryLoading: true, onPositionedThreadKeyChange: onPositioned },
  );
  const cover = () => _fixture.host!.querySelector<HTMLElement>("[data-timeline-opening-cover]");
  expect(cover()).not.toBeNull();
  // A real wheel lands on the cover, which passes it on to the timeline: the reader's navigation
  // ends the wait and the thread reports positioned (the fallback only uncovers, it reports nothing).
  // userEvent.wheel would advance the fake clock while it waits, past the fallback on a slow runner.
  await commands.wheelOver("[data-timeline-opening-cover]", 200);
  await vi.waitFor(() => {
    expect(onPositioned).toHaveBeenCalledWith(key);
  });
  expect(cover()).toBeNull();
  expect(_fixture.listRef.current!.getScrollableNode()!.scrollTop).toBeGreaterThan(0);
});

it("covers a list that mounts again after an opening that never finished loading", async (context) => {
  await using _fixture = _createFixture(context);
  _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

  const key = "geometry:opening-unloaded-remount";
  const rows = Array.from({ length: 30 }, (_, i) => entry(i + 800));
  const covered = () => _fixture.host!.querySelector("[data-timeline-opening-cover]") !== null;
  // With no height the list never reports loaded; its opening expires uncovered.
  await mountHost(_fixture);
  _fixture.host!.style.height = "0px";
  await render(_fixture, key, rows, { positionHistoryLoading: true });
  expect(covered()).toBe(true);
  await advanceClock(_fixture, 1000);
  await vi.waitFor(() => {
    expect(covered()).toBe(false);
  });
  await render(_fixture, key, []);
  await vi.waitFor(() => {
    expect(_fixture.listRef.current?.getScrollableNode() ?? null).toBeNull();
  });
  _fixture.host!.style.height = "600px";
  await render(_fixture, key, rows, { positionHistoryLoading: true });
  expect(covered()).toBe(true);
});

function _createFixture(context: TestContext) {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  const listRef = createRef<LegendListRef>();
  const base = {
    listRef,
    isWorking: false,
    activeTurnStartedAt: null,
    latestRun: null,
    runningRunId: null,
    turnDiffSummaries: [],
    onOpenThread: () => {},
    onForkFromRun: () => Promise.resolve(),
    supportsConversationRollback: false,
    onRevertToTurnCount: () => {},
    isRevertingCheckpoint: false,
    onImageExpand: () => {},
    activeThreadEnvironmentId: env,
    markdownCwd: undefined,
    resolvedTheme: "light" as const,
    timestampFormat: "locale" as const,
    workspaceRoot: undefined,
    runs: [],
    providerStatuses: [],
    anchorMessageId: null,
    onAnchorReady: () => {},
    onAnchorSizeChanged: () => {},
    contentInsetEndAdjustment: 100,
    onIsAtEndChange: vi.fn(),
  };
  return {
    listRef,
    base,
    timers: undefined as ReturnType<typeof fakeTimers> | undefined,
    host: undefined! as HTMLDivElement | undefined,
    stack,
    cleanup,
    /** Aborts at the test's deadline; advanceClock stops on it. */
    signal: context.signal,
    root0: undefined! as Screen | undefined,
    async [Symbol.asyncDispose]() {
      try {
        await cleanup.disposeAsync();
      } finally {
        await stack.disposeAsync();
      }
    },
  };
}
type _Fixture = ReturnType<typeof _createFixture>;
