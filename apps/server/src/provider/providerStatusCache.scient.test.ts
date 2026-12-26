import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  defaultInstanceIdForDriver,
  ProviderDriverKind,
} from "@t3tools/contracts/providerInstance";
import { ServerProvider } from "@t3tools/contracts/server";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

import {
  hydrateCachedProvider,
  readProviderStatusCache,
  writeProviderStatusCache,
} from "./providerStatusCache.ts";

const providerSnapshotJson = Schema.fromJsonString(ServerProvider);
const decodeProviderSnapshotJson = Schema.decodeUnknownEffect(providerSnapshotJson);
const encodeProviderSnapshotJson = Schema.encodeEffect(providerSnapshotJson);

const makeProvider = (
  provider: ProviderDriverKind,
  overrides?: Partial<ServerProvider>,
): ServerProvider => ({
  instanceId: defaultInstanceIdForDriver(provider),
  driver: provider,
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-04-11T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  ...overrides,
});

it.layer(NodeServices.layer)("providerStatusCache (Scient)", (it) => {
  it("restores what the cached agent version loads of Agent Plugins", () => {
    // A session can start before the first check after a restart; its plugin hooks depend on this.
    const scient = ProviderDriverKind.make("scient");
    const agentPlugins = { versions: ["1.1.0"], components: ["skills", "mcp", "hooks"] };
    const hydrated = hydrateCachedProvider({
      cachedProvider: makeProvider(scient, { version: "0.1.2", agentPlugins }),
      fallbackProvider: makeProvider(scient, { installed: false, version: null }),
    });
    assert.strictEqual(hydrated.version, "0.1.2");
    assert.deepStrictEqual(hydrated.agentPlugins, agentPlugins);
    // Saved while the version was unknown, it cannot be said to be this build's.
    assert.isUndefined(
      hydrateCachedProvider({
        cachedProvider: makeProvider(scient, { version: null, agentPlugins }),
        fallbackProvider: makeProvider(scient, { installed: false, version: null }),
      }).agentPlugins,
    );
  });
  it.effect("does not persist process-local provider operations", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const tempDir = yield* fs.makeTempDirectoryScoped({
        prefix: "t3-provider-cache-transient-",
      });
      const cachePath = `${tempDir}/cursor.json`;
      const cursorProvider = makeProvider(ProviderDriverKind.make("cursor"), {
        probePending: true,
        updateState: {
          status: "running",
          startedAt: "2026-08-23T13:34:28.000Z",
          finishedAt: null,
          message: "Updating Cursor.",
          output: null,
        },
        connection: {
          methods: ["cursor_browser"],
          canDisconnect: true,
          operation: {
            operationId: "connection-current-process",
            method: "cursor_browser",
            status: "waiting_for_browser",
            startedAt: "2026-08-23T13:34:28.000Z",
            finishedAt: null,
            message: "Waiting for browser sign in.",
            authorizationUrl: "https://example.invalid/secret-flow",
          },
          runtime: {
            source: "scient_managed",
            supportTier: "fully_assisted",
            target: "darwin-arm64",
            actions: ["repair", "remove"],
            managedVersion: "2026.08.11-e8db854",
            previousManagedVersion: null,
            operation: {
              operationId: "runtime-current-process",
              action: "remove",
              status: "removing",
              startedAt: "2026-08-23T13:34:28.000Z",
              finishedAt: null,
              message: "Removing Scient's private Cursor runtime.",
            },
            message: "Managed Cursor is ready.",
          },
        },
      });

      yield* writeProviderStatusCache({ filePath: cachePath, provider: cursorProvider });

      const raw = yield* fs.readFileString(cachePath);
      const persisted = yield* decodeProviderSnapshotJson(raw);
      assert.strictEqual(persisted.probePending, undefined);
      assert.strictEqual(persisted.updateState, undefined);
      assert.strictEqual(persisted.connection?.operation, null);
      assert.strictEqual(persisted.connection?.runtime?.operation, null);
      assert.strictEqual(persisted.connection?.runtime?.source, "scient_managed");
      assert.deepStrictEqual(persisted.connection?.runtime?.actions, ["repair", "remove"]);
      assert.ok(!raw.includes("secret-flow"));
      assert.ok(!raw.includes("probePending"));
      assert.ok(!raw.includes("connection-current-process"));
      assert.ok(!raw.includes("runtime-current-process"));

      // Simulate a cache written by an older build and verify recovery does
      // not revive operations whose owning process no longer exists.
      yield* fs.writeFileString(cachePath, yield* encodeProviderSnapshotJson(cursorProvider));
      const recovered = yield* readProviderStatusCache(cachePath);
      assert.exists(recovered);
      assert.strictEqual(recovered.probePending, undefined);
      assert.strictEqual(recovered.updateState, undefined);
      assert.strictEqual(recovered.connection?.operation, null);
      assert.strictEqual(recovered.connection?.runtime?.operation, null);
    }),
  );
});
