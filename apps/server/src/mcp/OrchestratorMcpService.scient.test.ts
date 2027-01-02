import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, NodeId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  OrchestrationV2ForceStopThreadError,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";

const parentThreadId = ThreadId.make("thread:g5-parent");
const childThreadId = ThreadId.make("thread:g5-child");
const projectId = ProjectId.make("project:g5");
const codexInstanceId = ProviderInstanceId.make("codex");
const scientInstanceId = ProviderInstanceId.make("scient");
const taskId = NodeId.make("node:g5-task");

const scope: McpInvocationScope = {
  environmentId: EnvironmentId.make("environment:g5"),
  requestNamespace: "provider-session:g5",
  thread: {
    threadId: parentThreadId,
    providerSessionId: "provider-session:g5",
    providerInstanceId: codexInstanceId,
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

const provider = (
  instanceId: ProviderInstanceId,
  driver: string,
  slugs: ReadonlyArray<string>,
  unavailable: ReadonlyArray<string> = [],
): ServerProvider => ({
  instanceId,
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  version: "test",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-11-15T00:00:00.000Z",
  models: slugs.map((slug) => ({
    slug,
    name: slug,
    isCustom: false,
    capabilities: null,
    ...(unavailable.includes(slug) ? { unavailableReason: "Signed out." } : {}),
  })),
  slashCommands: [],
  skills: [],
});

const parentProjection = (subagents: ReadonlyArray<unknown>) =>
  ({
    thread: {
      id: parentThreadId,
      projectId,
      title: "Parent",
      createdBy: "user",
      creationSource: "web",
      modelSelection: { instanceId: codexInstanceId, model: "gpt-5.4" },
      runtimeMode: "full-access",
      interactionMode: "default",
    },
    runs: [
      {
        id: RunId.make("run:g5-parent"),
        ordinal: 1,
        status: "running",
        rootNodeId: NodeId.make("node:g5-root"),
        providerInstanceId: codexInstanceId,
        modelSelection: { instanceId: codexInstanceId, model: "gpt-5.4" },
      },
    ],
    contextTransfers: [],
    subagents,
  }) as unknown as OrchestrationV2ThreadProjection;

const childProjection = {
  thread: { id: childThreadId, title: "Child" },
  runs: [],
  contextTransfers: [],
  messages: [],
  subagents: [],
  providerThreads: [],
  providerTurns: [],
  runtimeRequests: [],
  turnItems: [],
} as unknown as OrchestrationV2ThreadProjection;

/** The service over one in-memory database, which the test can also write. */
const serviceLayer = (input: {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly threads: Partial<ThreadManagementService.ThreadManagementService["Service"]>;
}) =>
  OrchestratorMcpService.layer.pipe(
    Layer.provide(Layer.mock(ThreadLaunchService.ThreadLaunchService)({})),
    Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
    Layer.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.mock(ThreadManagementService.ThreadManagementService)(input.threads),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed(input.providers),
          refreshInstance: () => Effect.succeed(input.providers),
        }),
        Layer.succeed(
          ProviderAdapterRegistry.ProviderAdapterRegistryV2,
          ProviderAdapterRegistry.ProviderAdapterRegistryV2.of({
            list: () => Effect.succeed(input.providers.map((entry) => entry.instanceId)),
            get: (instanceId) =>
              Effect.succeed({
                instanceId,
              } as unknown as ProviderAdapter.ProviderAdapter["Service"]),
          }),
        ),
        Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone }),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(RemoteDelegation.RemoteDelegation)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
      ),
    ),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "scient-delegate-" })),
    Layer.provide(NodeServices.layer),
  );

interface DelegateCase {
  readonly name: string;
  readonly slugs: ReadonlyArray<string>;
  readonly unavailable?: ReadonlyArray<string>;
  /** Null asks for no model. */
  readonly requested?: string | null;
  readonly retry?: boolean;
  readonly dispatched?: string;
  readonly refusal?: string;
}

