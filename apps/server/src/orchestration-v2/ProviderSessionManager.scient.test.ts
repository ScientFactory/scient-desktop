import { assert, it } from "@effect/vitest";
import { ConnectorId } from "@t3tools/contracts/scient/extensions";
import { ContextHandoffId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { McpServerName } from "@t3tools/contracts/agentTools";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import type * as McpProviderSession from "@t3tools/provider-core/server/mcpSession";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as ExtensionDeliveryReceiptsLive from "../scient/extensions/ExtensionDeliveryReceipts.ts";
import { settingsServerIdentity } from "../scient/extensions/ConnectorIdentity.ts";
import {
  type ConnectorDeliveryResolution,
  ConnectorRuntime,
  type EligibleConnector,
  ExtensionDeliveryReceipts,
} from "../scient/extensions/ExtensionsServices.ts";
import * as EventSink from "./EventSink.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import {
  ExclusiveCapabilities,
  emptyState,
  modelSelection,
  runtimePolicy,
  makeThreadCreatedEvent,
  makeTestLayer,
  runBrowserAccessScenario,
} from "../../testkit/ProviderSessionManagerTestHarness.ts";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import * as PortScanner from "../preview/PortScanner.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { reserveSessionForStartup } from "./scient-provider/StartupSessionHold.ts";
import * as Stream from "effect/Stream";
import {
  CODEX_DRIVER,
  makeProviderThread,
} from "../../testkit/ProviderSessionManagerTestHarness.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FileSystem from "effect/FileSystem";
import { CodexCapabilities } from "../../testkit/ProviderSessionManagerTestHarness.ts";
// Scient's ProviderSessionManagerV2 cases: workspace and credential authority, Extensions
// connectors and Scient MCP scope. Upstream's own cases live in ProviderSessionManager.test.ts.
import { skillReleaseKey } from "@scientfactory/scient-skills";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { scientInvocationForMcp } from "../mcp/ScientMcpInvocation.ts";
import { ComputeMcpGateway } from "../mcp/toolkits/compute/ComputeMcpGateway.ts";
import { WorkspaceBindingResolutionError } from "../scient/projectScope/WorkspaceBinding.ts";
import { WorkspaceBindingResolver } from "../scient/projectScope/WorkspaceBindingResolver.ts";
import { listScientComputeInventory } from "../mcp/toolkits/compute/handlers.ts";
import {
  listScientSkillsForInvocation,
  loadScientSkillForInvocation,
} from "../mcp/toolkits/skills/handlers.ts";
import { readHandoffSummaryForInvocation } from "../mcp/toolkits/threads/handlers.ts";
import { ScientHandoffSummaryReadToolError } from "../mcp/toolkits/threads/tools.ts";
import { AgentInvocationContext } from "../scient/operations/AgentInvocationContext.ts";
import { dispatchScientOperation } from "../scient/operations/AgentOperationDispatcher.ts";
import { BUILT_IN_SKILL_RELEASES } from "../scient/skills/BuiltInSkillReleases.ts";
import { ScientSkillSessionPlanner } from "../scient/skills/ScientSkillSession.ts";
import { prepareScientV2SkillScope } from "../scient/skills/ScientV2SkillTurn.ts";
import * as ServerSettings from "../serverSettings.ts";
import { codexThreadRuntimeParams } from "./Adapters/CodexAdapter.ts";
import { TestLegacyImporterLayer } from "../../testkit/ProviderSessionManagerTestHarness.ts";

it.effect.each(
  (["missing-owned-grants", "excess-device-grant"] as const).map((stalePolicy) => ({
    caseTitle: `ProviderSessionManagerV2 rotates ${stalePolicy} and reuses only the complete native policy`,
    stalePolicy,
  })),
)("$caseTitle", ({ stalePolicy }) =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const mcpConfigs = yield* Ref.make<
      ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
    >([]);
    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const registry = yield* McpSessionRegistry.McpSessionRegistry;
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make(`thread-mcp-policy-${stalePolicy}`);
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      const stale = yield* registry.issue({
        threadId,
        providerInstanceId: modelSelection.instanceId,
        browserToolsAvailable: false,
        capabilities: new Set(
          stalePolicy === "missing-owned-grants"
            ? ["orchestration", "worktree", "pull-requests"]
            : [
                "orchestration",
                "worktree",
                "pull-requests",
                "issues",
                "documents:build",
                "compute",
                "transcription",
                "sources:read",
                "sources:write",
                "skills:write",
                "threads:read",
                // SCIENT-FORK:START — Scient Accounts: keep credential-policy fixtures complete.
                "accounts",
                "whatsapp",
                // SCIENT-FORK:END
                "skills:read",
                ...(stalePolicy === "excess-device-grant" ? ["device" as const] : []),
              ],
        ),
      });
      yield* mcpSessions.set(stale.config);
      const firstId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      const first = yield* manager.open({
        threadId,
        providerSessionId: firstId,
        modelSelection,
        runtimePolicy,
      });
      assert.isTrue(first.mcpSessionInjection);
      const configured = yield* mcpSessions.read(threadId);
      if (configured === undefined)
        return yield* Effect.die("Injectable native session must have a credential");
      assert.notEqual(configured.authorizationHeader, stale.config.authorizationHeader);
      assert.isUndefined(
        yield* registry.resolve(stale.config.authorizationHeader.replace(/^Bearer\s+/, "")),
      );
      assert.isFalse(configured.capabilities.has("device"));
      assert.isTrue(configured.capabilities.has("threads:read"));
      assert.isTrue(configured.capabilities.has("accounts"));
      assert.isTrue(configured.capabilities.has("skills:read"));
      const secondId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* manager.open({
        threadId,
        providerSessionId: secondId,
        modelSelection,
        runtimePolicy,
      });
      assert.equal(
        (yield* mcpSessions.read(threadId))?.authorizationHeader,
        configured.authorizationHeader,
      );
      yield* manager.close(firstId);
      assert.isDefined(
        yield* registry.resolve(configured.authorizationHeader.replace(/^Bearer\s+/, "")),
      );
      yield* manager.close(secondId);
      assert.isUndefined(
        yield* registry.resolve(configured.authorizationHeader.replace(/^Bearer\s+/, "")),
      );
    }).pipe(
      Effect.provide(
        makeTestLayer({
          state,
          idleTimeoutMs: 1000,
          mcpConfigs,
          serverSettingsLayer: ServerSettings.layerTest({
            enableAgentBrowserAccess: false,
            enableAgentDeviceAccess: false,
          }),
        }),
      ),
    );
  }),
);

