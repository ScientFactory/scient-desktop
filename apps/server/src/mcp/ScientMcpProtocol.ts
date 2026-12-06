import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { McpProtocol, type Tool } from "effect/ai";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";

import { scientAgentToolCopy } from "../provider/ScientAgentCopy.ts";
import { AgentInvocationContext } from "../scient/operations/AgentInvocationContext.ts";
import { listAvailableScientOperations } from "../scient/operations/AgentOperationDispatcher.ts";
import { WorkspaceBindingResolver } from "../scient/projectScope/WorkspaceBindingResolver.ts";
import { scientOperationCatalog } from "./ScientOperationCatalog.ts";
import {
  McpInvocationContext,
  type McpCapability,
  type McpInvocationScope,
} from "./McpInvocationContext.ts";
import { scientInvocationForMcp } from "./ScientMcpInvocation.ts";
import { outsideCall, withProjectInput } from "./toolkits/sources/outside.ts";

class ScientToolList extends RpcMiddleware.Service<ScientToolList>()("scient/mcp/ToolList") {}
class ScientGreeting extends RpcMiddleware.Service<ScientGreeting>()("scient/mcp/Greeting") {}

/** Build a truthful one-line MCP server greeting naming only this session's granted domains. */
export function scientMcpInstructions(capabilities: ReadonlySet<McpCapability>): string {
  const domains: Array<string> = [];
  if (capabilities.has("sources:read") || capabilities.has("sources:write"))
    domains.push("papers and sources");
  if (capabilities.has("compute")) domains.push("Compute and notebooks");
  if (capabilities.has("documents:build")) domains.push("documents, PDF builds and Overleaf");
  if (capabilities.has("preview")) domains.push("browser preview");
  if (capabilities.has("device")) domains.push("devices");
  if (capabilities.has("whatsapp")) domains.push("WhatsApp");
  if (capabilities.has("skills:read") || capabilities.has("skills:write")) domains.push("skills");
  if (capabilities.has("accounts")) domains.push("connectors and accounts");
  if (capabilities.has("transcription")) domains.push("transcription");
  if (capabilities.has("orchestration") || capabilities.has("threads:read"))
    domains.push("projects, threads and delegation");
  if (
    capabilities.has("pull-requests") ||
    capabilities.has("issues") ||
    capabilities.has("worktree")
  )
    domains.push("pull requests, issues and worktrees");
  return domains.length === 0
    ? "Scient workspace tools."
    : `Scient workspace tools: ${domains.join(", ")}.`;
}
// The adapter owns the dated wire schema. Inspect only the fields needed for
// filtering; do not replace its plain result with the public authoring model.
const isToolListResult = Schema.is(
  Schema.Struct({
    tools: Schema.Array(Schema.Struct({ name: Schema.String })),
  }),
);

/** Host tools keep their own handlers and admission. Declare their actual Tool
 * objects at composition, never infer ownership from an unrecognized name.
 * `gated` lists host tools whose every call needs one grant; the list hides them
 * without it. Call-time checks still decide. */
export function hostToolVisibility(
  hostTools: ReadonlyArray<Tool.Any>,
  gated: Partial<Record<McpCapability, ReadonlyArray<Tool.Any>>>,
) {
  const hostNames = new Set<string>();
  for (const tool of hostTools) {
    if (hostNames.has(tool.name) || scientOperationCatalog.forTool(tool.name))
      throw new Error(`Ambiguous MCP tool ownership: ${tool.name}`);
    hostNames.add(tool.name);
  }
  const requiredGrant = new Map<string, McpCapability>();
  for (const [capability, tools] of Object.entries(gated) as Array<
    [McpCapability, ReadonlyArray<Tool.Any>]
  >) {
    for (const tool of tools) {
      if (!hostNames.has(tool.name))
        throw new Error(`MCP gated tool is not declared as a host tool: ${tool.name}`);
      requiredGrant.set(tool.name, capability);
    }
  }
  return {
    owns: (name: string) => hostNames.has(name),
    listed: (name: string, capabilities: ReadonlySet<McpCapability>) => {
      const grant = requiredGrant.get(name);
      return grant === undefined || capabilities.has(grant);
    },
  };
}

/** Operation discovery shares authorization and workspace binding with tool execution. */
export const discoverScientMcpOperationIds = Effect.fn("ScientMcpProtocol.discoverOperations")(
  function* (scope: McpInvocationScope) {
    if (scope.thread === undefined) return new Set<string>();
    const invocation = scientInvocationForMcp({ ...scope, thread: scope.thread });
    const available = yield* listAvailableScientOperations().pipe(
      Effect.provideService(AgentInvocationContext, invocation),
    );
    return new Set<string>(available.map((operation) => operation.id));
  },
);

/** Memoize pure tool copy transforms keyed by the projected MCP tool object.
 * Effect's makeToolProjector memoizes per registered tool and protocol version,
 * so WeakMap entries stay pure, leak-free, and auto-invalidate on catalog changes. */
