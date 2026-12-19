import * as AllocatorCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderSwitch from "./ProviderSwitchService.ts";
import * as ReplayWorkspacePolicy from "./scient-fork/ReplayWorkspacePolicy.testkit.ts";
import {
  CodexCapabilities,
  makeProviderSession,
  makeProviderThread,
  makeThreadCreatedEvent,
  makeProviderAdapter,
  emptyState,
  modelSelection,
} from "../../testkit/ProviderSessionManagerTestHarness.ts";
import * as DateTime from "effect/DateTime";
import * as Ref from "effect/Ref";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ThreadId,
} from "@t3tools/contracts";
import * as FileSystem from "effect/FileSystem";
import * as PlatformError from "effect/PlatformError";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";

it.effect.each([
  { name: "per-thread workspace", multiple: true, perThread: true, transition: "reuse" },
  {
    name: "process-wide workspace",
    multiple: true,
    perThread: false,
    transition: "restart_and_resume",
  },
  { name: "exclusive process", multiple: false, perThread: true, transition: "restart_and_resume" },
] as const)("uses the negotiated $name authority for a second turn", (scenario) =>
  Effect.gen(function* () {
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const now = yield* DateTime.now;
    const state = yield* Ref.make(emptyState);
    const capabilities = {
      ...CodexCapabilities,
      sessions: {
        ...CodexCapabilities.sessions,
        supportsMultipleProviderThreadsPerSession: scenario.multiple,
        supportsPerThreadWorkspace: scenario.perThread,
      },
    };
    const adapter = yield* makeProviderAdapter(state, { capabilities });
    const threadId = ThreadId.make("pooled-workspace");
    const providerSessionId = ProviderSessionId.make("shared-process");
    const thread = (yield* makeThreadCreatedEvent({ idAllocator, threadId, now })).payload;
    const providerThread = makeProviderThread({ idAllocator, threadId, providerSessionId, now });
    const projection = {
      thread: { ...thread, worktreePath: "/second-project" },
      providerSessions: [
        {
          ...makeProviderSession({ providerSessionId, now, capabilities }),
          cwd: "/first-project",
        },
      ],
      providerThreads: [{ ...providerThread, nativeMetadata: { cwd: "/second-project" } }],
    } satisfies Pick<
      OrchestrationV2ThreadProjection,
      "thread" | "providerSessions" | "providerThreads"
    >;
    const service = yield* ProviderSwitch.ProviderSwitchServiceV2.pipe(
      Effect.provide(
        ProviderSwitch.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              ReplayWorkspacePolicy.layerThreadWorktree,
              NodeServices.layer,
              Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
                get: () => Effect.succeed(adapter),
                getMetadata: () =>
                  Effect.succeed({
                    driver: adapter.driver,
                    continuationKey: "codex:account:primary",
                    enabled: true,
                    capabilities,
                  }),
              }),
            ),
          ),
        ),
      ),
    );
    const plan = yield* service.plan({ projection, targetModelSelection: modelSelection });
    assert.equal(plan.transition.type, scenario.transition);
    assert.deepEqual(
      plan.releaseProviderSessionIds,
      scenario.transition === "reuse" ? [] : [providerSessionId],
    );

    if (scenario.transition === "reuse") {
      const moved = yield* service.plan({
        projection,
        targetThread: { ...projection.thread, worktreePath: "/third-project" },
        targetModelSelection: modelSelection,
      });
      assert.equal(moved.transition.type, "restart_and_resume");
      assert.deepEqual(moved.releaseProviderSessionIds, [providerSessionId]);
    }
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        IdAllocator.layer.pipe(Layer.provide(AllocatorCrypto.layerSecureRandom)),
        McpProviderSessions.layer,
        NodeServices.layer,
      ),
    ),
    Effect.scoped,
  ),
);

// Workspace aliases: a symlink to the same workspace keeps its native owner.
const driver = ProviderDriverKind.make("codex");
const currentInstanceId = ProviderInstanceId.make("codex_primary");
const currentSessionId = ProviderSessionId.make("session_primary");
const recordedAt = DateTime.makeUnsafe("2026-06-20T00:00:00.000Z");
const capabilitiesWithoutModelSwitch = {
  ...CodexProviderCapabilities,
  sessions: {
    ...CodexProviderCapabilities.sessions,
    supportsModelSwitchInSession: false,
  },
};

function aliasProjection(): OrchestrationV2ThreadProjection {
  return {
    thread: {
      id: ThreadId.make("thread_switch_service"),
      modelSelection: { instanceId: currentInstanceId, model: "gpt-5.1-codex" },
      runtimeMode: "full-access",
      interactionMode: "default",
      worktreePath: "/repo",
    },
    providerSessions: [
      {
        id: currentSessionId,
        providerInstanceId: currentInstanceId,
        status: "ready",
        cwd: "/repo",
        capabilities: capabilitiesWithoutModelSwitch,
        updatedAt: recordedAt,
      },
    ],
    providerThreads: [],
  } as unknown as OrchestrationV2ThreadProjection;
}

