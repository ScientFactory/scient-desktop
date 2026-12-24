import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as McpProtocol from "effect/ai/McpProtocol";
import type * as Tool from "effect/ai/Tool";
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
import { UNLISTED_COMPUTE_TOOLS } from "./toolkits/compute/tools.ts";

/**
 * Tools still callable by an agent holding an earlier tool list, but no longer offered in lists or
 * search: a newer tool does the same work.
 */
export const isUnlistedScientTool = (name: string): boolean => UNLISTED_COMPUTE_TOOLS.has(name);

class ScientToolList extends RpcMiddleware.Service<ScientToolList>()("scient/mcp/ToolList") {}
class ScientGreeting extends RpcMiddleware.Service<ScientGreeting>()("scient/mcp/Greeting") {}

const GREETING_DOMAINS: ReadonlyArray<readonly [string, ReadonlyArray<McpCapability>]> = [
  ["papers and sources", ["sources:read", "sources:write"]],
  ["Compute and notebooks", ["compute"]],
  ["documents, PDF builds and Overleaf", ["documents:build"]],
  ["browser preview", ["preview"]],
  ["devices", ["device"]],
  ["WhatsApp", ["whatsapp"]],
  ["skills", ["skills:read", "skills:write"]],
  ["connectors and accounts", ["accounts"]],
  ["transcription", ["transcription"]],
  ["projects, threads and delegation", ["orchestration", "threads:read"]],
  ["pull requests, issues and worktrees", ["pull-requests", "issues", "worktree"]],
];

/** One line clients show for this server (Codex as its namespace, Scient Agent as its catalog
 * row), naming only the domains this session is granted. */
function scientMcpInstructions(capabilities: ReadonlySet<McpCapability>): string {
  const domains = GREETING_DOMAINS.filter(([, grants]) =>
    grants.some((grant) => capabilities.has(grant)),
  ).map(([domain]) => domain);
  return domains.length === 0
    ? "Scient workspace tools."
    : `Scient workspace tools: ${domains.join(", ")}.`;
}

/** Listed tools are the server's registered descriptors, so each copy is made once per tool. */
function makeScientToolCopy() {
  const standard = new WeakMap<object, unknown>();
  const outside = new WeakMap<object, unknown>();
  return <T extends object>(tool: T, isOutside: boolean): T => {
    const copies = isOutside ? outside : standard;
    const cached = copies.get(tool);
    if (cached !== undefined) return cached as T;
    const copy = scientAgentToolCopy(isOutside ? withProjectInput(tool) : tool);
    copies.set(tool, copy);
    return copy;
  };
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

export function makeScientToolListLayer(
  hostTools: ReadonlyArray<Tool.Any> = [],
  gated: Partial<Record<McpCapability, ReadonlyArray<Tool.Any>>> = {},
) {
  const host = hostToolVisibility(hostTools, gated);
  const copyTool = makeScientToolCopy();
  const toolList = Layer.effect(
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
                if (isUnlistedScientTool(tool.name)) return false;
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
  const greeting = Layer.succeed(
    ScientGreeting,
    ScientGreeting.of((effect) =>
      Effect.gen(function* () {
        const result = yield* effect;
        const { capabilities } = yield* Effect.withFiber((fiber) =>
          Effect.succeed(Context.getUnsafe(fiber.context, McpInvocationContext)),
        );
        // Attached only to initialize and server/discover, whose results are objects.
        return {
          ...(result as object),
          instructions: scientMcpInstructions(capabilities),
        } as unknown as RpcMiddleware.SuccessValue;
      }),
    ),
  );
  return Layer.mergeAll(toolList, greeting);
}

/** Preserve Effect's protocol and add request-scoped tool discovery and session greeting. */
function withScientToolList(protocol: McpProtocol.ProtocolAdapter): McpProtocol.ProtocolAdapter {
  const listTools = protocol.clientRpcs.requests.get("tools/list");
  const greet =
    protocol.clientRpcs.requests.get("initialize") ??
    protocol.clientRpcs.requests.get("server/discover");
  if (!listTools || !greet)
    throw new Error("The selected MCP protocol has no tool discovery or greeting RPC.");
  return {
    ...protocol,
    // The public adapter erases the RPC union. Rebuilding from that map cannot
    // recover its generic handler union; restore only the adapter's erased shape.
    // The original RPC schemas and client middleware are retained and tested.
    clientRpcs: RpcGroup.make(...protocol.clientRpcs.requests.values())
      .merge(RpcGroup.make(listTools).middleware(ScientToolList))
      .merge(
        RpcGroup.make(greet).middleware(ScientGreeting),
      ) as unknown as McpProtocol.ErasedClientRpcGroup,
  };
}

export const ScientMcpProtocol = withScientToolList(McpProtocol.v2025_06_18);
/** MCP 2026-07-28 clients discover the server instead of initializing. */
export const ScientMcpProtocol2026 = withScientToolList(McpProtocol.v2026_07_28);
