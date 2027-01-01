import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as CodexInstallation from "./CodexInstallation.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, it, assert } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ClaudeSettings } from "@t3tools/contracts/settings";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import {
  applyAutomaticModelDefaults,
  createModelCapabilities,
  markDefaultHiddenModels,
} from "@t3tools/shared/model";
import { checkClaudeProviderStatus } from "./ClaudeProvider.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as ModelManifest from "./ModelManifest.ts";
import { applyProviderCompatibility } from "./providerCompatibility.ts";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import {
  mergeProviderSnapshot,
  upsertProviderWorkspaceSnapshot,
  layer as ProviderRegistryLive,
} from "./ProviderRegistry.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettingsModule from "../serverSettings.ts";
import * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as ProviderInstanceRegistry from "./ProviderInstanceRegistry.ts";
import * as ProviderInstanceRegistryMutator from "./ProviderInstanceRegistryMutator.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";

const layerUnusedMutator = Layer.mock(
  ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutator,
)({});

const decodeClaudeSettings = Schema.decodeSync(ClaudeSettings);

const defaultClaudeSettings: ClaudeSettings = decodeClaudeSettings({});

process.env.T3CODE_CURSOR_ENABLED = "1";

// ── Test helpers ────────────────────────────────────────────────────

const encoder = new TextEncoder();
const TEST_EPOCH = DateTime.makeUnsafe("1970-01-01T00:00:00.000Z");
const withBundledCompatibility = (snapshot: ServerProvider) =>
  applyProviderCompatibility(
    snapshot,
    undefined,
    ModelManifest.BUNDLED_MODEL_MANIFEST.compatibility,
  );
// A live instance's snapshots carry its native-inventory generation.
const withoutLiveInventoryGeneration = ({
  nativeInventoryGeneration,
  ...snapshot
}: ServerProvider) => {
  assert.isString(nativeInventoryGeneration);
  return snapshot;
};

const TestHttpClientLive = Layer.merge(
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({ version: "0.0.0" }))),
    ),
  ),
  Layer.succeed(
    PtyAdapter.PtyAdapter,
    PtyAdapter.PtyAdapter.of({
      spawn: () => Effect.die("PTY must not start in provider registry tests"),
    }),
  ),
).pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      ModelManifest.layerTest,
      ProviderLatestVersions.layer,
      McpProviderSessions.layer,
    ),
  ),
);

const BackgroundPolicyAlwaysRunLayer = Layer.mock(BackgroundPolicy.BackgroundPolicy)({
  reportClientActivity: () => Effect.void,
  removeRpcClient: () => Effect.void,
  snapshot: Effect.succeed({
    hostPower: {
      source: "unknown",
      idle: "unknown",
      idleSeconds: null,
      locked: "unknown",
      suspended: false,
      onBattery: "unknown",
      lowPowerMode: "unknown",
      thermalState: "unknown",
      stale: true,
      updatedAt: TEST_EPOCH,
    },
    leases: [],
    activeForegroundLeaseCount: 0,
    activeScopeKeys: [],
    shouldRunOpportunisticWork: true,
    updatedAt: TEST_EPOCH,
  }),
  shouldRunScopeWork: () => Effect.succeed(true),
  shouldRunOpportunisticWork: Effect.succeed(true),
});

function selectDescriptor(
  id: string,
  label: string,
  options: ReadonlyArray<{ id: string; label: string; isDefault?: boolean }>,
) {
  return {
    id,
    label,
    type: "select" as const,
    options: [...options],
    ...(options.find((option) => option.isDefault)?.id
      ? { currentValue: options.find((option) => option.isDefault)?.id }
      : {}),
  };
}

function mockHandle(result: { stdout: string; stderr: string; code: number }) {
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(1),
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(result.code)),
    exitStatus: Effect.map(Effect.succeed(ChildProcessSpawner.ExitCode(result.code)), (code) => ({
      _tag: "Exited" as const,
      code,
    })),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
    stdin: Sink.drain,
    stdout: Stream.make(encoder.encode(result.stdout)),
    stderr: Stream.make(encoder.encode(result.stderr)),
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });
}

function mockSpawnerLayer(
  handler: (args: ReadonlyArray<string>) => {
    stdout: string;
    stderr: string;
    code: number;
  },
) {
  return Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make((command) => {
      const cmd = command as unknown as { args: ReadonlyArray<string> };
      return Effect.succeed(mockHandle(handler(cmd.args)));
    }),
  );
}

const TestNodeServices = Layer.mergeAll(
  NodeServices.layer,
  Layer.mock(CodexInstallation.CodexInstallation)({
    managedDirectory: "unused-managed-installation",
  }),
  Layer.mock(ServerSecretStore.ServerSecretStore)({}),
  Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
    getEnvironmentId: Effect.succeed(EnvironmentId.make("00000000-0000-4000-8000-000000000001")),
  }),
);

