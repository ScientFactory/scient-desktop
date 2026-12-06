import { ThreadId, type DiscoveredLocalServer } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { groupPreviewServers, localUrlKey, mergeServers } from "./useDiscoveredLocalServers";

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

describe("mergeServers", () => {
  it("enriches a configured entry with live process metadata when scanner sees it", () => {
    const result = mergeServers({
      scanner: [scannerServer({ port: 5173, processName: "node", pid: 9999 })],
      configuredUrls: ["http://localhost:5173"],
    });
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      port: 5173,
      source: "configured",
      processName: "node",
      pid: 9999,
    });
  });

  it.each(["127.0.0.1"])(
    "matches configured loopback alias %s to a live localhost server",
    (host) => {
      const result = mergeServers({
        scanner: [
          scannerServer({ requestedUrl: `http://localhost:5173/dashboard?mode=test#results` }),
        ],
        configuredUrls: [`http://${host}:5173/dashboard?mode=test#results`],
      });
      expect(result).toHaveLength(1);
      expect(result[0]?.source).toBe("configured");
      expect(result[0]?.requestedUrl).toBe("http://localhost:5173/dashboard?mode=test#results");
    },
  );

  it("dedupes loopback host aliases", () => {
    const result = mergeServers({
      scanner: [scannerServer({ host: "localhost", port: 5173 })],
      configuredUrls: ["http://127.0.0.1:5173"],
    });
    expect(result).toHaveLength(1);
    expect(localUrlKey("http://[::1]:5173/path")).toBe("loopback:5173");
  });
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

  it("does not suggest the environment backend as a browser target", () => {
    const environmentBackend = {
      ...scannerServer({ port: 3773 }),
      source: "scanner" as const,
      terminal: { threadId: ThreadId.make("thread-current"), terminalId: "terminal-1" },
    };
    const other = { ...scannerServer({ port: 9000 }), source: "scanner" as const };

    const result = groupPreviewServers({
      servers: [environmentBackend, other],
      threadId: "thread-current",
      environmentHttpBaseUrl: "http://localhost:3773",
    });

    expect(result.relevant).toEqual([]);
    expect(result.other.map((server) => server.port)).toEqual([9000]);
  });

  it("keeps an explicitly configured environment endpoint visible", () => {
    const configuredBackend = mergeServers({
      scanner: [scannerServer({ port: 3773 })],
      configuredUrls: ["http://localhost:3773"],
    })[0]!;

    const result = groupPreviewServers({
      servers: [configuredBackend],
      threadId: "thread-current",
      environmentHttpBaseUrl: "http://localhost:3773",
    });

    expect(result.relevant.map((server) => server.port)).toEqual([3773]);
    expect(result.other).toEqual([]);
  });
});
