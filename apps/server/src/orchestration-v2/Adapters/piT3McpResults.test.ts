// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodeURL from "node:url";
import * as NodeVM from "node:vm";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { makePiMcpExtensionSource } from "@t3tools/provider-pi/testing";
import { buildPiRuntimeGuidance } from "../../provider/PiDriverComposition.ts";
import { SCIENT_ORCHESTRATION_INSTRUCTIONS } from "../../provider/ScientProviderInstructions.ts";

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
type Tool = {
  name: string;
  execute: (
    id: string,
    args: unknown,
  ) => Promise<{
    content: Content[];
    structuredContent: unknown;
    details: { server: string; tool: string; isError: boolean };
    isError?: boolean;
  }>;
};
type ToolHook = (
  event: { toolName: string; input: unknown },
  context: { cwd: string; hasUI: boolean; ui: { confirm: () => Promise<boolean> } },
) => Promise<unknown>;
type ExtensionHook = (event: unknown, context?: unknown) => unknown;

/** Only Pi's extension API and the MCP HTTP peer are substituted. */
async function loadBridge(result: unknown, mode = "full-access", cwd = process.cwd()) {
  const tools = new Map<string, Tool>();
  let hook: ToolHook | undefined;
  let extension = makePiMcpExtensionSource(SCIENT_ORCHESTRATION_INSTRUCTIONS);
  for (const declaration of [
    'import { stripFrontmatter, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";',
    'import * as NodeCrypto from "node:crypto";',
    'import * as NodeFSP from "node:fs/promises";',
    'import * as NodeOS from "node:os";',
    'import * as NodePath from "node:path";',
    'import * as NodeURL from "node:url";',
    'import { Type } from "typebox";',
  ]) {
    expect(extension.split(declaration)).toHaveLength(2);
    extension = extension.replace(declaration, "");
  }
  const source = NodeModule.stripTypeScriptTypes(
    extension.replace("export default async function", "async function"),
  );
  const runtimeGuidance = buildPiRuntimeGuidance(new Set(["preview"]));
  await NodeVM.runInNewContext(`${source}\nt3McpExtension(pi)`, {
    AbortSignal,
    TextDecoder,
    TextEncoder,
    NodeCrypto,
    NodeFSP,
    NodeOS,
    NodePath,
    NodeURL,
    stripFrontmatter: () => {
      throw new Error("The MCP result fixture must not read native skill files.");
    },
    Type: { Unsafe: (schema: unknown) => schema },
    process: {
      env: {
        T3_MCP_URL: "http://127.0.0.1/mcp",
        T3_MCP_BEARER_TOKEN: "synthetic",
        T3_PI_RUNTIME_MODE: mode,
        PI_RUNTIME_GUIDANCE: runtimeGuidance,
      },
      platform: NodePath.sep === "\\" ? "win32" : "posix",
      cwd: () => cwd,
    },
    pi: {
      on: (name: string, handler: ExtensionHook) => {
        if (name === "tool_call")
          hook = (event, context) => Promise.resolve(handler(event, context));
      },
      registerCommand: () => undefined,
      registerTool: (tool: Tool) => tools.set(tool.name, tool),
      getAllTools: () =>
        ["edit", "bash"].map((name) => ({
          name,
          sourceInfo: { source: "builtin", path: `builtin:${name}` },
        })),
    },
    fetch: async (_url: unknown, init: RequestInit) => {
      const request = JSON.parse(String(init.body)) as { id: number; method: string };
      if (request.method === "notifications/initialized")
        return new Response(null, { status: 202 });
      const response =
        request.method === "initialize"
          ? { protocolVersion: "2025-06-18" }
          : request.method === "tools/list"
            ? {
                tools: [
                  { name: "scient_fixture", inputSchema: { type: "object" } },
                  { name: "preview_status", inputSchema: { type: "object" } },
                ],
              }
            : result;
      return Response.json({ jsonrpc: "2.0", id: request.id, result: response });
    },
  });
  const tool = tools.get("scient_fixture");
  if (!tool || !hook)
    throw new Error("Native bridge did not register its tool and permission hook.");
  expect([...tools.keys()]).toEqual(["scient_fixture", "preview_status"]);
  return { execute: () => tool.execute("call-1", {}), hook };
}

