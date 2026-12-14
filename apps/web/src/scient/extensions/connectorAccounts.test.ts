import { ConnectorId, type ConnectorSummary, ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import {
  accountName,
  addOptions,
  anotherAccountRemote,
  canAddAnotherAccount,
  sameServiceConnections,
} from "./connectorAccounts";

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
  it("offers it for hosted services that sign in with an account", () => {
    expect(canAddAnotherAccount(base)).toBe(true);
    expect(canAddAnotherAccount(connection({ source: { type: "url" } }))).toBe(true);
    expect(
      canAddAnotherAccount(
        connection({ auth: { type: "credential", strategy: "bearer", storage: "owned" } }),
      ),
    ).toBe(true);
  });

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

  it("includes the connection itself before the list has it", () => {
    expect(sameServiceConnections(base, [])).toEqual([base]);
  });
});

describe("accountName", () => {
  it("prefers the account's own name", () => {
    expect(accountName(base)).toBe("Gmail");
    expect(accountName(connection({ accountLabel: "Personal" }))).toBe("Personal");
  });
});

describe("addOptions", () => {
  it("sends only what was chosen", () => {
    expect(addOptions({ projectId: null })).toEqual({});
    expect(addOptions({ projectId: null, accountLabel: "   " })).toEqual({});
    expect(addOptions({ projectId: ProjectId.make("p1"), accountLabel: " Work " })).toEqual({
      projectId: "p1",
      accountLabel: "Work",
    });
  });
});

describe("anotherAccountRemote", () => {
  it("starts on the address the first account uses", () => {
    const entry = {
      remotes: [
        { type: "streamable-http", url: "https://a.example.com/mcp" },
        { type: "streamable-http", url: base.url },
      ],
    } as never;
    expect(anotherAccountRemote(entry, base)).toBe(base.url);
    expect(anotherAccountRemote(null, base)).toBe(base.url);
  });
});
