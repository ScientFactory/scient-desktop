import { expect, it } from "@effect/vitest";

import * as McpInvocationContext from "./McpInvocationContext.ts";

// Unknown capability names from a provider never become grants.
it("decodes only capabilities declared by the Scient MCP host", () => {
  expect(
    McpInvocationContext.toMcpCapabilities(
      new Set(["preview", "threads:read", "provider:future-capability"]),
    ),
  ).toEqual(new Set(["preview", "threads:read"]));
});
