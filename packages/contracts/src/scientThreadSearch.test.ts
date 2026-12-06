import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { OrchestrationSearchThreadsResult } from "./scientThreadSearch.ts";

const decodeResult = Schema.decodeUnknownSync(OrchestrationSearchThreadsResult);
const encodeResult = Schema.encodeSync(OrchestrationSearchThreadsResult);
const legacyMatch = {
  threadId: "unscoped-thread",
  projectId: null,
  source: "user",
  snippet: "x".repeat(240),
  messageCreatedAt: null,
};

describe("Scient nullable thread search contracts", () => {
  it("round-trips nullable history and project-scoped matches without changing their wire fields", () => {
    const wire = {
      matches: [
        legacyMatch,
        {
          threadId: "scoped-thread",
          projectId: "project-1",
          source: "assistant",
          snippet: "",
          messageCreatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    };
    const encoded = encodeResult(decodeResult(wire));
    expect(encoded).toEqual(wire);
    expect(Object.keys(encoded.matches[0]!)).toEqual([
      "threadId",
      "projectId",
      "source",
      "snippet",
      "messageCreatedAt",
    ]);
    expect(encodeResult(decodeResult({ matches: [] }))).toEqual({ matches: [] });
  });
});