it.effect.each(
  (["non-injectable", "undeclared"] as const).map((injectionPolicy) => ({
    caseTitle: `ProviderSessionManagerV2 withholds host credentials when injection is ${injectionPolicy}`,
    injectionPolicy,
  })),
)("$caseTitle", ({ injectionPolicy }) =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const mcpConfigs = yield* Ref.make<
      ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
    >([]);
    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const registry = yield* McpSessionRegistry.McpSessionRegistry;
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-mcp-unavailable-instance");
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      const stale = yield* registry.issue({
        threadId,
        providerInstanceId: modelSelection.instanceId,
        capabilities: new Set(["skills:read"]),
      });
      yield* mcpSessions.set(stale.config);
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      const native = yield* manager.open({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      assert.isFalse(native.mcpSessionInjection);
      assert.deepEqual(yield* Ref.get(mcpConfigs), [undefined]);
      assert.isUndefined(yield* mcpSessions.read(threadId));
      assert.isUndefined(
        yield* registry.resolve(stale.config.authorizationHeader.replace(/^Bearer\s+/, "")),
      );
      yield* manager.close(providerSessionId);
    }).pipe(
      Effect.provide(
        makeTestLayer({
          state,
          idleTimeoutMs: 1000,
          mcpConfigs,
          mcpSessionInjection: injectionPolicy === "undeclared" ? "undeclared" : false,
          beforeOpen: (opening) =>
            Effect.gen(function* () {
              assert.isFalse(opening.configureMcp);
              assert.isUndefined(
                codexThreadRuntimeParams({
                  backgroundCompaction: false,
                  lateBackgroundCompaction: false,
                  mcpToolRefresh: false,
                  threadId: null,
                  mcpSession:
                    opening.configureMcp === false
                      ? undefined
                      : yield* (yield* McpProviderSessions.McpProviderSessions).read(
                          opening.threadId,
                        ),
                }).config.mcp_servers,
              );
            }),
        }),
      ),
    );
  }),
);

it.effect(
  "forwards only the owned native authentication control signal to the provider registry",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const failures = yield* Ref.make<
        ReadonlyArray<{ readonly instanceId: ProviderInstanceId; readonly message: string }>
      >([]);
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread:owned-native-auth");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        const runtime = yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });
        const subscription = yield* runtime.subscribeEvents!();
        const consumed = yield* subscription.events.pipe(
          Stream.filter((event) => event.type === "turn.terminal"),
          Stream.runHead,
          Effect.forkScoped,
        );
        const queue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId));
        assert.ok(queue);
        // Ordinary status and another driver's private signal confer no authority.
        yield* Queue.offer(queue, {
          type: "provider_session.updated",
          driver: CODEX_DRIVER,
          providerSession: {
            ...runtime.providerSession,
            status: "ready",
            lastError: "Sign-in telemetry",
            updatedAt: now,
          },
        });
        yield* Queue.offer(queue, {
          type: "authentication.invalidated",
          driver: ProviderDriverKind.make("claudeAgent"),
          message: "Foreign runtime",
        });
        yield* Queue.offer(queue, {
          type: "authentication.invalidated",
          driver: CODEX_DRIVER,
          message: "OAuth access token has been revoked.",
        });
        yield* Queue.offer(queue, {
          type: "turn.terminal",
          driver: CODEX_DRIVER,
          providerThreadId: idAllocator.derive.providerThread({
            driver: CODEX_DRIVER,
            nativeThreadId: "native-auth",
          }),
          providerTurnId: idAllocator.derive.providerTurn({
            driver: CODEX_DRIVER,
            nativeTurnId: "native-auth",
          }),
          runOrdinal: 1,
          status: "completed",
          failure: null,
          threadDisposition: "reusable",
        });
        assert.isTrue(Option.isSome(yield* Fiber.join(consumed)));
        assert.deepEqual(yield* Ref.get(failures), [
          {
            instanceId: modelSelection.instanceId,
            message: "OAuth access token has been revoked.",
          },
        ]);
      }).pipe(
        Effect.provide(
          makeTestLayer({
            state,
            idleTimeoutMs: 60_000,
            onAuthenticationFailure: (failure) =>
              Ref.update(failures, (current) => [...current, failure]).pipe(Effect.as([])),
          }),
        ),
      );
    }),
);

