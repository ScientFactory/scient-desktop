import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { ProjectId } from "../baseSchemas.ts";
import {
  ConnectorId,
  DiscoverEntry,
  isConnectorAvailableIn,
  resolveConnectorReference,
} from "./extensions.ts";

const decodeDiscover = Schema.decodeUnknownSync(DiscoverEntry);
const isDiscover = Schema.is(DiscoverEntry);

describe("curated setup metadata", () => {
  it("retains key and address requirements across decoding and rejects unknown strategies", () => {
    const entry = {
      name: "scient.curated/lab",
      version: "1",
      categories: ["biology"],
      remotes: [],
      installable: true,
      hosting: "Official",
      paidPlan: true,
      beta: true,
      accountRequired: true,
      apiKey: {
        strategy: "header",
        headerName: "X-API-Key",
        fieldLabel: "Lab key",
        helpUrl: "https://example.com/keys",
      },
      address: {
        urlTemplate: "https://<tenant>.mcp.example.com/mcp",
        fieldLabel: "Lab address",
        placeholder: "https://lab.mcp.example.com/mcp",
      },
    };
    expect(decodeDiscover(entry)).toEqual(entry);
    expect(isDiscover({ ...entry, apiKey: { ...entry.apiKey, strategy: "query" } })).toBe(false);
  });
});

describe("connector accounts", () => {
  const projectA = ProjectId.make("project-a");
  const projectB = ProjectId.make("project-b");

  it("withholds a connection from a project that chose another, whatever its availability", () => {
    const everywhere = { availability: { type: "all-projects" as const } };
    expect(isConnectorAvailableIn(everywhere, projectA)).toBe(true);
    expect(isConnectorAvailableIn({ ...everywhere, withheldIn: [projectA] }, projectA)).toBe(false);
    expect(isConnectorAvailableIn({ ...everywhere, withheldIn: [projectA] }, projectB)).toBe(true);
    const limited = { availability: { type: "projects" as const, projectIds: [projectA] } };
    expect(isConnectorAvailableIn(limited, projectA)).toBe(true);
    expect(isConnectorAvailableIn(limited, null)).toBe(false);
  });

  it("finds a connection by id or server name, and refuses a name several share", () => {
    const url = "https://mail.example.com/mcp";
    const personal = {
      connectorId: ConnectorId.make("con_personal1"),
      serverName: "mail",
      displayName: "Mail",
      url,
    };
    const work = {
      connectorId: ConnectorId.make("con_work00001"),
      serverName: "mail-work",
      displayName: "Mail",
      url,
      accountLabel: "Work",
    };
    const connectors = [personal, work];
    expect(resolveConnectorReference(connectors, "mail")).toEqual({
      type: "found",
      connector: personal,
    });
    expect(resolveConnectorReference(connectors, "con_work00001")).toEqual({
      type: "found",
      connector: work,
    });
    expect(resolveConnectorReference(connectors, "MAIL work")).toEqual({
      type: "found",
      connector: work,
    });
    expect(resolveConnectorReference(connectors, "Mail")).toEqual({
      type: "ambiguous",
      candidates: connectors,
    });
    expect(resolveConnectorReference(connectors, url).type).toBe("ambiguous");
    expect(resolveConnectorReference(connectors, "Calendar")).toEqual({ type: "none" });
  });
});
