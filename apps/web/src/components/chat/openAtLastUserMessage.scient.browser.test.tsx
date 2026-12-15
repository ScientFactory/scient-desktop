// Opening a thread at its last user message (openThreadsAtLastUserMessage) composed into Scient's
// reading restore, measured in the real browser. Upstream's own case stays in
// MessagesTimeline.browser.test.tsx.
import { DEFAULT_CLIENT_SETTINGS, EnvironmentId, MessageId, RunId } from "@t3tools/contracts";
import type { LegendListRef } from "@legendapp/list/react";
import { CHAT_LIST_ANCHOR_OFFSET } from "@t3tools/shared/chatList";
import { createRef, type ComponentProps, type ReactElement } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import "~/index.css";

import { act, render } from "../../../test/render";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { MessagesTimeline } from "./MessagesTimeline";
import { rememberTimelinePosition } from "./timelineScrollAnchoring";

vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: null,
    dataUpdatedAt: 0,
    error: "Pull request not found",
    failure: null,
    isPending: false,
    isSuccess: false,
    refresh: () => {},
  })) as never,
}));

const ENVIRONMENT_ID = EnvironmentId.make("environment-local");
const CREATED_AT = "2026-03-17T19:12:28.000Z";

type TimelineProps = ComponentProps<typeof MessagesTimeline>;
type Entry = TimelineProps["timelineEntries"][number];

/** Sets the opening preference until the test ends. */
function openThreadsAtLastUserMessage(enabled = true): Disposable {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    openThreadsAtLastUserMessage: enabled,
  });
  return { [Symbol.dispose]: () => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS) };
}

// Every render gets a fresh thread: the timeline remembers reading positions per thread key.
function baseProps(): Omit<TimelineProps, "timelineEntries"> {
  return {
    isWorking: false,
    listRef: createRef<LegendListRef | null>(),
    latestRun: null,
    turnDiffSummaries: [],
    runs: [],
    routeThreadKey: `environment-local:opening-${Math.random().toString(36).slice(2)}`,
    onOpenThread: () => {},
    onForkFromRun: async () => {},
    supportsConversationRollback: false,
    onRevertToTurnCount: () => {},
    isRevertingCheckpoint: false,
    onImageExpand: () => {},
    activeThreadEnvironmentId: ENVIRONMENT_ID,
    markdownCwd: undefined,
    resolvedTheme: "light",
    timestampFormat: "locale",
    workspaceRoot: undefined,
    anchorMessageId: null,
    onAnchorReady: () => {},
    onAnchorSizeChanged: () => {},
    contentInsetEndAdjustment: 0,
    emptyPlaceholderInset: 0,
    onIsAtEndChange: () => {},
  };
}

function message(
  id: string,
  text: string,
  overrides: Partial<Extract<Entry, { kind: "message" }>["message"]> = {},
): Entry {
  return {
    id: `entry-${id}`,
    kind: "message",
    createdAt: CREATED_AT,
    message: {
      id: MessageId.make(id),
      role: "user",
      text,
      runId: null,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      streaming: false,
      ...overrides,
    },
  };
}

const longAnswer = (label: string, paragraphs: number) => `${label}\n\n`.repeat(paragraphs);

/** Two turns; the latest reply is long or fits on screen. */
function conversation(latestReply = longAnswer("Latest answer.", 80)) {
  return [
    message("question-0", "Earlier question."),
    message("answer-0", longAnswer("Earlier answer.", 40), { role: "assistant" }),
    message("question-1", "Latest question."),
    message("answer-1", latestReply, { role: "assistant" }),
  ];
}

async function renderTimeline(element: ReactElement) {
  const container = document.createElement("div");
  container.style.cssText = "height: 600px; width: 900px; display: flex; flex-direction: column;";
  return render(element, { container });
}

function viewportOf(props: Pick<TimelineProps, "listRef">) {
  return props.listRef.current!.getScrollableNode()!;
}

/** The message row's top, from the top of the viewport; null while it is not rendered. */
function rowTop(props: Pick<TimelineProps, "listRef">, messageId: string): number | null {
  const list = props.listRef.current!;
  const state = list.getState();
  const index = state.data.findIndex(
    (row: { kind: string; message?: { id: string } }) =>
      row.kind === "message" && row.message?.id === messageId,
  );
  const element = index < 0 ? undefined : state.elementAtIndex(index);
  if (!element) return null;
  return element.getBoundingClientRect().top - viewportOf(props).getBoundingClientRect().top;
}