it.effect.each(
  ([true, false] as const).map((workspaceCapability) => ({
    caseTitle: `ProviderSessionManagerV2 shares different project workspaces only with explicit per-thread authority (${workspaceCapability})`,
    workspaceCapability,
  })),
)("$caseTitle", ({ workspaceCapability }) =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const fs = yield* FileSystem.FileSystem;
    const firstCwd = yield* fs.makeTempDirectoryScoped();
    const secondCwd = yield* fs.makeTempDirectoryScoped();
    const capabilities = {
      ...CodexCapabilities,
      sessions: {
        ...CodexCapabilities.sessions,
        supportsPerThreadWorkspace: workspaceCapability,
      },
    };
    yield* Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const allocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      const now = yield* DateTime.now;
      const firstThread = ThreadId.make("pooled-workspace-first");
      const secondThread = ThreadId.make("pooled-workspace-second");
      const providerSessionId = yield* allocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId: firstThread,
      });
      yield* sink.write({
        events: [
          yield* makeThreadCreatedEvent({ idAllocator: allocator, threadId: firstThread, now }),
          yield* makeThreadCreatedEvent({
            idAllocator: allocator,
            threadId: secondThread,
            now,
          }),
        ],
      });
      const firstRuntime = yield* manager.open({
        threadId: firstThread,
        providerSessionId,
        modelSelection,
        runtimePolicy: { ...runtimePolicy, cwd: firstCwd },
      });
      const result = yield* Effect.result(
        manager.open({
          threadId: secondThread,
          providerSessionId,
          modelSelection,
          runtimePolicy: { ...runtimePolicy, cwd: secondCwd },
        }),
      );
      if (workspaceCapability === true) {
        assert.equal(result._tag, "Success");
        if (result._tag === "Success") assert.equal(result.success, firstRuntime);
        for (const threadId of [firstThread, secondThread]) {
          const native = {
            ...makeProviderThread({ threadId, providerSessionId, now, idAllocator: allocator }),
            id: allocator.derive.providerThread({
              driver: CODEX_DRIVER,
              nativeThreadId: threadId,
            }),
            nativeThreadRef: {
              driver: CODEX_DRIVER,
              nativeId: String(threadId),
              strength: "strong" as const,
            },
          };
          yield* firstRuntime.resumeThread({
            providerThread: native,
            threadId,
            modelSelection,
            runtimePolicy: {
              ...runtimePolicy,
              cwd: threadId === firstThread ? firstCwd : secondCwd,
            },
          });
        }
        assert.equal((yield* Ref.get(state)).resumeCount, 2);
        assert.deepEqual((yield* Ref.get(state)).resumedWorkspaces, [
          { threadId: firstThread, cwd: firstCwd },
          { threadId: secondThread, cwd: secondCwd },
        ]);
        assert.isDefined(yield* mcpSessions.read(secondThread));
      } else {
        assert.equal(result._tag, "Failure");
        if (result._tag === "Failure")
          assert.equal(result.failure._tag, "ProviderSessionOpenError");
        assert.isUndefined(yield* mcpSessions.read(secondThread));
      }
      assert.equal(firstRuntime.providerSession.cwd, firstCwd);
      assert.equal((yield* Ref.get(state)).openCount, 1);
      assert.equal((yield* Ref.get(state)).closeCount, 0);
    }).pipe(Effect.provide(makeTestLayer({ state, idleTimeoutMs: 60_000, capabilities })));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("ProviderSessionManagerV2 grants device tools by default once device support is on", () =>
  Effect.gen(function* () {
    const enabled = yield* runBrowserAccessScenario({
      enableAgentBrowserAccess: false,
      enableDeviceSupport: true,
    });
    assert.isTrue(enabled?.capabilities.has("device"));
    const supportOff = yield* runBrowserAccessScenario({ enableAgentBrowserAccess: false });
    assert.isFalse(supportOff?.capabilities.has("device"));
  }),
);

it.effect(
  "ProviderSessionManagerV2 withholds only the overridden capability for a missing project",
  () =>
    Effect.gen(function* () {
      const captured = yield* runBrowserAccessScenario({
        enableAgentBrowserAccess: true,
        enableAgentDeviceAccess: true,
        deviceOverride: false,
        projectExists: false,
      });
      assert.isDefined(captured);
      assert.isTrue(captured!.capabilities.has("preview"));
      assert.isFalse(captured!.capabilities.has("device"));
    }),
);

const linear: EligibleConnector = {
  connectorId: ConnectorId.make("con_linear0001"),
  serverName: "linear",
  displayName: "Linear",
};
const notion: EligibleConnector = {
  connectorId: ConnectorId.make("con_notion0001"),
  serverName: "notion",
  displayName: "Notion",
};
const github: EligibleConnector = {
  connectorId: ConnectorId.make("con_github0001"),
  serverName: "github",
  displayName: "GitHub",
};

const connectorRuntimeLayer = (resolution: Ref.Ref<ConnectorDeliveryResolution>) =>
  Layer.mock(ConnectorRuntime)({ resolveDelivery: () => Ref.get(resolution) });

