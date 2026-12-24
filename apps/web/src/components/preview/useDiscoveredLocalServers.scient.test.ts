import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { DiscoveredLocalServer } from "@t3tools/contracts/preview";
import { describe, expect, it } from "vite-plus/test";

import { groupPreviewServers, mergeServers } from "./useDiscoveredLocalServers";

const scannerServer = (
  overrides: Partial<DiscoveredLocalServer & { requestedUrl: string }>,
): DiscoveredLocalServer & { requestedUrl: string } => ({
  host: "localhost",
  port: 5173,
  url: "http://localhost:5173",
  requestedUrl: overrides.url ?? "http://localhost:5173",
  processName: "vite",
  pid: 1234,
  terminal: null,
  ...overrides,
});

describe("groupPreviewServers", () => {
  it("keeps configured and current-thread browser-ready servers visible", () => {
    const configured = mergeServers({
      scanner: [scannerServer({ port: 4173 })],
      configuredUrls: ["http://localhost:4173"],
    })[0]!;
    const owned = {
      ...scannerServer({ port: 5173 }),
      source: "scanner" as const,
      terminal: { threadId: ThreadId.make("thread-current"), terminalId: "terminal-1" },
    };
    const unrelated = {
      ...scannerServer({ port: 8080 }),
      source: "scanner" as const,
    };

    const result = groupPreviewServers({
      servers: [configured, owned, unrelated],
      threadId: "thread-current",
      environmentHttpBaseUrl: "http://127.0.0.1:3773",
    });

    expect(result.relevant.map((server) => server.port)).toEqual([4173, 5173]);
    expect(result.other.map((server) => server.port)).toEqual([8080]);
  });
});
