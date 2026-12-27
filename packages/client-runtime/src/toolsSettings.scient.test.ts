import { McpServerName, type McpServerConfig } from "@t3tools/contracts/agentTools";
import type { McpGatewayServer } from "@t3tools/contracts/provider";
import { describe, expect, it } from "vite-plus/test";

import { mcpServerNote } from "./toolsSettings.ts";

const server: McpGatewayServer = {
  name: McpServerName.make("logs"),
  summary: "https://logs.example/mcp",
  signIn: "no-sign-in",
};
const config = (headers: ReadonlyArray<{ name: string; value: string; sensitive: boolean }>) =>
  ({
    enabled: true,
    transport: { type: "http", url: "https://logs.example/mcp", headers: [...headers] },
  }) satisfies McpServerConfig;

describe("mcpServerNote", () => {
  it("doesn't say a server needs no sign-in when T3's gateway never asked it", () => {
    const unchecked = { ...server, unavailable: "labs-off" as const };
    expect(mcpServerNote(unchecked, config([]))).toBeNull();
    // Headers come from the saved config, so that note stays true.
    const header = { name: "X-Api-Key", value: "", sensitive: true };
    expect(mcpServerNote(unchecked, config([header]))?.kind).toBe("headers");
    // Another environment that did ask still gets its answer shown.
    expect(mcpServerNote(server, config([]))?.kind).toBe("no-sign-in");
  });
});