it.effect(
  "ProviderSessionManagerV2 delivers connectors, reuses only an equal set, and records receipts",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const mcpConfigs = yield* Ref.make<
        ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
      >([]);
      const resolution = yield* Ref.make<ConnectorDeliveryResolution>({
        eligible: [linear, github],
        skipped: [{ ...notion, reason: "needs-auth" }],
      });
      const receipts = yield* ExtensionDeliveryReceiptsLive.make;
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const registry = yield* McpSessionRegistry.McpSessionRegistry;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-provider-session-manager-connectors");
        const openSession = Effect.gen(function* () {
          const providerSessionId = yield* idAllocator.allocate.providerSession({
            providerInstanceId: modelSelection.instanceId,
            threadId,
          });
          yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
          const config = (yield* Ref.get(mcpConfigs)).at(-1);
          assert.isDefined(config);
          return config!;
        });
        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });

        const first = yield* openSession;
        // `github` collides with a server the provider reports natively.
        assert.deepEqual(first.connectors, [
          { ...linear, url: "http://127.0.0.1:43123/mcp/connectors/con_linear0001" },
        ]);
        const firstToken = first.authorizationHeader.replace(/^Bearer\s+/, "");
        assert.deepEqual(
          (yield* registry.resolve(firstToken))?.connectorIds,
          new Set(["con_linear0001"]),
        );
        const firstReceipt = Option.getOrUndefined(yield* receipts.get(threadId));
        assert.deepEqual(firstReceipt?.providerSessionId, first.providerSessionId);
        assert.deepEqual(firstReceipt?.delivered, [{ kind: "connector", ...linear }]);
        assert.deepEqual(firstReceipt?.skipped, [
          { entry: { kind: "connector", ...notion }, reason: "needs-auth" },
          { entry: { kind: "connector", ...github }, reason: "name-collision" },
        ]);

        // Same delivered set: the long-lived credential is reused.
        const reused = yield* openSession;
        assert.equal(reused.providerSessionId, first.providerSessionId);

        // A newly connected connector changes the set: re-issue and revoke the old token.
        yield* Ref.set(resolution, { eligible: [linear, notion, github], skipped: [] });
        const reissued = yield* openSession;
        assert.notEqual(reissued.providerSessionId, first.providerSessionId);
        assert.deepEqual(
          reissued.connectors.map((connector) => connector.serverName),
          ["linear", "notion"],
        );
        assert.isUndefined(yield* registry.resolve(firstToken));
        const latest = Option.getOrUndefined(yield* receipts.get(threadId));
        assert.equal(latest?.providerSessionId, reissued.providerSessionId);
        assert.deepEqual(latest?.skipped, [
          { entry: { kind: "connector", ...github }, reason: "name-collision" },
        ]);
      });

      yield* effect.pipe(
        Effect.provide(
          makeTestLayer({
            state,
            idleTimeoutMs: 1_000,
            capabilities: ExclusiveCapabilities,
            mcpConfigs,
            extensionsLayer: Layer.merge(
              connectorRuntimeLayer(resolution),
              Layer.succeed(ExtensionDeliveryReceipts, receipts),
            ),
            providers: [
              {
                instanceId: modelSelection.instanceId,
                driver: ProviderDriverKind.make("codex"),
                status: "ready",
                enabled: true,
                installed: true,
                auth: { status: "authenticated" },
                checkedAt: "2026-10-21T00:00:00.000Z",
                version: "synthetic",
                models: [],
                slashCommands: [],
                skills: [],
                mcpServers: [{ name: "github", status: "connected" }],
              },
            ],
          }),
        ),
      );
    }),
);

it.effect(
  "ProviderSessionManagerV2 stops withholding an ACP connector once its equivalent settings server is off",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const mcpConfigs = yield* Ref.make<
        ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
      >([]);
      const transport = { type: "http", url: "https://docs.example.com/mcp", headers: [] } as const;
      const docs: EligibleConnector = {
        connectorId: ConnectorId.make("con_docs00001"),
        serverName: "docs",
        displayName: "Docs",
        serviceIdentity: settingsServerIdentity({
          name: McpServerName.make("my-docs"),
          transport,
        })!,
      };
      const resolution = yield* Ref.make<ConnectorDeliveryResolution>({
        eligible: [docs],
        skipped: [],
      });
      const settingsLayer = ServerSettings.layerTest({
        mcpServers: { "my-docs": { enabled: true, transport } },
      });
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const settings = yield* ServerSettings.ServerSettingsService;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-provider-session-manager-acp-same-service");
        const openSession = Effect.gen(function* () {
          const providerSessionId = yield* idAllocator.allocate.providerSession({
            providerInstanceId: modelSelection.instanceId,
            threadId,
          });
          yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
          return (yield* Ref.get(mcpConfigs)).at(-1)!;
        });
        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });

        const first = yield* openSession;
        assert.deepEqual(first.httpSettingsSameServiceConnectors, ["docs"]);

        yield* settings.updateSettings({
          mcpServers: { "my-docs": { enabled: false, transport } },
        });
        const reused = yield* openSession;
        assert.equal(reused.providerSessionId, first.providerSessionId);
        // The agent no longer gets the settings server, so it gets the connector.
        assert.deepEqual(reused.httpSettingsSameServiceConnectors ?? [], []);
      });

      yield* effect.pipe(
        Effect.provide(
          Layer.merge(
            makeTestLayer({
              state,
              idleTimeoutMs: 1_000,
              driver: ProviderDriverKind.make("droid"),
              mcpConfigs,
              serverSettingsLayer: settingsLayer,
              extensionsLayer: Layer.merge(
                connectorRuntimeLayer(resolution),
                Layer.succeed(ExtensionDeliveryReceipts, yield* ExtensionDeliveryReceiptsLive.make),
              ),
            }),
            settingsLayer,
          ),
        ),
      );
    }),
);

