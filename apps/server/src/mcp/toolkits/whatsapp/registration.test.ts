import { expect, it } from "@effect/vitest";

import * as McpHttpServer from "../../McpHttpServer.ts";
import { hostToolVisibility } from "../../ScientMcpProtocol.ts";
import { WhatsAppToolkit } from "./tools.ts";

it("lists the WhatsApp tools only to sessions holding the whatsapp grant", () => {
  const visibility = hostToolVisibility(
    McpHttpServer.hostMcpTools,
    McpHttpServer.hostMcpToolGrants,
  );
  for (const tool of Object.values(WhatsAppToolkit.tools)) {
    expect(visibility.owns(tool.name)).toBe(true);
    expect(visibility.listed(tool.name, new Set(["orchestration"]))).toBe(false);
    expect(visibility.listed(tool.name, new Set(["whatsapp"]))).toBe(true);
  }
});
