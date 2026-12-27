import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import { ProjectService } from "../../../project/ProjectService.ts";
import { WorkspaceBindingResolver } from "../../../scient/projectScope/WorkspaceBindingResolver.ts";
import {
  workspaceResolverForTest,
  workspaceScopeForTest,
} from "../../../scient/projectScope/WorkspaceBindingTestUtils.ts";

import { ScientSourcesToolkitRegistrationLive } from "../../McpHttpServer.ts";
import { McpInvocationContext, type McpCapability } from "../../McpInvocationContext.ts";

const readTextRoot = "/test/read-text";
const readTextEnvironment = EnvironmentId.make("environment-read-text");
const readTextFixture = workspaceResolverForTest(
  new Map([
    [
      readTextRoot,
      {
        projectId: "project-read-text",
        scope: workspaceScopeForTest("binding-read-text", readTextRoot),
      },
    ],
  ]),
);
const ReadTextLayer = ScientSourcesToolkitRegistrationLive.pipe(
  Layer.provide(Layer.mock(ProjectService)({})),
  Layer.provide(
    Layer.succeed(WorkspaceBindingResolver, {
      ...readTextFixture,
      resolveThread: Effect.fn("ReadTextTest.resolveThread")(function* () {
        const resolved = yield* readTextFixture.resolveWorkspaceRoot(readTextRoot);
        return {
          ...resolved,
          binding: { ...resolved.binding, environmentId: readTextEnvironment },
        };
      }),
    }),
  ),
  Layer.provideMerge(McpServer.McpServer.layer),
);

it.effect("refuses read_text parameters it does not know instead of reading page 1", () =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const refused = yield* server
      .callTool({ name: "scient_sources_read_text", arguments: { sourceId: "src-1", page: 2 } })
      .pipe(
        Effect.provideService(McpSchema.McpServerClient, {
          clientId: 1,
          clientCapabilities: {},
          clientInfo: { name: "read-text", version: "1" },
          protocolVersion: "2025-06-18",
          initializePayload: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "read-text", version: "1" },
          },
          getClient: Effect.die("Unused client callback"),
        }),
        Effect.provideService(McpInvocationContext, {
          environmentId: readTextEnvironment,
          requestNamespace: "read-text",
          thread: {
            threadId: ThreadId.make("thread-read-text"),
            providerSessionId: "read-text",
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
          client: undefined,
          capabilities: new Set<McpCapability>(["sources:read"]),
          issuedAt: 1,
        }),
        Effect.flip,
      );

    expect(refused).toBeInstanceOf(McpSchema.InvalidParams);
    expect(refused.message).toContain('Unknown argument "page".');
    expect(refused.message).toContain(
      "Accepted arguments: sourceId, attachmentId, fromPage, maxCharacters",
    );
  }).pipe(Effect.provide(ReadTextLayer)),
);