it.effect("ProviderSessionManagerV2 delivers no connectors to an unreviewed driver", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const mcpConfigs = yield* Ref.make<
      ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
    >([]);
    const resolution = yield* Ref.make<ConnectorDeliveryResolution>({
      eligible: [linear],
      skipped: [],
    });
    const receipts = yield* ExtensionDeliveryReceiptsLive.make;
    const effect = Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-provider-session-manager-unsupported-connectors");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* eventSink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
      assert.deepEqual((yield* Ref.get(mcpConfigs)).at(-1)?.connectors, []);
      const receipt = Option.getOrUndefined(yield* receipts.get(threadId));
      assert.deepEqual(receipt?.delivered, []);
      assert.deepEqual(receipt?.skipped, [
        { entry: { kind: "connector", ...linear }, reason: "transport-unsupported" },
      ]);
    });
    yield* effect.pipe(
      Effect.provide(
        makeTestLayer({
          state,
          idleTimeoutMs: 1_000,
          driver: ProviderDriverKind.make("unreviewed-driver"),
          mcpConfigs,
          extensionsLayer: Layer.merge(
            connectorRuntimeLayer(resolution),
            Layer.succeed(ExtensionDeliveryReceipts, receipts),
          ),
        }),
      ),
    );
  }),
);

it.effect(
  "ProviderSessionManagerV2 issues MCP credentials whose Scient skill, compute and thread scope work, and revokes them on close",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const mcpConfigs = yield* Ref.make<
        ReadonlyArray<McpProviderSession.McpProviderSessionConfig | undefined>
      >([]);
      const effect = Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const registry = yield* McpSessionRegistry.McpSessionRegistry;
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-provider-session-manager-mcp");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });

        yield* eventSink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        yield* manager.open({
          threadId,
          providerSessionId,
          modelSelection,
          runtimePolicy,
        });

        const captured = (yield* Ref.get(mcpConfigs))[0];
        assert.isDefined(captured);
        assert.equal(captured?.threadId, threadId);
        assert.equal(captured?.providerInstanceId, modelSelection.instanceId);
        assert.equal(captured?.endpoint, "http://127.0.0.1:43123/mcp");
        const token = captured?.authorizationHeader.replace(/^Bearer\s+/, "");
        assert.isDefined(token);
        const resolved = yield* registry.resolve(token!);
        assert.equal(resolved?.thread.threadId, threadId);
        assert.deepEqual(
          resolved?.capabilities,
          new Set([
            "preview",
            "orchestration",
            "worktree",
            "pull-requests",
            "issues",
            "documents:build",
            "compute",
            "transcription",
            "podcasts:read",
            "podcasts:write",
            "podcasts:narrate",
            "sources:read",
            "sources:write",
            "skills:write",
            "threads:read",
            "accounts",
            "whatsapp",
            "skills:read",
          ]),
        );

        if (resolved === undefined)
          return yield* Effect.die("The manager-issued token must resolve");
        const invocation = scientInvocationForMcp(resolved);
        const discovery = yield* dispatchScientOperation(
          "skills.list",
          listScientSkillsForInvocation(),
        ).pipe(Effect.provideService(AgentInvocationContext, invocation));
        assert.equal(discovery.scope.status, "pending");
        const inventory = yield* dispatchScientOperation(
          "compute.inventory",
          listScientComputeInventory(),
        ).pipe(
          Effect.provideService(AgentInvocationContext, invocation),
          Effect.provide(
            Layer.mergeAll(
              Layer.mock(ComputeMcpGateway)({
                runtimeInventory: () => Effect.succeed({ languages: [] }),
                inspectRuntimes: () =>
                  Effect.succeed({
                    contractVersion: 1 as const,
                    scope: "environment" as const,
                    languages: [],
                  }),
              }),
              Layer.mock(WorkspaceBindingResolver)({
                resolveThread: () =>
                  Effect.fail(
                    new WorkspaceBindingResolutionError({
                      operation: "test-resolve",
                      kind: "project-required",
                    }),
                  ),
              }),
            ),
          ),
        );
        assert.deepEqual(inventory, { languages: [], notFound: [] });
        // The grant admits the reader; this thread simply retains no such handoff.
        const missingSummary = yield* dispatchScientOperation(
          "threads.handoff-summary.read",
          readHandoffSummaryForInvocation({
            threadId,
            contextHandoffId: ContextHandoffId.make("handoff-missing"),
          }),
        ).pipe(Effect.provideService(AgentInvocationContext, invocation), Effect.flip);
        assert.instanceOf(missingSummary, ScientHandoffSummaryReadToolError);
        assert.equal(missingSummary.code, "thread_not_found");
        const release = BUILT_IN_SKILL_RELEASES.find(
          (candidate) => candidate.name === "improve-workspace-readiness",
        );
        if (release === undefined)
          return yield* Effect.die("Expected the immutable built-in skill release");
        const releaseKey = skillReleaseKey(release);
        const descriptor = {
          releaseKey,
          id: release.id,
          name: release.name,
          description: release.description,
          origin: release.origin,
          activationScope: "user" as const,
          invocationPolicy: "explicit" as const,
        };
        const planner = {
          resolve: () =>
            Effect.succeed({
              delivery: "mcp" as const,
              catalogStatus: "complete" as const,
              releases: new Map([[releaseKey, release]]),
              skills: [descriptor],
              diagnostics: [],
            }),
        };
        yield* prepareScientV2SkillScope({
          threadId,
          driver: CODEX_DRIVER,
          mcpSessionInjection: true,
          projectRoot: undefined,
          text: "Prepare selected skill",
          selectedScientSkillNames: [release.name],
          disabledSkills: [],
        }).pipe(
          Effect.provideService(ScientSkillSessionPlanner, planner),
          Effect.flatMap((prepared) => prepared.publish),
        );
        const selectedScope = yield* registry.resolve(token!);
        if (selectedScope === undefined)
          return yield* Effect.die("Stable native credential was lost");
        const loaded = yield* dispatchScientOperation(
          "skills.load",
          loadScientSkillForInvocation({ name: release.name }),
        ).pipe(
          Effect.provideService(AgentInvocationContext, scientInvocationForMcp(selectedScope)),
        );
        assert.equal(loaded.instructions, release.instructions);
        assert.equal(loaded.skill.releaseKey, releaseKey);
        yield* prepareScientV2SkillScope({
          threadId,
          driver: CODEX_DRIVER,
          mcpSessionInjection: true,
          projectRoot: undefined,
          text: "Clear selection",
          selectedScientSkillNames: [],
          disabledSkills: [],
        }).pipe(
          Effect.provideService(ScientSkillSessionPlanner, planner),
          Effect.flatMap((prepared) => prepared.publish),
        );
        const clearedScope = yield* registry.resolve(token!);
        if (clearedScope === undefined)
          return yield* Effect.die("Stable native credential was lost");
        const unavailable = yield* dispatchScientOperation(
          "skills.load",
          loadScientSkillForInvocation({ name: release.name }),
        ).pipe(
          Effect.provideService(AgentInvocationContext, scientInvocationForMcp(clearedScope)),
          Effect.flip,
        );
        assert.equal(unavailable._tag, "ScientSkillToolError");

        yield* manager.close(providerSessionId);
        assert.isUndefined(yield* mcpSessions.read(threadId));
        assert.isUndefined(yield* registry.resolve(token!));
      });

      yield* effect.pipe(
        Effect.provide(
          Layer.merge(
            makeTestLayer({
              state,
              idleTimeoutMs: 1_000,
              mcpConfigs,
            }),
            TestLegacyImporterLayer,
          ),
        ),
      );
    }),
);

