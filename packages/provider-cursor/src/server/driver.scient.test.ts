// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { vi } from "vite-plus/test";

import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as CursorAgentSdk from "./CursorAgentSdk.ts";
import * as CursorSdk from "./CursorSdk.ts";
import { CursorDriver } from "./driver.ts";
import { loadCursorSdk } from "./sdk.ts";

const { Cursor } = loadCursorSdk();

const testLayer = TestProviderHost.layer({ runBackgroundWork: false }).pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  Layer.provideMerge(IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom))),
  Layer.provideMerge(McpProviderSessions.layer),
  Layer.provideMerge(CursorSdk.layer.pipe(Layer.provide(NodeServices.layer))),
  Layer.provideMerge(
    Layer.mock(CursorAgentSdk.CursorAgentSdkRunner)({
      open: () => Effect.die("Maintenance resolution must not open a Cursor session"),
    }),
  ),
  Layer.provideMerge(
    Layer.succeed(
      ProviderEventLoggers.ProviderEventLoggers,
      ProviderEventLoggers.NoOpProviderEventLoggers,
    ),
  ),
  Layer.provideMerge(
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make(() => Effect.die("Disabled Cursor must not make an HTTP request")),
    ),
  ),
);

it.layer(testLayer)("CursorDriver (Scient)", (it) => {
  it.effect("keeps SDK browser auth when legacy Cursor CLI settings are present", () =>
    Effect.gen(function* () {
      const login = vi.spyOn(Cursor.auth, "login").mockImplementation(async (options) => {
        await options?.store?.save({
          version: 1,
          backendUrl: "https://api2.cursor.sh",
          apiKey: "instance-browser-key",
          createdAtMs: 0,
          apiKeyExpiresAtMs: 4_000_000_000_000,
          email: "cursor@example.com",
        });
        return { apiKey: "instance-browser-key", apiKeyExpiresAtMs: 4_000_000_000_000 };
      });
      yield* Effect.addFinalizer(() => Effect.sync(() => login.mockRestore()));
      const requests: Array<{ url: string; authorization: string | undefined }> = [];
      const client = HttpClient.make((request) => {
        requests.push({ url: request.url, authorization: request.headers.authorization });
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json(
              request.url.endsWith("/GetCurrentPeriodUsage")
                ? { planUsage: { totalPercentUsed: 10 } }
                : request.url.endsWith("/v1/me")
                  ? {
                      apiKeyName: "Scient",
                      createdAt: "2026-01-01T00:00:00.000Z",
                      userEmail: "cursor@example.com",
                    }
                  : { items: [{ id: "auto", displayName: "Auto" }] },
            ),
          ),
        );
      });
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "scient-cursor-browser-" });
      const instance = yield* CursorDriver.create({
        instanceId: ProviderInstanceId.make("cursor-browser-legacy-cli"),
        displayName: "Personal Cursor",
        enabled: true,
        environment: [
          { name: "CURSOR_API_KEY", value: "", sensitive: true },
          { name: "CURSOR_AUTH_TOKEN", value: "synthetic-legacy-cli-token", sensitive: true },
          { name: "PATH", value: "", sensitive: false },
          { name: "HOME", value: home, sensitive: false },
        ],
        config: { ...CursorDriver.defaultConfig(), apiEndpoint: "https://cli.example.test" },
      }).pipe(Effect.provideService(HttpClient.HttpClient, client));
      expect(instance).not.toHaveProperty("managedRuntimeActions");
      expect(instance).not.toHaveProperty("connectionActions");
      expect((yield* instance.snapshot.refresh).auth.status).toBe("unauthenticated");
      yield* instance.auth!.start("client");
      const terminal = yield* instance.auth!.subscribe("client").pipe(
        Stream.filter((state) => state.phase === "succeeded" || state.phase === "failed"),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );
      expect(terminal.phase).toBe("succeeded");
      expect(requests).toContainEqual({
        url: "https://api.cursor.com/v1/me",
        authorization: "Bearer instance-browser-key",
      });
      expect((yield* instance.snapshot.getSnapshot).auth).toMatchObject({
        status: "authenticated",
        type: "browser",
      });
    }),
  );

  it.effect.each(
    [false, true].map((enabled) => ({
      caseTitle: `keeps SDK maintenance manual-only with a discoverable CLI (enabled=${enabled})`,
      enabled,
    })),
  )("$caseTitle", ({ enabled }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({
        prefix: "scient-cursor-sdk-maintenance-",
      });
      const binary = path.join(root, "cursor-agent");
      yield* fs.writeFileString(binary, "#!/bin/sh\nprintf 'Cursor Agent 2026.10.01\\n'\n");
      yield* fs.chmod(binary, 0o755);
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      let resolvingMaintenance = false;
      const guardedSpawner = ChildProcessSpawner.make((command) =>
        Effect.suspend(() =>
          resolvingMaintenance
            ? Effect.die("SDK maintenance must not spawn a process")
            : spawner.spawn(command),
        ),
      );
      const instance = yield* CursorDriver.create({
        instanceId: ProviderInstanceId.make(`cursor-sdk-${enabled}`),
        displayName: "Cursor test",
        enabled,
        environment: [
          { name: "PATH", value: root, sensitive: false },
          { name: "HOME", value: root, sensitive: false },
        ],
        config: CursorDriver.defaultConfig(),
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, guardedSpawner));
      resolvingMaintenance = true;
      const maintenance = yield* instance.snapshot.resolveMaintenance();
      expect(maintenance.update).toBeNull();
      if (!enabled) expect((yield* instance.snapshot.refresh).status).toBe("disabled");
    }).pipe(Effect.scoped),
  );

  it.effect("exposes podcast writing before its text generation loads", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "scient-cursor-podcast-" });
      const instance = yield* CursorDriver.create({
        instanceId: ProviderInstanceId.make("cursor-podcast"),
        displayName: "Cursor test",
        enabled: true,
        environment: [
          { name: "PATH", value: root, sensitive: false },
          { name: "HOME", value: root, sensitive: false },
        ],
        config: CursorDriver.defaultConfig(),
      });
      // The registry advertises podcast writing from the presence of this operation.
      expect(typeof instance.textGeneration.generatePodcastText).toBe("function");
    }).pipe(Effect.scoped),
  );
});
