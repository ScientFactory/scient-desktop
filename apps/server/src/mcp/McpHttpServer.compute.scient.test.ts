import { expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import { makeTestAnalytics } from "../../testkit/AnalyticsFixtures.ts";
import * as ServerConfig from "../config.ts";
import { AnalyticsService } from "../telemetry/AnalyticsService.ts";
import { atComputeStep, noteComputeCall } from "../telemetry/ComputeCallFacts.ts";
import { ScientAnalyticsAvailability } from "../telemetry/ScientAnalytics.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpToolAccess from "./McpToolAccess.ts";
import * as McpToolAccessTestkit from "./McpToolAccess.testkit.ts";

const threadId = ThreadId.make("thread-compute-recovery");
const invocation = {
  environmentId: EnvironmentId.make("environment-compute-recovery"),
  requestNamespace: "provider-session",
  thread: {
    threadId,
    providerSessionId: "provider-session",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(["compute"] as const),
  issuedAt: 1,
};
const client = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "mcp-test", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

/** Stands in for Compute: `broken` fails the tool, `raises` is code that fails in a tool that works. */
const ComputeToolkit = Toolkit.make(
  Tool.make("scient_compute_run", {
    parameters: Schema.Struct({ code: Schema.String }),
    success: Schema.Struct({ status: Schema.String }),
    failure: Schema.Struct({ message: Schema.String }),
  }),
);
const registration = McpHttpServer.toolkitRegistration(
  ComputeToolkit,
  McpToolAccess.toLayer(ComputeToolkit, {
    scient_compute_run: McpToolAccess.reads(
      Effect.fnUntraced(function* ({ code }: { readonly code: string }) {
        yield* atComputeStep("submit");
        if (code === "broken") return yield* Effect.fail({ message: "private" });
        const status = code === "raises" ? "failed" : "succeeded";
        yield* noteComputeCall({ runStatus: status });
        return { status };
      }),
    ),
  }),
);

it.effect("reports a Compute call that works again after failures, as its agent retried it", () =>
  Effect.gen(function* () {
    const events = yield* Queue.unbounded<Readonly<Record<string, unknown>>>();
    const analytics = AnalyticsService.of({
      ...makeTestAnalytics(),
      record: (name, properties) =>
        name === "mcp.tool.invoked"
          ? Queue.offer(events, properties ?? {}).pipe(Effect.as(true))
          : Effect.succeed(true),
    });
    yield* Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      // Recording runs detached from the answer, so each call's event is awaited.
      const call = (code: string) =>
        server
          .callTool({ name: "scient_compute_run", arguments: { code } })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
            Effect.provideService(McpSchema.McpServerClient, client),
            Effect.andThen(Queue.take(events)),
          );
      const first = yield* call("broken");
      expect(first).toMatchObject({ outcome: "error", failureStep: "submit" });
      expect(first).not.toHaveProperty("priorFailures");
      expect(yield* call("broken")).toMatchObject({ outcome: "error", priorFailures: 1 });
      // Code that fails is an answer: the tool recovered, so the count starts over.
      expect(yield* call("raises")).toMatchObject({
        outcome: "ok",
        runStatus: "failed",
        priorFailures: 2,
      });
      const next = yield* call("fine");
      expect(next).toMatchObject({ outcome: "ok", runStatus: "succeeded" });
      expect(next).not.toHaveProperty("priorFailures");
    }).pipe(
      Effect.provide(
        registration.pipe(
          Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
          Layer.provideMerge(McpToolAccessTestkit.liveThreadsLayer),
          Layer.provideMerge(
            ServerConfig.layerTest(process.cwd(), { prefix: "scient-compute-recovery-" }),
          ),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          Layer.provideMerge(Layer.succeed(AnalyticsService, analytics)),
          Layer.provideMerge(Layer.succeed(ScientAnalyticsAvailability, { available: true })),
        ),
      ),
    );
  }),
);