it.layer(Layer.mergeAll(TestNodeServices, ServerSettingsModule.layerTest(), TestHttpClientLive))(
  "ProviderRegistry",
  (it) => {
    describe("ProviderRegistryLive", () => {
      it("treats successful Pi discovery as authoritative while retaining failed-probe metadata", () => {
        const previous: ServerProvider = {
          driver: ProviderDriverKind.make("pi"),
          instanceId: ProviderInstanceId.make("pi"),
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "unknown" },
          version: null,
          checkedAt: "2026-08-31T00:00:00.000Z",
          models: [
            {
              slug: "local/test",
              name: "Test",
              isCustom: false,
              capabilities: {
                optionDescriptors: [
                  {
                    id: "thinkingLevel",
                    type: "select",
                    label: "Thinking",
                    options: [{ id: "high", label: "High" }],
                  },
                ],
              },
            },
          ],
          slashCommands: [{ name: "skill:test" }],
          skills: [],
        };
        const empty: ServerProvider = {
          ...previous,
          status: "warning",
          auth: { status: "unauthenticated", type: "pi" },
          models: [],
          slashCommands: [],
        };
        assert.deepStrictEqual(mergeProviderSnapshot(previous, empty).models, []);
        assert.deepStrictEqual(mergeProviderSnapshot(previous, empty).slashCommands, []);
        const failed: ServerProvider = {
          ...empty,
          status: "error",
          auth: { status: "unknown" },
        };
        assert.deepStrictEqual(mergeProviderSnapshot(previous, failed).models, previous.models);
        assert.deepStrictEqual(
          mergeProviderSnapshot(previous, failed).slashCommands,
          previous.slashCommands,
        );
        assert.strictEqual(
          mergeProviderSnapshot(previous, {
            ...previous,
            models: [{ ...previous.models[0]!, capabilities: null }],
          }).models[0]?.capabilities,
          null,
        );
      });

      it("keeps folder catalogs when an unchanged refresh differs only by what publishing derives", () => {
        const model = (slug: string, isDefault?: boolean) => ({
          slug,
          name: slug,
          isCustom: false,
          capabilities: null,
          ...(isDefault ? { isDefault } : {}),
        });
        // Antigravity reports Argon as its default; the curated list hides it, so publishing
        // marks it hidden and moves the default to a shown model.
        const refreshed: ServerProvider = {
          driver: ProviderDriverKind.make("antigravity"),
          instanceId: ProviderInstanceId.make("antigravity"),
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "authenticated" },
          version: "1.6.1",
          checkedAt: "2026-12-19T00:00:00.000Z",
          models: [model("gemini-4-argon", true), model("gemini-4-neon")],
          slashCommands: [],
          skills: [],
        };
        const publish = (provider: ServerProvider): ServerProvider => ({
          ...provider,
          models: applyAutomaticModelDefaults(
            provider.driver,
            markDefaultHiddenModels(
              provider.driver,
              provider.models,
              ModelManifest.featuredModels(ModelManifest.BUNDLED_MODEL_MANIFEST),
            ),
          ),
        });
        const published = upsertProviderWorkspaceSnapshot(
          publish(refreshed),
          "/project",
          refreshed,
        );
        assert.strictEqual(published.models[0]?.hiddenByDefault, true);
        assert.strictEqual(published.models[0]?.isDefault, undefined);
        const pending = (provider: ServerProvider) =>
          provider.workspaceSnapshots?.map(({ cwd, modelsPending }) => ({ cwd, modelsPending }));
        assert.deepStrictEqual(
          pending(mergeProviderSnapshot(published, refreshed, publish)),
          pending(published),
        );
        // A real catalog change still rescans the folder.
        assert.deepStrictEqual(
          pending(
            mergeProviderSnapshot(
              published,
              { ...refreshed, models: [...refreshed.models, model("gemini-helium")] },
              publish,
            ),
          ),
          [{ cwd: "/project", modelsPending: true }],
        );
      });

      it("replaces Scient Agent's models on a successful discovery and keeps them when the check fails", () => {
        const model = (slug: string) => ({ slug, name: slug, isCustom: false, capabilities: null });
        const previous: ServerProvider = {
          driver: ProviderDriverKind.make("scient"),
          instanceId: ProviderInstanceId.make("scient"),
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "unknown" },
          version: "0.1.0",
          checkedAt: "2026-10-02T00:00:00.000Z",
          models: [model("scient_one/model-a"), model("scient_two/model-b")],
          slashCommands: [],
          skills: [],
        };
        // A connection was detached: its model must leave the picker.
        const refreshed: ServerProvider = { ...previous, models: [model("scient_one/model-a")] };
        assert.deepStrictEqual(mergeProviderSnapshot(previous, refreshed).models, refreshed.models);
        // The agent has no model left at all.
        const empty: ServerProvider = { ...previous, status: "warning", models: [] };
        assert.deepStrictEqual(mergeProviderSnapshot(previous, empty).models, []);
        const failed: ServerProvider = { ...empty, status: "error" };
        assert.deepStrictEqual(mergeProviderSnapshot(previous, failed).models, previous.models);
        // A model that lost its reasoning levels must not keep the old selector.
        const withReasoning: ServerProvider = {
          ...previous,
          models: [
            {
              ...model("scient_one/model-a"),
              capabilities: {
                optionDescriptors: [
                  {
                    id: "thinkingLevel",
                    type: "select",
                    label: "Thinking",
                    options: [{ id: "high", label: "High" }],
                  },
                ],
              },
            },
          ],
        };
        assert.strictEqual(
          mergeProviderSnapshot(withReasoning, refreshed).models[0]?.capabilities,
          null,
        );
      });

      it("drops Oh My Pi's models when an updated release lists none", () => {
        const previous: ServerProvider = {
          driver: ProviderDriverKind.make("omp"),
          instanceId: ProviderInstanceId.make("omp"),
          enabled: true,
          installed: true,
          status: "ready",
          auth: { status: "unknown", required: false },
          version: "17.1.0",
          checkedAt: "2026-10-02T00:00:00.000Z",
          models: [{ slug: "ollama/llama", name: "Llama", isCustom: false, capabilities: null }],
          slashCommands: [],
          skills: [],
        };
        const empty: ServerProvider = {
          ...previous,
          status: "warning",
          version: "17.2.0",
          models: [],
        };
        const merged = mergeProviderSnapshot(previous, empty);
        assert.deepStrictEqual(merged.models, []);
        assert.strictEqual(merged.modelsRetained, undefined);
        const failed: ServerProvider = { ...empty, status: "error" };
        assert.deepStrictEqual(mergeProviderSnapshot(previous, failed).models, previous.models);
      });

      it("retains stale Droid models when the installed CLI probe fails", () => {
        const previousProvider = {
          instanceId: ProviderInstanceId.make("droid"),
          driver: ProviderDriverKind.make("droid"),
          status: "ready",
          enabled: true,
          installed: true,
          auth: { status: "authenticated" },
          checkedAt: "2026-08-21T00:00:00.000Z",
          version: "0.200.0",
          models: [
            {
              slug: "gpt-5.6-sol",
              name: "GPT-5.6 Sol",
              isCustom: false,
              capabilities: null,
            },
          ],
          slashCommands: [],
          skills: [],
        } as const satisfies ServerProvider;
        const failedRefreshProvider = {
          ...previousProvider,
          status: "error",
          auth: { status: "unknown" },
          checkedAt: "2026-08-21T00:01:00.000Z",
          models: [],
          message: "Droid ACP startup failed.",
        } satisfies ServerProvider;

        assert.deepStrictEqual(
          mergeProviderSnapshot(previousProvider, failedRefreshProvider).models,
          [...previousProvider.models],
        );
      });

      it("distinguishes unknown from authoritative-empty Droid capabilities", () => {
        const knownCapabilities = createModelCapabilities({
          optionDescriptors: [
            selectDescriptor("reasoningEffort", "Reasoning", [
              { id: "high", label: "High", isDefault: true },
            ]),
          ],
        });
        const previousProvider = {
          instanceId: ProviderInstanceId.make("droid"),
          driver: ProviderDriverKind.make("droid"),
          status: "ready",
          enabled: true,
          installed: true,
          auth: { status: "authenticated" },
          checkedAt: "2026-08-21T00:00:00.000Z",
          version: "0.200.0",
          models: [
            {
              slug: "gpt-5.6-sol",
              name: "GPT-5.6 Sol",
              isCustom: false,
              capabilities: knownCapabilities,
            },
          ],
          slashCommands: [],
          skills: [],
        } as const satisfies ServerProvider;
        const unknownRefresh = {
          ...previousProvider,
          checkedAt: "2026-08-21T00:01:00.000Z",
          models: [{ ...previousProvider.models[0]!, capabilities: null }],
        } satisfies ServerProvider;
        const knownEmptyRefresh = {
          ...previousProvider,
          checkedAt: "2026-08-21T00:02:00.000Z",
          models: [
            {
              ...previousProvider.models[0]!,
              capabilities: createModelCapabilities({ optionDescriptors: [] }),
            },
          ],
        } satisfies ServerProvider;

        assert.strictEqual(
          mergeProviderSnapshot(previousProvider, unknownRefresh).models[0]?.capabilities,
          knownCapabilities,
        );
        assert.deepStrictEqual(
          mergeProviderSnapshot(previousProvider, knownEmptyRefresh).models[0]?.capabilities
            ?.optionDescriptors,
          [],
        );
      });

      // regression: de34391427 feat(orchestrator): introduce new orchestrator (#2829)

      it("drops stale ACP Registry models missing from a completed discovery probe", () => {
        const previousProvider = {
          instanceId: ProviderInstanceId.make("acpRegistry_codex"),
          driver: ProviderDriverKind.make("acpRegistry"),
          status: "ready",
          enabled: true,
          installed: true,
          auth: { status: "authenticated" },
          checkedAt: "2026-08-13T00:00:00.000Z",
          version: "1.2.0",
          models: [
            { slug: "gpt-5.6-sol", name: "GPT-5.6-Sol", isCustom: false, capabilities: null },
            {
              slug: "gpt-5.6-sol[low]",
              name: "GPT-5.6-Sol (low)",
              isCustom: false,
              capabilities: null,
            },
            { slug: "default", name: "Default", isCustom: false, capabilities: null },
          ],
          slashCommands: [],
          skills: [],
        } as const satisfies ServerProvider;
        const refreshedProvider = {
          ...previousProvider,
          checkedAt: "2026-08-13T00:01:00.000Z",
          nativeSessions: { canList: false, canLoad: false, canResume: false },
          models: [
            { slug: "gpt-5.6-sol", name: "GPT-5.6-Sol", isCustom: false, capabilities: null },
          ],
        } satisfies ServerProvider;

        assert.deepStrictEqual(mergeProviderSnapshot(previousProvider, refreshedProvider).models, [
          ...refreshedProvider.models,
        ]);
      });

      describe("Codex model inventories", () => {
        const cachedProvider = {
          instanceId: ProviderInstanceId.make("codex-personal"),
          driver: ProviderDriverKind.make("codex"),
          status: "ready",
          enabled: true,
          installed: true,
          auth: { status: "authenticated" },
          checkedAt: "2026-09-04T19:00:00.000Z",
          version: "0.153.3",
          models: [
            "vega-alpha",
            "joule-alpha",
            "kindle-alpha",
            "ultima-alpha",
            "solstice-alpha",
          ].map((slug) => ({ slug, name: slug, isCustom: false, capabilities: null })),
          slashCommands: [],
          skills: [],
        } satisfies ServerProvider;
        const customModel = {
          slug: "custom-model",
          name: "Custom model",
          isCustom: true,
          capabilities: null,
        } as const;
        const refreshedProvider = {
          ...cachedProvider,
          checkedAt: "2026-09-04T19:01:00.000Z",
          models: [
            { slug: "gpt-6-astra", name: "GPT 6 Astra", isCustom: false, capabilities: null },
            cachedProvider.models[0]!,
            customModel,
          ],
        } satisfies ServerProvider;

        // regression: bfef973d9e fix(server): remove retired Codex models after refresh (#9773)
        it("clears discovered models after sign-out, disable, uninstall, or empty discovery", () => {
          const emptyProvider = { ...refreshedProvider, models: [customModel] };
          const clearedProviders = [
            { ...emptyProvider, status: "error", auth: { status: "unauthenticated" } },
            { ...emptyProvider, status: "disabled", enabled: false },
            { ...emptyProvider, status: "error", installed: false, auth: { status: "unknown" } },
            emptyProvider,
            { ...emptyProvider, models: [] },
          ] satisfies ReadonlyArray<ServerProvider>;

          for (const provider of clearedProviders) {
            assert.deepStrictEqual(
              mergeProviderSnapshot(cachedProvider, provider).models,
              provider.models,
            );
          }
        });
      });

      describe("Antigravity saved account", () => {
        const signedIn = {
          instanceId: ProviderInstanceId.make("antigravity-personal"),
          driver: ProviderDriverKind.make("antigravity"),
          status: "ready",
          enabled: true,
          installed: true,
          auth: { status: "authenticated", type: "oauth-personal", label: "Google account" },
          checkedAt: "2026-09-05T00:00:00.000Z",
          version: "agy_acp_server_1.1.1",
          models: [
            {
              slug: "gemini-3.7-flash-high",
              name: "Gemini 3.7 Flash",
              isCustom: false,
              capabilities: null,
            },
          ],
          slashCommands: [{ name: "plan" }],
          skills: [],
        } as const satisfies ServerProvider;
        const uncheckedMessage =
          "Antigravity is installed. Google account access is not checked yet.";
        const restartProbe = {
          ...signedIn,
          status: "warning",
          auth: { status: "unknown" },
          checkedAt: "2026-09-05T00:01:00.000Z",
          message: uncheckedMessage,
          models: [],
        } as const satisfies ServerProvider;

        // regression: c8872fd22a fix(server): keep the Antigravity Google sign-in across server restarts (#10244)
        it("carries the account through the boot probe and a failed probe without hiding them", () => {
          const booting = {
            ...restartProbe,
            installed: false,
            version: null,
            message: "Checking Antigravity availability.",
          } satisfies ServerProvider;
          assert.deepStrictEqual(mergeProviderSnapshot(signedIn, booting), {
            ...booting,
            auth: signedIn.auth,
            models: signedIn.models,
          });

          const failed = {
            ...restartProbe,
            status: "error",
            message: "Antigravity did not respond to its local health check within 90 seconds.",
          } satisfies ServerProvider;
          assert.deepStrictEqual(mergeProviderSnapshot(signedIn, failed), {
            ...failed,
            auth: signedIn.auth,
            models: signedIn.models,
            // Upstream 1a42ba1b5f: one failed check after a ready one keeps the catalog offered.
            modelsRetained: true,
          });
        });

        it("keeps a refused account and its message through inconclusive probes until a verified one", () => {
          const refused = {
            ...signedIn,
            status: "warning",
            auth: { ...signedIn.auth, status: "unauthenticated", rejected: true },
            message: "Sign in with Google to use Antigravity.",
            models: [],
            slashCommands: [],
          } satisfies ServerProvider;
          const booting = mergeProviderSnapshot(refused, {
            ...restartProbe,
            installed: false,
            version: null,
            message: "Checking Antigravity availability.",
          });
          const probed = mergeProviderSnapshot(booting, restartProbe);
          for (const shown of [booting, probed]) {
            assert.deepStrictEqual(shown.auth, refused.auth);
            assert.strictEqual(shown.status, "warning");
            assert.strictEqual(shown.message, refused.message);
          }

          const failedMessage =
            "Antigravity did not respond to its local health check within 90 seconds.";
          const failed = mergeProviderSnapshot(probed, {
            ...restartProbe,
            status: "error",
            message: failedMessage,
          });
          assert.deepStrictEqual(failed.auth, refused.auth);
          assert.strictEqual(failed.message, failedMessage);

          const verified = { ...signedIn, checkedAt: "2026-09-05T00:02:00.000Z" };
          assert.deepStrictEqual(mergeProviderSnapshot(probed, verified).auth, signedIn.auth);
        });
      });

      it.effect(
        "synchronizes refreshed instances canonically without reprobe and ignores replaced owners",
        () =>
          Effect.gen(function* () {
            const driver = ProviderDriverKind.make("scient");
            const instanceId = ProviderInstanceId.make("scient");
            const initial: ServerProvider = {
              instanceId,
              driver,
              enabled: true,
              installed: true,
              status: "ready",
              auth: { status: "authenticated" },
              version: "1.0.0",
              checkedAt: "2026-12-22T12:00:00.000Z",
              models: [],
              slashCommands: [],
              skills: [],
              connection: {
                methods: [],
                canDisconnect: false,
                operation: null,
                accounts: [
                  {
                    id: "openai-codex",
                    name: "ChatGPT",
                    kind: "account",
                    connected: true,
                    canDisconnect: true,
                  },
                ],
              },
              workspaceSnapshots: [
                {
                  cwd: "/fixture",
                  checkedAt: "2026-12-22T12:00:00.000Z",
                  slashCommands: [],
                  skills: [],
                },
              ],
            };
            const value = yield* Ref.make(initial);
            const readStarted = yield* Deferred.make<void>();
            const releaseRead = yield* Deferred.make<void>();
            let blocked = false;
            let probes = 0;
            const instance: ProviderInstance = {
              instanceId,
              driverKind: driver,
              enabled: true,
              displayName: undefined,
              continuationIdentity: { driverKind: driver, continuationKey: "scient:fixture" },
              snapshot: {
                resolveMaintenance: () =>
                  Effect.succeed(
                    makeManualOnlyProviderMaintenanceCapabilities({
                      provider: driver,
                      packageName: null,
                    }),
                  ),
                applyUsageLimits: () => Effect.void,
                getSnapshot: Effect.suspend(() =>
                  blocked
                    ? Deferred.succeed(readStarted, undefined).pipe(
                        Effect.andThen(Deferred.await(releaseRead)),
                        Effect.andThen(Ref.get(value)),
                      )
                    : Ref.get(value),
                ),
                refresh: Effect.sync(() => {
                  probes++;
                  return initial;
                }),
                streamChanges: Stream.empty,
              },
              orchestrationAdapter: {} as ProviderInstance["orchestrationAdapter"],
              textGeneration: {} as ProviderInstance["textGeneration"],
            };
            let current = instance;
            const instanceRegistryLayer = Layer.succeed(
              ProviderInstanceRegistry.ProviderInstanceRegistry,
              {
                getInstance: (id) => Effect.sync(() => (id === instanceId ? current : undefined)),
                listInstances: Effect.sync(() => [current]),
                listUnavailable: Effect.succeed([]),
                streamChanges: Stream.empty,
                subscribeChanges: Effect.flatMap(PubSub.unbounded<void>(), PubSub.subscribe),
              },
            );
            const scope = yield* Scope.make();
            yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
            const services = yield* Layer.build(
              ProviderRegistryLive.pipe(
                Layer.provide(layerUnusedMutator),
                Layer.provideMerge(instanceRegistryLayer),
                Layer.provideMerge(
                  ServerConfig.layerTest(process.cwd(), { prefix: "registry-model-refresh-" }),
                ),
                Layer.provideMerge(BackgroundPolicyAlwaysRunLayer),
                Layer.provideMerge(NodeServices.layer),
              ),
            ).pipe(Scope.provide(scope));
            yield* Effect.gen(function* () {
              const registry = yield* ProviderRegistry.ProviderRegistry;
              yield* registry.setProviderAuthenticationFailure({
                instanceId,
                message: "Synthetic auth failure",
                account: "openai-codex",
              });
              const runtime = {
                source: "scient_managed",
                supportTier: "fully_assisted",
                target: "darwin-arm64",
                actions: ["repair", "remove"],
                managedVersion: "1.0.0",
                previousManagedVersion: null,
                operation: null,
                message: "Synthetic runtime",
              } as const;
              yield* registry.setProviderManagedRuntimeSummary({ instanceId, runtime });
              const { workspaceSnapshots: _workspace, ...withoutWorkspace } = initial;
              const refreshed = {
                ...withoutWorkspace,
                checkedAt: "2026-12-22T12:00:01.000Z",
                modelFreshness: {
                  lastSuccessAt: "2026-12-22T12:00:01.000Z",
                  pending: false,
                  error: null,
                },
              } satisfies ServerProvider;
              yield* Ref.set(value, refreshed);
              const before = probes;
              const synchronized = (yield* registry.synchronizeInstanceSnapshot(instance))[0]!;
              assert.strictEqual(probes, before);
              assert.strictEqual(synchronized.workspaceSnapshots?.[0]?.cwd, "/fixture");
              assert.strictEqual(synchronized.connection?.runtime?.managedVersion, "1.0.0");
              assert.strictEqual(synchronized.connection?.accounts?.[0]?.connected, false);
              assert.strictEqual(synchronized.modelFreshness?.lastSuccessAt, refreshed.checkedAt);
              blocked = true;
              const late = yield* registry
                .synchronizeInstanceSnapshot(instance)
                .pipe(Effect.forkChild);
              yield* Deferred.await(readStarted);
              current = { ...instance };
              yield* Ref.set(value, { ...refreshed, checkedAt: "2026-12-22T12:00:02.000Z" });
              yield* Deferred.succeed(releaseRead, undefined);
              const ignored = (yield* Fiber.join(late))[0]!;
              assert.strictEqual(ignored.checkedAt, synchronized.checkedAt);
            }).pipe(Effect.provide(services));
          }),
      );

      it.effect("leaves the native probe to an explicit model refresh, not to its bystanders", () =>
        Effect.gen(function* () {
          const probes: string[] = [];
          const codexStarted = yield* Deferred.make<void>();
          const releaseCodex = yield* Deferred.make<void>();
          const makeInstance = (kind: "scient" | "codex", enabled = true): ProviderInstance => {
            const driver = ProviderDriverKind.make(kind);
            const instanceId = ProviderInstanceId.make(enabled ? kind : `${kind}-off`);
            const provider: ServerProvider = {
              instanceId,
              driver,
              enabled,
              installed: true,
              status: "ready",
              auth: { status: "authenticated" },
              version: "1.0.0",
              checkedAt: "2026-12-22T12:00:00.000Z",
              models: [],
              slashCommands: [],
              skills: [],
            };
            return {
              instanceId,
              driverKind: driver,
              enabled,
              displayName: undefined,
              continuationIdentity: {
                driverKind: driver,
                continuationKey: `${instanceId}:fixture`,
              },
              ...(kind === "scient" ? { refreshModels: () => Effect.void } : {}),
              snapshot: {
                resolveMaintenance: () =>
                  Effect.succeed(
                    makeManualOnlyProviderMaintenanceCapabilities({
                      provider: driver,
                      packageName: null,
                    }),
                  ),
                applyUsageLimits: () => Effect.void,
                getSnapshot: Effect.succeed(provider),
                refresh: Effect.gen(function* () {
                  probes.push(instanceId);
                  if (kind === "codex") {
                    yield* Deferred.succeed(codexStarted, undefined);
                    yield* Deferred.await(releaseCodex);
                  }
                  return provider;
                }),
                streamChanges: Stream.empty,
              },
              orchestrationAdapter: {} as ProviderInstance["orchestrationAdapter"],
              textGeneration: {} as ProviderInstance["textGeneration"],
            };
          };
          const instances = [
            makeInstance("scient"),
            makeInstance("scient", false),
            makeInstance("codex"),
          ];
          const scope = yield* Scope.make();
          yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
          const services = yield* Layer.build(
            ProviderRegistryLive.pipe(
              Layer.provide(
                Layer.mock(ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutator)({
                  rebuild: () => Effect.void,
                }),
              ),
              Layer.provideMerge(
                Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
                  getInstance: (id) =>
                    Effect.succeed(instances.find((instance) => instance.instanceId === id)),
                  listInstances: Effect.succeed(instances),
                  listUnavailable: Effect.succeed([]),
                  streamChanges: Stream.empty,
                  subscribeChanges: Effect.flatMap(PubSub.unbounded<void>(), PubSub.subscribe),
                }),
              ),
              Layer.provideMerge(
                ServerConfig.layerTest(process.cwd(), { prefix: "registry-probe-owner-" }),
              ),
              Layer.provideMerge(BackgroundPolicyAlwaysRunLayer),
              Layer.provideMerge(NodeServices.layer),
            ),
          ).pipe(Scope.provide(scope));
          yield* Effect.gen(function* () {
            const registry = yield* ProviderRegistry.ProviderRegistry;
            const owned = Effect.provideService(ProviderRegistry.NativeModelRefreshOwnsProbe, true);
            const scient = ProviderInstanceId.make("scient");

            yield* registry.refreshInstance(scient).pipe(owned);
            assert.deepStrictEqual(probes, []);
            yield* registry.refreshInstance(scient);
            assert.deepStrictEqual(probes, ["scient"]);

            probes.length = 0;
            const explicit = yield* registry.refresh().pipe(owned, Effect.forkChild);
            yield* Deferred.await(codexStarted);
            // A disabled instance is never force-refreshed, so its ordinary probe still runs.
            assert.deepStrictEqual([...probes].toSorted(), ["codex", "scient-off"]);
            const ordinary = yield* registry.refresh().pipe(Effect.forkChild);
            yield* Effect.yieldNow;
            yield* Deferred.succeed(releaseCodex, undefined);
            yield* Fiber.join(explicit);
            yield* Fiber.join(ordinary);
            assert.strictEqual(probes.filter((id) => id === "scient").length, 1);
          }).pipe(Effect.provide(services));
        }),
      );

      it.effect("does not publish an older provider snapshot after terminal runtime state", () =>
        Effect.gen(function* () {
          const cursorDriver = ProviderDriverKind.make("cursor");
          const cursorInstanceId = ProviderInstanceId.make("cursor");
          const activeRuntime = {
            source: "scient_managed",
            supportTier: "fully_assisted",
            target: "darwin-arm64",
            actions: ["repair", "remove"],
            managedVersion: "2026.08.11-e8db854",
            previousManagedVersion: null,
            operation: {
              operationId: "runtime-cursor-install",
              action: "install",
              status: "activating",
              startedAt: "2026-08-23T00:00:00.000Z",
              finishedAt: null,
              message: "Activating the verified Cursor runtime.",
            },
            message: "Scient manages this Cursor runtime.",
          } as const;
          const terminalRuntime = {
            ...activeRuntime,
            operation: {
              ...activeRuntime.operation,
              status: "succeeded",
              finishedAt: "2026-08-23T00:00:01.000Z",
              message: "The provider runtime was installed and verified.",
            },
          } as const;
          const initialProvider = {
            instanceId: cursorInstanceId,
            driver: cursorDriver,
            status: "warning",
            enabled: true,
            installed: true,
            auth: { status: "unauthenticated" },
            checkedAt: "2026-08-23T00:00:00.000Z",
            version: "2026.08.11-e8db854",
            models: [],
            slashCommands: [],
            skills: [],
            connection: {
              methods: ["cursor_browser"],
              canDisconnect: false,
              operation: null,
              runtime: { ...activeRuntime, operation: null },
            },
          } as const satisfies ServerProvider;
          const refreshedProvider = {
            ...initialProvider,
            checkedAt: "2026-08-23T00:00:00.500Z",
          } satisfies ServerProvider;
          const sourceChanges = yield* PubSub.unbounded<ServerProvider>();
          const cacheWriteStarted = yield* Deferred.make<void>();
          const releaseCacheWrite = yield* Deferred.make<void>();
          const threeEventsObserved = yield* Deferred.make<void>();
          const fileSystem = yield* FileSystem.FileSystem;
          // Upstream's atomic save (eb62a37150) writes a temporary file and renames it into place.
          const delayedFileSystem = FileSystem.FileSystem.of({
            ...fileSystem,
            rename: (from, to) =>
              fileSystem.readFileString(from).pipe(
                Effect.orElseSucceed(() => ""),
                Effect.flatMap((contents) =>
                  contents.includes(refreshedProvider.checkedAt)
                    ? Deferred.succeed(cacheWriteStarted, undefined).pipe(
                        Effect.andThen(Deferred.await(releaseCacheWrite)),
                        Effect.andThen(fileSystem.rename(from, to)),
                      )
                    : fileSystem.rename(from, to),
                ),
              ),
          });
          const instance = {
            instanceId: cursorInstanceId,
            driverKind: cursorDriver,
            continuationIdentity: {
              driverKind: cursorDriver,
              continuationKey: "cursor:instance:cursor",
            },
            displayName: undefined,
            enabled: true,
            snapshot: {
              resolveMaintenance: () =>
                Effect.succeed(
                  makeManualOnlyProviderMaintenanceCapabilities({
                    provider: cursorDriver,
                    packageName: null,
                  }),
                ),
              getSnapshot: Effect.succeed(initialProvider),
              applyUsageLimits: () => Effect.void,
              refresh: Effect.never,
              streamChanges: Stream.fromPubSub(sourceChanges),
            },
            orchestrationAdapter: {} as ProviderInstance["orchestrationAdapter"],
            textGeneration: {} as ProviderInstance["textGeneration"],
          } satisfies ProviderInstance;
          const instanceRegistryLayer = Layer.succeed(
            ProviderInstanceRegistry.ProviderInstanceRegistry,
            {
              getInstance: (instanceId) =>
                Effect.succeed(instanceId === cursorInstanceId ? instance : undefined),
              listInstances: Effect.succeed([instance]),
              listUnavailable: Effect.succeed([]),
              streamChanges: Stream.empty,
              subscribeChanges: Effect.flatMap(PubSub.unbounded<void>(), PubSub.subscribe),
            },
          );
          const scope = yield* Scope.make();
          yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
          const runtimeServices = yield* Layer.build(
            ProviderRegistryLive.pipe(
              Layer.provide(layerUnusedMutator),
              Layer.provideMerge(instanceRegistryLayer),
              Layer.provideMerge(
                ServerConfig.layerTest(process.cwd(), {
                  prefix: "t3-provider-registry-publish-order-",
                }),
              ),
              Layer.provideMerge(BackgroundPolicyAlwaysRunLayer),
              Layer.provideMerge(Layer.succeed(FileSystem.FileSystem, delayedFileSystem)),
              Layer.provideMerge(NodeServices.layer),
            ),
          ).pipe(Scope.provide(scope));

          yield* Effect.gen(function* () {
            const registry = yield* ProviderRegistry.ProviderRegistry;
            const observedStatuses = yield* Ref.make<ReadonlyArray<string | null>>([]);
            yield* registry.streamChanges.pipe(
              Stream.runForEach((providers) =>
                Ref.updateAndGet(observedStatuses, (statuses) => [
                  ...statuses,
                  providers.find((provider) => provider.instanceId === cursorInstanceId)?.connection
                    ?.runtime?.operation?.status ?? null,
                ]).pipe(
                  Effect.flatMap((statuses) =>
                    statuses.length >= 3
                      ? Deferred.succeed(threeEventsObserved, undefined)
                      : Effect.void,
                  ),
                ),
              ),
              Effect.forkScoped,
            );
            yield* Effect.yieldNow;

            yield* registry.setProviderManagedRuntimeSummary({
              instanceId: cursorInstanceId,
              runtime: activeRuntime,
            });
            yield* PubSub.publish(sourceChanges, refreshedProvider);
            yield* Deferred.await(cacheWriteStarted).pipe(
              Effect.timeout("5 seconds"),
              TestClock.withLive,
            );
            yield* registry.setProviderManagedRuntimeSummary({
              instanceId: cursorInstanceId,
              runtime: terminalRuntime,
            });
            yield* Deferred.succeed(releaseCacheWrite, undefined);
            yield* Deferred.await(threeEventsObserved).pipe(
              Effect.timeout("5 seconds"),
              TestClock.withLive,
            );

            assert.deepStrictEqual(yield* Ref.get(observedStatuses), [
              // The refresh is published after the runtime settled, so it carries that state.
              "activating",
              "succeeded",
              "succeeded",
            ]);
            assert.strictEqual(
              (yield* registry.getProviders)[0]?.connection?.runtime?.operation?.status,
              "succeeded",
            );
          }).pipe(Effect.provide(runtimeServices));
        }),
      );

      it.effect(
        // Upstream's same-named case lives in ProviderRegistry.test.ts; this one also covers
        // Scient's strict refresh and reload (ScientProviderReload).
        "returns the cached list on a failed manual refresh while strict refresh and reload report it",
        () =>
          Effect.gen(function* () {
            const codexDriver = ProviderDriverKind.make("codex");
            const codexInstanceId = ProviderInstanceId.make("codex");
            const cachedProvider = {
              instanceId: codexInstanceId,
              driver: codexDriver,
              status: "ready",
              enabled: true,
              installed: true,
              auth: { status: "authenticated" },
              checkedAt: "2026-04-29T10:00:00.000Z",
              version: "1.0.0",
              models: [],
              slashCommands: [],
              skills: [],
            } as const satisfies ServerProvider;
            const instance = {
              instanceId: codexInstanceId,
              driverKind: codexDriver,
              continuationIdentity: {
                driverKind: codexDriver,
                continuationKey: "codex:instance:codex",
              },
              displayName: undefined,
              enabled: true,
              snapshot: {
                resolveMaintenance: () =>
                  Effect.succeed(
                    makeManualOnlyProviderMaintenanceCapabilities({
                      provider: codexDriver,
                      packageName: null,
                    }),
                  ),
                getSnapshot: Effect.succeed(cachedProvider),
                refresh: Effect.die(new Error("simulated refresh failure")),
                streamChanges: Stream.empty,
                applyUsageLimits: () => Effect.void,
              },
              orchestrationAdapter: {} as ProviderInstance["orchestrationAdapter"],
              textGeneration: {} as ProviderInstance["textGeneration"],
            } satisfies ProviderInstance;
            const instanceRegistryLayer = Layer.succeed(
              ProviderInstanceRegistry.ProviderInstanceRegistry,
              {
                getInstance: (instanceId) =>
                  Effect.succeed(instanceId === codexInstanceId ? instance : undefined),
                listInstances: Effect.succeed([instance]),
                listUnavailable: Effect.succeed([]),
                streamChanges: Stream.empty,
                subscribeChanges: Effect.flatMap(PubSub.unbounded<void>(), (pubsub) =>
                  PubSub.subscribe(pubsub),
                ),
              },
            );
            const rebuilt: Array<ProviderInstanceId> = [];
            const scope = yield* Scope.make();
            yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
            const runtimeServices = yield* Layer.build(
              ProviderRegistryLive.pipe(
                Layer.provide(
                  Layer.mock(ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutator)({
                    rebuild: (instanceIds) => Effect.sync(() => void rebuilt.push(...instanceIds)),
                  }),
                ),
                Layer.provideMerge(instanceRegistryLayer),
                Layer.provideMerge(
                  ServerConfig.layerTest(process.cwd(), {
                    prefix: "t3-provider-registry-refresh-failure-",
                  }),
                ),
                Layer.provideMerge(BackgroundPolicyAlwaysRunLayer),
                Layer.provideMerge(NodeServices.layer),
              ),
            ).pipe(Scope.provide(scope));

            yield* Effect.gen(function* () {
              const registry = yield* ProviderRegistry.ProviderRegistry;

              assert.deepStrictEqual(
                (yield* registry.getProviders).map(withoutLiveInventoryGeneration),
                [withBundledCompatibility(cachedProvider)],
              );
              assert.deepStrictEqual(
                (yield* registry.refresh(codexDriver)).map(withoutLiveInventoryGeneration),
                [withBundledCompatibility(cachedProvider)],
              );
              assert.deepStrictEqual(
                (yield* registry.refreshInstance(codexInstanceId)).map(
                  withoutLiveInventoryGeneration,
                ),
                [withBundledCompatibility(cachedProvider)],
              );
              const strictRefreshError = yield* registry
                .refreshInstanceStrict(codexInstanceId)
                .pipe(Effect.flip);
              assert.strictEqual(strictRefreshError.operation, "refresh");
              assert.strictEqual(strictRefreshError.instanceId, codexInstanceId);
              assert.deepStrictEqual(
                (yield* registry.reloadInstance(codexInstanceId)).map(
                  withoutLiveInventoryGeneration,
                ),
                [withBundledCompatibility(cachedProvider)],
              );
              const strictReloadError = yield* registry
                .reloadInstanceStrict(codexInstanceId)
                .pipe(Effect.flip);
              assert.strictEqual(strictReloadError.operation, "reload");
              assert.strictEqual(strictReloadError.instanceId, codexInstanceId);

              const missingInstanceId = ProviderInstanceId.make("missing");
              const missingRefreshError = yield* registry
                .refreshInstanceStrict(missingInstanceId)
                .pipe(Effect.flip);
              assert.strictEqual(missingRefreshError.operation, "refresh");
              assert.strictEqual(missingRefreshError.instanceId, missingInstanceId);
              const missingReloadError = yield* registry
                .reloadInstanceStrict(missingInstanceId)
                .pipe(Effect.flip);
              assert.strictEqual(missingReloadError.operation, "reload");
              assert.strictEqual(missingReloadError.instanceId, missingInstanceId);
              // Every reload goes through the registry's own rebuild, the unknown id too; it
              // still reports the reload failed.
              assert.deepStrictEqual(rebuilt, [
                codexInstanceId,
                codexInstanceId,
                missingInstanceId,
              ]);
            }).pipe(Effect.provide(runtimeServices));
          }),
      );
    });

    // ── checkClaudeProviderStatus tests ──────────────────────────

    describe("checkClaudeProviderStatus", () => {
      it.effect("ignores SDK model aliases and preserves the curated versioned catalog", () =>
        Effect.gen(function* () {
          const status = yield* checkClaudeProviderStatus(defaultClaudeSettings, () =>
            Effect.succeed({
              email: undefined,
              subscriptionType: undefined,
              tokenSource: undefined,
              apiKeySource: undefined,
              apiProvider: undefined,
              slashCommands: [],
              models: [
                {
                  value: "default",
                  displayName: "Default (recommended)",
                  description: "Moving provider alias",
                },
              ],
            }),
          );

          assert.strictEqual(status.status, "ready");
          assert.strictEqual(
            status.models.some(
              (model) => model.slug === "default" || model.name === "Default (recommended)",
            ),
            false,
          );
          assert.strictEqual(
            status.models.some((model) => model.slug === "claude-opus-5"),
            true,
          );
        }).pipe(
          Effect.provide(
            mockSpawnerLayer((args) => {
              const joined = args.join(" ");
              if (joined === "--version") return { stdout: "2.1.219\n", stderr: "", code: 0 };
              if (joined === "auth status --json")
                return { stdout: '{"loggedIn":true}\n', stderr: "", code: 0 };
              throw new Error(`Unexpected args: ${joined}`);
            }),
          ),
        ),
      );

      // Claude keeps models a refresh omits only through a gateway whose model cache may lack
      // some, or through a check that is not ready. A ready first-party list is complete.
      it.effect("drops an older catalog's alias after a ready first-party check", () =>
        Effect.gen(function* () {
          const status = yield* checkClaudeProviderStatus(defaultClaudeSettings, () =>
            Effect.succeed({
              email: undefined,
              subscriptionType: undefined,
              tokenSource: undefined,
              apiKeySource: undefined,
              apiProvider: undefined,
              slashCommands: [],
              models: [],
            }),
          );
          assert.strictEqual(status.status, "ready");
          assert.strictEqual(status.modelsIncomplete, undefined);
          const refreshed: ServerProvider = {
            ...status,
            instanceId: ProviderInstanceId.make("claudeAgent"),
            driver: ProviderDriverKind.make("claudeAgent"),
          };
          const oldAlias = "claude-3-7-sonnet-latest";
          assert.isFalse(refreshed.models.some((model) => model.slug === oldAlias));
          const previous: ServerProvider = {
            ...refreshed,
            checkedAt: "2026-01-01T00:00:00.000Z",
            models: [
              ...refreshed.models,
              { slug: oldAlias, name: "Claude Sonnet 3.7", isCustom: false, capabilities: null },
            ],
          };

          assert.deepStrictEqual(
            mergeProviderSnapshot(previous, refreshed).models.map((model) => model.slug),
            refreshed.models.map((model) => model.slug),
          );
          // Through a gateway whose list may be incomplete, the same refresh keeps it.
          assert.isTrue(
            mergeProviderSnapshot(previous, { ...refreshed, modelsIncomplete: true }).models.some(
              (model) => model.slug === oldAlias,
            ),
          );
        }).pipe(
          Effect.provide(
            mockSpawnerLayer((args) => {
              const joined = args.join(" ");
              if (joined === "--version") return { stdout: "2.1.219\n", stderr: "", code: 0 };
              if (joined === "auth status --json")
                return { stdout: '{"loggedIn":true}\n', stderr: "", code: 0 };
              throw new Error(`Unexpected args: ${joined}`);
            }),
          ),
        ),
      );

      // Claude Code's gateway cache can be empty on a new gateway's first ready check; the models
      // another gateway listed must not be offered under this one.
      it.effect("keeps a gateway's models through an incomplete refresh only on that gateway", () =>
        Effect.gen(function* () {
          const status = yield* checkClaudeProviderStatus(defaultClaudeSettings, () =>
            Effect.succeed({
              email: undefined,
              subscriptionType: undefined,
              tokenSource: undefined,
              apiKeySource: undefined,
              apiProvider: undefined,
              slashCommands: [],
              models: [],
            }),
          );
          const onGateway = (endpoint: string): ServerProvider => ({
            ...status,
            instanceId: ProviderInstanceId.make("claudeAgent"),
            driver: ProviderDriverKind.make("claudeAgent"),
            auth: {
              status: "authenticated",
              type: "customEndpoint",
              label: "Custom API endpoint",
              endpoint,
            },
          });
          const gatewayModel = "gateway/glm-5";
          const previous: ServerProvider = {
            ...onGateway("https://gateway-a.example"),
            checkedAt: "2026-01-01T00:00:00.000Z",
            models: [
              ...status.models,
              { slug: gatewayModel, name: "GLM 5", isCustom: false, capabilities: null },
            ],
          };
          const keeps = (next: ServerProvider) =>
            mergeProviderSnapshot(previous, next).models.some(
              (model) => model.slug === gatewayModel,
            );

          // Same gateway, cache emptied by another instance: its models stay.
          assert.isTrue(
            keeps({ ...onGateway("https://gateway-a.example"), modelsIncomplete: true }),
          );
          // The instance moved to another gateway whose cache is still empty: they go.
          assert.isFalse(
            keeps({ ...onGateway("https://gateway-b.example"), modelsIncomplete: true }),
          );
          // Gateway models listed before a failed check are not vouched for either.
          assert.isFalse(
            mergeProviderSnapshot(
              { ...previous, status: "error" },
              { ...onGateway("https://gateway-a.example"), modelsIncomplete: true },
            ).models.some((model) => model.slug === gatewayModel),
          );
        }).pipe(
          Effect.provide(
            mockSpawnerLayer((args) => {
              const joined = args.join(" ");
              if (joined === "--version") return { stdout: "2.1.219\n", stderr: "", code: 0 };
              if (joined === "auth status --json")
                return { stdout: '{"loggedIn":true}\n', stderr: "", code: 0 };
              throw new Error(`Unexpected args: ${joined}`);
            }),
          ),
        ),
      );

      it.effect("retains unknown first-party authentication after malformed CLI status", () =>
        Effect.gen(function* () {
          const status = yield* checkClaudeProviderStatus(
            defaultClaudeSettings,
            () => Effect.die("SDK initialization must not bypass unknown CLI status"),
            {},
          );
          assert.strictEqual(status.status, "warning");
          assert.strictEqual(status.installed, true);
          assert.deepStrictEqual(status.auth, { status: "unknown", required: true });
          assert.deepStrictEqual(status.models, []);
          assert.strictEqual(status.message, "Could not verify Claude account status.");
        }).pipe(
          Effect.provide(
            mockSpawnerLayer((args) => {
              const joined = args.join(" ");
              if (joined === "--version") return { stdout: "1.0.0\n", stderr: "", code: 0 };
              if (joined === "auth status --json")
                return { stdout: '{"authenticated":true}\n', stderr: "", code: 0 };
              throw new Error(`Unexpected args: ${joined}`);
            }),
          ),
        ),
      );

      it.effect("refuses signed-out first-party readiness before SDK initialization", () =>
        Effect.gen(function* () {
          const status = yield* checkClaudeProviderStatus(
            defaultClaudeSettings,
            () => Effect.die("SDK initialization must not bypass signed-out CLI status"),
            {},
          );
          assert.strictEqual(status.status, "warning");
          assert.strictEqual(status.installed, true);
          assert.deepStrictEqual(status.auth, { status: "unauthenticated", required: true });
          assert.deepStrictEqual(status.models, []);
          assert.strictEqual(status.message, "Claude is installed but not signed in.");
        }).pipe(
          Effect.provide(
            mockSpawnerLayer((args) => {
              const joined = args.join(" ");
              if (joined === "--version") return { stdout: "1.0.0\n", stderr: "", code: 0 };
              if (joined === "auth status --json")
                return { stdout: '{"loggedIn":false}\n', stderr: "", code: 1 };
              throw new Error(`Unexpected args: ${joined}`);
            }),
          ),
        ),
      );
    });
  },
);

