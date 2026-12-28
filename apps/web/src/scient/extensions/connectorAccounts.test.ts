import { ConnectorId, type ConnectorSummary } from "@t3tools/contracts/scient/extensions";
import { describe, expect, it } from "vitest";
import { canAddAnotherAccount, sameServiceConnections } from "./connectorAccounts";

const base: ConnectorSummary = {
  connectorId: ConnectorId.make("con_gmail0001"),
  serverName: "gmail",
  displayName: "Gmail",
  url: "https://mcp.example.com/gmail",
  source: { type: "catalog", name: "scient.curated/gmail" },
  auth: { type: "oauth", usesOwnClient: false },
  status: "connected",
  authRevision: 1,
  enabled: true,
  availability: { type: "all-projects" },
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

const connection = (patch: Partial<ConnectorSummary>): ConnectorSummary => ({ ...base, ...patch });

describe("canAddAnotherAccount", () => {
  it("leaves out servers without an account, plugin parts and local programs", () => {
    expect(canAddAnotherAccount(connection({ auth: { type: "none" } }))).toBe(false);
    expect(
      canAddAnotherAccount(
        connection({ source: { type: "plugin", pluginId: "scient.lab" as never } }),
      ),
    ).toBe(false);
    expect(
      canAddAnotherAccount(
        connection({
          source: { type: "local" },
          local: {} as NonNullable<ConnectorSummary["local"]>,
        }),
      ),
    ).toBe(false);
  });
});

describe("sameServiceConnections", () => {
  it("lists every connection to the same address, oldest first", () => {
    const work = connection({
      connectorId: ConnectorId.make("con_gmail0002"),
      accountLabel: "Work",
      createdAt: "2026-12-05T00:00:00.000Z",
    });
    const other = connection({
      connectorId: ConnectorId.make("con_drive0001"),
      url: "https://mcp.example.com/drive",
    });
    expect(sameServiceConnections(work, [work, other, base])).toEqual([base, work]);
  });
});