export function makeScientToolCopyCache(transform: <T>(tool: T) => T = scientAgentToolCopy) {
  const standardCopyCache = new WeakMap<object, unknown>();
  const outsideCopyCache = new WeakMap<object, unknown>();
  return <T extends { readonly name: string }>(tool: T, isOutside: boolean): T => {
    const cache = isOutside ? outsideCopyCache : standardCopyCache;
    const cached = cache.get(tool);
    if (cached !== undefined) return cached as T;
    const copied = transform(isOutside ? withProjectInput(tool) : tool);
    cache.set(tool, copied);
    return copied;
  };
}

export function makeScientToolListLayer(
  hostTools: ReadonlyArray<Tool.Any> = [],
  gated: Partial<Record<McpCapability, ReadonlyArray<Tool.Any>>> = {},
) {
  const host = hostToolVisibility(hostTools, gated);
  const copyTool = makeScientToolCopyCache();
  const toolListLayer = Layer.effect(
    ScientToolList,
    Effect.gen(function* () {
      const resolver = yield* WorkspaceBindingResolver;
      return ScientToolList.of((effect) =>
        Effect.gen(function* () {
          const result = yield* effect;
          if (!isToolListResult(result))
            return yield* Effect.die(new Error("Expected the registered ListTools result."));
          const listed = result;
          const mcpInvocation = yield* Effect.withFiber((fiber) =>
            Effect.succeed(Context.getUnsafe(fiber.context, McpInvocationContext)),
          );
          const ids = yield* discoverScientMcpOperationIds(mcpInvocation).pipe(
            Effect.provideService(WorkspaceBindingResolver, resolver),
          );
          for (const tool of listed.tools) {
            if (!scientOperationCatalog.forTool(tool.name) && !host.owns(tool.name))
              return yield* Effect.die(new Error(`Undeclared MCP tool ownership: ${tool.name}`));
          }
          // An outside client lists the tools it may call, each with its projectId input.
          const outside = (name: string) => {
            const operation = scientOperationCatalog.forTool(name);
            const call =
              operation === undefined ? undefined : outsideCall(mcpInvocation, name, operation);
            return call !== undefined && "grants" in call;
          };
          // Upstream tool text is renamed here, at the one listing every agent reads.
          const filtered = {
            ...listed,
            tools: listed.tools
              .filter((tool) => {
                const operation = scientOperationCatalog.forTool(tool.name);
                return operation === undefined
                  ? host.listed(tool.name, mcpInvocation.capabilities)
                  : ids.has(operation.id) || outside(tool.name);
              })
              .map((tool) => copyTool(tool, outside(tool.name))),
          };
          // RPC middleware erases the handler success type to an opaque marker.
          // This middleware is attached only to ListTools, checked above, and returns
          // the same schema. No request, error, or protocol payload is widened.
          return filtered as unknown as RpcMiddleware.SuccessValue;
        }),
      );
    }),
  );
  const greetingLayer = Layer.succeed(
    ScientGreeting,
    ScientGreeting.of((effect) =>
      Effect.gen(function* () {
        const result = yield* effect;
        if (result === null || typeof result !== "object") return result;
        const mcpInvocation = yield* Effect.withFiber((fiber) =>
          Effect.succeed(Context.getUnsafe(fiber.context, McpInvocationContext)),
        );
        return {
          ...(result as unknown as Record<string, unknown>),
          instructions: scientMcpInstructions(mcpInvocation.capabilities),
        } as unknown as RpcMiddleware.SuccessValue;
      }),
    ),
  );
  return Layer.mergeAll(toolListLayer, greetingLayer);
}

/** Preserve Effect's protocol and add request-scoped tool discovery and session greeting. */
function withScientToolList(protocol: McpProtocol.ProtocolAdapter): McpProtocol.ProtocolAdapter {
  const listTools = protocol.clientRpcs.requests.get("tools/list");
  if (!listTools) throw new Error("The selected MCP protocol has no tool discovery RPC.");
  const greetingRpc =
    protocol.clientRpcs.requests.get("initialize") ??
    protocol.clientRpcs.requests.get("server/discover");
  let clientRpcs = RpcGroup.make(...protocol.clientRpcs.requests.values()).merge(
    RpcGroup.make(listTools).middleware(ScientToolList),
  );
  if (greetingRpc !== undefined) {
    clientRpcs = clientRpcs.merge(RpcGroup.make(greetingRpc).middleware(ScientGreeting));
  }
  return {
    ...protocol,
    // The public adapter erases the RPC union. Rebuilding from that map cannot
    // recover its generic handler union; restore only the adapter's erased shape.
    // The original RPC schemas and client middleware are retained and tested.
    clientRpcs: clientRpcs as unknown as McpProtocol.ErasedClientRpcGroup,
  };
}

export const ScientMcpProtocol = withScientToolList(McpProtocol.v2025_06_18);
/** MCP 2026-07-28 clients discover the server instead of initializing. */
export const ScientMcpProtocol2026 = withScientToolList(McpProtocol.v2026_07_28);