describe("OrchestratorMcpService delegate target recovery", () => {
  it.effect.each<DelegateCase>([
    {
      name: "a bare name runs its one prefixed model",
      slugs: ["openai-codex/gpt-6-luna", "anthropic/claude-opus-5-5"],
      dispatched: "openai-codex/gpt-6-luna",
    },
    {
      name: "a name two accounts share is refused with both",
      slugs: ["openai-codex/gpt-6-luna", "openai-work/gpt-6-luna"],
      refusal: "openai-codex/gpt-6-luna, openai-work/gpt-6-luna. Pass one of them exactly.",
    },
    {
      name: "a name shared with an unavailable model runs the one that can run",
      slugs: ["openai-codex/gpt-6-luna", "openai-work/gpt-6-luna"],
      unavailable: ["openai-codex/gpt-6-luna"],
      dispatched: "openai-work/gpt-6-luna",
    },
    {
      name: "an unavailable model is refused with its reason and what can run",
      slugs: ["openai-codex/gpt-6-luna", "anthropic/claude-opus-5-5"],
      unavailable: ["openai-codex/gpt-6-luna"],
      requested: "openai-codex/gpt-6-luna",
      refusal: "Signed out. Closest: anthropic/claude-opus-5-5.",
    },
    {
      name: "a name only unavailable models share is refused with the reason, not a choice of them",
      slugs: ["openai-codex/gpt-6-luna", "openai-work/gpt-6-luna", "ollama/llama"],
      unavailable: ["openai-codex/gpt-6-luna", "openai-work/gpt-6-luna"],
      refusal: "Signed out. Closest: ollama/llama.",
    },
    {
      // Accepted while one account could run it; the replay ignores the resent model.
      name: "a retry is replayed though the name it used matches no usable model now",
      slugs: ["openai-codex/gpt-6-luna", "openai-work/gpt-6-luna"],
      unavailable: ["openai-codex/gpt-6-luna", "openai-work/gpt-6-luna"],
      retry: true,
      dispatched: "GPT-6-luna",
    },
    {
      name: "without a model the child gets the first one that can run",
      slugs: ["apple/on-device", "ollama/llama"],
      unavailable: ["apple/on-device"],
      requested: null,
      dispatched: "ollama/llama",
    },
    {
      name: "without a model and with none that can run, the task is refused",
      slugs: ["apple/on-device"],
      unavailable: ["apple/on-device"],
      requested: null,
      refusal: "has no model available",
    },
  ])("$name", ({ slugs, unavailable, requested = "GPT-6-luna", retry, dispatched, refusal }) =>
    Effect.gen(function* () {
      const commands: Array<{ readonly modelSelection?: unknown }> = [];
      const task = {
        id: taskId,
        threadId: parentThreadId,
        origin: "app_owned",
        childThreadId,
        providerInstanceId: scientInstanceId,
        model: dispatched,
        status: "running",
        result: null,
      };
      const layer = serviceLayer({
        providers: [
          provider(codexInstanceId, "codex", ["gpt-5.4"]),
          provider(scientInstanceId, "scient", slugs, unavailable),
        ],
        threads: {
          delegatedWaitState: (_, { subagents }) =>
            Effect.succeed({ limitedRunIds: new Set(), subagents }),
          hasReceipt: () => Effect.succeed(retry === true),
          isProviderInstanceEnabledForProject: () => Effect.succeed(true),
          getThreadRecords: (threadId) =>
            Effect.succeed(
              threadId === parentThreadId
                ? parentProjection(commands.length > 0 ? [task] : [])
                : childProjection,
            ),
          dispatch: (command) =>
            Effect.sync(() => {
              commands.push(command as { readonly modelSelection?: unknown });
              return {
                sequence: 1,
                storedEvents: [{ event: { type: "subagent.updated", payload: task } }],
              } as never;
            }),
        },
      });
      const delegation = OrchestratorMcpService.OrchestratorMcpService.pipe(
        Effect.flatMap((service) =>
          service.delegateTask(scope, {
            task: "Review the change.",
            target: {
              providerInstanceId: scientInstanceId,
              ...(requested === null ? {} : { model: requested }),
            },
            mode: "async",
            clientRequestId: "g5-delegate",
          }),
        ),
      );
      if (refusal === undefined) {
        yield* delegation.pipe(Effect.provide(layer));
        assert.deepEqual(commands[0]?.modelSelection, {
          instanceId: scientInstanceId,
          model: dispatched,
        });
      } else {
        const error = yield* Effect.flip(delegation).pipe(Effect.provide(layer));
        assert.equal(error.code, "model_unavailable");
        assert.include(error.message, refusal);
        assert.deepEqual(commands, []);
      }
    }),
  );

  it.effect("lists only models that can run", () => {
    const layer = serviceLayer({
      providers: [
        provider(
          scientInstanceId,
          "scient",
          ["apple/on-device", "ollama/llama"],
          ["apple/on-device"],
        ),
      ],
      threads: {
        isProviderInstanceEnabledForProject: () => Effect.succeed(true),
        getThreadRecords: () => Effect.succeed(parentProjection([])),
      },
    });
    return Effect.gen(function* () {
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      for (const search of [undefined, "on-device llama", "llama"]) {
        const listed = yield* service.capabilities(scope, search === undefined ? {} : { search });
        assert.notInclude(JSON.stringify(listed.providers), "apple/on-device");
      }
      const all = yield* service.capabilities(scope, {});
      assert.deepEqual(
        all.providers[0]?.models.map((model) => model.id),
        ["ollama/llama"],
      );
      assert.equal(all.providers[0]?.canRunChildTask, true);
    }).pipe(Effect.provide(layer));
  });

  it.effect("says a provider whose models are all unavailable cannot run a task", () =>
    Effect.gen(function* () {
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      const { providers } = yield* service.capabilities(scope, {});
      assert.deepEqual(
        providers.map((entry) => [entry.providerInstanceId, entry.canRunChildTask]),
        // An empty list accepts any model.
        [
          [scientInstanceId, false],
          [codexInstanceId, true],
        ],
      );
    }).pipe(
      Effect.provide(
        serviceLayer({
          providers: [
            provider(scientInstanceId, "scient", ["apple/on-device"], ["apple/on-device"]),
            provider(codexInstanceId, "codex", []),
          ],
          threads: {
            isProviderInstanceEnabledForProject: () => Effect.succeed(true),
            getThreadRecords: () => Effect.succeed(parentProjection([])),
          },
        }),
      ),
    ),
  );
});