// regression: logout clears stale OpenCode models, commands, and skills.
it("classifies pending, logout, uninstall, and reconnect OpenCode inventories", () => {
  const previousProvider = {
    instanceId: ProviderInstanceId.make("opencode"),
    driver: ProviderDriverKind.make("opencode"),
    status: "ready",
    enabled: true,
    installed: true,
    auth: { status: "authenticated" },
    checkedAt: "2026-07-17T00:00:00.000Z",
    version: "1.0.0",
    models: [
      {
        slug: "github/gpt-5",
        name: "GPT-5",
        subProvider: "GitHub",
        isCustom: false,
        capabilities: null,
      },
      {
        slug: "removed-plugin/model",
        name: "Removed Plugin Model",
        subProvider: "Removed Plugin",
        isCustom: false,
        capabilities: null,
      },
    ],
    slashCommands: [{ name: "review", description: "Review changes" }],
    skills: [
      {
        name: "typescript",
        description: "TypeScript help",
        path: "/skills/typescript/SKILL.md",
        enabled: true,
      },
    ],
  } as const satisfies ServerProvider;
  const loggedOutProvider = {
    ...previousProvider,
    status: "warning",
    auth: { status: "unknown" },
    checkedAt: "2026-07-17T00:02:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    message: "OpenCode is available, but it did not report any connected upstream providers.",
  } satisfies ServerProvider;
  assert.deepStrictEqual(mergeProviderSnapshot(previousProvider, loggedOutProvider).models, []);
  assert.deepStrictEqual(
    mergeProviderSnapshot(previousProvider, loggedOutProvider).slashCommands,
    [],
  );
  assert.deepStrictEqual(mergeProviderSnapshot(previousProvider, loggedOutProvider).skills, []);
});

