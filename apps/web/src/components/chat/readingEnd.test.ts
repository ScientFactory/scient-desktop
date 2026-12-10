import { describe, expect, it } from "vite-plus/test";
import { MessageId, RunId } from "@t3tools/contracts";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import { shouldFollowArrivedPrompt } from "./readerScrollPolicy";
import { followLimitIndex } from "./useBoundedAnswerFollow";

describe("followLimitIndex", () => {
  const at = "2026-10-29T00:00:00Z";
  const message = (
    id: string,
    role: "user" | "assistant",
    text: string,
    streaming = false,
  ): MessagesTimelineRow => ({
    kind: "message",
    id,
    createdAt: at,
    message: {
      id: MessageId.make(id),
      runId: RunId.make("run"),
      role,
      text,
      createdAt: at,
      updatedAt: at,
      streaming,
    },
    showAssistantMeta: false,
    showAssistantCopyButton: false,
    assistantCopyStreaming: false,
  });
  const work = (id: string, expanded: boolean): MessagesTimelineRow => ({
    kind: "work-toggle",
    id,
    createdAt: at,
    groupId: id,
    hiddenCount: 3,
    expanded,
    summary: "Ran 3 commands",
    summaryKind: "command",
    hasFailure: false,
  });
  const answer = `## Result\n\n${"A real answer. ".repeat(30)}`;
  const limit = (rows: MessagesTimelineRow[], passed: string[] = []) =>
    rows[followLimitIndex(rows, 0, rows.length - 1, new Set(passed))]?.id ?? null;

  it("passes work, thinking and finished short notes; stops at what the reader reads", () => {
    const prompt = message("prompt", "user", "Check the logs");
    // Work and progress notes are watched, not read.
    expect(
      limit([prompt, work("tools", false), message("note", "assistant", "Checking the logs.")]),
    ).toBeNull();
    // A note still arriving, a real answer, and work the reader opened are read.
    expect(limit([prompt, work("tools", false), message("live", "assistant", "Che", true)])).toBe(
      "live",
    );
    expect(
      limit([prompt, message("note", "assistant", "Ok."), message("answer", "assistant", answer)]),
    ).toBe("answer");
    expect(limit([prompt, work("opened", true), message("note", "assistant", "Ok.")])).toBe(
      "opened",
    );
  });

  it("lets the reader's scrolling past a finished answer release it, but never a streaming one", () => {
    const prompt = message("prompt", "user", "Check the logs");
    const rows = [prompt, message("answer", "assistant", answer), work("tools", false)];
    expect(limit(rows, ["answer"])).toBeNull();
    const streaming = [prompt, message("answer", "assistant", answer, true)];
    expect(limit(streaming, ["answer"])).toBe("answer");
  });
});

describe("shouldFollowArrivedPrompt", () => {
  const previous = { threadKey: "thread", id: "p1", delivered: false };
  const arrived = {
    previous,
    threadKey: "thread",
    latestPromptId: "p2",
    delivered: false,
    readerAtEnd: true,
  };

  it("follows a new prompt from anywhere while the reader is at the end", () => {
    expect(shouldFollowArrivedPrompt(arrived)).toBe(true);
    expect(shouldFollowArrivedPrompt({ ...arrived, delivered: true })).toBe(true);
  });

  it("follows a prompt already listed here once V2 reports it delivered from the queue", () => {
    // Sent from this window and shown before its receipt said it was queued.
    const listed = { ...arrived, previous: { ...previous, id: "p2" } };
    expect(shouldFollowArrivedPrompt({ ...listed, delivered: true })).toBe(true);
    // Nothing new arrived.
    expect(shouldFollowArrivedPrompt(listed)).toBe(false);
    expect(
      shouldFollowArrivedPrompt({
        ...listed,
        delivered: true,
        previous: { ...previous, id: "p2", delivered: true },
      }),
    ).toBe(false);
  });

  it("leaves readers away from the end, thread changes and a thread's first listing alone", () => {
    expect(shouldFollowArrivedPrompt({ ...arrived, readerAtEnd: false })).toBe(false);
    expect(shouldFollowArrivedPrompt({ ...arrived, threadKey: "other" })).toBe(false);
    expect(shouldFollowArrivedPrompt({ ...arrived, previous: null })).toBe(false);
    expect(shouldFollowArrivedPrompt({ ...arrived, previous: { ...previous, id: null } })).toBe(
      false,
    );
  });
});
