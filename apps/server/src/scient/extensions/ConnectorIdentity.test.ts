import {
  type McpHttpTransport,
  McpServerName,
  type ResolvedMcpServer,
} from "@t3tools/contracts/agentTools";
import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { connectorRecordIdentity, settingsServerIdentity } from "./ConnectorIdentity.ts";
import { ConnectorRecord } from "./connectors/ConnectorStateStore.ts";

const decodeRecord = Schema.decodeUnknownSync(ConnectorRecord);
const connector = (
  url: string,
  auth: unknown = { type: "none" },
  name = "service",
  headers?: unknown,
) =>
  connectorRecordIdentity(
    decodeRecord({
      connectorId: `con_${name}00000000`,
      serverName: name,
      displayName: name,
      url,
      source: { type: "url" },
      auth,
      headers,
      status: "connected",
      enabled: true,
      availability: { type: "all-projects" },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    }),
  );

const settings = (transport: ResolvedMcpServer["transport"]) =>
  settingsServerIdentity({ name: McpServerName.make("settings"), transport });
const http = (url: string, headers: McpHttpTransport["headers"] = []) =>
  settings({ type: "http", url, headers });

const bound = (credentialRef: string) => ({
  type: "credential",
  strategy: "bearer",
  storage: "bound",
  credentialRef,
});

describe("ConnectorIdentity", () => {
  it("matches the same unauthenticated endpoint across settings servers and connectors", () => {
    const deepwiki = connector("https://mcp.deepwiki.com/mcp");
    expect(deepwiki).toBeDefined();
    expect(http("HTTPS://MCP.DeepWiki.com:443/mcp")).toBe(deepwiki);
    // Path and query can select another service or tenant.
    expect(http("https://mcp.deepwiki.com/mcp/")).not.toBe(deepwiki);
    expect(http("https://mcp.deepwiki.com/mcp?tenant=two")).not.toBe(deepwiki);
    expect(http("https://mcp.deepwiki.com:8443/mcp")).not.toBe(deepwiki);
  });

  it("proves no equivalence for an account it cannot compare", () => {
    expect(
      http("https://mcp.example.com/mcp", [{ name: "X-Tenant", value: "two", sensitive: false }]),
    ).toBe(undefined);
    expect(http("https://user:secret@mcp.example.com/mcp")).toBe(undefined);
    // A connector's own headers can name a tenant too, or it would be left out as a double.
    expect(
      connector("https://mcp.example.com/mcp", { type: "none" }, "service", {
        ref: "connector-1",
        names: [{ name: "x-tenant", secret: false }],
      }),
    ).toBe(undefined);
    expect(settings({ type: "stdio", command: "npx", args: ["server"], env: [] })).toBe(undefined);
    expect(connector("https://mcp.example.com/mcp", { type: "oauth", usesOwnClient: false })).toBe(
      undefined,
    );
  });

  it("matches connectors only when they use the same credential", () => {
    const url = "https://mcp.example.com/mcp";
    const identity = connector(url, bound("secret:a"));
    expect(identity).toBeDefined();
    expect(connector(url, bound("secret:a"), "second")).toBe(identity);
    expect(connector(url, bound("secret:b"))).not.toBe(identity);
    expect(connector(url)).not.toBe(identity);
  });
});