function distanceFromEnd(props: Pick<TimelineProps, "listRef">) {
  const viewport = viewportOf(props);
  return viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
}

/** The message's own rendered text, to grow it the way a late image or diagram does. */
function messageBody(screen: { container: HTMLElement }, text: string) {
  const element = [...screen.container.querySelectorAll<HTMLElement>("p")].find(
    (paragraph) => paragraph.textContent?.trim() === text,
  );
  if (!element) throw new Error(`Missing message text: ${text}`);
  return element;
}

/**
 * Lets late layout run before checking that nothing moved the view: a regression here is a later
 * correction, which no assertion can wait for.
 */
async function afterLateLayout(count = 10) {
  for (let frame = 0; frame < count; frame += 1) {
    await act(() => {
      const { promise, resolve } = Promise.withResolvers<void>();
      // oxlint-disable-next-line t3code/no-frame-waits-in-browser-tests -- checks that nothing moves the view afterwards; there is no event to wait for.
      requestAnimationFrame(() => resolve());
      return promise;
    });
  }
}

/**
 * At the reading end as the timeline reports it to ChatView: the latest reply's text is in view.
 * Late layout after an end opening is kept by the text end, not the list's last pixel.
 */
async function expectAtReadingEnd(
  props: Pick<TimelineProps, "listRef">,
  atEndReports: readonly boolean[],
) {
  await vi.waitFor(() => {
    expect(atEndReports.at(-1)).toBe(true);
    const viewport = viewportOf(props).getBoundingClientRect();
    const reply = rowTop(props, "answer-1");
    expect(reply).not.toBeNull();
    expect(reply!).toBeLessThan(viewport.height);
    expect(distanceFromEnd(props)).toBeLessThan(200);
  });
}

async function expectAtLastUserMessage(props: Pick<TimelineProps, "listRef">) {
  await vi.waitFor(() => {
    expect(rowTop(props, "question-1")).not.toBeNull();
    expect(Math.abs(rowTop(props, "question-1")! - CHAT_LIST_ANCHOR_OFFSET)).toBeLessThanOrEqual(2);
  });
}

function rememberAt(
  threadKey: string,
  messageId: string,
  atEnd: boolean,
  extra: { followingPromptId?: string } = {},
) {
  rememberTimelinePosition(threadKey, {
    rowId: `entry-${messageId}`,
    messageId,
    offsetWithinRow: 0,
    scrollOffset: 0,
    atEnd,
    ...extra,
  });
}