it.effect(
  "ProviderSessionManagerV2 grants Accounts and WhatsApp to a thread a link started as to a local one",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const now = yield* DateTime.now;
        const grantsFor = Effect.fn("grantsFor")(function* (
          name: string,
          access: "full-access" | "auto" | undefined,
        ) {
          const threadId = ThreadId.make(`thread-link-grants-${name}`);
          const created = yield* makeThreadCreatedEvent({ idAllocator, threadId, now });
          yield* eventSink.write({
            events: [
              access === undefined
                ? created
                : {
                    ...created,
                    payload: {
                      ...created.payload,
                      linkOrigin: { sessionId: `session-${name}`, label: "Desk", access },
                    },
                  },
            ],
          });
          yield* manager.open({
            threadId,
            providerSessionId: yield* idAllocator.allocate.providerSession({
              providerInstanceId: modelSelection.instanceId,
              threadId,
            }),
            modelSelection,
            runtimePolicy,
          });
          const configured = yield* mcpSessions.read(threadId);
          return [...(configured?.capabilities ?? [])].toSorted();
        });
        const local = yield* grantsFor("local", undefined);
        assert.includeMembers(local, ["accounts", "whatsapp"]);
        assert.deepEqual(yield* grantsFor("full", "full-access"), local);
        assert.deepEqual(yield* grantsFor("auto", "auto"), local);
      }).pipe(Effect.provide(makeTestLayer({ state, idleTimeoutMs: 1000 })));
    }),
);

it.effect(
  "ProviderSessionManagerV2 closes an instance's idle sessions and keeps one that owns a turn",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const open = Effect.fn("open")(function* (name: string) {
          const threadId = ThreadId.make(`thread-close-idle-${name}`);
          const providerSessionId = yield* idAllocator.allocate.providerSession({
            providerInstanceId: modelSelection.instanceId,
            threadId,
          });
          yield* eventSink.write({
            events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
          });
          yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
          return { threadId, providerSessionId };
        });
        const idle = yield* open("idle");
        const working = yield* open("working");
        const providerThread = makeProviderThread({
          idAllocator,
          threadId: working.threadId,
          providerSessionId: working.providerSessionId,
          now,
          nativeThreadId: "native-close-idle-working",
        });
        const turnStarted = yield* Deferred.make<void>();
        const turnDone = yield* Deferred.make<void>();
        const turn = yield* manager
          .holdForTurnStart(
            {
              providerSessionId: working.providerSessionId,
              providerThreadId: providerThread.id,
              runOrdinal: 1,
            },
            Deferred.succeed(turnStarted, undefined).pipe(Effect.andThen(Deferred.await(turnDone))),
          )
          .pipe(Effect.forkChild);
        yield* Deferred.await(turnStarted);

        assert.isFalse(yield* manager.closeIdleInstance(modelSelection.instanceId));
        assert.isFalse(yield* manager.isLive(idle.providerSessionId));
        assert.isTrue(yield* manager.isLive(working.providerSessionId));

        yield* Deferred.succeed(turnDone, undefined);
        yield* Fiber.join(turn);
        assert.isTrue(yield* manager.closeIdleInstance(modelSelection.instanceId));
        assert.isFalse(yield* manager.isLive(working.providerSessionId));
      }).pipe(Effect.provide(makeTestLayer({ state, idleTimeoutMs: 60_000 })));
    }),
);

