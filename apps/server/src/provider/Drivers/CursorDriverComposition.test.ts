import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfigMap,
  ProviderSessionId,
  ProviderThreadId,
  ThreadId,
} from "@t3tools/contracts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import {
  CursorAgentSdkRunner,
  type CursorAgentSdkOpenInput,
} from "@t3tools/provider-cursor/server/CursorAgentSdk";
import type { CursorDriverEnv } from "@t3tools/provider-cursor/server";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as CursorSdk from "@t3tools/provider-cursor/server/CursorSdk";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ModelManifest from "../ModelManifest.ts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { HttpClient } from "effect/http";

import * as ServerConfig from "../../config.ts";
import * as ManagedRuntimeCatalog from "../../scient/providerLifecycle/ManagedRuntimeCatalog.ts";
import { CursorDriver, type CursorDriverCompositionEnv } from "./CursorDriverComposition.ts";
import { makeProviderInstanceRegistry } from "../ProviderInstanceRegistry.ts";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";

const instanceId = ProviderInstanceId.make("cursor-scient-composition");
const noApiKeyId = ProviderInstanceId.make("cursor-no-api-key");
const legacyTokenId = ProviderInstanceId.make("cursor-legacy-token");
const apiKeyId = ProviderInstanceId.make("cursor-api-key");

const testLayer = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  ServerConfig.layerTest(process.cwd(), { prefix: "scient-cursor-composition-" }).pipe(
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  ),
  TestProviderHost.layer({ runBackgroundWork: false }).pipe(
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  ),
  ManagedRuntimeCatalog.layerTest,
  IdAllocator.layer,
  ModelManifest.layerTest,
  ProviderLatestVersions.layer,
  McpProviderSessions.layer,
  Layer.mock(SecretResolver.SecretResolver)({}),
  Layer.succeed(CursorSdk.CursorSdk, {
    load: () => {
      throw new Error("Cursor composition must not load the real SDK");
    },
    loadSqlite: () => {
      throw new Error("Cursor composition must not open a real SDK store");
    },
  }),
  Layer.succeed(CursorAgentSdkRunner, {
    assertComplete: Effect.void,
    open: () => Effect.die("This registry composition test must not open a Cursor session"),
  }),
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(() => Effect.die("Disabled Cursor must not make an HTTP request")),
  ),
);