function layerAliasTest(
  metadata: Readonly<Record<string, { continuationKey: string }>>,
  planSelectionTransition: ProviderAdapter.ProviderAdapter["Service"]["planSelectionTransition"] = () =>
    Effect.succeed({ type: "restart_session" }),
  realPath?: FileSystem.FileSystem["realPath"],
) {
  const adapter = (instanceId: ProviderInstanceId): ProviderAdapter.ProviderAdapter["Service"] => ({
    instanceId,
    driver,
    getCapabilities: () => Effect.succeed(capabilitiesWithoutModelSwitch),
    planSelectionTransition,
    openSession: () => Effect.die("ProviderSwitchService tests do not open sessions."),
  });
  const layerRegistry = Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
    get: (instanceId) =>
      metadata[instanceId] === undefined
        ? Effect.fail(
            new ProviderAdapterRegistry.ProviderAdapterRegistryLookupError({ instanceId }),
          )
        : Effect.succeed(adapter(instanceId)),
    list: () => Effect.succeed(Object.keys(metadata).map((id) => ProviderInstanceId.make(id))),
    getMetadata: (instanceId) => {
      const value = metadata[instanceId];
      return value === undefined
        ? Effect.fail(
            new ProviderAdapterRegistry.ProviderAdapterRegistryLookupError({ instanceId }),
          )
        : Effect.succeed({
            driver,
            continuationKey: value.continuationKey,
            enabled: true,
            capabilities: capabilitiesWithoutModelSwitch,
          });
    },
  });
  return ProviderSwitch.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerRegistry,
        ReplayWorkspacePolicy.layerThreadWorktree,
        realPath === undefined ? NodeServices.layer : FileSystem.layerNoop({ realPath }),
      ),
    ),
  );
}

it.effect("keeps the live native owner when the target is a symlink to the same workspace", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "provider-switch-alias-" });
    const workspace = `${directory}/workspace`;
    const alias = `${directory}/workspace-alias`;
    yield* fs.makeDirectory(workspace);
    yield* fs.symlink(workspace, alias);
    const canonical = yield* fs.realPath(workspace);
    const current = aliasProjection();
    const service = yield* ProviderSwitch.ProviderSwitchServiceV2;
    const result = yield* service.plan({
      projection: {
        ...current,
        thread: { ...current.thread, worktreePath: alias },
        providerSessions: [{ ...current.providerSessions[0]!, cwd: canonical }],
      },
      targetModelSelection: current.thread.modelSelection,
    });
    assert.equal(result.transition.type, "reuse");
    assert.deepEqual(result.releaseProviderSessionIds, []);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(
        layerAliasTest({ [currentInstanceId]: { continuationKey: "codex:account:primary" } }),
        NodeServices.layer,
      ),
    ),
  ),
);

it.effect("restarts the live owner for genuinely different canonical workspaces", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "provider-switch-distinct-" });
    const workspace = `${directory}/current`;
    const target = `${directory}/target`;
    yield* fs.makeDirectory(workspace);
    yield* fs.makeDirectory(target);
    const current = aliasProjection();
    const service = yield* ProviderSwitch.ProviderSwitchServiceV2;
    const result = yield* service.plan({
      projection: {
        ...current,
        thread: { ...current.thread, worktreePath: target },
        providerSessions: [{ ...current.providerSessions[0]!, cwd: yield* fs.realPath(workspace) }],
      },
      targetModelSelection: current.thread.modelSelection,
    });
    assert.equal(result.transition.type, "restart_and_resume");
    assert.deepEqual(result.releaseProviderSessionIds, [currentSessionId]);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(
        layerAliasTest({ [currentInstanceId]: { continuationKey: "codex:account:primary" } }),
        NodeServices.layer,
      ),
    ),
  ),
);

it.effect.each(["current", "target"] as const)(
  "does not grant workspace equivalence when the %s realpath lookup fails",
  (failedPath) =>
    Effect.gen(function* () {
      const service = yield* ProviderSwitch.ProviderSwitchServiceV2;
      const current = aliasProjection();
      const result = yield* service.plan({
        projection: {
          ...current,
          thread: { ...current.thread, worktreePath: "/alias" },
          providerSessions: [{ ...current.providerSessions[0]!, cwd: "/canonical" }],
        },
        targetModelSelection: current.thread.modelSelection,
      });
      assert.equal(result.transition.type, "restart_and_resume");
      assert.deepEqual(result.releaseProviderSessionIds, [currentSessionId]);
    }).pipe(
      Effect.provide(
        layerAliasTest(
          { [currentInstanceId]: { continuationKey: "codex:account:primary" } },
          undefined,
          (path) =>
            path === (failedPath === "current" ? "/canonical" : "/alias")
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag: "PermissionDenied",
                    module: "FileSystem",
                    method: "realPath",
                    pathOrDescriptor: path,
                  }),
                )
              : Effect.succeed("/canonical"),
        ),
      ),
    ),
);

it.effect.each([
  { name: "a thread with no folder yet", from: null, to: "/project" },
  { name: "a thread moving between folders", from: "/first", to: "/second" },
] as const)("reads no workspace paths for $name without a session to keep", ({ from, to }) => {
  const lookups: Array<string> = [];
  return Effect.gen(function* () {
    const service = yield* ProviderSwitch.ProviderSwitchServiceV2;
    const current = aliasProjection();
    const result = yield* service.plan({
      projection: {
        ...current,
        thread: { ...current.thread, worktreePath: from },
        providerSessions: [],
      },
      targetThread: { ...current.thread, worktreePath: to },
      targetModelSelection: current.thread.modelSelection,
    });
    assert.deepEqual(result.releaseProviderSessionIds, []);
    assert.deepEqual(lookups, []);
  }).pipe(
    Effect.provide(
      layerAliasTest(
        { [currentInstanceId]: { continuationKey: "codex:account:primary" } },
        undefined,
        (path) => {
          lookups.push(path);
          return Effect.succeed(path);
        },
      ),
    ),
  );
});