// The reason itself is raised in ForceStop.scient.test.ts, where a follow-up already runs.
it.effect.each([
  { reason: "superseded", code: "thread_not_interruptible" },
  { reason: undefined, code: "orchestration_error" },
] as const)("a Force stop refused as $reason tells an MCP client $code", ({ reason, code }) =>
  Effect.gen(function* () {
    const service = yield* OrchestratorMcpService.OrchestratorMcpService;
    const error = yield* Effect.flip(
      service.forceStopThread(
        {
          ...scope,
          thread: undefined,
          client: { sessionId: "external", label: "External", access: "full-access" },
        },
        { threadId: parentThreadId, runId: RunId.make("run:g5-earlier") },
      ),
    );
    assert.equal(error.code, code);
  }).pipe(
    Effect.provide(
      serviceLayer({
        providers: [],
        threads: {
          getThreadShell: () =>
            Effect.succeed({ ...parentProjection([]).thread, deletedAt: null } as never),
          getProjectThreadRecords: () => Effect.succeed(parentProjection([])),
          forceStopThread: ({ threadId }) =>
            Effect.fail(
              new OrchestrationV2ForceStopThreadError({
                threadId,
                ...(reason === undefined ? {} : { reason }),
              }),
            ),
        },
      }),
    ),
  ),
);
