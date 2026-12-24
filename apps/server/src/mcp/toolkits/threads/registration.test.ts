import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { vi } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";

import { ScientThreadsToolkitRegistrationLive } from "../../McpHttpServer.ts";
import { ProjectionStoreV2 } from "../../../orchestration-v2/ProjectionStore.ts";
import { McpInvocationContext, type McpCapability } from "../../McpInvocationContext.ts";
import { WorkspaceBindingResolver } from "../../../scient/projectScope/WorkspaceBindingResolver.ts";
import { workspaceResolverForTest } from "../../../scient/projectScope/WorkspaceBindingTestUtils.ts";

it.effect(
  "dispatches the summary reader, rejects the retired names, and honors revoked grants",
  () => {
    const lookup = vi.fn(() => Effect.succeed(null));
    const layer = ScientThreadsToolkitRegistrationLive.pipe(
      Layer.provide(
        Layer.mock(ProjectionStoreV2)({
          getThreadShell: lookup,
        }),
      ),
      Layer.provide(Layer.succeed(WorkspaceBindingResolver, workspaceResolverForTest(new Map()))),
      Layer.provideMerge(McpServer.McpServer.layer),
    );
    return Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const threadId = ThreadId.make("thread-reader-cutover");
      const client = McpSchema.McpServerClient.of({
        clientId: 1,
        clientCapabilities: {},
        clientInfo: { name: "reader-cutover", version: "1" },
        protocolVersion: "2025-06-18",
        initializePayload: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "reader-cutover", version: "1" },
        },
        getClient: Effect.die("Unused client callback"),
      });
      const call = (name: string, capabilities: ReadonlySet<McpCapability>) =>
        server.callTool({ name, arguments: { threadId, contextHandoffId: "handoff" } }).pipe(
          Effect.provideService(McpSchema.McpServerClient, client),
          Effect.provideService(McpInvocationContext, {
            environmentId: EnvironmentId.make("environment-reader-cutover"),
            requestNamespace: "reader-cutover",
            thread: {
              threadId,
              providerSessionId: "reader-cutover",
              providerInstanceId: ProviderInstanceId.make("codex"),
            },
            client: undefined,
            capabilities,
            issuedAt: 1,
          }),
        );
      const granted = new Set<McpCapability>();
      granted.add("threads:read");
      yield* call("scient_handoff_summary_read", granted);
      expect(lookup).toHaveBeenCalledExactlyOnceWith(threadId);

      for (const name of ["scient_thread_read", "t3_thread_read"]) {
        const retired = yield* Effect.flip(call(name, granted));
        expect(retired).toBeInstanceOf(McpSchema.InvalidParams);
      }
      expect(lookup).toHaveBeenCalledTimes(1);

      granted.clear();
      const revoked = yield* call("scient_handoff_summary_read", granted);
      expect(revoked.isError).toBe(true);
      expect(lookup).toHaveBeenCalledTimes(1);
    }).pipe(Effect.provide(layer));
  },
);
