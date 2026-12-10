import { describe, expect, it } from "vite-plus/test";
import type * as EffectAcpSchema from "effect-acp/compat";

import {
  extractMcpToolCallIdentity,
  mergeToolCallState,
  parsePermissionRequest,
  parseSessionUpdateEvent,
} from "./runtimeModel.ts";

const args = { title: "Chart", html: "<p>A && B; C | D</p>" };
const content = [{ type: "text", text: "Rendered" }];
const command = { tool: "html_render", mode: "execute", args, exitCode: 0, inner: { content } };

function completed(
  commands: readonly unknown[],
  name = "bash",
  script = `html_render -j '${JSON.stringify(args)}'`,
) {
  return mergeToolCallState(
    {
      toolCallId: "shell",
      data: { name, rawInput: { command: script } },
    },
    {
      toolCallId: "shell",
      status: "completed",
      data: { rawOutput: { details: { toolCommands: commands } } },
    },
  );
}

it("recovers a Scient extension command's arguments and MCP output from the settled bash call", () => {
  expect(extractMcpToolCallIdentity(completed([command]))).toEqual({
    server: "t3-code",
    tool: "html_render",
    input: args,
    output: { content },
  });
});

it("uses the MCP bridge's original tool name for a shortened command", () => {
  const inner = { serverName: "scient", mcpToolName: "scient_thread_inspect", rawContent: content };
  expect(
    extractMcpToolCallIdentity(
      completed(
        [{ ...command, tool: "mcp__scient_thread_inspect", inner }],
        "bash",
        "mcp__scient_thread_inspect --thread-id example",
      ),
    ),
  ).toMatchObject({
    server: "t3-code",
    tool: "scient_thread_inspect",
    input: args,
    output: { content },
  });
});

it("keeps help, multiple dispatches, and non-bash results out of Scient's tool cards", () => {
  expect(extractMcpToolCallIdentity(completed([{ ...command, mode: "help" }]))).toBeUndefined();
  expect(extractMcpToolCallIdentity(completed([command, command]))).toBeUndefined();
  expect(extractMcpToolCallIdentity(completed([command], "read"))).toBeUndefined();
  expect(
    extractMcpToolCallIdentity({ ...completed([command]), status: "inProgress" }),
  ).toBeUndefined();
});

it.each([
  "html_render; exit 1",
  "html_render && echo ok",
  "html_render || echo failed",
  "html_render | cat",
  "html_render\nprintf diagnostic",
  'html_render --title "$(date)"',
  "html_render > render.log",
  "other_tool --arg html_render",
])("keeps the shell identity for %s", (script) => {
  expect(extractMcpToolCallIdentity(completed([command], "bash", script))).toBeUndefined();
});

it("retains the command failure when the shell exits successfully", () => {
  expect(extractMcpToolCallIdentity(completed([{ ...command, exitCode: 1 }]))).toMatchObject({
    output: { content, isError: true },
  });
});

// ACP agents see Scient's MCP server as `scient`; it is still Scient's own server.
describe("extractMcpToolCallIdentity for the `scient` server", () => {
  function toolCallFromUpdate(
    update: EffectAcpSchema.SessionNotification["update"],
  ): NonNullable<ReturnType<typeof parsePermissionRequest>["toolCall"]> {
    const parsed = parseSessionUpdateEvent({ sessionId: "session-1", update });
    const event = parsed.events.find(
      (
        candidate,
      ): candidate is Extract<(typeof parsed.events)[number], { _tag: "ToolCallUpdated" }> =>
        candidate._tag === "ToolCallUpdated",
    );
    if (event === undefined) throw new Error("expected a tool call event");
    return event.toolCall;
  }

  it("recovers Scient identity from titles naming the `scient` server", () => {
    for (const title of [
      "@scient/html_render",
      "@t3-code/html_render",
      "mcp__scient__html_render",
      'mcp__scient__html_render: {"title":"Plot"}',
      "scient/html_render",
      "html_render (scient MCP Server)",
      "html_render_scient",
    ]) {
      const toolCall = toolCallFromUpdate({
        sessionUpdate: "tool_call",
        toolCallId: "scient-1",
        kind: "other",
        title,
        status: "pending",
      });
      expect(extractMcpToolCallIdentity(toolCall), title).toEqual({
        server: "t3-code",
        tool: "html_render",
      });
    }
  });
  it("treats goose's `scient` extension as Scient's server", () => {
    const toolCall = toolCallFromUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "goose-scient-1",
      title: "Rendering a chart",
      status: "in_progress",
      _meta: { goose: { toolCall: { extensionName: "scient", toolName: "scient__html_render" } } },
    });
    expect(extractMcpToolCallIdentity(toolCall)).toEqual({
      server: "t3-code",
      tool: "html_render",
    });
  });
  it("recovers Scient identity from OMP's xd:// device write for the `scient` server", () => {
    const args = { html: "<p>Plot</p>", title: "Plot" };
    const toolCall = toolCallFromUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "omp-scient-1",
      title: "Rendering a plot",
      kind: "execute",
      status: "pending",
      rawInput: { path: "xd://mcp__scient_html_render", content: JSON.stringify(args) },
    });
    expect(extractMcpToolCallIdentity(toolCall)).toEqual({
      server: "t3-code",
      tool: "html_render",
      input: args,
    });
  });
  it("recovers Scient identity from a Hermes editor-renamed `scient` tool title", () => {
    const toolCall = toolCallFromUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "hermes-1",
      kind: "other",
      title: "mcp__editor_scient_f6129534__html_render",
      status: "pending",
      rawInput: { title: "Chart", html: "<p>hi</p>", height: 320 },
    });
    expect(extractMcpToolCallIdentity(toolCall)).toEqual({
      server: "t3-code",
      tool: "html_render",
    });
  });
  it.each(["scient", "another-server"])(
    "interprets Antigravity tool_call for %s according to its server",
    (serverName) => {
      const toolCall = toolCallFromUpdate({
        sessionUpdate: "tool_call",
        toolCallId: "call-mcp-proxy-1",
        kind: "execute",
        title: "MCP Tool tool_call",
        status: "completed",
        rawInput: {
          ServerName: serverName,
          ToolName: "tool_call",
          Arguments: {
            name: "html_render",
            arguments: { title: "Chart", html: "<p>hi</p>", height: 240 },
          },
        },
      });
      if (serverName === "another-server") {
        expect(extractMcpToolCallIdentity(toolCall)).toMatchObject({
          server: serverName,
          tool: "tool_call",
        });
        return;
      }
      expect(extractMcpToolCallIdentity(toolCall)).toEqual({
        server: "t3-code",
        tool: "html_render",
        input: { title: "Chart", html: "<p>hi</p>", height: 240 },
      });
    },
  );
});
