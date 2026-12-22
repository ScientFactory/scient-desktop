import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import { MarkdownPersistenceRegistry } from "../persistence/markdownPersistenceRegistry";
import { createTestCheckpointStore } from "../persistence/markdownDraftCheckpointTestkit";
import { leaseSharesHistory } from "./sharedHistoryLease";

describe("leaseSharesHistory", () => {
  it("is true for a current lease and false once any shared-history member is missing", () => {
    const registry = new MarkdownPersistenceRegistry({
      checkpointStore: createTestCheckpointStore(),
      createTransport: () => ({
        write: async () => ({ revision: "next" }),
        read: async () => ({ source: "text", revision: "initial" }),
        classifyFailure: () => "terminal",
        subscribe: () => () => {},
        project: () => {},
      }),
    });
    const lease = registry.acquire(
      { environmentId: EnvironmentId.make("shared-history"), cwd: "/w", relativePath: "a.md" },
      {
        relativePath: "a.md",
        contents: "text",
        revision: "initial",
        byteLength: 4,
        truncated: false,
      },
    )!;
    try {
      expect(leaseSharesHistory(lease)).toBe(true);
      for (const member of ["applyEdit", "undo", "closeHistoryGroup", "getDraftText"] as const) {
        const { [member]: _removed, ...older } = lease;
        expect(leaseSharesHistory(older as typeof lease)).toBe(false);
      }
    } finally {
      lease.release();
    }
  });
});