it.effect.each(
  (["idle", "turn", "background work"] as const).map((busy) => ({
    caseTitle: `replaces a process on old model keys once it is idle (${busy})`,
    busy,
  })),
)("$caseTitle", ({ busy }) =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const replacementRequested = yield* Deferred.make<void>();
    const backgroundWork = yield* Ref.make(busy === "background work");
    const closed = yield* Queue.unbounded<void>();
    yield* Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-replaced-model-keys");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* sink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      const open = manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
      const runtime = yield* open;
      const providerThread = makeProviderThread({ idAllocator, threadId, providerSessionId, now });
      const runId = idAllocator.derive.run({ threadId, ordinal: 1 });
      const startTurn = Effect.gen(function* () {
        yield* runtime.startTurn({
          appThread: (yield* projectionStore.getThreadProjection(threadId)).thread,
          threadId,
          runId,
          runOrdinal: 1,
          providerTurnOrdinal: 1,
          attemptId: idAllocator.derive.runAttempt({ runId, attemptOrdinal: 1 }),
          rootNodeId: idAllocator.derive.rootNode({ runId }),
          providerThread,
          message: {
            createdBy: "user",
            creationSource: "web",
            messageId: yield* idAllocator.allocate.message({ threadId, ordinal: 1 }),
            text: "hello",
            attachments: [],
          },
          modelSelection,
          runtimePolicy,
        });
      });
      const endTurn = Effect.gen(function* () {
        const queue = (yield* Ref.get(state)).eventQueues.get(String(providerSessionId))!;
        yield* Queue.offer(queue, {
          type: "turn.terminal",
          driver: CODEX_DRIVER,
          providerThreadId: providerThread.id,
          providerTurnId: idAllocator.derive.providerTurn({
            driver: CODEX_DRIVER,
            nativeTurnId: "native-turn-replaced-keys",
          }),
          runOrdinal: 1,
          status: "completed",
          failure: null,
          threadDisposition: "reusable",
        });
      });

      if (busy === "turn") yield* startTurn;
      yield* Deferred.succeed(replacementRequested, undefined);
      if (busy !== "idle") {
        yield* TestClock.adjust("1 second");
        assert.isTrue(yield* manager.isLive(providerSessionId));
        // A message sent meanwhile joins the process; replacing it would end that work.
        assert.strictEqual(yield* open, runtime);
        // The agent's own turn follows the work it waited for.
        yield* Ref.set(backgroundWork, false);
        if (busy === "background work") yield* startTurn;
        yield* endTurn;
      }
      // No idle timeout has to pass, and a dev server the agent left open does not delay it.
      yield* Queue.take(closed).pipe(Effect.timeout("5 seconds"), TestClock.withLive);
      assert.isFalse(yield* manager.isLive(providerSessionId));
      const session = (yield* projectionStore.getThreadProjection(threadId)).providerSessions.find(
        ({ id }) => id === providerSessionId,
      );
      assert.equal(session?.status, "stopped");
      assert.isNull(session?.lastError);
      assert.notStrictEqual(yield* open, runtime);
      assert.equal((yield* Ref.get(state)).openCount, 2);
    }).pipe(
      Effect.provide(
        makeTestLayer({
          state,
          idleTimeoutMs: 60_000,
          replacementRequested,
          hasPendingBackgroundWork: Ref.get(backgroundWork),
          closeSession: () => Queue.offer(closed, undefined).pipe(Effect.asVoid),
          portDiscoveryLayer: Layer.mock(PortScanner.PortDiscovery)({
            trackAgent: () => () => undefined,
            hasAgentServerForThreads: () => Effect.succeed(true),
          }),
        }),
      ),
    );
  }),
);

it.effect.each(
  (["unnoticed", "reserved", "closing"] as const).map((timing) => ({
    caseTitle: `a message never runs on replaced model keys (${timing} session)`,
    timing,
  })),
)("$caseTitle", ({ timing }) =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const replacementRequested = yield* Deferred.make<void>();
    const closing = yield* Deferred.make<void>();
    const finishClose = yield* Deferred.make<void>();
    if (timing !== "closing") yield* Deferred.succeed(finishClose, undefined);
    yield* Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make(`thread-replaced-keys-${timing}`);
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* sink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      const open = manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
      const runtime = yield* open;

      // A turn start reserves its session first, which holds off the idle release.
      if (timing === "reserved") yield* reserveSessionForStartup(manager, providerSessionId);
      if (timing !== "unnoticed") yield* Deferred.succeed(replacementRequested, undefined);
      if (timing === "closing")
        yield* Deferred.await(closing).pipe(Effect.timeout("5 seconds"), TestClock.withLive);
      else assert.isTrue(yield* manager.isLive(providerSessionId));
      const next = yield* open.pipe(Effect.forkScoped({ startImmediately: true }));
      if (timing === "closing") {
        // The message waits for the old process instead of failing as busy.
        const early = yield* Fiber.await(next).pipe(
          Effect.timeoutOption("200 millis"),
          TestClock.withLive,
        );
        assert.isTrue(Option.isNone(early));
      }
      yield* Deferred.succeed(finishClose, undefined);
      const replacement = yield* Fiber.join(next).pipe(
        Effect.timeout("5 seconds"),
        TestClock.withLive,
      );
      assert.notStrictEqual(replacement, runtime);
      assert.equal((yield* Ref.get(state)).openCount, 2);
    }).pipe(
      Effect.ensuring(Deferred.succeed(finishClose, undefined)),
      Effect.scoped,
      Effect.provide(
        makeTestLayer({
          state,
          idleTimeoutMs: 60_000,
          replacementRequested,
          // A key saved a moment ago, which only a check against the saved settings shows.
          ...(timing === "unnoticed"
            ? {
                checkReplacement: Deferred.succeed(replacementRequested, undefined).pipe(
                  Effect.asVoid,
                ),
              }
            : {}),
          closeSession: () =>
            Deferred.succeed(closing, undefined).pipe(Effect.andThen(Deferred.await(finishClose))),
        }),
      ),
    );
  }),
);