// regression: authenticated warning refreshes authoritatively remove unavailable models.
describe("Antigravity model inventories", () => {
  const previousProvider = {
    instanceId: ProviderInstanceId.make("antigravity-personal"),
    driver: ProviderDriverKind.make("antigravity"),
    status: "ready",
    enabled: true,
    installed: true,
    auth: { status: "authenticated" },
    checkedAt: "2026-09-02T00:00:00.000Z",
    version: "0.1.3",
    models: [
      {
        slug: "gemini-3.1-pro-high",
        name: "Gemini 3.1 Pro High",
        isCustom: false,
        capabilities: null,
      },
      {
        slug: "gemini-3-flash",
        name: "Gemini 3 Flash",
        isCustom: false,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
  } as const satisfies ServerProvider;

  it("removes unavailable models after a successful refresh", () => {
    for (const status of ["warning"] as const) {
      const refreshedProvider = {
        ...previousProvider,
        status,
        checkedAt: "2026-09-02T00:01:00.000Z",
        models: [previousProvider.models[1]],
      } satisfies ServerProvider;
      const afterRefresh = mergeProviderSnapshot(previousProvider, refreshedProvider);

      assert.deepStrictEqual(afterRefresh.models, refreshedProvider.models);

      const afterFailure = mergeProviderSnapshot(afterRefresh, {
        ...refreshedProvider,
        status: "error",
        auth: { status: "unknown" },
        models: [],
      });
      assert.deepStrictEqual(afterFailure.models, refreshedProvider.models);
    }
  });
});