describe("opening a thread at the last user message", () => {
  it("opens a fresh thread at its end while the preference is off", async () => {
    const props = baseProps();
    const atEndReports: boolean[] = [];
    await using _screen = await renderTimeline(
      <MessagesTimeline
        {...props}
        onIsAtEndChange={(atEnd) => atEndReports.push(atEnd)}
        timelineEntries={conversation()}
      />,
    );
    await expectAtReadingEnd(props, atEndReports);
  });

  it("opens a fresh thread at its last user message while the preference is on", async () => {
    using _settings = openThreadsAtLastUserMessage();
    const props = baseProps();
    await using _screen = await renderTimeline(
      <MessagesTimeline {...props} timelineEntries={conversation()} />,
    );
    await expectAtLastUserMessage(props);
    expect(distanceFromEnd(props)).toBeGreaterThan(1);
  });

  it.each([false, true])(
    "restores a reading position in history whether the preference is on (%s) or off",
    async (enabled) => {
      using _settings = openThreadsAtLastUserMessage(enabled);
      const props = baseProps();
      rememberAt(props.routeThreadKey, "answer-0", false);
      await using _screen = await renderTimeline(
        <MessagesTimeline {...props} timelineEntries={conversation()} />,
      );
      await vi.waitFor(() => {
        expect(rowTop(props, "answer-0")).not.toBeNull();
        expect(Math.abs(rowTop(props, "answer-0")!)).toBeLessThanOrEqual(2);
      });
    },
  );

  it("reads a message saved at the end again while the preference is off", async () => {
    const props = baseProps();
    rememberAt(props.routeThreadKey, "answer-0", true);
    await using _screen = await renderTimeline(
      <MessagesTimeline {...props} timelineEntries={conversation()} />,
    );
    await vi.waitFor(() => {
      expect(rowTop(props, "answer-0")).not.toBeNull();
      expect(Math.abs(rowTop(props, "answer-0")!)).toBeLessThanOrEqual(2);
    });
  });

  it("opens at the last user message when the reader left the thread at its end", async () => {
    using _settings = openThreadsAtLastUserMessage();
    const props = baseProps();
    rememberAt(props.routeThreadKey, "answer-0", true);
    await using _screen = await renderTimeline(
      <MessagesTimeline {...props} timelineEntries={conversation()} />,
    );
    await expectAtLastUserMessage(props);
  });

  it("opens at the end when no user message is listed", async () => {
    using _settings = openThreadsAtLastUserMessage();
    const props = baseProps();
    const atEndReports: boolean[] = [];
    await using _screen = await renderTimeline(
      <MessagesTimeline
        {...props}
        onIsAtEndChange={(atEnd) => atEndReports.push(atEnd)}
        timelineEntries={[
          message("answer-0", longAnswer("Earlier answer.", 40), { role: "assistant" }),
          message("answer-1", longAnswer("Latest answer.", 40), { role: "assistant" }),
        ]}
      />,
    );
    await expectAtReadingEnd(props, atEndReports);
  });

  it("keeps the user message in place as a short reply grows past the screen", async () => {
    using _settings = openThreadsAtLastUserMessage();
    const props = baseProps();
    await using screen = await renderTimeline(
      <MessagesTimeline {...props} timelineEntries={conversation("Short answer.")} />,
    );
    // The message cannot reach the top yet: the view rests at the end.
    await vi.waitFor(() => {
      expect(rowTop(props, "question-1")).not.toBeNull();
      expect(distanceFromEnd(props)).toBeLessThanOrEqual(1);
    });
    await afterLateLayout(6);
    expect(rowTop(props, "question-1")!).toBeGreaterThan(CHAT_LIST_ANCHOR_OFFSET + 50);

    // A late image or diagram makes the reply taller than the screen.
    await act(() => {
      messageBody(screen, "Short answer.").style.paddingBottom = "1600px";
    });
    await expectAtLastUserMessage(props);
    await afterLateLayout();
    expect(Math.abs(rowTop(props, "question-1")! - CHAT_LIST_ANCHOR_OFFSET)).toBeLessThanOrEqual(2);
    expect(distanceFromEnd(props)).toBeGreaterThan(1);
  });

  it("lets the reader take over: later growth no longer moves the view", async () => {
    using _settings = openThreadsAtLastUserMessage();
    const props = baseProps();
    await using screen = await renderTimeline(
      <MessagesTimeline {...props} timelineEntries={conversation("Short answer.")} />,
    );
    await vi.waitFor(() => {
      expect(rowTop(props, "question-1")).not.toBeNull();
      expect(distanceFromEnd(props)).toBeLessThanOrEqual(1);
    });
    await afterLateLayout(6);
    // The reader scrolls back into the earlier answer, away from the reading end (where idle end
    // keeping would keep the reply's end in view instead).
    const viewport = viewportOf(props);
    await act(() => {
      viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: -1000, bubbles: true }));
      viewport.scrollTop -= 1000;
    });
    await afterLateLayout(6);
    const readerTop = viewport.scrollTop;
    expect(rowTop(props, "question-1") ?? Infinity).toBeGreaterThan(viewport.clientHeight);

    await act(() => {
      messageBody(screen, "Short answer.").style.paddingBottom = "1600px";
    });
    await afterLateLayout();
    expect(Math.abs(viewport.scrollTop - readerTop)).toBeLessThanOrEqual(1);
  });

  it("positions the thread switched to while the first one still settles", async () => {
    using _settings = openThreadsAtLastUserMessage();
    const first = baseProps();
    const second = { ...first, routeThreadKey: `${first.routeThreadKey}-second` };
    const secondEntries = [
      message("question-0", "Other question."),
      message("answer-0", longAnswer("Other answer.", 40), { role: "assistant" }),
      message("question-1", "Other latest question."),
      message("answer-1", "Other short answer.", { role: "assistant" }),
    ];
    await using screen = await renderTimeline(
      <MessagesTimeline {...first} timelineEntries={conversation()} />,
    );
    // No frame has passed: the first thread's restore is still running.
    await screen.rerender(<MessagesTimeline {...second} timelineEntries={secondEntries} />);
    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("Other latest question.");
      expect(screen.container.textContent).not.toContain("Latest answer.");
      expect(rowTop(second, "question-1")).not.toBeNull();
      expect(distanceFromEnd(second)).toBeLessThanOrEqual(1);
    });
    await act(() => {
      messageBody(screen, "Other short answer.").style.paddingBottom = "1600px";
    });
    await expectAtLastUserMessage(second);
    await afterLateLayout();
    expect(Math.abs(rowTop(second, "question-1")! - CHAT_LIST_ANCHOR_OFFSET)).toBeLessThanOrEqual(
      2,
    );
  });

  it.each([false, true])(
    "applies the preference once per opening: turning it %s while reading does not move the view",
    async (enabled) => {
      using _opened = openThreadsAtLastUserMessage(!enabled);
      const props = baseProps();
      const timeline = <MessagesTimeline {...props} timelineEntries={conversation()} />;
      await using screen = await renderTimeline(timeline);
      await vi.waitFor(() => expect(rowTop(props, "answer-1")).not.toBeNull());
      await afterLateLayout();
      const top = viewportOf(props).scrollTop;
      using _changed = openThreadsAtLastUserMessage(enabled);
      await screen.rerender(<MessagesTimeline {...props} timelineEntries={conversation()} />);
      await afterLateLayout();
      expect(Math.abs(viewportOf(props).scrollTop - top)).toBeLessThanOrEqual(1);
    },
  );

  // Working threads last: a working timeline leaves late layout behind for the next end opening.
  it("returns to a follow the reader left instead of the last user message", async () => {
    using _settings = openThreadsAtLastUserMessage();
    const props = baseProps();
    rememberAt(props.routeThreadKey, "answer-1", true, { followingPromptId: "question-1" });
    const onResume = vi.fn();
    await using _screen = await renderTimeline(
      <MessagesTimeline
        {...props}
        isWorking
        timelineEntries={conversation()}
        responseFollow={{
          settled: false,
          joined: 0,
          onFinished: () => {},
          onResume,
          onReachedEnd: () => {},
        }}
      />,
    );
    await vi.waitFor(() => expect(onResume).toHaveBeenCalledWith("question-1"));
  });

  it("holds a working thread's prompt while its reply streams, without joining its follow", async () => {
    using _settings = openThreadsAtLastUserMessage();
    const props = baseProps();
    const runId = RunId.make("live-run");
    const onReachedEnd = vi.fn();
    const working = (reply: string) => (
      <MessagesTimeline
        {...props}
        isWorking
        runningRunId={runId}
        timelineEntries={[
          message("question-0", "Earlier question."),
          message("answer-0", longAnswer("Earlier answer.", 40), { role: "assistant" }),
          message("question-1", "Latest question.", { runId }),
          message("answer-1", reply, { role: "assistant", runId, streaming: true }),
        ]}
        responseFollow={{
          settled: false,
          joined: 0,
          onFinished: () => {},
          onResume: () => {},
          onReachedEnd,
        }}
      />
    );
    await using screen = await renderTimeline(working("Starting."));
    await vi.waitFor(() => {
      expect(rowTop(props, "question-1")).not.toBeNull();
      expect(distanceFromEnd(props)).toBeLessThanOrEqual(1);
    });
    await afterLateLayout(6);
    // Resting at the end is the hold's doing, not the reader arriving there.
    expect(onReachedEnd).not.toHaveBeenCalled();

    for (const paragraphs of [10, 30, 60]) {
      await screen.rerender(working(longAnswer("Streaming.", paragraphs)));
      await afterLateLayout(4);
    }
    await expectAtLastUserMessage(props);
    await afterLateLayout();
    expect(Math.abs(rowTop(props, "question-1")! - CHAT_LIST_ANCHOR_OFFSET)).toBeLessThanOrEqual(2);
    expect(distanceFromEnd(props)).toBeGreaterThan(1);
    expect(onReachedEnd).not.toHaveBeenCalled();

    // The reader scrolling to the end themselves joins the follow.
    const viewport = viewportOf(props);
    await act(() => {
      viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: 4000, bubbles: true }));
      viewport.scrollTop = viewport.scrollHeight;
    });
    await vi.waitFor(() => expect(onReachedEnd).toHaveBeenCalled());
  });
});
