import { describe, expect, it } from "vite-plus/test";

import { findPrecedingCompletedAssistantMessageId } from "./forkCheckpointMessages";

describe("findPrecedingCompletedAssistantMessageId", () => {
  it("uses the terminal completed response before the selected user message", () => {
    const result = findPrecedingCompletedAssistantMessageId({
      timelineEntries: [
        {
          id: "assistant-commentary-entry",
          kind: "message",
          createdAt: "2026-01-01T00:00:01Z",
          message: {
            id: "assistant-commentary" as never,
            role: "assistant",
            text: "Interim",
            runId: "turn-1" as never,
            createdAt: "2026-01-01T00:00:01Z",
            updatedAt: "2026-01-01T00:00:01Z",
            streaming: false,
          },
        },
        {
          id: "assistant-final-entry",
          kind: "message",
          createdAt: "2026-01-01T00:00:02Z",
          message: {
            id: "assistant-final" as never,
            role: "assistant",
            text: "Final",
            runId: "turn-1" as never,
            createdAt: "2026-01-01T00:00:02Z",
            updatedAt: "2026-01-01T00:00:02Z",
            streaming: false,
          },
        },
        {
          id: "selected-user-entry",
          kind: "message",
          createdAt: "2026-01-01T00:00:03Z",
          message: {
            id: "selected-user" as never,
            role: "user",
            text: "Fork this",
            runId: null,
            createdAt: "2026-01-01T00:00:03Z",
            updatedAt: "2026-01-01T00:00:03Z",
            streaming: false,
          },
        },
      ],
      sourceUserMessageId: "selected-user" as never,
    });

    expect(result).toBe("assistant-final");
  });
});