it.effect(
  "refreshes changed plugin hooks on reuse only after servers and background work finish",
  () =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const listening = yield* Ref.make(true);
      const backgroundWork = yield* Ref.make(false);
      const hooksChanged = yield* Ref.make(false);
      const replacementRequested = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const sink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make("thread-changed-hooks");
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* sink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        const open = manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
        const runtime = yield* open;
        yield* Ref.set(hooksChanged, true);
        yield* TestClock.adjust("1 minute");
        assert.strictEqual(yield* open, runtime);
        yield* Ref.set(listening, false);
        yield* Ref.set(backgroundWork, true);
        assert.strictEqual(yield* open, runtime);
        yield* Ref.set(backgroundWork, false);
        const refreshed = yield* open;
        assert.notStrictEqual(refreshed, runtime);
        assert.equal((yield* Ref.get(state)).openCount, 2);

        // Replaced keys still take priority over a listening server.
        yield* Ref.set(listening, true);
        yield* reserveSessionForStartup(manager, providerSessionId);
        yield* Deferred.succeed(replacementRequested, undefined);
        assert.notStrictEqual(yield* open, refreshed);
      }).pipe(
        Effect.provide(
          makeTestLayer({
            state,
            idleTimeoutMs: 60_000,
            replacementRequested,
            pluginHooksChanged: Ref.get(hooksChanged),
            hasPendingBackgroundWork: Ref.get(backgroundWork),
            portDiscoveryLayer: Layer.mock(PortScanner.PortDiscovery)({
              trackAgent: () => () => undefined,
              hasAgentServerForThreads: () => Ref.get(listening),
            }),
          }),
        ),
      );
    }),
);

it.effect("keeps silent background work alive past the idle pin cap beside a dev server", () =>
  Effect.gen(function* () {
    const state = yield* Ref.make(emptyState);
    const replacementRequested = yield* Deferred.make<void>();
    yield* Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread-replaced-keys-silent-work");
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId,
      });
      yield* sink.write({
        events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
      });
      yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
      yield* Deferred.succeed(replacementRequested, undefined);
      for (let check = 0; check < 5; check += 1) {
        yield* TestClock.adjust("1 minute");
        yield* Effect.yieldNow;
      }
      assert.isTrue(yield* manager.isLive(providerSessionId));
    }).pipe(
      Effect.provide(
        makeTestLayer({
          state,
          idleTimeoutMs: 60_000,
          maxIdlePinMs: 2 * 60_000,
          replacementRequested,
          hasPendingBackgroundWork: Effect.succeed(true),
          portDiscoveryLayer: Layer.mock(PortScanner.PortDiscovery)({
            trackAgent: () => () => undefined,
            hasAgentServerForThreads: () => Effect.succeed(true),
          }),
        }),
      ),
    );
  }),
);

// A close that times out records its session stopped while the process can still write to its
// folder; a detach (as when its thread is deleted) releases it the same way. Storage cleanup and
// file restore read the folder from this list.
it.effect.each(["close", "detach", "interrupted close"] as const)(
  "lists a released session's folder while its timed-out %s still runs",
  (release) =>
    Effect.gen(function* () {
      const state = yield* Ref.make(emptyState);
      const started = yield* Deferred.make<void>();
      const finishClose = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const sink = yield* EventSink.EventSinkV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make(`thread-timed-out-${release}-folder`);
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId,
        });
        yield* sink.write({
          events: [yield* makeThreadCreatedEvent({ idAllocator, threadId, now })],
        });
        yield* manager.open({ threadId, providerSessionId, modelSelection, runtimePolicy });
        assert.deepEqual(yield* manager.getClosingSessionFolders!(), []);

        const released = yield* (
          release !== "detach"
            ? manager.close(providerSessionId)
            : manager.detach({ providerSessionId, threadId })
        ).pipe(Effect.forkChild);
        if (release === "interrupted close") {
          yield* Deferred.await(started);
          // A second caller can detach without cancelling the original retirement.
          const joining = yield* manager
            .close(providerSessionId)
            .pipe(Effect.forkChild({ startImmediately: true }));
          assert.isUndefined(joining.pollUnsafe());
          yield* Fiber.interrupt(joining);
          const interrupting = yield* Fiber.interrupt(released).pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* TestClock.adjust("29 seconds");
          assert.isUndefined(interrupting.pollUnsafe());
          yield* TestClock.adjust("2 seconds");
          assert.isDefined(interrupting.pollUnsafe());
        } else {
          yield* TestClock.adjust("31 seconds");
        }
        yield* Fiber.await(released);
        if (release !== "detach") {
          const recorded = (yield* projections.getThreadProjection(threadId)).providerSessions.find(
            ({ id }) => id === providerSessionId,
          );
          assert.equal(recorded?.status, "stopped");
          // The recorded status no longer shows its folder; the manager does.
          assert.isUndefined((yield* projections.getLiveSessionCwds()).get(threadId));
        }
        // A detached session keeps its folder listed whatever the records say: deleting a thread
        // also drops its binding (CheckpointRestoreSafety.scient.test.ts covers that side).
        assert.deepEqual(yield* manager.getClosingSessionFolders!(), [
          {
            providerSessionId,
            cwd: runtimePolicy.cwd,
            threadIds: release !== "detach" ? [threadId] : [],
          },
        ]);

        yield* Deferred.succeed(finishClose, undefined);
        yield* manager.close(providerSessionId);
        assert.isFalse(yield* manager.isLive(providerSessionId));
        assert.deepEqual(yield* manager.getClosingSessionFolders!(), []);
      }).pipe(
        Effect.ensuring(Deferred.succeed(finishClose, undefined)),
        Effect.provide(
          makeTestLayer({
            state,
            idleTimeoutMs: 60_000,
            capabilities: ExclusiveCapabilities,
            closeSession: () =>
              Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Deferred.await(finishClose)),
              ),
          }),
        ),
      );
    }),
);