describe("native Pi MCP result fidelity", () => {
  it.each(
    [
      {
        type: "resource_link",
        uri: "file:///fixture/report.pdf",
        name: "report.pdf",
        description: "Synthetic report",
      },
      {
        type: "resource",
        resource: {
          uri: "fixture://report",
          mimeType: "text/plain",
          text: "Synthetic resource text",
        },
      },
      {
        type: "resource",
        resource: { uri: "fixture://binary", mimeType: "application/pdf", blob: "cGRm" },
      },
    ].map((block) => ({
      caseTitle: `exposes ${block.type} resource information without binary model content`,
      block,
    })),
  )("$caseTitle", async ({ block }) => {
    const result = { content: [block] };
    const bridge = await loadBridge(result);
    const actual = await bridge.execute();
    expect(actual.content).toHaveLength(1);
    const text = actual.content[0];
    expect(text?.type).toBe("text");
    if (text?.type !== "text") throw new Error("Resource information must reach the model");
    expect(text.text).toContain(block.uri ?? block.resource?.uri);
    if (block.name) expect(text.text).toContain(block.name);
    if (block.resource?.text) expect(text.text).toContain(block.resource.text);
    if (block.resource?.blob) expect(text.text).not.toContain(block.resource.blob);
  });

  it("keeps mixed text, images and bounded resource text without duplicating structured snapshots", async () => {
    const text = { type: "text", text: "Useful summary" };
    const image = { type: "image", data: "cG5n", mimeType: "image/png" };
    const result = {
      content: [
        text,
        image,
        { type: "resource", resource: { uri: "fixture://large", text: "x".repeat(50_000) } },
        { type: "resource_link", uri: "fixture://overflow", name: "overflow" },
      ],
      structuredContent: { snapshot: "snapshot-must-not-be-duplicated" },
    };
    const actual = await (await loadBridge(result)).execute();
    expect(actual.content).toHaveLength(3);
    const resource = actual.content[2];
    if (resource?.type !== "text") throw new Error("Expected bounded resource text");
    expect(resource.text).toContain("fixture://large");
    expect(resource.text.length).toBeLessThanOrEqual(12_000);
    expect(resource.text).not.toContain(result.structuredContent.snapshot);
  });

  it("renders structured-only MCP results once", async () => {
    const result = { content: [], structuredContent: { answer: "ready" } };
    const bridge = await loadBridge(result);
    expect((await bridge.execute()).content).toEqual([
      { type: "text", text: JSON.stringify(result.structuredContent) },
    ]);
  });

  it.each(
    (
      [
        ["approval-required", "edit", true, false, true],
        ["auto-accept-edits", "edit", true, false, false],
        ["auto-accept-edits", "bash", true, false, true],
        ["auto-accept-edits", "scient_fixture", true, true, false],
        ["approval-required", "bash", false, true, true],
        ["full-access", "bash", false, false, false],
      ] as const
    ).map(([mode, toolName, hasUI, accepted, blocked]) => ({
      caseTitle: `${mode} enforces native ${toolName} permission with UI=${hasUI} and accepted=${accepted}`,
      mode,
      toolName,
      hasUI,
      accepted,
      blocked,
    })),
  )("$caseTitle", async ({ mode, toolName, hasUI, accepted, blocked }) => {
    // Auto-accepted edits must land on a real file inside the workspace.
    const cwd = await NodeFSP.realpath(
      await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-")),
    );
    await NodeFSP.writeFile(NodePath.join(cwd, "fixture.txt"), "fixture");
    const bridge = await loadBridge({}, mode, cwd);
    let confirmations = 0;
    const decision = await bridge.hook(
      { toolName, input: { command: "fixture", path: "fixture.txt" } },
      {
        cwd,
        hasUI,
        ui: {
          confirm: async () => {
            confirmations++;
            return accepted;
          },
        },
      },
    );
    await NodeFSP.rm(cwd, { recursive: true, force: true });
    expect(decision !== undefined).toBe(blocked);
    if (!hasUI) expect(confirmations).toBe(0);
  });
});