it.layer(testLayer)("CursorDriver app composition", (it) => {
  it.effect("registers Scient runtime actions and decorates the live registry snapshot", () =>
    Effect.gen(function* () {
      const configMap: ProviderInstanceConfigMap = {
        [instanceId]: {
          driver: ProviderDriverKind.make("cursor"),
          displayName: "Cursor account",
          enabled: true,
          environment: [{ name: "CURSOR_API_KEY", value: "", sensitive: true }],
          config: CursorDriver.defaultConfig(),
        },
      };
      const { registry } = yield* makeProviderInstanceRegistry<
        CursorDriverEnv | CursorDriverCompositionEnv
      >({
        drivers: [CursorDriver],
        configMap,
      });

      const instance = yield* registry.getInstance(instanceId);
      expect(instance).toBeDefined();
      expect(instance?.managedRuntimeActions).toBeDefined();
      expect(instance?.connectionActions?.methods).toEqual(["cursor_browser"]);

      const snapshot = yield* instance!.snapshot.getSnapshot;
      expect(snapshot.connection?.runtime).toBeDefined();
      expect(snapshot.connection?.methods).toEqual(["cursor_browser"]);
      expect(snapshot.connection?.canDisconnect).toBe(false);
      expect(Array.isArray(snapshot.connection?.runtime?.actions)).toBe(true);
      expect(snapshot.connection?.runtime?.source).toBeDefined();
    }).pipe(Effect.scoped),
  );

  it.effect("offers browser sign-in unless an explicit API key is configured", () =>
    Effect.gen(function* () {
      const makeEntry = (environment: ReadonlyArray<{ name: string; value: string }>) => ({
        driver: ProviderDriverKind.make("cursor"),
        enabled: true,
        environment: environment.map(({ name, value }) => ({ name, value, sensitive: true })),
        config: CursorDriver.defaultConfig(),
      });
      const configMap: ProviderInstanceConfigMap = {
        [noApiKeyId]: makeEntry([{ name: "CURSOR_API_KEY", value: "" }]),
        [legacyTokenId]: makeEntry([
          { name: "CURSOR_API_KEY", value: "  " },
          { name: "CURSOR_AUTH_TOKEN", value: "legacy-token" },
        ]),
        [apiKeyId]: makeEntry([{ name: "CURSOR_API_KEY", value: "explicit-api-key" }]),
      };
      const { registry } = yield* makeProviderInstanceRegistry<
        CursorDriverEnv | CursorDriverCompositionEnv
      >({
        drivers: [CursorDriver],
        configMap,
      });

      const instanceFor = (id: ProviderInstanceId) =>
        Effect.gen(function* () {
          const instance = yield* registry.getInstance(id);
          expect(instance).toBeDefined();
          return instance!;
        });
      const snapshotFor = (id: ProviderInstanceId) =>
        Effect.gen(function* () {
          const instance = yield* instanceFor(id);
          return yield* instance.snapshot.getSnapshot;
        });

      const withoutApiKey = yield* snapshotFor(noApiKeyId);
      const withLegacyToken = yield* snapshotFor(legacyTokenId);
      const withApiKey = yield* snapshotFor(apiKeyId);
      const withoutApiKeyInstance = yield* instanceFor(noApiKeyId);
      const withLegacyTokenInstance = yield* instanceFor(legacyTokenId);
      const withApiKeyInstance = yield* instanceFor(apiKeyId);

      expect(withoutApiKey.connection?.methods).toEqual(["cursor_browser"]);
      expect(withoutApiKey.setup?.canAuthenticate).toBe(true);
      expect(withoutApiKeyInstance.connectionActions?.methods).toEqual(["cursor_browser"]);
      expect(withLegacyToken.connection?.methods).toEqual(["cursor_browser"]);
      expect(withLegacyToken.setup?.canAuthenticate).toBe(true);
      expect(withLegacyTokenInstance.connectionActions?.methods).toEqual(["cursor_browser"]);
      expect(withApiKey.connection?.methods).toEqual([]);
      expect(withApiKey.setup?.canAuthenticate).toBe(false);
      expect(withApiKeyInstance.connectionActions).toBeUndefined();
    }).pipe(Effect.scoped),
  );

  it.effect("reopens a saved SDK session with its saved sign-in and no CLI, as Grok Build", () =>
    Effect.gen(function* () {
      const savedId = ProviderInstanceId.make("cursor");
      const fileSystem = yield* FileSystem.FileSystem;
      const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "cursor-no-cli-" });
      const host = yield* ProviderHost.ProviderHost;
      yield* (yield* host.credentials("cursor", savedId)).set(
        new TextEncoder().encode(
          '{"version":1,"backendUrl":"https://example.invalid","apiKey":"saved-synthetic-key","createdAtMs":0}',
        ),
      );
      const opened: Array<CursorAgentSdkOpenInput> = [];
      const { registry } = yield* makeProviderInstanceRegistry<
        CursorDriverEnv | CursorDriverCompositionEnv
      >({
        drivers: [CursorDriver],
        configMap: {
          [savedId]: {
            driver: ProviderDriverKind.make("cursor"),
            enabled: true,
            environment: [
              { name: "PATH", value: cwd, sensitive: false },
              { name: "HOME", value: cwd, sensitive: false },
              { name: "CURSOR_API_KEY", value: "", sensitive: true },
            ],
            config: { ...CursorDriver.defaultConfig(), enabled: true },
          },
        },
      }).pipe(
        Effect.provideService(CursorAgentSdkRunner, {
          assertComplete: Effect.void,
          open: (input) =>
            Effect.sync(() => {
              opened.push(input);
              return {
                agentId: input.agentId ?? "unexpected-new-agent",
                listMessages: Effect.succeed([]),
                close: Effect.void,
                send: () => Effect.die("unexpected Cursor run"),
              };
            }),
        }),
      );
      const instance = (yield* registry.getInstance(savedId))!;
      const snapshot = yield* instance.snapshot.getSnapshot;
      expect(snapshot.connection?.runtime?.source).toBe("missing");
      expect(snapshot).toMatchObject({ displayName: "Grok Build", installed: true });

      const threadId = ThreadId.make("cursor-saved-thread");
      const modelSelection = { instanceId: savedId, model: "auto" };
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd,
      });
      const providerSessionId = ProviderSessionId.make("cursor-saved-session");
      const runtime = yield* instance.orchestrationAdapter.openSession({
        threadId,
        providerSessionId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;
      const driver = ProviderDriverKind.make("cursor");
      yield* runtime.resumeThread({
        providerThread: {
          id: ProviderThreadId.make("cursor-saved-provider-thread"),
          driver,
          providerInstanceId: savedId,
          providerSessionId,
          appThreadId: threadId,
          ownerNodeId: null,
          nativeThreadRef: { driver, nativeId: "saved-native-agent", strength: "strong" },
          nativeConversationHeadRef: null,
          nativeMetadata: { cursorStoreCwd: cwd },
          status: "idle",
          firstRunOrdinal: 1,
          lastRunOrdinal: 1,
          handoffIds: [],
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
        },
      });
      expect(opened).toMatchObject([
        {
          operation: "resume",
          agentId: "saved-native-agent",
          storeCwd: cwd,
          options: { apiKey: "saved-synthetic-key" },
        },
      ]);
    }).pipe(Effect.scoped),
  );
});
