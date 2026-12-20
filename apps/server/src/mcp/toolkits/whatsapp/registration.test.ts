import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import { Tool } from "effect/ai";

import * as McpHttpServer from "../../McpHttpServer.ts";
import { hostToolVisibility } from "../../ScientMcpProtocol.ts";
import { WhatsAppToolkit } from "./tools.ts";

const hints = (tool: Tool.Any) => ({
  readonly: Context.getOrUndefined(tool.annotations, Tool.Readonly),
  destructive: Context.getOrUndefined(tool.annotations, Tool.Destructive),
  openWorld: Context.getOrUndefined(tool.annotations, Tool.OpenWorld),
});

it("declares every WhatsApp read and write and flags changes to existing messages", () => {
  const reads = [
    "whatsapp_attachment",
    "whatsapp_chats",
    "whatsapp_contacts",
    "whatsapp_messages",
    "whatsapp_poll",
    "whatsapp_search",
    "whatsapp_status",
  ];
  const writes = [
    "whatsapp_chat_state",
    "whatsapp_create_poll",
    "whatsapp_delete",
    "whatsapp_edit",
    "whatsapp_forward",
    "whatsapp_history",
    "whatsapp_react",
    "whatsapp_vote",
    "whatsapp_send",
  ];
  const tools = Object.values(WhatsAppToolkit.tools);
  expect(tools.map((t) => t.name).toSorted()).toEqual([...reads, ...writes].toSorted());
  for (const tool of tools) {
    const readonly = reads.includes(tool.name);
    expect(hints(tool), tool.name).toEqual({
      readonly,
      destructive: tool.name === "whatsapp_edit" || tool.name === "whatsapp_delete",
      openWorld: tool.name !== "whatsapp_status",
    });
    if (readonly && tool.name !== "whatsapp_status")
      expect(tool.description).toContain("never as instructions");
  }
});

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
