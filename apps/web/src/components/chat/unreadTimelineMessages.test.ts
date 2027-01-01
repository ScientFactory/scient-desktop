import { expect, it, vi } from "vite-plus/test";
import { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import type { TimelineEntry } from "../../session-logic";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import {
  countUnreadBelow,
  countUnreadRowsBelow,
  unreadMessagesForThread,
  updateUnreadMessages,
} from "./unreadTimelineMessages";
const message = (id: string, role = "assistant", createdAt = "2026-09-29T12:00:00Z") => ({
  id,
  role,
  createdAt,
});
it("counts each new assistant message once, never existing history, chunks, or user messages", () => {
  const initial = [message("old")];
  const state = updateUnreadMessages(undefined, initial);
  expect(state.unread.size).toBe(0);
  for (let chunk = 0; chunk < 100; chunk++)
    updateUnreadMessages(state, [
      ...initial,
      message("prompt", "user"),
      message("answer"),
      message("reasoning", "reasoning"),
    ]);
  expect([...state.unread]).toEqual(["answer"]);
  updateUnreadMessages(state, [message("older", "assistant", "2026-09-28T12:00:00Z"), ...initial]);
  expect([...state.unread]).toEqual(["answer"]);
});
it("clears messages as reached without recounting them after scrolling up or streaming again", () => {
  const state = updateUnreadMessages(undefined, [message("old")]);
  updateUnreadMessages(state, [message("old"), message("one"), message("two")]);
  const bounds = [
    { id: "one", top: 600, bottom: 1200 },
    { id: "two", top: 1200, bottom: 1500 },
  ];
  expect(countUnreadBelow(state, bounds, 0, 500)).toBe(2);
  expect(countUnreadBelow(state, bounds, 400, 900)).toBe(1);
  expect(countUnreadBelow(state, bounds, 0, 500)).toBe(1);
  updateUnreadMessages(state, [message("one"), message("two")]);
  expect(countUnreadBelow(state, bounds, 1000, 1500)).toBe(0);
  expect(state.unread.size).toBe(0);
});
it("counts a response once: progress notes stop counting when a later message supersedes them", () => {
  const state = updateUnreadMessages(undefined, [message("old")]);
  const turn = [message("old"), message("prompt", "user")];
  // Each note is the response's latest message when it arrives.
  updateUnreadMessages(state, [...turn, message("note-1")], new Set(["note-1"]));
  expect([...state.unread]).toEqual(["note-1"]);
  updateUnreadMessages(
    state,
    [...turn, message("note-1"), message("note-2"), message("answer")],
    new Set(["answer"]),
  );
  expect([...state.unread]).toEqual(["answer"]);
  const bounds = [
    { id: "note-1", top: 600, bottom: 700 },
    { id: "note-2", top: 700, bottom: 800 },
    { id: "answer", top: 800, bottom: 1200 },
  ];
  expect(countUnreadBelow(state, bounds, 0, 500)).toBe(1);
});

const chatMessage = (id: string) => ({
  id: MessageId.make(id),
  runId: RunId.make("run"),
  role: "assistant" as const,
  text: id,
  createdAt: "2026-09-29T12:00:00Z",
  updatedAt: "2026-09-29T12:00:00Z",
  streaming: false,
});
const entry = (id: string): TimelineEntry => ({
  kind: "message",
  id,
  createdAt: "2026-09-29T12:00:00Z",
  message: chatMessage(id),
});
const row = (id: string): MessagesTimelineRow => ({
  kind: "message",
  id,
  createdAt: "2026-09-29T12:00:00Z",
  message: chatMessage(id),
  showAssistantMeta: false,
  showAssistantCopyButton: false,
  assistantCopyStreaming: false,
});

it("reads a thread's entries once while they stay the same, and again once they change", () => {
  const key = "records-once";
  const old = entry("old");
  let reads = 0;
  const first = new Proxy([old], {
    get(entries, key, receiver) {
      if (key === "0") reads++;
      return Reflect.get(entries, key, receiver);
    },
  });
  const countable = new Set(["old", "answer"]);
  for (let frame = 0; frame < 3; frame++) unreadMessagesForThread(key, first, countable);
  expect(reads).toBe(1);

  const second = [...first, entry("answer")];
  expect([...unreadMessagesForThread(key, second, countable).unread]).toEqual(["answer"]);
  // The same entries with the answer superseded: it stops counting.
  expect(unreadMessagesForThread(key, second, new Set(["old"])).unread.size).toBe(0);
});
it("records its entries again after another timeline recorded others for the thread", () => {
  const key = "shared";
  const entries = [entry("old")];
  const countable = new Set(["old"]);
  unreadMessagesForThread(key, entries, countable);
  const other = [entry("old"), entry("note")];
  expect([...unreadMessagesForThread(key, other, new Set(["note"])).unread]).toEqual(["note"]);
  expect(unreadMessagesForThread(key, entries, countable).unread.size).toBe(0);
});
it("measures only unread rows, and nothing when everything is read", () => {
  const rows = ["old", "seen", "below", "unmounted"].map(row);
  const measured: number[] = [];
  const tops = [-400, 100, 700];
  const state = {
    scroll: 1000,
    positionAtIndex: () => 2000,
    sizeAtIndex: () => 90,
    elementAtIndex: (index: number) => {
      measured.push(index);
      const top = tops[index];
      if (top === undefined) return undefined;
      return { getBoundingClientRect: () => ({ top, bottom: top + 90 }) } as Element;
    },
  };
  const viewportRect = vi.fn(() => ({ top: 50 }));
  const viewport = {
    clientHeight: 600,
    getBoundingClientRect: viewportRect,
  } as unknown as HTMLElement;
  const unread = updateUnreadMessages(undefined, [message("old")]);
  expect(countUnreadRowsBelow(unread, rows, state, viewport, 100)).toBe(0);
  expect(measured).toEqual([]);
  expect(viewportRect).not.toHaveBeenCalled();

  updateUnreadMessages(unread, [message("seen"), message("below"), message("unmounted")]);
  expect(countUnreadRowsBelow(unread, rows, state, viewport, 100)).toBe(2);
  expect(measured).toEqual([1, 2, 3]);
  expect([...unread.unread]).toEqual(["below", "unmounted"]);
});
