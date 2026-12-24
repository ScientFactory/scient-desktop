import { RunId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { hasCommittedConversationMessages } from "./composerModelPickerFork";

const queuedRunId = RunId.make("queued-run");
const sentRunId = RunId.make("sent-run");

describe("model picker conversation history", () => {
  it("excludes held queued-only messages and historical queued presentation items", () => {
    expect(
      hasCommittedConversationMessages({
        messages: [{ runId: queuedRunId }],
        runs: [{ id: queuedRunId, status: "queued" }],
        rows: [{ item: { type: "user_message", runId: queuedRunId } }],
      }),
    ).toBe(false);
  });

  it("includes inherited history and committed items while projection messages catch up", () => {
    expect(
      hasCommittedConversationMessages({
        messages: [],
        runs: [],
        rows: [{ item: { type: "assistant_message", runId: null } }],
      }),
    ).toBe(true);
    expect(
      hasCommittedConversationMessages({ messages: [{ runId: null }], runs: [], rows: [] }),
    ).toBe(true);
  });

  it("does not mistake provider setup or reasoning for conversation messages", () => {
    expect(
      hasCommittedConversationMessages({
        messages: [],
        runs: [],
        rows: [{ item: { type: "reasoning", runId: sentRunId } }],
      }),
    ).toBe(false);
  });
});
