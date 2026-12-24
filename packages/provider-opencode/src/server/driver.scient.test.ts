import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { OpenCodeSettings } from "../settings.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";

import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import {
  decodeJsonReply,
  fromRunner,
} from "@t3tools/provider-core/server/textGenerationOperations";
import * as OpenCodeRuntime from "./OpenCodeRuntime.ts";
import { OpenCodeDriver, selectOpenCodeRuntimeTextGeneration } from "./driver.ts";
import {
  OPENCODE_2_RESPONSES,
  OPENCODE_2_WORKSPACE_RESPONSES,
  replayOpenCodeServer,
} from "./probeResponses.fixture.ts";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";

const serverStarts: Array<string> = [];
const reachedServer = (operation: string) =>
  Effect.sync(() => serverStarts.push(operation)).pipe(
    Effect.andThen(
      Effect.fail(
        new OpenCodeRuntime.OpenCodeRuntimeError({
          operation,
          detail: "reached a 1.x server path",
        }),
      ),
    ),
  );
const openCode2Runtime = {
  runOpenCodeCommand: () => Effect.succeed({ stdout: "opencode v2.0.18\n", stderr: "", code: 0 }),
  startOpenCodeServerProcess: () => reachedServer("start"),
  connectToOpenCodeServer: () => reachedServer("connect"),
} as unknown as OpenCodeRuntime.OpenCodeRuntime["Service"];

const layer = Layer.mergeAll(
  IdAllocator.layer,
  McpProviderSessions.layer,
  ProviderLatestVersions.layer,
  TestProviderHost.layer(),
  Layer.succeed(
    ProviderEventLoggers.ProviderEventLoggers,
    ProviderEventLoggers.NoOpProviderEventLoggers,
  ),
  Layer.succeed(OpenCodeRuntime.OpenCodeRuntime, openCode2Runtime),
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const create = (config: Partial<OpenCodeSettings>, http: HttpClient.HttpClient) =>
  OpenCodeDriver.create({
    instanceId: ProviderInstanceId.make("opencode-test"),
    displayName: undefined,
    environment: [],
    enabled: true,
    usageAccess: Effect.succeed(true),
    config: { ...OpenCodeDriver.defaultConfig(), ...config },
  }).pipe(Effect.provideService(HttpClient.HttpClient, http));

const noHttp = HttpClient.make(() => Effect.die("A local binary must not be probed over HTTP"));

it.effect.each(["v1", "v2"] as const)("forwards podcast writing to the %s runner", (generation) =>
  Effect.gen(function* () {
    const prompt = "Write an opening using Host 1 and Host 2.";
    const reply = "TITLE: Field notes\n\nHost 1: Hello.\nHost 2: Let's begin.";
    const modelSelection = {
      instanceId: ProviderInstanceId.make("opencode"),
      model: "local/model",
    };
    const received: unknown[] = [];
    const runner = (backend: string) =>
      fromRunner("OpenCode", (request) =>
        Effect.sync(() =>
          received.push({
            backend,
            prompt: request.prompt,
            modelSelection: request.modelSelection,
          }),
        ).pipe(Effect.andThen(decodeJsonReply(request, "OpenCode", reply))),
      );
    const writer = selectOpenCodeRuntimeTextGeneration(
      Effect.succeed({ generation, version: generation === "v1" ? "1.18.32" : "2.2.5" }),
      runner("v1"),
      runner("v2"),
    );
    assert.deepStrictEqual(
      yield* writer.generatePodcastText({
        cwd: process.cwd(),
        projectId: ProjectId.make("podcast"),
        prompt,
        modelSelection,
      }),
      { reply },
    );
    assert.deepStrictEqual(received, [{ backend: generation, prompt, modelSelection }]);
  }),
);

it.layer(layer)("OpenCodeDriver session MCP (Scient)", (it) => {
  it.effect("injects the session MCP into an OpenCode instance Scient runs", () =>
    Effect.gen(function* () {
      const instance = yield* create({}, noHttp);
      assert.isTrue(instance.orchestrationAdapter.mcpSessionInjection);
    }),
  );

  it.effect("lists an OpenCode 2 workspace's own skills and commands from its server", () =>
    Effect.gen(function* () {
      serverStarts.length = 0;
      const requested: Array<string> = [];
      const server = replayOpenCodeServer(
        { ...OPENCODE_2_RESPONSES, ...OPENCODE_2_WORKSPACE_RESPONSES },
        "secret",
        requested,
      );
      const instance = yield* create(
        { serverUrl: "http://127.0.0.1:4096", serverPassword: "secret" },
        server,
      );

      assert.isFalse(instance.orchestrationAdapter.mcpSessionInjection);
      const workspace = yield* instance.snapshotForCwd!("/work");
      assert.includeMembers(
        workspace.skills.map((skill) => skill.name),
        ["plum", "opencode"],
      );
      assert.deepStrictEqual(
        workspace.slashCommands.map((command) => command.name),
        ["compact", "init", "review", "bee"],
      );
      assert.include(requested, "/api/skill");
      assert.deepStrictEqual(serverStarts, []);
    }).pipe(Effect.scoped),
  );
});
