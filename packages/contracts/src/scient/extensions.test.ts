import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { DiscoverEntry } from "./extensions.ts";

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
