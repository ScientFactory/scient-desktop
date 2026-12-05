import { deriveProviderInstanceConfigMap } from "./provider/ProviderInstanceRegistryHydration.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AccountId,
  DEFAULT_SERVER_SETTINGS,
  globalIdleCompaction,
  type ManagedPolicyDocument,
  ANTIGRAVITY_DEFAULT_MODEL,
  DROID_DEFAULT_MODEL,
  DroidSettings,
  SCIENT_DEFAULT_TEXT_GENERATION_MODEL,
  type CustomModel,
  ModelSelection,
  ProjectId,
  ProjectScript,
  ProviderDriverKind,
  type ProviderInstanceEnvironment,
  ProviderInstanceId,
  resolveProviderInstanceEnabled,
  SecretProviderId,
  ServerSettings,
  ServerSettingsPatch,
  UsageAccountingSourceId,
  UsageLimitSourceConfig,
  UsageLimitSourceId,
  type SettingsSecretValue,
  type SimlockDeviceHostConfig,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import * as Logger from "effect/Logger";
import * as Deferred from "effect/Deferred";
import * as Exit from "effect/Exit";
import { vi } from "vite-plus/test";
import * as Duration from "effect/Duration";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Redacted from "effect/Redacted";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { customModelRuntimeChange } from "./customModelCapabilities.ts";
import { customModelSecretName } from "./customModels.ts";
import { ScientServerSettings } from "./scientServerSettings.ts";
import * as Stream from "effect/Stream";
import * as SchemaAST from "effect/SchemaAST";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import { sourceControlHostSecretName } from "./sourceControl/sourceControlHostSecrets.ts";
import * as ServerConfig from "./config.ts";
import * as SqlitePersistence from "./persistence/Sqlite.ts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as ServerSettingsModule from "./serverSettings.ts";
import {
  SettingsDirectoryWatch,
  SettingsFileMetadata,
  acquireSettingsMetadataChanges,
} from "./settingsDirectoryWatch.ts";
import { SECRET_REDACTED } from "./settingsSecrets.ts";
import * as ManagedPolicy from "./policy/ManagedPolicy.ts";
import { resolveProviderInstanceTerminalEnvironment } from "./terminal/Manager.ts";

const decodeDroidSettings = Schema.decodeEffect(DroidSettings);
const encodeServerSettings = Schema.encodeSync(ServerSettings);
// Clients from before HTTP sources decode only "cliproxy" and reject the whole settings payload.
const decodePreHttpUsageLimitSources = Schema.decodeUnknownSync(
  Schema.Record(
    UsageLimitSourceId,
    Schema.Struct({ ...UsageLimitSourceConfig.fields, kind: Schema.Literal("cliproxy") }),
  ),
);

const decodeServerSettings = Schema.decodeUnknownEffect(ServerSettings);
const decodeSettingsJson = Schema.decodeUnknownEffect(Schema.fromJsonString(ServerSettings));
const encodeSettingsJson = Schema.encodeEffect(Schema.fromJsonString(ServerSettings));

const decodeServerSettingsJson = Schema.decodeUnknownEffect(Schema.fromJsonString(ServerSettings));
const decodeServerSettingsPatch = Schema.decodeUnknownEffect(ServerSettingsPatch);

const makeServerSettingsLayer = (
  secretLayer = ServerSecretStore.layer,
  configLayer = Layer.fresh(
    ServerConfig.layerTest(process.cwd(), { prefix: "t3code-server-settings-test-" }),
  ),
  policy?: ManagedPolicyDocument,
) =>
  ServerSettingsModule.layer.pipe(
    Layer.provide(secretLayer),
    Layer.provide(ManagedPolicy.layerTest(policy)),
    Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
    Layer.provideMerge(configLayer),
  );

/** Like `makeServerSettingsLayer`, but also exposes the secret store for assertions. */
const layerServerSettings = (policy?: ManagedPolicyDocument) =>
  makeServerSettingsLayer(undefined, undefined, policy);

const layerServerSettingsWithSecrets = () =>
  ServerSettingsModule.layer.pipe(
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provide(ManagedPolicy.layerTest()),
    Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
    Layer.provideMerge(
      Layer.fresh(
        ServerConfig.layerTest(process.cwd(), {
          prefix: "t3code-server-settings-test-",
        }),
      ),
    ),
  );

const layerFailingSecretStore = (cause: ServerSecretStore.SecretStoreError) =>
  Layer.succeed(
    ServerSecretStore.ServerSecretStore,
    ServerSecretStore.ServerSecretStore.of({
      get: () => Effect.fail(cause),
      set: () => Effect.void,
      create: () => Effect.void,
      getOrCreateRandom: () => Effect.succeed(new Uint8Array()),
      remove: () => Effect.void,
    }),
  );

it("redacts OpenRouter accounting management keys from client settings", () => {
  const sourceId = UsageAccountingSourceId.make("openrouter");
  const redacted = ServerSettingsModule.redactServerSettingsForClient(
    {
      ...DEFAULT_SERVER_SETTINGS,
      usageAccountingSources: {
        [sourceId]: {
          kind: "openrouter",
          label: "Billing",
          managementKey: "never-return-this-key",
          enabled: true,
        },
      },
    },
    { secretReferences: true },
  );
  assert.equal(redacted.usageAccountingSources[sourceId]?.managementKey, "••••••");
  assert.equal(JSON.stringify(redacted).includes("never-return-this-key"), false);
});

const recordProviderUsage = (provider: string, instanceId: string | null = provider) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO projection_thread_sessions (
        thread_id,
        status,
        provider_name,
        provider_instance_id,
        updated_at
      )
      VALUES (
        ${`thread-${instanceId ?? provider}`},
        ${"ready"},
        ${provider},
        ${instanceId},
        ${"2026-08-25T00:00:00.000Z"}
      )
    `;
  });

const fallbackProviderDrivers = [
  "codex",
  "claudeAgent",
  "cursor",
  "muse",
  "grok",
  "opencode",
  "droid",
  "pi",
  "omp",
  "antigravity",
  "scient",
] as const;

const providerInstance = (driver: string, enabled: boolean, config: unknown = {}) => ({
  driver: ProviderDriverKind.make(driver),
  enabled,
  config,
});

const providerInstancesForDrivers = (
  drivers: ReadonlyArray<string>,
  enabledDrivers: ReadonlyArray<string> = [],
) =>
  Object.fromEntries(
    drivers.map((driver) => [
      ProviderInstanceId.make(driver),
      providerInstance(driver, enabledDrivers.includes(driver)),
    ]),
  );

const decodeSettingsPatch = Schema.decodeUnknownEffect(ServerSettingsPatch);

/** Paths of fields typed `SettingsSecretValue` that clients decode with the settings schema itself. */
function strictSecretReferencePaths(
  ast: SchemaAST.AST,
  path = "",
  seen = new Set<SchemaAST.AST>(),
): ReadonlyArray<string> {
  if (seen.has(ast)) return [];
  seen.add(ast);
  const walk = (type: SchemaAST.AST, at: string): ReadonlyArray<string> =>
    type.context?.annotations?.settingsSecretReference === true
      ? [at]
      : strictSecretReferencePaths(type, `${at}.`, seen);
  if (SchemaAST.isObjects(ast)) {
    return [
      ...ast.propertySignatures.flatMap((property) =>
        walk(property.type, `${path}${String(property.name)}`),
      ),
      ...ast.indexSignatures.flatMap((signature) => walk(signature.type, `${path}*`)),
    ];
  }
  if (SchemaAST.isArrays(ast)) {
    return [...ast.elements, ...ast.rest].flatMap((element) => walk(element, `${path}[]`));
  }
  if (SchemaAST.isUnion(ast)) {
    return ast.types.flatMap((member) => strictSecretReferencePaths(member, path, seen));
  }
  if (SchemaAST.isSuspend(ast)) return strictSecretReferencePaths(ast.thunk(), path, seen);
  return [];
}

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("server settings", (it) => {
  it.effect("rejects subscription-sharing activation without persisting settings or secrets", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const before = yield* service.getSettings;
      const id = ProviderInstanceId.make("deferred-personal");
      const instanceResult = yield* Effect.exit(
        service.updateSettings({
          providerInstances: {
            [id]: { driver: ProviderDriverKind.make("codex"), config: { setupMode: "managed" } },
          },
        }),
      );
      assert.equal(instanceResult._tag, "Failure");
      assert.deepEqual(yield* service.getSettings, before);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  const modelConnection = {
    id: "metadata",
    name: "OpenRouter",
    protocol: "openai-completions" as const,
    baseUrl: "https://openrouter.ai/api/v1",
    models: [
      {
        id: "model",
        modelId: "vendor/test",
        name: "Test",
        configurationMode: "automatic" as const,
        images: false,
        reasoning: false,
        instanceIds: [ProviderInstanceId.make("pi")],
      },
    ],
  };
  const modelResponse = (images = false) =>
    Response.json({
      data: [
        {
          id: "vendor/test",
          context_length: 200000,
          top_provider: { max_completion_tokens: 32000 },
          architecture: { input_modalities: images ? ["text", "image"] : ["text"] },
          reasoning: { supported_efforts: ["high"] },
        },
      ],
    });

  // SCIENT-FORK:START — Uses the settings suite's scoped server and secret-store fixtures.
  it.effect("loads the last four characters of a legacy dedicated custom-model key", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      const credentialId = "legacy-dedicated";
      const secretName = customModelSecretName(credentialId);
      const legacyKey = new TextEncoder().encode("synthetic-model-Z9x8");
      // Use the test directory's file-backed vault on every platform.
      yield* secrets.getOrCreateRandom("accounts-master-key", 32);
      yield* secrets.set(secretName, legacyKey);
      yield* fs.writeFileString(
        config.settingsPath,
        JSON.stringify({
          customModels: {
            revision: 1,
            connections: [{ ...modelConnection, protocol: "anthropic-messages", credentialId }],
          },
        }),
      );

      const catalog = (yield* service.getSettings).customModels;
      assert.equal(catalog.connections[0]?.apiKeySuffix, "Z9x8");
      assert.notDeepEqual(Option.getOrThrow(yield* secrets.get(secretName)), legacyKey);
    }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect("keeps typed agent keys without holding the settings write lock", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const settings = yield* ServerSettingsModule.ServerSettingsService;
        const scient = yield* ScientServerSettings;
        const instanceId = ProviderInstanceId.make("antigravity_d30");
        yield* settings.updateProviderInstance({
          operation: "upsert",
          instanceId,
          instance: {
            driver: ProviderDriverKind.make("antigravity"),
            environment: [{ name: "SYNTHETIC_KEY", value: "synthetic", sensitive: true }],
            config: {},
          },
        });
        let called = false;
        yield* settings.setRemovedAgentKeeper!((removed) =>
          scient
            .customModelAccounts!.invalidate(
              new Set([AccountId.make("acc_removal_test")]),
              "rotation",
            )
            .pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  called = removed.some((row) => row.instanceId === instanceId);
                }),
              ),
            ),
        );
        const removed = yield* settings.updateProviderInstance({ operation: "remove", instanceId });
        assert.isTrue(called);
        assert.isUndefined(removed.providerInstances[instanceId]);
      }).pipe(Effect.provide(makeServerSettingsLayer())),
    ),
  );

  it.effect("rejects a migration binding when the connection protocol changed", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const scient = yield* ScientServerSettings;
        const first = yield* scient.saveCustomModel({
          revision: 0,
          connection: { ...modelConnection, models: [] },
        });
        const original = first.connections[0]!;
        yield* scient.saveCustomModel({
          revision: first.revision,
          connection: { ...original, protocol: "anthropic-messages" },
        });
        assert.isFalse(
          yield* scient.customModelAccounts!.setBinding(original, {
            accountId: AccountId.make("acc_stale_protocol"),
            credentialId: null,
          }),
        );
      }).pipe(Effect.provide(makeServerSettingsLayer())),
    ),
  );

  it.effect("announces a late Accounts resolver to a provider without resolving a key", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const settings = yield* ServerSettingsModule.ServerSettingsService;
        const scient = yield* ScientServerSettings;
        const accountId = AccountId.make("acc_late_accounts");
        const saved = yield* scient.saveCustomModel({
          revision: 0,
          connection: { ...modelConnection, models: [] },
        });
        yield* scient.customModelAccounts!.setBinding(saved.connections[0]!, {
          accountId,
          credentialId: null,
        });
        const changes = yield* settings.subscribeChanges;
        let reads = 0;
        yield* scient.customModelAccounts!.install(
          () =>
            Effect.sync(() => {
              reads++;
              return { token: Redacted.make("synthetic") };
            }),
          Effect.void,
        );
        const ready = yield* changes.pipe(
          Stream.filter((next) => !!next.customModels.connections[0]?.accountKeyVersion),
          Stream.runHead,
          Effect.timeout("2 seconds"),
        );
        assert.equal(
          Option.getOrUndefined(ready)?.customModels.connections[0]?.accountId,
          accountId,
        );
        assert.equal(reads, 0);
      }).pipe(Effect.provide(makeServerSettingsLayer())),
    ),
  );

  it.effect("revokes every attached provider's old key generation after an Accounts mutation", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const scient = yield* ScientServerSettings;
        const accountId = AccountId.make("acc_synthetic_models");
        const instanceId = ProviderInstanceId.make("pi");
        const otherInstanceId = ProviderInstanceId.make("omp");
        const saved = yield* scient.saveCustomModel({
          revision: 0,
          connection: {
            ...modelConnection,
            models: [
              {
                ...modelConnection.models[0]!,
                configurationMode: "manual",
                contextWindow: 16_384,
                maxOutputTokens: 4096,
                imageInput: "disabled",
                reasoningOverride: { supported: false, levels: [] },
                instanceIds: [instanceId, otherInstanceId],
              },
            ],
          },
        });
        const connection = saved.connections[0]!;
        const accounts = scient.customModelAccounts!;
        assert.isTrue(yield* accounts.setBinding(connection, { accountId, credentialId: null }));
        const loaded = scient.committedCustomModels().connections;
        yield* accounts.invalidate(new Set([AccountId.make("acc_unrelated_models")]), "unrelated");
        assert.equal(
          customModelRuntimeChange(loaded, scient.committedCustomModels().connections, instanceId),
          "unchanged",
        );
        yield* accounts.invalidate(new Set([accountId]), "rotated");
        const current = scient.committedCustomModels().connections;
        assert.equal(current[0]!.accountId, accountId);
        assert.equal(current[0]!.accountKeyVersion, "rotated");
        assert.equal(customModelRuntimeChange(loaded, current, instanceId), "revoke");
        assert.equal(customModelRuntimeChange(loaded, current, otherInstanceId), "revoke");
      }).pipe(Effect.provide(makeServerSettingsLayer())),
    ),
  );
  // SCIENT-FORK:END

  it.effect(
    "persists, preserves, and removes OpenRouter accounting keys through the secret store",
    () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const sourceId = UsageAccountingSourceId.make("openrouter-primary");

        yield* service.updateSettings({
          usageAccountingSources: {
            [sourceId]: {
              kind: "openrouter",
              label: "Primary",
              managementKey: "management-secret",
              enabled: true,
            },
          },
        });
        assert.equal(
          (yield* service.getSettings).usageAccountingSources[sourceId]?.managementKey,
          "management-secret",
        );
        const persisted = yield* fs.readFileString(config.settingsPath);
        assert.notInclude(persisted, "management-secret");
        assert.include(persisted, "••••••");

        yield* service.updateSettings({
          usageAccountingSources: {
            [sourceId]: {
              kind: "openrouter",
              label: "Renamed",
              managementKey: "••••••",
              enabled: true,
            },
          },
        });
        const preserved = (yield* service.getSettings).usageAccountingSources[sourceId];
        assert.equal(preserved?.managementKey, "management-secret");
        assert.equal(preserved?.label, "Renamed");

        const secretFiles = (yield* fs.readDirectory(config.secretsDir)).filter((name) =>
          name.startsWith("usage-accounting-source-"),
        );
        // Shipped identity, independent of the current visitor implementation.
        assert.deepEqual(secretFiles, ["usage-accounting-source-b3BlbnJvdXRlci1wcmltYXJ5.bin"]);
        yield* service.updateSettings({ usageAccountingSources: { [sourceId]: null } });
        assert.isUndefined((yield* service.getSettings).usageAccountingSources[sourceId]);
        assert.isFalse(yield* fs.exists(`${config.secretsDir}/${secretFiles[0]}`));
      }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("persists setup evidence once; settings and runtime reads never fetch metadata", () =>
    Effect.gen(function* () {
      const fetch = yield* Effect.acquireRelease(
        Effect.sync(() =>
          vi.spyOn(globalThis, "fetch").mockImplementation(async () => modelResponse()),
        ),
        (spy) => Effect.sync(() => spy.mockRestore()),
      );
      yield* Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const scient = yield* ScientServerSettings;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const saved = yield* scient.saveCustomModel({
          revision: 0,
          connection: modelConnection,
          apiKey: Redacted.make("fixture-key"),
        });
        assert.equal(fetch.mock.calls.length, 1);
        assert.equal(saved.connections[0]?.models[0]?.reasoningMetadata?.contextWindow, 200000);
        assert.equal(saved.connections[0]?.models[0]?.contextWindow, undefined);
        fetch.mockImplementation(async () => {
          throw new Error("Unexpected hot-path lookup");
        });
        for (let n = 0; n < 3; n++) {
          assert.deepEqual((yield* service.getSettings).customModels, saved);
          const resolved = yield* scient.resolveCustomModels(ProviderInstanceId.make("pi"));
          assert.deepEqual(resolved[0]?.models, saved.connections[0]?.models);
        }
        const persisted = yield* decodeSettingsJson(yield* fs.readFileString(config.settingsPath));
        assert.deepEqual(persisted.customModels, saved);
        assert.equal(fetch.mock.calls.length, 1);
      }).pipe(Effect.provide(makeServerSettingsLayer()));
    }).pipe(Effect.scoped),
  );

  it.effect.each(
    (["automatic", "overrides", "legacy"] as const).map((scenario) => ({
      caseTitle: `restores ${scenario} model capabilities after a settings-service restart`,
      scenario,
    })),
  )("$caseTitle", ({ scenario }) =>
    Effect.gen(function* () {
      const fetch = yield* Effect.acquireRelease(
        Effect.sync(() =>
          vi.spyOn(globalThis, "fetch").mockImplementation(async () => modelResponse(true)),
        ),
        (spy) => Effect.sync(() => spy.mockRestore()),
      );
      const model: CustomModel = {
        ...modelConnection.models[0]!,
        ...(scenario === "automatic"
          ? { imageInput: "automatic" as const }
          : {
              configurationMode: "manual" as const,
              contextWindow: 64000,
              maxOutputTokens: 8000,
              images: true,
              reasoning: true,
              ...(scenario === "overrides"
                ? {
                    imageInput: "enabled" as const,
                    reasoningOverride: { supported: true, levels: ["high" as const] },
                    defaultReasoningLevel: "high" as const,
                  }
                : {}),
            }),
      };
      // Keep only the synthetic filesystem alive across two independent service scopes.
      yield* Effect.gen(function* () {
        const settingsLayer = () =>
          Layer.fresh(ServerSettingsModule.layer).pipe(
            Layer.provide(ManagedPolicy.layerTest()),
            Layer.provide(ServerSecretStore.layer),
            Layer.provide(Layer.fresh(SqlitePersistence.layerMemory)),
          );
        let saved = yield* Effect.gen(function* () {
          const scient = yield* ScientServerSettings;
          return yield* scient.saveCustomModel({
            revision: 0,
            connection: {
              ...modelConnection,
              ...(scenario === "legacy" ? { baseUrl: "http://127.0.0.1:12345/v1" } : {}),
              models: [model],
            },
            apiKey: Redacted.make("restart-fixture-key"),
          });
        }).pipe(Effect.provide(settingsLayer()), Effect.scoped);
        const lookupCount = fetch.mock.calls.length;
        assert.equal(lookupCount, scenario === "automatic" ? 1 : 0);
        if (scenario === "legacy") {
          // Emulate a pre-metadata settings file, not today's save-time enrichment.
          saved = {
            ...saved,
            connections: saved.connections.map((connection) => ({
              ...connection,
              models: connection.models.map(
                ({ configurationMode: _mode, reasoningMetadata: _metadata, ...legacy }) => legacy,
              ),
            })),
          };
          const fs = yield* FileSystem.FileSystem;
          const config = yield* ServerConfig.ServerConfig;
          const settings = yield* decodeSettingsJson(yield* fs.readFileString(config.settingsPath));
          yield* fs.writeFileString(
            config.settingsPath,
            yield* encodeSettingsJson({
              ...settings,
              customModels: saved,
            }),
          );
        }
        const savedModel = saved.connections[0]!.models[0]!;
        if (scenario === "automatic") {
          assert.equal(savedModel.reasoningMetadata?.contextWindow, 200000);
          assert.deepEqual(savedModel.reasoningMetadata?.levels, ["high"]);
          assert.equal(savedModel.reasoningMetadata?.images, true);
        } else if (scenario === "overrides") {
          assert.equal(savedModel.imageInput, "enabled");
          assert.deepEqual(savedModel.reasoningOverride, model.reasoningOverride);
          assert.equal(savedModel.defaultReasoningLevel, "high");
        } else {
          assert.equal(savedModel.reasoningMetadata, undefined);
          assert.equal(savedModel.configurationMode, undefined);
          assert.equal(savedModel.imageInput, undefined);
        }
        fetch.mockImplementation(async () => {
          throw new Error("Restart must not fetch metadata");
        });
        yield* Effect.gen(function* () {
          const service = yield* ServerSettingsModule.ServerSettingsService;
          const scient = yield* ScientServerSettings;
          assert.deepEqual((yield* service.getSettings).customModels, saved);
          const resolved = yield* scient.resolveCustomModels(ProviderInstanceId.make("pi"));
          assert.equal(resolved.length, 1);
          assert.deepEqual(resolved[0]!.models, saved.connections[0]!.models);
          assert.equal(fetch.mock.calls.length, lookupCount);
        }).pipe(Effect.provide(settingsLayer()), Effect.scoped);
      }).pipe(
        Effect.provide(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3code-settings-restart-test-" }),
        ),
      );
    }).pipe(Effect.scoped),
  );

  it.effect(
    "explicit model recheck bypasses cached evidence without rotating keys or manual intent",
    () =>
      Effect.gen(function* () {
        const fetch = yield* Effect.acquireRelease(
          Effect.sync(() =>
            vi.spyOn(globalThis, "fetch").mockImplementation(async () => modelResponse()),
          ),
          (spy) => Effect.sync(() => spy.mockRestore()),
        );
        yield* Effect.gen(function* () {
          const scient = yield* ScientServerSettings;
          const saved = yield* scient.saveCustomModel({
            revision: 0,
            connection: {
              ...modelConnection,
              models: [
                {
                  ...modelConnection.models[0]!,
                  configurationMode: "manual",
                  contextWindow: 100000,
                  maxOutputTokens: 8192,
                  defaultReasoningLevel: "high",
                },
              ],
            },
            apiKey: Redacted.make("fixture-recheck-key"),
          });
          const original = saved.connections[0]!;
          const rechecked = yield* scient.saveCustomModel({
            revision: saved.revision,
            connection: original,
            refreshModelId: "model",
          });
          assert.equal(fetch.mock.calls.length, 2);
          assert.equal(rechecked.connections[0]!.credentialId, original.credentialId);
          assert.equal(rechecked.connections[0]!.id, original.id);
          const { reasoningMetadata: refreshedEvidence, ...refreshedModel } =
            rechecked.connections[0]!.models[0]!;
          const { reasoningMetadata: originalEvidence, ...originalModel } = original.models[0]!;
          assert.deepEqual(refreshedModel, originalModel);
          assert.equal(refreshedEvidence?.contextWindow, originalEvidence?.contextWindow);
          assert.equal(
            Redacted.value(
              (yield* scient.resolveCustomModels(ProviderInstanceId.make("pi")))[0]!.apiKey!,
            ),
            "fixture-recheck-key",
          );
          fetch.mockImplementation(async () => {
            throw new Error("Synthetic unavailable endpoint");
          });
          const retained = yield* scient.saveCustomModel({
            revision: rechecked.revision,
            connection: rechecked.connections[0]!,
            refreshModelId: "model",
          });
          assert.equal(retained.connections[0]!.models[0]!.contextWindow, 100000);
          assert.equal(
            retained.connections[0]!.models[0]!.reasoningMetadata?.contextWindow,
            200000,
          );
          assert.equal(retained.connections[0]!.models[0]!.reasoningMetadata?.stale, true);
          assert.equal(retained.connections[0]!.credentialId, original.credentialId);
        }).pipe(Effect.provide(makeServerSettingsLayer()));
      }).pipe(Effect.scoped),
  );

  it.effect.each(
    (["rotate", "remove"] as const).map((action) => ({
      caseTitle: `keeps an in-progress credential read coherent during ${action}`,
      action,
    })),
  )("$caseTitle", ({ action }) =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const writeStarted = yield* Deferred.make<void>();
      let blockNextRead = false;
      const secretLayer = Layer.effect(
        ServerSecretStore.ServerSecretStore,
        Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          return {
            ...store,
            get: (name: string) =>
              Effect.gen(function* () {
                if (blockNextRead && name.startsWith("custom-model-")) {
                  blockNextRead = false;
                  yield* Deferred.succeed(entered, undefined);
                  yield* Deferred.await(release);
                }
                return yield* store.get(name);
              }),
          };
        }),
      ).pipe(Layer.provide(ServerSecretStore.layer));
      yield* Effect.gen(function* () {
        const scient = yield* ScientServerSettings;
        const connection = { ...modelConnection, baseUrl: "https://example.test/v1" };
        const saved = yield* scient.saveCustomModel({
          revision: 0,
          connection,
          apiKey: Redacted.make("first-synthetic-key"),
        });
        blockNextRead = true;
        const reading = yield* scient
          .resolveCustomModels(ProviderInstanceId.make("pi"))
          .pipe(Effect.forkChild);
        yield* Deferred.await(entered);
        const writing = yield* Deferred.succeed(writeStarted, undefined).pipe(
          Effect.andThen(
            action === "rotate"
              ? scient.saveCustomModel({
                  revision: saved.revision,
                  connection,
                  apiKey: Redacted.make("second-synthetic-key"),
                })
              : scient.removeCustomModel({
                  revision: saved.revision,
                  connectionId: connection.id,
                }),
          ),
          Effect.forkChild,
        );
        yield* Deferred.await(writeStarted);
        yield* Deferred.succeed(release, undefined);
        const original = (yield* Fiber.join(reading))[0]!;
        assert.equal(original.credentialError, undefined);
        assert.equal(Redacted.value(original.apiKey!), "first-synthetic-key");
        yield* Fiber.join(writing);
        const next = yield* scient.resolveCustomModels(ProviderInstanceId.make("pi"));
        if (action === "remove") assert.isEmpty(next);
        else assert.equal(Redacted.value(next[0]!.apiKey!), "second-synthetic-key");
      }).pipe(Effect.provide(makeServerSettingsLayer(secretLayer)));
    }).pipe(Effect.scoped),
  );

  it.effect(
    "does not hold the write lock during lookup and rejects a stale result without storing its key",
    () =>
      Effect.gen(function* () {
        const requested = Promise.withResolvers<void>();
        const response = Promise.withResolvers<Response>();
        yield* Effect.acquireRelease(
          Effect.sync(() =>
            vi.spyOn(globalThis, "fetch").mockImplementation(() => {
              requested.resolve();
              return response.promise;
            }),
          ),
          (spy) =>
            Effect.sync(() => {
              response.resolve(modelResponse());
              spy.mockRestore();
            }),
        );
        yield* Effect.gen(function* () {
          const service = yield* ServerSettingsModule.ServerSettingsService;
          const scient = yield* ScientServerSettings;
          const config = yield* ServerConfig.ServerConfig;
          const fs = yield* FileSystem.FileSystem;
          const saving = yield* scient
            .saveCustomModel({
              revision: 0,
              connection: modelConnection,
              apiKey: Redacted.make("never-stored"),
            })
            .pipe(Effect.result, Effect.forkChild);
          yield* Effect.promise(() => requested.promise);
          assert.equal((yield* service.getSettings).customModels.revision, 0);
          yield* scient.saveCustomModel({
            revision: 0,
            connection: { ...modelConnection, id: "other", models: [] },
          });
          response.resolve(modelResponse());
          const result = yield* Fiber.join(saving);
          assert.equal(result._tag, "Failure");
          if (result._tag === "Failure") assert.include(result.failure.message, "changed");
          const saved = (yield* service.getSettings).customModels;
          assert.deepEqual(
            saved.connections.map((connection) => connection.id),
            ["other"],
          );
          const names = yield* fs
            .readDirectory(config.secretsDir)
            .pipe(Effect.orElseSucceed(() => []));
          assert.isEmpty(names.filter((name) => name.startsWith("custom-model-")));
        }).pipe(Effect.provide(makeServerSettingsLayer()));
      }).pipe(Effect.scoped),
  );
  it.effect("serializes concurrent custom-model edits and persists credentials separately", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const scient = yield* ScientServerSettings;
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const connection = {
        id: "fixture",
        name: "Test",
        protocol: "openai-completions" as const,
        baseUrl: "https://example.test/v1",
        models: [],
      };
      const outcomes = yield* Effect.all(
        [
          scient
            .saveCustomModel({ revision: 0, connection, apiKey: Redacted.make("first-secret") })
            .pipe(Effect.exit),
          scient
            .saveCustomModel({ revision: 0, connection, apiKey: Redacted.make("second-secret") })
            .pipe(Effect.exit),
        ],
        { concurrency: "unbounded" },
      );
      assert.equal(outcomes.filter((outcome) => outcome._tag === "Success").length, 1);
      const saved = (yield* service.getSettings).customModels;
      assert.equal(saved.revision, 1);
      const raw = yield* fs.readFileString(config.settingsPath);
      assert.notInclude(raw, "first-secret");
      assert.notInclude(raw, "second-secret");
      const keyFile =
        config.secretsDir +
        "/" +
        customModelSecretName(saved.connections[0]!.credentialId!) +
        ".bin";
      const stat = yield* fs.stat(keyFile);
      if ((yield* HostProcess.Platform) !== "win32") assert.equal(stat.mode & 0o777, 0o600);
      yield* service.updateSettings({ enableProviderUpdateChecks: false });
      assert.deepEqual((yield* service.getSettings).customModels, saved);
      yield* scient.removeCustomModel({
        revision: 1,
        connectionId: "fixture",
      });
      assert.equal(yield* fs.exists(keyFile), false);
      assert.deepEqual((yield* service.getSettings).customModels, { revision: 2, connections: [] });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("serializes concurrent model preference edits without cancelling duplicate adds", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const provider = ProviderInstanceId.make("codex_work");
      yield* Effect.all(
        [
          service.updateSettings({
            setModelFavorites: [{ provider, model: "sol", favorite: true }],
          }),
          service.updateSettings({
            setModelFavorites: [{ provider, model: "sol", favorite: true }],
          }),
          service.updateSettings({
            setModelFavorites: [{ provider, model: "luna", favorite: true }],
          }),
          service.updateSettings({ setModelsHidden: [{ provider, model: "astra", hidden: true }] }),
          service.updateSettings({ setModelsHidden: [{ provider, model: "luna", hidden: true }] }),
          service.updateSettings({
            setProviderModelOrder: { provider, modelOrder: ["luna", "sol"] },
          }),
        ],
        { concurrency: "unbounded" },
      );
      const settings = yield* service.getSettings;
      assert.deepEqual(settings.favorites?.map((entry) => entry.model).sort(), ["luna", "sol"]);
      assert.deepEqual(settings.providerModelPreferences?.[provider]?.hiddenModels.toSorted(), [
        "astra",
        "luna",
      ]);
      assert.deepEqual(settings.providerModelPreferences?.[provider]?.modelOrder, ["luna", "sol"]);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );
  it.effect("persists and broadcasts model preferences to other connected clients", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const provider = ProviderInstanceId.make("codex_work");
        const patch = {
          favorites: [{ provider, model: "sol" }],
          providerModelPreferences: {
            [provider]: { hiddenModels: ["astra"], modelOrder: ["sol"] },
          },
        };
        const changes = yield* service.subscribeChanges;
        yield* service.updateSettings(patch);
        const received = Option.getOrThrow(yield* Stream.runHead(changes));
        assert.deepEqual(received.favorites, patch.favorites);
        assert.deepEqual(received.providerModelPreferences, patch.providerModelPreferences);
        const saved = yield* decodeServerSettingsJson(
          yield* fs.readFileString(config.settingsPath),
        );
        assert.deepEqual(saved.favorites, patch.favorites);
        assert.deepEqual(saved.providerModelPreferences, patch.providerModelPreferences);
        const hidden = yield* service.updateSettings({
          setModelsHidden: [{ provider, model: "sol", hidden: true }],
        });
        assert.deepEqual(hidden.providerModelPreferences?.[provider], {
          hiddenModels: ["astra", "sol"],
          modelOrder: ["sol"],
        });
        const shown = yield* service.updateSettings({
          setModelsHidden: [{ provider, model: "astra", hidden: false }],
        });
        assert.deepEqual(shown.providerModelPreferences?.[provider], {
          hiddenModels: ["sol"],
          modelOrder: ["sol"],
        });
        assert.deepEqual(
          (yield* decodeServerSettingsJson(yield* fs.readFileString(config.settingsPath)))
            .providerModelPreferences,
          shown.providerModelPreferences,
        );
        yield* service.updateSettings({ favorites: [], providerModelPreferences: {} });

        const migrated = yield* service.updateSettings({ migrateModelPreferences: patch });
        assert.deepEqual(migrated.favorites, []);
        assert.deepEqual(migrated.providerModelPreferences, {});
      }),
    ).pipe(Effect.provide(makeServerSettingsLayer())),
  );
  // SCIENT-FORK:START — Uses the settings suite's scoped server and secret-store fixtures.
  it.effect("keeps released clients reading and writing their legacy mirror after migration", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const service = yield* ServerSettingsModule.ServerSettingsService;
      yield* fs.writeFileString(
        config.settingsPath,
        JSON.stringify({
          transcriptionWords: [{ term: "C#", language: "und", source: "user" }],
          speechProjectCustomWords: [
            { term: "C#", aliases: ["C sharp"] },
            { term: "שלום", aliases: ["שלם"] },
          ],
        }),
      );
      assert.deepEqual((yield* service.getSettings).transcriptionWords, [
        { term: "C#", variants: ["C sharp"], language: "und", source: "user" },
        { term: "שלום", preferred: "שלום", variants: ["שלם"], language: "und", source: "user" },
      ]);
      const previous = (yield* service.getSettings).speechProjectCustomWords;
      assert.equal(previous.length, 2);
      const added = yield* service.updateSettings({
        speechProjectCustomWords: [...previous, { term: "O'Reilly", aliases: ["oh really"] }],
      });
      assert.equal(added.transcriptionWords.length, 3);
      const removed = yield* service.updateSettings({ speechProjectCustomWords: previous });
      assert.deepEqual(removed.speechProjectCustomWords, previous);
      assert.equal(removed.transcriptionWords.length, 3);
      yield* service.updateSettings({ transcriptionWords: [] });
      assert.deepEqual((yield* service.getSettings).transcriptionWords, []);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );
  it.effect("commits imported speech words and their receipt together", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const id = "b".repeat(64);
      const patch = {
        migrateLegacySpeechWords: { id, words: [{ term: "שלום", aliases: ["שלם"] }] },
      };
      yield* service.updateSettings({
        transcriptionWords: [{ term: "C#", language: "und", source: "user" }],
      });
      yield* service.updateSettings(patch);
      const persisted = yield* decodeServerSettingsJson(
        yield* fs.readFileString(config.settingsPath),
      );
      assert.deepEqual(persisted.legacySpeechWordsReceipts, [id]);
      assert.deepEqual(persisted.transcriptionWords, [
        { term: "C#", language: "und", source: "user" },
        { term: "שלום", preferred: "שלום", variants: ["שלם"], language: "und", source: "user" },
      ]);
      yield* service.updateSettings({ transcriptionWords: [] });
      const retried = yield* service.updateSettings(patch);
      assert.deepEqual(retried.transcriptionWords, []);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );
  // SCIENT-FORK:END
  it.effect("migrates saved token delivery to paragraph buffering without resetting settings", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const service = yield* ServerSettingsModule.ServerSettingsService;
      yield* fs.writeFileString(
        config.settingsPath,
        `{
          "responseStreamingMode": "token",
          "enableAgentBrowserAccess": false,
          "projectSettingsOverrides": {
            "legacy": { "responseStreamingMode": "token", "defaultAutoPull": true },
            "buffered": { "responseStreamingMode": "turn" },
            "inherited": { "defaultAutoPull": false }
          }
        }`,
      );

      const settings = yield* service.getSettings;
      assert.equal(settings.responseStreamingMode, "paragraph");
      assert.isFalse(settings.enableAgentBrowserAccess);
      assert.deepEqual(settings.projectSettingsOverrides, {
        [ProjectId.make("legacy")]: { responseStreamingMode: "paragraph", defaultAutoPull: true },
        [ProjectId.make("buffered")]: { responseStreamingMode: "turn" },
        [ProjectId.make("inherited")]: { defaultAutoPull: false },
      });

      yield* service.updateSettings({ responseStreamingMode: "turn" });
      const persisted = yield* decodeServerSettingsJson(
        yield* fs.readFileString(config.settingsPath),
      );
      assert.equal(persisted.responseStreamingMode, "turn");
      assert.deepEqual(persisted.projectSettingsOverrides, settings.projectSettingsOverrides);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("keeps an override key a newer server saved when a project setting is edited", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const projectId = ProjectId.make("project-a");
      yield* fs.writeFileString(
        config.settingsPath,
        `{ "projectSettingsOverrides": { "project-a": { "defaultAutoPull": true, "addedByNewerServer": 3 } } }`,
      );
      const loaded = yield* service.getSettings;

      yield* service.updateSettings({
        projectSettingsOverrides: {
          [projectId]: { ...loaded.projectSettingsOverrides[projectId], defaultAutoPull: false },
        },
      });

      const persisted = JSON.parse(yield* fs.readFileString(config.settingsPath));
      assert.deepEqual(persisted.projectSettingsOverrides, {
        [projectId]: { defaultAutoPull: false, addedByNewerServer: 3 },
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("drops a removed custom instance's per-project overrides only", () =>
    Effect.sync(() => {
      const gone = ProviderInstanceId.make("codex_work");
      const kept = ProviderInstanceId.make("codex_home");
      const project = ProjectId.make("project-a");
      const next = ServerSettingsModule.applyProviderInstanceMutation(
        {
          ...DEFAULT_SERVER_SETTINGS,
          providerInstances: { [gone]: { driver: ProviderDriverKind.make("codex") } },
          projectSettingsOverrides: {
            [project]: {
              providerInstances: { [gone]: { enabled: false }, [kept]: { enabled: false } },
            },
          },
        },
        { operation: "remove", instanceId: gone },
      );
      assert.deepEqual(next.projectSettingsOverrides[project]?.providerInstances, {
        [kept]: { enabled: false },
      });

      const builtIn = ProviderInstanceId.make("codex");
      const reset = ServerSettingsModule.applyProviderInstanceMutation(
        {
          ...DEFAULT_SERVER_SETTINGS,
          providerInstances: { [builtIn]: { driver: ProviderDriverKind.make("codex") } },
          projectSettingsOverrides: {
            [project]: { providerInstances: { [builtIn]: { enabled: false } } },
          },
        },
        { operation: "remove", instanceId: builtIn },
      );
      assert.deepEqual(reset.projectSettingsOverrides[project]?.providerInstances, {
        [builtIn]: { enabled: false },
      });
    }),
  );

  it.effect("moves an idle compaction mode saved in the legacy switch to its own field", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const service = yield* ServerSettingsModule.ServerSettingsService;
      yield* fs.writeFileString(config.settingsPath, `{ "compactIdleThreads": "off" }`);

      const settings = yield* service.getSettings;
      // Shipped clients decode the switch as a boolean and drop the config otherwise.
      assert.strictEqual(settings.compactIdleThreads, false);
      assert.equal(settings.idleCompaction, "off");
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("tells clients it reads idle compaction modes before any settings are saved", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const settings = yield* service.getSettings;
      assert.equal(settings.idleCompaction, "onReturn");
      assert.strictEqual(settings.compactIdleThreads, false);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("sends clients a known secret provider's config but never an unknown kind's", () =>
    Effect.gen(function* () {
      const settings = yield* decodeServerSettings({
        secretProviders: {
          personal: { kind: "one_password", label: "Personal", config: { account: "my" } },
          vault: { kind: "openbao", label: "Vault", config: { token: "bao-token" } },
        },
      });
      assert.deepStrictEqual<unknown>(
        ServerSettingsModule.redactServerSettingsForClient(settings, { secretReferences: true })
          .secretProviders,
        {
          personal: { kind: "one_password", label: "Personal", config: { account: "my" } },
          vault: { kind: "openbao", label: "Vault" },
        },
      );
    }),
  );

  it.effect("stores no secret provider of an unloaded kind or with a config its kind rejects", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const write = (entry: unknown) =>
        decodeServerSettingsPatch({ secretProviders: { personal: entry } }).pipe(
          Effect.flatMap(service.updateSettings),
          Effect.flip,
        );
      for (const entry of [
        { kind: "one_password", label: "Personal", config: { account: "--help" } },
        { kind: "one_password", label: "Personal" },
        { kind: "openbao", label: "Vault", config: { address: "https://x" } },
      ]) {
        assert.deepInclude(yield* write(entry), { operation: "write-secret-provider" });
      }
      assert.deepStrictEqual((yield* service.getSettings).secretProviders, {});
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("saves through a symlinked settings file without replacing the link", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const dotfiles = yield* fs.makeTempDirectoryScoped({ prefix: "t3-settings-dotfiles-" });
      const linkedSettingsPath = path.join(dotfiles, "settings.json");
      yield* fs.writeFileString(linkedSettingsPath, `{ "responseStreamingMode": "turn" }`);
      yield* fs.remove(config.settingsPath, { force: true });
      yield* fs.symlink(linkedSettingsPath, config.settingsPath);

      yield* service.updateSettings({ responseStreamingMode: "paragraph" });

      assert.equal(yield* fs.readLink(config.settingsPath), linkedSettingsPath);
      const persisted = yield* decodeServerSettingsJson(
        yield* fs.readFileString(linkedSettingsPath),
      );
      assert.equal(persisted.responseStreamingMode, "paragraph");
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("reloads when the destination of a symlinked settings file changes", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const dotfiles = yield* fs.makeTempDirectoryScoped({ prefix: "t3-settings-dotfiles-" });
        const linkedSettingsPath = path.join(dotfiles, "settings.json");
        yield* fs.writeFileString(linkedSettingsPath, `{ "responseStreamingMode": "turn" }`);
        yield* fs.remove(config.settingsPath, { force: true });
        yield* fs.symlink(linkedSettingsPath, config.settingsPath);
        yield* service.start;
        const changes = yield* service.subscribeChanges;

        yield* writeFileStringAtomically({
          filePath: linkedSettingsPath,
          contents: `{ "responseStreamingMode": "paragraph" }`,
        });

        const change = yield* changes.pipe(Stream.runHead, Effect.timeout("2 seconds"));
        assert.equal(Option.getOrUndefined(change)?.responseStreamingMode, "paragraph");
      }),
    ).pipe(TestClock.withLive, Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("follows a settings link that is repointed to another directory", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const dotfiles = yield* fs.makeTempDirectoryScoped({ prefix: "t3-settings-dotfiles-" });
        const firstSettingsPath = path.join(dotfiles, "first", "settings.json");
        const secondSettingsPath = path.join(dotfiles, "second", "settings.json");
        yield* fs.makeDirectory(path.dirname(firstSettingsPath), { recursive: true });
        yield* fs.makeDirectory(path.dirname(secondSettingsPath), { recursive: true });
        yield* fs.writeFileString(firstSettingsPath, `{ "responseStreamingMode": "turn" }`);
        yield* fs.writeFileString(
          secondSettingsPath,
          `{ "responseStreamingMode": "paragraph", "enableProviderUpdateChecks": false }`,
        );
        yield* fs.remove(config.settingsPath, { force: true });
        yield* fs.symlink(firstSettingsPath, config.settingsPath);
        yield* service.start;

        const repointChanges = yield* service.subscribeChanges;
        const stagedLink = config.settingsPath + ".next";
        yield* fs.symlink(secondSettingsPath, stagedLink);
        yield* fs.rename(stagedLink, config.settingsPath);
        const repointed = yield* repointChanges.pipe(
          Stream.filter((settings) => !settings.enableProviderUpdateChecks),
          Stream.runHead,
          Effect.timeout("2 seconds"),
        );
        assert.equal(Option.getOrUndefined(repointed)?.responseStreamingMode, "paragraph");

        const editChanges = yield* service.subscribeChanges;
        yield* writeFileStringAtomically({
          filePath: secondSettingsPath,
          contents: `{ "responseStreamingMode": "turn", "enableProviderUpdateChecks": false }`,
        });
        const edited = yield* editChanges.pipe(
          Stream.filter(
            (settings) =>
              !settings.enableProviderUpdateChecks && settings.responseStreamingMode === "turn",
          ),
          Stream.runHead,
          Effect.timeout("2 seconds"),
        );
        assert.equal(Option.getOrUndefined(edited)?.responseStreamingMode, "turn");
      }),
    ).pipe(TestClock.withLive, Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("reloads when a dangling settings link gets its destination", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const dotfiles = yield* fs.makeTempDirectoryScoped({ prefix: "t3-settings-dotfiles-" });
        const linkedSettingsPath = path.join(dotfiles, "not-yet", "settings.json");
        yield* fs.remove(config.settingsPath, { force: true });
        yield* fs.symlink(linkedSettingsPath, config.settingsPath);
        yield* service.start;
        const changes = yield* service.subscribeChanges;

        yield* writeFileStringAtomically({
          filePath: linkedSettingsPath,
          contents: `{ "responseStreamingMode": "paragraph" }`,
        });

        const change = yield* changes.pipe(Stream.runHead, Effect.timeout("2 seconds"));
        assert.equal(Option.getOrUndefined(change)?.responseStreamingMode, "paragraph");
      }),
    ).pipe(TestClock.withLive, Effect.provide(makeServerSettingsLayer())),
  );

  it.effect(
    "registers a dangling destination before ready and re-reads writes during acquisition",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const native = yield* SettingsDirectoryWatch;
          const entered = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          const closed = vi.fn();
          yield* Effect.scoped(
            Effect.gen(function* () {
              const config = yield* ServerConfig.ServerConfig;
              const fs = yield* FileSystem.FileSystem;
              const path = yield* Path.Path;
              const dotfiles = yield* fs.makeTempDirectoryScoped({ prefix: "t3-settings-ready-" });
              const destination = path.join(dotfiles, "held", "settings.json");
              yield* fs.remove(config.settingsPath, { force: true });
              yield* fs.symlink(destination, config.settingsPath);
              const watch = {
                acquire: Effect.fnUntraced(function* (directory: string) {
                  if (directory === path.dirname(destination)) {
                    yield* Deferred.succeed(entered, undefined);
                    yield* Deferred.await(release);
                  }
                  const events = yield* native.acquire(directory);
                  yield* Effect.addFinalizer(() => Effect.sync(() => closed(directory)));
                  return events;
                }),
              };
              yield* Effect.gen(function* () {
                const service = yield* ServerSettingsModule.ServerSettingsService;
                const startup = yield* service.start.pipe(Effect.forkChild);
                yield* Deferred.await(entered);
                // No native target watch exists yet; no creation event can be buffered.
                yield* writeFileStringAtomically({
                  filePath: destination,
                  contents: `{ "responseStreamingMode": "paragraph" }`,
                });
                yield* Deferred.succeed(release, undefined);
                yield* Fiber.join(startup);
                yield* service.ready;
                assert.equal((yield* service.getSettings).responseStreamingMode, "paragraph");
                const changes = yield* service.subscribeChanges;
                yield* writeFileStringAtomically({
                  filePath: destination,
                  contents: `{ "responseStreamingMode": "turn" }`,
                });
                const change = yield* changes.pipe(
                  Stream.filter((settings) => settings.responseStreamingMode === "turn"),
                  Stream.runHead,
                  Effect.timeout("2 seconds"),
                );
                assert.equal(Option.getOrUndefined(change)?.responseStreamingMode, "turn");
              }).pipe(
                Effect.provide(
                  makeServerSettingsLayer(
                    ServerSecretStore.layer,
                    Layer.succeed(ServerConfig.ServerConfig, config),
                  ),
                ),
                Effect.provideService(SettingsDirectoryWatch, watch),
              );
            }),
          );
          assert.equal(closed.mock.calls.length, 3);
        }),
      ).pipe(
        TestClock.withLive,
        Effect.provide(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3code-server-settings-ready-test-" }),
        ),
      ),
  );

  it.effect(
    "resolves the initial link after delayed parent registration and watches its current destination",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const native = yield* SettingsDirectoryWatch;
          const entered = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          const closed = vi.fn();
          yield* Effect.scoped(
            Effect.gen(function* () {
              const config = yield* ServerConfig.ServerConfig;
              const fs = yield* FileSystem.FileSystem;
              const path = yield* Path.Path;
              const dotfiles = yield* fs.makeTempDirectoryScoped({
                prefix: "t3-settings-parent-ready-",
              });
              const first = path.join(dotfiles, "first", "settings.json");
              const second = path.join(dotfiles, "second", "settings.json");
              yield* writeFileStringAtomically({
                filePath: first,
                contents: `{ "responseStreamingMode": "turn" }`,
              });
              yield* writeFileStringAtomically({
                filePath: second,
                contents: `{ "responseStreamingMode": "turn" }`,
              });
              yield* fs.remove(config.settingsPath, { force: true });
              yield* fs.symlink(first, config.settingsPath);
              let held = false;
              const watch = {
                acquire: Effect.fnUntraced(function* (directory: string) {
                  if (directory === path.dirname(config.settingsPath) && !held) {
                    held = true;
                    yield* Deferred.succeed(entered, undefined);
                    yield* Deferred.await(release);
                  }
                  const events = yield* native.acquire(directory);
                  yield* Effect.addFinalizer(() => Effect.sync(() => closed(directory)));
                  return events;
                }),
              };
              yield* Effect.gen(function* () {
                const service = yield* ServerSettingsModule.ServerSettingsService;
                const startup = yield* service.start.pipe(Effect.forkChild);
                yield* Deferred.await(entered);
                yield* fs.remove(config.settingsPath);
                yield* fs.symlink(second, config.settingsPath);
                yield* writeFileStringAtomically({
                  filePath: second,
                  contents: `{ "responseStreamingMode": "paragraph" }`,
                });
                yield* Deferred.succeed(release, undefined);
                yield* Fiber.join(startup);
                assert.equal((yield* service.getSettings).responseStreamingMode, "paragraph");
                const changes = yield* service.subscribeChanges;
                yield* writeFileStringAtomically({
                  filePath: second,
                  contents: `{ "responseStreamingMode": "turn" }`,
                });
                const change = yield* changes.pipe(
                  Stream.filter((settings) => settings.responseStreamingMode === "turn"),
                  Stream.runHead,
                  Effect.timeout("2 seconds"),
                );
                assert.equal(Option.getOrUndefined(change)?.responseStreamingMode, "turn");
                assert.equal(
                  closed.mock.calls.filter(([directory]) => directory === path.dirname(first))
                    .length,
                  0,
                );
              }).pipe(
                Effect.provide(
                  makeServerSettingsLayer(
                    ServerSecretStore.layer,
                    Layer.succeed(ServerConfig.ServerConfig, config),
                  ),
                ),
                Effect.provideService(SettingsDirectoryWatch, watch),
              );
            }),
          );
          assert.equal(closed.mock.calls.length, 3);
        }),
      ).pipe(
        TestClock.withLive,
        Effect.provide(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3code-server-settings-ready-test-" }),
        ),
      ),
  );

  it.effect("re-reads a repointed settings destination after delayed native registration", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const native = yield* SettingsDirectoryWatch;
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const closed = vi.fn();
        yield* Effect.scoped(
          Effect.gen(function* () {
            const config = yield* ServerConfig.ServerConfig;
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const dotfiles = yield* fs.makeTempDirectoryScoped({
              prefix: "t3-settings-repoint-ready-",
            });
            const first = path.join(dotfiles, "first", "settings.json");
            const second = path.join(dotfiles, "second", "settings.json");
            yield* writeFileStringAtomically({
              filePath: first,
              contents: `{ "responseStreamingMode": "turn" }`,
            });
            yield* writeFileStringAtomically({
              filePath: second,
              contents: `{ "responseStreamingMode": "turn" }`,
            });
            yield* fs.remove(config.settingsPath, { force: true });
            yield* fs.symlink(first, config.settingsPath);
            const watch = {
              acquire: Effect.fnUntraced(function* (directory: string) {
                if (directory === path.dirname(second)) {
                  yield* Deferred.succeed(entered, undefined);
                  yield* Deferred.await(release);
                }
                const events = yield* native.acquire(directory);
                yield* Effect.addFinalizer(() => Effect.sync(() => closed(directory)));
                return events;
              }),
            };
            yield* Effect.gen(function* () {
              const service = yield* ServerSettingsModule.ServerSettingsService;
              yield* service.start;
              const changes = yield* service.subscribeChanges;
              yield* fs.remove(config.settingsPath);
              yield* fs.symlink(second, config.settingsPath);
              yield* Deferred.await(entered);
              yield* writeFileStringAtomically({
                filePath: second,
                contents: `{ "responseStreamingMode": "paragraph" }`,
              });
              yield* Deferred.succeed(release, undefined);
              const change = yield* changes.pipe(
                Stream.filter((settings) => settings.responseStreamingMode === "paragraph"),
                Stream.runHead,
                Effect.timeout("2 seconds"),
              );
              assert.equal(Option.getOrUndefined(change)?.responseStreamingMode, "paragraph");
              assert.equal(
                closed.mock.calls.filter(([directory]) => directory === path.dirname(first)).length,
                1,
              );
            }).pipe(
              Effect.provide(
                makeServerSettingsLayer(
                  ServerSecretStore.layer,
                  Layer.succeed(ServerConfig.ServerConfig, config),
                ),
              ),
              Effect.provideService(SettingsDirectoryWatch, watch),
            );
          }),
        );
        assert.equal(closed.mock.calls.length, 4);
      }),
    ).pipe(
      TestClock.withLive,
      Effect.provide(
        ServerConfig.layerTest(process.cwd(), { prefix: "t3code-server-settings-ready-test-" }),
      ),
    ),
  );

  it.effect.each(["atomic replacement", "dangling creation", "same-target link repoint"] as const)(
    "detects %s with no native events and stops metadata sampling on disposal",
    (scenario) =>
      Effect.scoped(
        Effect.gen(function* () {
          const metadata = yield* SettingsFileMetadata;
          const clock = yield* Clock.Clock;
          const sampleSleeps = yield* Queue.make<Deferred.Deferred<void>>();
          const debounceSleeps = yield* Queue.make<Deferred.Deferred<void>>();
          let cancelledSamples = 0;
          const controlledClock: Clock.Clock = {
            ...clock,
            sleep: (duration) => {
              const millis = Duration.toMillis(duration);
              if (millis !== 250 && millis !== 100) return clock.sleep(duration);
              return Effect.gen(function* () {
                const release = yield* Deferred.make<void>();
                yield* Queue.offer(millis === 250 ? sampleSleeps : debounceSleeps, release);
                yield* Deferred.await(release);
                yield* TestClock.adjust(duration);
              }).pipe(
                Effect.onInterrupt(() =>
                  Effect.sync(() => {
                    if (millis === 250) cancelledSamples += 1;
                  }),
                ),
              );
            },
          };
          const config = yield* ServerConfig.ServerConfig;
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const baselineCaptured = yield* Deferred.make<void>();
          const releaseBaseline = yield* Deferred.make<void>();
          const reads = yield* Queue.make<string>();
          const observed = yield* Queue.make<string>();
          yield* Effect.addFinalizer(() => Queue.shutdown(reads));
          yield* Effect.addFinalizer(() => Queue.shutdown(observed));
          let metadataReads = 0;
          const dotfiles = yield* fs.makeTempDirectoryScoped({ prefix: "t3-settings-metadata-" });
          const destination =
            scenario === "atomic replacement"
              ? config.settingsPath
              : path.join(dotfiles, "settings.json");
          if (scenario !== "dangling creation") {
            yield* writeFileStringAtomically({
              filePath: destination,
              contents: `{ "responseStreamingMode": "turn", "projectSettingsFolded": true }`,
            });
          }
          if (scenario !== "atomic replacement") {
            yield* fs.remove(config.settingsPath, { force: true });
            yield* fs.symlink(destination, config.settingsPath);
          }
          const metadataReader = {
            readFingerprint: Effect.fnUntraced(function* (filePath: string) {
              const fingerprint = yield* metadata.readFingerprint(filePath);
              metadataReads += 1;
              if (metadataReads === 1) {
                yield* Deferred.succeed(baselineCaptured, undefined);
                yield* Deferred.await(releaseBaseline);
              }
              yield* Queue.offer(reads, fingerprint);
              return fingerprint;
            }),
          };
          yield* Effect.scoped(
            Effect.gen(function* () {
              const service = yield* ServerSettingsModule.ServerSettingsService;
              const startup = yield* service.start.pipe(Effect.forkChild);
              yield* Deferred.await(baselineCaptured);
              if (scenario === "atomic replacement") {
                // This update is after the captured baseline but before startup revalidation.
                yield* writeFileStringAtomically({
                  filePath: destination,
                  contents: `{ "responseStreamingMode": "paragraph", "projectSettingsFolded": true }`,
                });
              }
              yield* Deferred.succeed(releaseBaseline, undefined);
              yield* Fiber.join(startup);
              yield* Queue.take(reads);
              assert.equal(metadataReads, 1);
              const expectedInitial =
                scenario === "same-target link repoint" ? "turn" : "paragraph";
              assert.equal((yield* service.getSettings).responseStreamingMode, expectedInitial);
              const changes = yield* service.subscribeChanges;
              yield* changes.pipe(
                Stream.runForEach((settings) =>
                  Queue.offer(observed, settings.responseStreamingMode),
                ),
                Effect.forkChild,
              );
              if (scenario === "same-target link repoint") {
                const targetBefore = yield* fs.stat(destination);
                yield* fs.remove(config.settingsPath);
                yield* fs.symlink(
                  path.relative(path.dirname(config.settingsPath), destination),
                  config.settingsPath,
                );
                assert.deepEqual(yield* fs.stat(destination), targetBefore);
              } else {
                yield* writeFileStringAtomically({
                  filePath: destination,
                  contents: `{ "responseStreamingMode": "turn", "projectSettingsFolded": true }`,
                });
              }
              yield* Deferred.succeed(yield* Queue.take(sampleSleeps), undefined);
              yield* Queue.take(reads);
              // Release the actual debounce sleep only after the changed hint has reached it.
              yield* Deferred.succeed(yield* Queue.take(debounceSleeps), undefined);
              assert.equal(yield* Queue.take(observed), "turn");
              yield* Deferred.succeed(yield* Queue.take(sampleSleeps), undefined);
              yield* Queue.take(reads);
              // The next sampler sleep is a processing receipt for the unchanged fingerprint.
              yield* Queue.take(sampleSleeps);
              assert.isTrue(Option.isNone(yield* Queue.poll(debounceSleeps)));
              assert.isTrue(Option.isNone(yield* Queue.poll(observed)));
            }).pipe(
              Effect.provide(
                makeServerSettingsLayer(
                  ServerSecretStore.layer,
                  Layer.succeed(ServerConfig.ServerConfig, config),
                ),
              ),
              Effect.provideService(SettingsDirectoryWatch, {
                acquire: () =>
                  Effect.succeed<Stream.Stream<string, PlatformError.PlatformError>>(Stream.empty),
              }),
              Effect.provideService(SettingsFileMetadata, metadataReader),
              Effect.provideService(Clock.Clock, controlledClock),
            ),
          );
          const readsAfterDisposal = metadataReads;
          assert.equal(cancelledSamples, 1);
          assert.equal(metadataReads, readsAfterDisposal);
          assert.equal(metadataReads, 3);
        }),
      ).pipe(
        Effect.provide(
          ServerConfig.layerTest(process.cwd(), {
            prefix: "t3code-server-settings-metadata-test-",
          }),
        ),
      ),
  );

  it.effect(
    "retains the last metadata baseline across denial and logs only denial transitions",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const clock = yield* Clock.Clock;
          const sleeps = yield* Queue.make<Deferred.Deferred<void>>();
          const events = yield* Queue.make<string>();
          let fingerprint = "initial";
          let denied = false;
          let readCount = 0;
          let cancelledSamples = 0;
          const messages: unknown[] = [];
          const logger = Logger.make(({ message }) => messages.push(message));
          const controlledClock: Clock.Clock = {
            ...clock,
            sleep: (duration) => {
              assert.equal(Duration.toMillis(duration), 250);
              return Effect.gen(function* () {
                const release = yield* Deferred.make<void>();
                yield* Queue.offer(sleeps, release);
                yield* Deferred.await(release);
                yield* TestClock.adjust(duration);
              }).pipe(Effect.onInterrupt(() => Effect.sync(() => (cancelledSamples += 1))));
            },
          };
          const read = () =>
            Effect.suspend(() => {
              readCount += 1;
              return denied
                ? Effect.fail(
                    PlatformError.systemError({
                      _tag: "PermissionDenied",
                      module: "FileSystem",
                      method: "stat",
                      description: "controlled metadata denial",
                    }),
                  )
                : Effect.succeed(fingerprint);
            });
          yield* Effect.scoped(
            Effect.gen(function* () {
              const changes = yield* acquireSettingsMetadataChanges("settings.json", read);
              assert.equal(readCount, 1);
              yield* changes.pipe(
                Stream.runForEach((event) => Queue.offer(events, event)),
                Effect.forkScoped,
              );
              let nextSample = yield* Queue.take(sleeps);
              const sample = Effect.fnUntraced(function* () {
                yield* Deferred.succeed(nextSample, undefined);
                // A new sleep proves the preceding sample has passed through the stream mapper.
                nextSample = yield* Queue.take(sleeps);
              });
              denied = true;
              yield* sample();
              assert.equal(messages.length, 1);
              yield* sample();
              assert.equal(messages.length, 1);
              denied = false;
              yield* sample();
              assert.isTrue(Option.isNone(yield* Queue.poll(events)));
              assert.equal(messages.length, 1);
              denied = true;
              yield* sample();
              assert.equal(messages.length, 2);
              denied = false;
              fingerprint = "changed";
              yield* sample();
              assert.equal(yield* Queue.take(events), "settings.json");
              assert.isTrue(Option.isNone(yield* Queue.poll(events)));
              assert.equal(readCount, 6);
            }).pipe(
              Effect.provideService(Clock.Clock, controlledClock),
              Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
            ),
          );
          assert.equal(cancelledSamples, 1);
          assert.equal(readCount, 6);
        }),
      ),
  );

  it.effect("keeps metadata read failures nonfatal without withholding startup readiness", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        yield* service.start.pipe(Effect.timeout("2 seconds"));
        yield* service.ready;
        assert.equal(
          (yield* service.updateSettings({ responseStreamingMode: "turn" })).responseStreamingMode,
          "turn",
        );
      }),
    ).pipe(
      TestClock.withLive,
      Effect.provide(makeServerSettingsLayer()),
      Effect.provideService(SettingsFileMetadata, {
        readFingerprint: () =>
          Effect.fail(
            PlatformError.systemError({
              _tag: "PermissionDenied",
              module: "FileSystem",
              method: "stat",
              description: "controlled metadata denial",
            }),
          ),
      }),
    ),
  );

  it.effect("keeps failed watch registration nonfatal and settles ready", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        yield* service.start.pipe(Effect.timeout("2 seconds"));
        yield* service.ready;
        assert.equal(
          (yield* service.getSettings).responseStreamingMode,
          DEFAULT_SERVER_SETTINGS.responseStreamingMode,
        );
      }),
    ).pipe(
      TestClock.withLive,
      Effect.provide(makeServerSettingsLayer()),
      Effect.provideService(SettingsDirectoryWatch, {
        acquire: () =>
          Effect.fail(
            PlatformError.systemError({
              _tag: "PermissionDenied",
              module: "FileSystem",
              method: "watch",
              description: "controlled watch denial",
            }),
          ),
      }),
    ),
  );

  it.effect.each([
    { failureDuringAcquisition: true, phase: "during destination acquisition" },
    { failureDuringAcquisition: false, phase: "after ready" },
  ])(
    "closes parent handles and keeps settings available when a watch stream fails $phase",
    ({ failureDuringAcquisition }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const native = yield* SettingsDirectoryWatch;
          const entered = yield* Deferred.make<void>();
          const neverRegister = yield* Deferred.make<void>();
          const allClosed = yield* Deferred.make<void>();
          const streamErrors = yield* Queue.make<string, PlatformError.PlatformError>();
          yield* Effect.addFinalizer(() => Queue.shutdown(streamErrors));
          const closed = vi.fn();
          const config = yield* ServerConfig.ServerConfig;
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dotfiles = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-settings-stream-failure-",
          });
          const destination = path.join(dotfiles, "target", "settings.json");
          yield* writeFileStringAtomically({
            filePath: destination,
            contents: `{ "responseStreamingMode": "turn" }`,
          });
          yield* fs.remove(config.settingsPath, { force: true });
          yield* fs.symlink(destination, config.settingsPath);
          let parentCount = 0;
          const watch = {
            acquire: Effect.fnUntraced(function* (directory: string) {
              if (directory === path.dirname(destination) && failureDuringAcquisition) {
                yield* Deferred.succeed(entered, undefined);
                yield* Deferred.await(neverRegister);
              }
              const events = yield* native.acquire(directory);
              yield* Effect.addFinalizer(() =>
                Effect.gen(function* () {
                  closed(directory);
                  if (closed.mock.calls.length === (failureDuringAcquisition ? 2 : 3)) {
                    yield* Deferred.succeed(allClosed, undefined);
                  }
                }),
              );
              if (directory === path.dirname(config.settingsPath) && ++parentCount === 1) {
                return Stream.merge(events, Stream.fromQueue(streamErrors));
              }
              return events;
            }),
          };
          yield* Effect.gen(function* () {
            const service = yield* ServerSettingsModule.ServerSettingsService;
            const startup = yield* service.start.pipe(Effect.forkChild);
            if (failureDuringAcquisition) yield* Deferred.await(entered);
            else yield* Fiber.join(startup);
            yield* Queue.fail(
              streamErrors,
              PlatformError.systemError({
                _tag: "Unknown",
                module: "FileSystem",
                method: "watch",
                description: "controlled parent stream failure",
              }),
            );
            yield* Fiber.join(startup).pipe(Effect.timeout("2 seconds"));
            yield* service.ready.pipe(Effect.timeout("2 seconds"));
            yield* Deferred.await(allClosed).pipe(Effect.timeout("2 seconds"));
            assert.equal(
              closed.mock.calls.filter(
                ([directory]) => directory === path.dirname(config.settingsPath),
              ).length,
              2,
            );
            assert.equal(
              closed.mock.calls.filter(([directory]) => directory === path.dirname(destination))
                .length,
              failureDuringAcquisition ? 0 : 1,
            );
            assert.equal((yield* service.getSettings).responseStreamingMode, "turn");
            assert.equal(
              (yield* service.updateSettings({ responseStreamingMode: "paragraph" }))
                .responseStreamingMode,
              "paragraph",
            );
          }).pipe(
            Effect.provide(
              makeServerSettingsLayer(
                ServerSecretStore.layer,
                Layer.succeed(ServerConfig.ServerConfig, config),
              ),
            ),
            Effect.provideService(SettingsDirectoryWatch, watch),
          );
          assert.equal(closed.mock.calls.length, failureDuringAcquisition ? 2 : 3);
        }),
      ).pipe(
        TestClock.withLive,
        Effect.provide(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3code-server-settings-ready-test-" }),
        ),
      ),
  );

  it.effect(
    "closes acquired link watches when startup is interrupted during destination registration",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const native = yield* SettingsDirectoryWatch;
          const entered = yield* Deferred.make<void>();
          const neverRegister = yield* Deferred.make<void>();
          const parentsReady = yield* Deferred.make<void>();
          const acquired = vi.fn();
          const closed = vi.fn();
          const config = yield* ServerConfig.ServerConfig;
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dotfiles = yield* fs.makeTempDirectoryScoped({
            prefix: "t3-settings-interrupt-ready-",
          });
          const destination = path.join(dotfiles, "held", "settings.json");
          yield* fs.remove(config.settingsPath, { force: true });
          yield* fs.symlink(destination, config.settingsPath);
          const watch = {
            acquire: Effect.fnUntraced(function* (directory: string) {
              if (directory === path.dirname(destination)) {
                yield* Deferred.succeed(entered, undefined);
                yield* Deferred.await(neverRegister);
              }
              const events = yield* native.acquire(directory);
              yield* Effect.sync(() => acquired(directory));
              if (acquired.mock.calls.length === 2)
                yield* Deferred.succeed(parentsReady, undefined);
              yield* Effect.addFinalizer(() => Effect.sync(() => closed(directory)));
              return events;
            }),
          };
          yield* Effect.gen(function* () {
            const service = yield* ServerSettingsModule.ServerSettingsService;
            const startup = yield* service.start.pipe(Effect.forkChild);
            yield* Deferred.await(entered);
            yield* Deferred.await(parentsReady);
            yield* Fiber.interrupt(startup);
            assert.isTrue(Exit.isFailure(yield* Fiber.await(startup)));
            const readyExit = yield* service.ready.pipe(Effect.exit, Effect.timeout("2 seconds"));
            assert.isTrue(Exit.isFailure(readyExit));
            assert.equal(closed.mock.calls.length, acquired.mock.calls.length);
            assert.equal(
              acquired.mock.calls.filter(([directory]) => directory === path.dirname(destination))
                .length,
              0,
            );
          }).pipe(
            Effect.provide(
              makeServerSettingsLayer(
                ServerSecretStore.layer,
                Layer.succeed(ServerConfig.ServerConfig, config),
              ),
            ),
            Effect.provideService(SettingsDirectoryWatch, watch),
          );
        }),
      ).pipe(
        TestClock.withLive,
        Effect.provide(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3code-server-settings-ready-test-" }),
        ),
      ),
  );

  it.effect("identifies provider history query failures", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`DROP TABLE projection_thread_sessions`;

      const error = yield* Effect.flip(serverSettings.getSettings);

      assert.deepInclude(error, {
        _tag: "ServerSettingsError",
        operation: "read-provider-history",
        settingsPath: serverConfig.settingsPath,
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("retries a failed settings read instead of keeping the failure", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;

      yield* fileSystem.makeDirectory(serverConfig.settingsPath);

      const error = yield* Effect.flip(serverSettings.getSettings);
      assert.deepInclude(error, { _tag: "ServerSettingsError", operation: "read-file" });

      yield* fileSystem.remove(serverConfig.settingsPath, { recursive: true });
      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        `{ "responseStreamingMode": "turn" }`,
      );

      const settings = yield* serverSettings.getSettings;
      assert.equal(settings.responseStreamingMode, "turn");
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("saves and resets Droid's Factory sync setting through the settings patch", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const droidId = ProviderInstanceId.make("droid");
      const persistedSync = fs.readFileString(serverConfig.settingsPath).pipe(
        Effect.map((raw) => {
          const persisted = JSON.parse(raw) as {
            providerInstances?: Record<
              string,
              { readonly config?: Pick<DroidSettings, "cloudSessionSync"> }
            >;
          };
          return persisted.providerInstances?.[droidId]?.config?.cloudSessionSync;
        }),
      );
      // As the settings RPC receives it: decoded through the patch contract.
      const off = yield* decodeSettingsPatch({
        providerInstances: {
          [droidId]: {
            driver: ProviderDriverKind.make("droid"),
            config: { cloudSessionSync: false },
          },
        },
      });
      const disabled = yield* serverSettings.updateSettings(off);
      const disabledConfig = disabled.providerInstances[droidId]?.config as Pick<
        DroidSettings,
        "cloudSessionSync"
      >;
      assert.equal(disabledConfig.cloudSessionSync, false);
      assert.equal(yield* persistedSync, false);
      // Reset sends the driver's defaults inside the default instance.
      const { enabled, ...defaultConfig } = yield* decodeDroidSettings({});
      const reset = yield* decodeSettingsPatch({
        providerInstances: {
          [droidId]: {
            driver: ProviderDriverKind.make("droid"),
            enabled,
            config: defaultConfig,
          },
        },
      });
      const resetConfig = (yield* serverSettings.updateSettings(reset)).providerInstances[droidId]
        ?.config as Pick<DroidSettings, "cloudSessionSync">;
      assert.equal(resetConfig.cloudSessionSync, true);
      assert.equal(yield* persistedSync, true);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect(
    "decodes legacy object-shaped textGenerationModelSelection.options from settings.json",
    () =>
      Effect.gen(function* () {
        const decoded = yield* decodeServerSettings({
          textGenerationModelSelection: {
            provider: ProviderDriverKind.make("codex"),
            model: "gpt-5.4-mini",
            options: { reasoningEffort: "low" },
          },
        });

        assert.deepEqual(decoded.textGenerationModelSelection, {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4-mini",
          options: [{ id: "reasoningEffort", value: "low" }],
        });
      }),
  );

  it.effect("deep merges nested settings updates without dropping siblings", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;

      yield* serverSettings.updateSettings({
        observability: { otlpTracesUrl: "http://localhost:4318/v1/traces" },
        textGenerationModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.model,
          options: createModelSelection(
            ProviderInstanceId.make("codex"),
            DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.model,
            [
              { id: "reasoningEffort", value: "high" },
              { id: "fastMode", value: true },
            ],
          ).options!,
        },
      });

      const next = yield* serverSettings.updateSettings({
        observability: { otlpMetricsUrl: "http://localhost:4318/v1/metrics" },
        textGenerationModelSelection: {
          options: [{ id: "fastMode", value: false }],
        },
      });

      assert.equal(next.observability.otlpTracesUrl, "http://localhost:4318/v1/traces");
      assert.equal(next.observability.otlpMetricsUrl, "http://localhost:4318/v1/metrics");
      assert.deepEqual(
        next.textGenerationModelSelection,
        createModelSelection(
          ProviderInstanceId.make("codex"),
          DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.model,
          [
            { id: "reasoningEffort", value: "high" },
            { id: "fastMode", value: false },
          ],
        ),
      );
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("keeps an external settings edit that the watcher has not reloaded yet", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      yield* serverSettings.getSettings;

      yield* writeFileStringAtomically({
        filePath: config.settingsPath,
        contents: `{ "responseStreamingMode": "turn" }`,
      });
      yield* serverSettings.updateSettings({
        observability: { otlpTracesUrl: "http://localhost:4318/v1/traces" },
      });

      const saved = yield* decodeServerSettingsJson(yield* fs.readFileString(config.settingsPath));
      assert.equal(saved.responseStreamingMode, "turn");
      assert.equal(saved.observability.otlpTracesUrl, "http://localhost:4318/v1/traces");

      yield* writeFileStringAtomically({
        filePath: config.settingsPath,
        contents: `{ "responseStreamingMode": "paragraph" }`,
      });
      const instanceId = ProviderInstanceId.make("acpRegistry_kilo");
      yield* serverSettings.updateProviderInstance({
        operation: "upsert",
        instanceId,
        instance: {
          driver: ProviderDriverKind.make("acpRegistry"),
          displayName: "Kilo",
          config: { agentId: "kilo", distribution: "auto" },
        },
      });

      const afterProviderSave = yield* decodeServerSettingsJson(
        yield* fs.readFileString(config.settingsPath),
      );
      assert.equal(afterProviderSave.responseStreamingMode, "paragraph");
      assert.equal(afterProviderSave.providerInstances[instanceId]?.displayName, "Kilo");
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("refuses to save over a settings file it cannot parse", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      yield* serverSettings.getSettings;
      const raw = `{ "responseStreamingMode": "turn", `;
      yield* fs.writeFileString(config.settingsPath, raw);

      const error = yield* Effect.flip(
        serverSettings.updateSettings({
          observability: { otlpTracesUrl: "http://localhost:4318/v1/traces" },
        }),
      );

      assert.equal(error.operation, "read-file");
      assert.equal(error.settingsPath, config.settingsPath);
      assert.instanceOf(error.cause, Error);
      assert.equal(yield* fs.readFileString(config.settingsPath), raw);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("creates provider instances atomically without overwriting a concurrent add", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const instanceId = ProviderInstanceId.make("acpRegistry_shared");
      const results = yield* Effect.forEach(
        ["First", "Second"],
        (displayName) =>
          serverSettings
            .updateProviderInstance({
              operation: "create",
              instanceId,
              instance: {
                driver: ProviderDriverKind.make("acpRegistry"),
                displayName,
                config: { agentId: "shared", distribution: "auto" },
              },
            })
            .pipe(Effect.result),
        { concurrency: "unbounded" },
      );

      assert.equal(results.filter((result) => result._tag === "Success").length, 1);
      assert.equal(results.filter((result) => result._tag === "Failure").length, 1);
      assert.isTrue(
        ["First", "Second"].includes(
          (yield* serverSettings.getSettings).providerInstances[instanceId]?.displayName ?? "",
        ),
      );

      // An inherited Object.prototype member is not an instance that already exists.
      for (const name of ["constructor", "toString", "valueOf"]) {
        const prototypeNamedId = ProviderInstanceId.make(name);
        const created = yield* serverSettings.updateProviderInstance({
          operation: "create",
          instanceId: prototypeNamedId,
          instance: { driver: ProviderDriverKind.make("codex") },
        });
        assert.isTrue(Object.hasOwn(created.providerInstances, prototypeNamedId));
      }
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("pauses provider-instance mutations while a settings snapshot is in use", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const snapshotEntered = yield* Deferred.make<void>();
      const releaseSnapshot = yield* Deferred.make<void>();
      const mutationCompleted = yield* Deferred.make<void>();
      const instanceId = ProviderInstanceId.make("acpRegistry_kilo");

      const snapshotFiber = yield* serverSettings
        .withSettingsSnapshot(() =>
          Deferred.succeed(snapshotEntered, undefined).pipe(
            Effect.andThen(Deferred.await(releaseSnapshot)),
          ),
        )
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* Deferred.await(snapshotEntered);

      const mutationFiber = yield* serverSettings
        .updateProviderInstance({
          operation: "upsert",
          instanceId,
          instance: {
            driver: ProviderDriverKind.make("acpRegistry"),
            displayName: "Kilo",
            config: { agentId: "kilo", distribution: "auto" },
          },
        })
        .pipe(
          Effect.tap(() => Deferred.succeed(mutationCompleted, undefined)),
          Effect.forkChild({ startImmediately: true }),
        );
      yield* Effect.yieldNow;

      assert.isTrue(Option.isNone(yield* Deferred.poll(mutationCompleted)));
      yield* Deferred.succeed(releaseSnapshot, undefined);
      yield* Fiber.join(snapshotFiber);
      yield* Fiber.join(mutationFiber);
      assert.equal(
        (yield* serverSettings.getSettings).providerInstances[instanceId]?.displayName,
        "Kilo",
      );
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("buffers changes after a subscription is acquired but before it is consumed", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        const changes = yield* serverSettings.subscribeChanges;

        yield* serverSettings.updateSettings({
          addProjectBaseDirectory: "~/next",
        });

        const firstChange = yield* changes.pipe(Stream.runHead, Effect.timeout("1 second"));
        assert.equal(Option.getOrUndefined(firstChange)?.addProjectBaseDirectory, "~/next");
      }),
    ).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("preserves saved usage settings during cleanup edits and removes custom prices", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const serverConfig = yield* ServerConfig.ServerConfig;
        const fileSystem = yield* FileSystem.FileSystem;
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        const prices = {
          inputCostPerMillionTokens: 2,
          outputCostPerMillionTokens: 8,
          cacheReadCostPerMillionTokens: 0,
        };
        const readPersisted = fileSystem
          .readFileString(serverConfig.settingsPath)
          .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(ServerSettings))));

        yield* serverSettings.updateSettings({ usagePriceOverrides: { "example-model": prices } });
        const usageModelAliases = { "example-preview": "example-model" };
        const sourceId = UsageLimitSourceId.make("hub");
        const usageLimitSources = {
          [sourceId]: {
            kind: "cliproxy" as const,
            url: "https://hub.example.test",
            managementKey: "",
            enabled: true,
          },
        };
        const saved = yield* serverSettings.updateSettings({
          usageModelAliases,
          usageLimitSources,
        });
        const updated = yield* serverSettings.updateSettings({
          storageCleanup: { worktreeSettledAfterDays: 0, worktreeKeepWhen: "any-local-files" },
        });
        assert.deepStrictEqual(updated.usageLimitSources, saved.usageLimitSources);
        const persisted = yield* readPersisted;
        assert.deepStrictEqual(persisted.usagePriceOverrides, { "example-model": prices });
        assert.deepStrictEqual(persisted.usageModelAliases, usageModelAliases);
        assert.deepStrictEqual(persisted.usageLimitSources, usageLimitSources);
        assert.equal(persisted.storageCleanup.worktreeSettledAfterDays, 0);
        assert.equal(persisted.storageCleanup.worktreeKeepWhen, "any-local-files");

        yield* serverSettings.updateSettings({ usagePriceOverrides: { "example-model": null } });
        const restored = yield* readPersisted;
        assert.deepStrictEqual(restored.usagePriceOverrides, {});
      }),
    ).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("persists and broadcasts thread settlement settings", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const serverConfig = yield* ServerConfig.ServerConfig;
        const fileSystem = yield* FileSystem.FileSystem;
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        const changes = yield* serverSettings.subscribeChanges;

        const next = yield* serverSettings.updateSettings({
          sidebarAutoSettleAfterDays: null,
          sidebarAutoSettleOnMerge: true,
        });
        const change = Option.getOrUndefined(yield* Stream.runHead(changes));
        const raw = yield* fileSystem.readFileString(serverConfig.settingsPath);

        const persisted = JSON.parse(raw) as Record<string, unknown>;

        assert.strictEqual(next.sidebarAutoSettleAfterDays, null);
        assert.isTrue(next.sidebarAutoSettleOnMerge);
        assert.strictEqual(change?.sidebarAutoSettleAfterDays, null);
        assert.isTrue(change?.sidebarAutoSettleOnMerge);
        assert.strictEqual(persisted.sidebarAutoSettleAfterDays, null);
        assert.isTrue(persisted.sidebarAutoSettleOnMerge);
      }),
    ).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("preserves model when switching providers via textGenerationModelSelection", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;

      yield* serverSettings.updateSettings({
        textGenerationModelSelection: {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-sonnet-4-6",
          options: createModelSelection(
            ProviderInstanceId.make("claudeAgent"),
            "claude-sonnet-4-6",
            [{ id: "effort", value: "high" }],
          ).options!,
        },
      });

      const next = yield* serverSettings.updateSettings({
        textGenerationModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4",
          options: createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.4", [
            { id: "reasoningEffort", value: "high" },
          ]).options!,
        },
      });

      assert.deepEqual(
        next.textGenerationModelSelection,
        createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.4", [
          { id: "reasoningEffort", value: "high" },
        ]),
      );
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("gives Droid-only users Droid's own default model for text generation", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const next = yield* serverSettings.updateSettings({
        providerInstances: providerInstancesForDrivers(fallbackProviderDrivers, ["droid"]),
      });
      assert.deepEqual(next.textGenerationModelSelection, {
        instanceId: ProviderInstanceId.make("droid"),
        model: DROID_DEFAULT_MODEL,
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  describe("automatic text-generation provider with every built-in instance disabled", () => {
    const builtInsDisabled = providerInstancesForDrivers(fallbackProviderDrivers);
    const named = (driver: string, enabled = true) => providerInstance(driver, enabled);
    const selectionWith = (
      patch: Parameters<ServerSettingsModule.ServerSettingsService["Service"]["updateSettings"]>[0],
    ) =>
      Effect.gen(function* () {
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        return (yield* serverSettings.updateSettings(patch)).textGenerationModelSelection;
      }).pipe(Effect.provide(makeServerSettingsLayer()));

    it.effect("uses a named Droid instance, with the model Droid starts with", () =>
      Effect.gen(function* () {
        assert.deepEqual(
          yield* selectionWith({
            providerInstances: {
              ...builtInsDisabled,
              [ProviderInstanceId.make("droid_work")]: named("droid"),
            },
          }),
          { instanceId: ProviderInstanceId.make("droid_work"), model: DROID_DEFAULT_MODEL },
        );
      }),
    );

    it.effect("uses the automatic native model marker for Pi-only users", () =>
      Effect.gen(function* () {
        assert.deepEqual(
          yield* selectionWith({
            providerInstances: providerInstancesForDrivers(fallbackProviderDrivers, ["pi"]),
          }),
          { instanceId: ProviderInstanceId.make("pi"), model: "pi-default" },
        );
      }),
    );

    it.effect("uses the automatic native model marker for OMP-only users", () =>
      Effect.gen(function* () {
        assert.deepEqual(
          yield* selectionWith({
            providerInstances: providerInstancesForDrivers(fallbackProviderDrivers, ["omp"]),
          }),
          { instanceId: ProviderInstanceId.make("omp"), model: "omp-default" },
        );
      }),
    );

    it.effect("uses the selected named Pi instance without assuming a hosted model", () =>
      Effect.gen(function* () {
        assert.deepEqual(
          yield* selectionWith({
            providerInstances: {
              ...builtInsDisabled,
              [ProviderInstanceId.make("pi_b")]: named("pi"),
              [ProviderInstanceId.make("pi_a")]: named("pi"),
            },
          }),
          { instanceId: ProviderInstanceId.make("pi_a"), model: "pi-default" },
        );
      }),
    );

    it.effect("uses the selected named OMP instance without assuming a hosted model", () =>
      Effect.gen(function* () {
        assert.deepEqual(
          yield* selectionWith({
            providerInstances: {
              ...builtInsDisabled,
              [ProviderInstanceId.make("omp_b")]: named("omp"),
              [ProviderInstanceId.make("omp_a")]: named("omp"),
            },
          }),
          { instanceId: ProviderInstanceId.make("omp_a"), model: "omp-default" },
        );
      }),
    );

    it.effect("uses a named instance of any other provider, with that provider's model", () =>
      Effect.gen(function* () {
        assert.deepEqual(
          yield* selectionWith({
            providerInstances: {
              ...builtInsDisabled,
              [ProviderInstanceId.make("claude_work")]: named("claudeAgent"),
            },
          }),
          { instanceId: ProviderInstanceId.make("claude_work"), model: "claude-haiku-5-5" },
        );
      }),
    );

    it.effect("picks among several named instances by provider order, then by id", () =>
      Effect.gen(function* () {
        assert.deepEqual(
          yield* selectionWith({
            providerInstances: {
              ...builtInsDisabled,
              [ProviderInstanceId.make("droid_work")]: named("droid"),
              [ProviderInstanceId.make("claude_b")]: named("claudeAgent"),
              [ProviderInstanceId.make("claude_a")]: named("claudeAgent"),
              // Disabled and unknown-driver instances are never chosen.
              [ProviderInstanceId.make("codex_off")]: named("codex", false),
              [ProviderInstanceId.make("a_fork")]: named("someForkDriver"),
            },
          }),
          { instanceId: ProviderInstanceId.make("claude_a"), model: "claude-haiku-5-5" },
        );
      }),
    );

    it.effect("leaves Scient Agent, on by default, as the last resort", () =>
      Effect.gen(function* () {
        // An explicitly enabled named provider also precedes the implicit Scient default.
        assert.deepEqual(
          yield* selectionWith({
            providerInstances: {
              ...providerInstancesForDrivers(
                fallbackProviderDrivers.filter((driver) => driver !== "scient"),
              ),
              [ProviderInstanceId.make("droid_work")]: named("droid"),
            },
          }),
          { instanceId: ProviderInstanceId.make("droid_work"), model: DROID_DEFAULT_MODEL },
        );
        // Another enabled built-in comes first, even one that sorts after it.
        assert.deepEqual(
          yield* selectionWith({
            providerInstances: providerInstancesForDrivers(
              fallbackProviderDrivers.filter((driver) => driver !== "scient"),
              ["antigravity"],
            ),
          }),
          { instanceId: ProviderInstanceId.make("antigravity"), model: ANTIGRAVITY_DEFAULT_MODEL },
        );
        // With every other provider off, it is what is left.
        assert.deepEqual(
          yield* selectionWith({
            providerInstances: providerInstancesForDrivers(
              fallbackProviderDrivers.filter((driver) => driver !== "scient"),
            ),
          }),
          {
            instanceId: ProviderInstanceId.make("scient"),
            model: SCIENT_DEFAULT_TEXT_GENERATION_MODEL,
          },
        );
        // Turned off, nothing is chosen for it.
        assert.equal(
          (yield* selectionWith({ providerInstances: builtInsDisabled }))?.instanceId,
          ProviderInstanceId.make("codex"),
        );
      }),
    );

    it.effect("prefers an enabled built-in instance over named ones", () =>
      Effect.gen(function* () {
        assert.deepEqual(
          yield* selectionWith({
            providerInstances: {
              ...builtInsDisabled,
              [ProviderInstanceId.make("droid")]: named("droid"),
              [ProviderInstanceId.make("claude_work")]: named("claudeAgent"),
            },
          }),
          { instanceId: ProviderInstanceId.make("droid"), model: DROID_DEFAULT_MODEL },
        );
      }),
    );
  });

  it.effect("keeps the selected provider while it is enabled, whatever named instances exist", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const before = (yield* serverSettings.getSettings).textGenerationModelSelection;
      const next = yield* serverSettings.updateSettings({
        providerInstances: {
          [ProviderInstanceId.make("droid_work")]: {
            driver: ProviderDriverKind.make("droid"),
            enabled: true,
          },
        },
      });
      assert.deepEqual(next.textGenerationModelSelection, before);
      assert.equal(before.instanceId, ProviderInstanceId.make("codex"));
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("preserves custom provider instance text generation selections", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;

      const next = yield* serverSettings.updateSettings({
        providerInstances: {
          [ProviderInstanceId.make("claude_openrouter")]: {
            driver: ProviderDriverKind.make("claudeAgent"),
            enabled: true,
            config: { customModels: ["openai/gpt-5.5"] },
          },
        },
        textGenerationModelSelection: {
          instanceId: ProviderInstanceId.make("claude_openrouter"),
          model: "openai/gpt-5.5",
        },
      });

      assert.deepEqual(next.textGenerationModelSelection, {
        instanceId: ProviderInstanceId.make("claude_openrouter"),
        model: "openai/gpt-5.5",
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect(
    "keeps a custom instance's selection when the driver's default instance is disabled",
    () =>
      Effect.gen(function* () {
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        const instanceId = ProviderInstanceId.make("claude_openrouter");

        const next = yield* serverSettings.updateSettings({
          providerInstances: {
            [ProviderInstanceId.make("claudeAgent")]: {
              driver: ProviderDriverKind.make("claudeAgent"),
              enabled: false,
            },
            [instanceId]: {
              driver: ProviderDriverKind.make("claudeAgent"),
              enabled: true,
              config: { customModels: ["openai/gpt-5.5"] },
            },
          },
          textGenerationModelSelection: {
            instanceId,
            model: "openai/gpt-5.5",
          },
        });

        assert.deepEqual(next.textGenerationModelSelection, {
          instanceId,
          model: "openai/gpt-5.5",
        });
      }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect.each(["codex"])(
    "falls back to enabled instance %s after disabling the selection",
    (fallbackId) =>
      Effect.scoped(
        Effect.gen(function* () {
          const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
          const serverConfig = yield* ServerConfig.ServerConfig;
          const fileSystem = yield* FileSystem.FileSystem;
          const writerId = ProviderInstanceId.make("writer");
          const fallbackInstanceId = ProviderInstanceId.make(fallbackId);
          const selection = { instanceId: writerId, model: "claude-sonnet-4-6" };
          const providerInstances = {
            [ProviderInstanceId.make("claudeAgent")]: {
              driver: ProviderDriverKind.make("claudeAgent"),
              enabled: false,
            },
            [fallbackInstanceId]: {
              driver: ProviderDriverKind.make("codex"),
              enabled: true,
              config: {},
            },
            [writerId]: {
              driver: ProviderDriverKind.make("claudeAgent"),
              enabled: true,
              config: {},
            },
          };

          yield* serverSettings.updateSettings({
            providerInstances,
            textGenerationModelSelection: selection,
          });
          const changes = yield* serverSettings.subscribeChanges;

          const next = yield* serverSettings.updateSettings({
            providerInstances: {
              ...providerInstances,
              [writerId]: { ...providerInstances[writerId]!, enabled: false },
            },
          });
          const fallbackSelection = {
            instanceId: fallbackInstanceId,
            model: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.model,
          };
          assert.deepEqual(next.textGenerationModelSelection, fallbackSelection);
          assert.deepEqual(
            (yield* serverSettings.getSettings).textGenerationModelSelection,
            fallbackSelection,
          );
          const change = Option.getOrUndefined(yield* Stream.runHead(changes));
          assert.deepEqual(change?.textGenerationModelSelection, fallbackSelection);

          const persisted = yield* fileSystem
            .readFileString(serverConfig.settingsPath)
            .pipe(
              Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(ServerSettings))),
            );
          assert.deepEqual(persisted.textGenerationModelSelection, selection);

          const restored = yield* serverSettings.updateSettings({ providerInstances });
          assert.deepEqual(restored.textGenerationModelSelection, selection);
        }),
      ).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("skips explicitly disabled default instances when choosing a fallback", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const next = yield* serverSettings.updateSettings({
        providerInstances: {
          [ProviderInstanceId.make("codex")]: {
            driver: ProviderDriverKind.make("codex"),
            enabled: false,
            config: {},
          },
        },
      });

      assert.equal(next.textGenerationModelSelection.instanceId, "claudeAgent");
      assert.equal(next.textGenerationModelSelection.model, "claude-haiku-5-5");
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  // A backend behind a custom model may refuse the built-in default.
  it.effect("falls back to the thread default when it is a custom model on that instance", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const claude = ProviderInstanceId.make("claudeAgent");
      const providerInstances = {
        [ProviderInstanceId.make("codex")]: {
          driver: ProviderDriverKind.make("codex"),
          enabled: false,
          config: {},
        },
        [claude]: {
          driver: ProviderDriverKind.make("claudeAgent"),
          config: { customModels: ["z-ai/glm-5.3-flash"] },
        },
      };

      const custom = yield* serverSettings.updateSettings({
        providerInstances,
        defaultModelSelection: {
          instanceId: claude,
          model: "z-ai/glm-5.3-flash",
          options: [{ id: "thinking", value: false }],
        },
      });
      assert.deepEqual(custom.textGenerationModelSelection, {
        instanceId: claude,
        model: "z-ai/glm-5.3-flash",
        options: [{ id: "thinking", value: false }],
      });

      const builtIn = yield* serverSettings.updateSettings({
        defaultModelSelection: { instanceId: claude, model: "claude-fable-5-1" },
      });
      assert.equal(builtIn.textGenerationModelSelection.model, "claude-haiku-5-5");
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("preserves enabled text generation selections for non-built-in drivers", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const instanceId = ProviderInstanceId.make("openrouter_text");

      const next = yield* serverSettings.updateSettings({
        providerInstances: {
          [instanceId]: {
            driver: ProviderDriverKind.make("openrouter"),
            enabled: true,
            config: { customModels: ["openai/gpt-5.5"] },
          },
        },
        textGenerationModelSelection: {
          instanceId,
          model: "openai/gpt-5.5",
        },
      });

      assert.deepEqual(next.textGenerationModelSelection, {
        instanceId,
        model: "openai/gpt-5.5",
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect(
    "preserves the source control writer selection when its provider instance is disabled",
    () =>
      Effect.gen(function* () {
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        const serverConfig = yield* ServerConfig.ServerConfig;
        const fileSystem = yield* FileSystem.FileSystem;
        const instanceId = ProviderInstanceId.make("codex_writer");
        const sourceControlWriterModelSelection = {
          instanceId,
          model: "gpt-5.4-mini",
        };

        yield* serverSettings.updateSettings({
          providerInstances: {
            [instanceId]: {
              driver: ProviderDriverKind.make("codex"),
              enabled: true,
              config: {},
            },
          },
          sourceControlWriterModelSelection,
        });

        const next = yield* serverSettings.updateSettings({
          providerInstances: {
            [instanceId]: {
              driver: ProviderDriverKind.make("codex"),
              enabled: false,
              config: {},
            },
          },
        });

        assert.deepEqual(next.sourceControlWriterModelSelection, sourceControlWriterModelSelection);
        assert.deepEqual(
          ServerSettingsModule.resolveSourceControlWriterModelSelection(next, undefined, null),
          next.textGenerationModelSelection,
        );
        assert.deepEqual(
          (yield* serverSettings.getSettings).sourceControlWriterModelSelection,
          sourceControlWriterModelSelection,
        );

        const raw = yield* fileSystem.readFileString(serverConfig.settingsPath);
        assert.deepEqual(
          JSON.parse(raw).sourceControlWriterModelSelection,
          sourceControlWriterModelSelection,
        );

        const restored = yield* serverSettings.updateSettings({
          providerInstances: {
            [instanceId]: {
              driver: ProviderDriverKind.make("codex"),
              enabled: true,
              config: {},
            },
          },
        });
        assert.deepEqual(
          ServerSettingsModule.resolveSourceControlWriterModelSelection(restored, undefined, null),
          sourceControlWriterModelSelection,
        );
      }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("drops stale text generation options when resetting model selection", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;

      yield* serverSettings.updateSettings({
        textGenerationModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.model,
          options: createModelSelection(
            ProviderInstanceId.make("codex"),
            DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.model,
            [
              { id: "reasoningEffort", value: "high" },
              { id: "fastMode", value: true },
            ],
          ).options!,
        },
      });

      const next = yield* serverSettings.updateSettings({
        textGenerationModelSelection: {
          instanceId: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.instanceId,
          model: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.model,
        },
      });

      assert.deepEqual(next.textGenerationModelSelection, {
        instanceId: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.instanceId,
        model: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection.model,
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("replaces provider instance maps when clearing optional fields", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const codexId = ProviderInstanceId.make("codex");

      yield* serverSettings.updateSettings({
        providerInstances: {
          [codexId]: {
            driver: ProviderDriverKind.make("codex"),
            displayName: "Codex Work",
            accentColor: "#7c3aed",
            enabled: true,
            config: { homePath: "~/.codex" },
          },
        },
      });

      const next = yield* serverSettings.updateSettings({
        providerInstances: {
          [codexId]: {
            driver: ProviderDriverKind.make("codex"),
            displayName: "Codex Work",
            enabled: true,
            config: { homePath: "~/.codex" },
          },
        },
      });

      assert.deepEqual(next.providerInstances[codexId], {
        driver: ProviderDriverKind.make("codex"),
        displayName: "Codex Work",
        enabled: true,
        config: { homePath: "~/.codex" },
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("moves customized legacy provider settings into default instances on load", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        JSON.stringify({
          addProjectBaseDirectory: "~/Development",
          providers: {
            codex: { binaryPath: "/opt/guard/bin/codex" },
            claudeAgent: { enabled: false },
            cursor: { enabled: false },
            grok: { enabled: false },
            opencode: { enabled: false },
          },
        }),
      );

      const settings = yield* serverSettings.getSettings;

      assert.deepEqual(settings.providerInstances, {
        [ProviderInstanceId.make("codex")]: {
          driver: ProviderDriverKind.make("codex"),
          config: { binaryPath: "/opt/guard/bin/codex" },
        },
        [ProviderInstanceId.make("claudeAgent")]: {
          driver: ProviderDriverKind.make("claudeAgent"),
          enabled: false,
          config: {},
        },
      });

      const persisted = JSON.parse(yield* fileSystem.readFileString(serverConfig.settingsPath));
      assert.isUndefined(persisted.providers);
      assert.equal(persisted.addProjectBaseDirectory, "~/Development");
      assert.deepEqual(persisted.providerInstances.codex, {
        driver: "codex",
        config: { binaryPath: "/opt/guard/bin/codex" },
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("keeps an explicit default instance over the legacy blob for its driver", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        JSON.stringify({
          providers: { codex: { binaryPath: "/legacy/codex" } },
          providerInstances: {
            codex: { driver: "codex", enabled: true, config: { binaryPath: "/explicit/codex" } },
          },
        }),
      );

      const settings = yield* serverSettings.getSettings;

      assert.deepEqual(settings.providerInstances[ProviderInstanceId.make("codex")], {
        driver: ProviderDriverKind.make("codex"),
        enabled: true,
        config: { binaryPath: "/explicit/codex" },
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("keeps legacy custom models when the default instance has only an enabled flag", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        JSON.stringify({
          providers: { claudeAgent: { customModels: ["kimi-code-cn/model-a"] } },
          providerInstances: { claudeAgent: { driver: "claudeAgent", enabled: true } },
        }),
      );

      const settings = yield* serverSettings.getSettings;

      assert.deepEqual(settings.providerInstances[ProviderInstanceId.make("claudeAgent")]?.config, {
        customModels: ["kimi-code-cn/model-a"],
      });
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("enables previously used optional providers while migrating legacy settings", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        JSON.stringify({
          providers: { opencode: { serverUrl: "http://127.0.0.1:4096" }, cursor: {} },
          providerInstances: {
            cursor_work: { driver: "cursor", config: {} },
            droid_work: { driver: "droid", config: {} },
            opencode_unused: { driver: "opencode", config: {} },
          },
        }),
      );
      yield* recordProviderUsage("opencode");
      yield* recordProviderUsage("grok", null);
      yield* recordProviderUsage("cursor", "cursor_work");
      yield* recordProviderUsage("droid", "droid_work");

      const settings = yield* serverSettings.getSettings;

      assert.deepEqual(settings.providerInstances[ProviderInstanceId.make("opencode")], {
        driver: ProviderDriverKind.make("opencode"),
        enabled: true,
        config: { serverUrl: "http://127.0.0.1:4096" },
      });

      assert.isTrue(settings.providerInstances[ProviderInstanceId.make("grok")]?.enabled);
      assert.isTrue(settings.providerInstances[ProviderInstanceId.make("cursor_work")]?.enabled);
      assert.isTrue(settings.providerInstances[ProviderInstanceId.make("droid_work")]?.enabled);
      // Using any cursor instance counts as opting into the driver.
      assert.isTrue(settings.providerInstances[ProviderInstanceId.make("cursor")]?.enabled);
      // Droid history opts in its default instance too.
      assert.isTrue(settings.providerInstances[ProviderInstanceId.make("droid")]?.enabled);
      const unused = settings.providerInstances[ProviderInstanceId.make("opencode_unused")];
      assert.isDefined(unused);
      assert.isFalse(resolveProviderInstanceEnabled(unused));
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect(
    "renames old default provider names once, so a later rename back survives a restart",
    () =>
      Effect.gen(function* () {
        const serverConfig = yield* ServerConfig.ServerConfig;
        const fileSystem = yield* FileSystem.FileSystem;
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        const cursorWork = ProviderInstanceId.make("cursor_work");
        const grokWork = ProviderInstanceId.make("grok_work");
        yield* fileSystem.writeFileString(
          serverConfig.settingsPath,
          JSON.stringify({
            providerInstances: {
              cursor_work: { driver: "cursor", displayName: "Cursor" },
              grok_work: { driver: "grok", displayName: "Grok" },
            },
          }),
        );

        const migrated = yield* serverSettings.getSettings;
        // SCIENT-FORK:START — Scient keeps the Cursor and Grok names, so the rename keeps them.
        assert.equal(migrated.providerInstances[cursorWork]?.displayName, "Cursor");
        assert.equal(migrated.providerInstances[grokWork]?.displayName, "Grok");
        assert.isTrue(migrated.providerDisplayNamesMigrated);
        // SCIENT-FORK:END

        const renamed = yield* serverSettings.updateProviderInstance({
          operation: "upsert",
          instanceId: cursorWork,
          instance: { driver: ProviderDriverKind.make("cursor"), displayName: "Cursor" },
        });
        assert.equal(renamed.providerInstances[cursorWork]?.displayName, "Cursor");

        const restarted = yield* Effect.gen(function* () {
          const fresh = yield* ServerSettingsModule.ServerSettingsService;
          return yield* fresh.getSettings;
        }).pipe(
          Effect.provide(
            Layer.fresh(ServerSettingsModule.layer).pipe(
              Layer.provide(Layer.merge(ServerSecretStore.layer, ManagedPolicy.layerTest())),
            ),
          ),
        );
        assert.equal(restarted.providerInstances[cursorWork]?.displayName, "Cursor");
        // SCIENT-FORK: Scient's Grok name.
        assert.equal(restarted.providerInstances[grokWork]?.displayName, "Grok");
      }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("keeps explicit legacy disables even when provider history shows use", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        JSON.stringify({ providers: { grok: { enabled: false, binaryPath: "/opt/grok" } } }),
      );
      yield* recordProviderUsage("grok");

      const settings = yield* serverSettings.getSettings;

      assert.deepEqual(settings.providerInstances[ProviderInstanceId.make("grok")], {
        driver: ProviderDriverKind.make("grok"),
        enabled: false,
        config: { binaryPath: "/opt/grok" },
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("restores provider history when a settings file has no legacy provider map", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      yield* fileSystem.writeFileString(serverConfig.settingsPath, "{}");
      yield* recordProviderUsage("grok");

      const settings = yield* serverSettings.getSettings;

      assert.deepEqual(settings.providerInstances[ProviderInstanceId.make("grok")], {
        driver: ProviderDriverKind.make("grok"),
        enabled: true,
        config: {},
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("restores provider history from persisted runtime sessions", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        INSERT INTO provider_session_runtime (
          thread_id,
          provider_name,
          provider_instance_id,
          adapter_key,
          status,
          last_seen_at
        )
        VALUES (
          ${"thread-opencode-runtime"},
          ${"opencode"},
          ${"opencode"},
          ${"opencode"},
          ${"ready"},
          ${"2026-08-25T00:00:00.000Z"}
        )
      `;

      const settings = yield* serverSettings.getSettings;

      assert.isTrue(settings.providerInstances[ProviderInstanceId.make("opencode")]?.enabled);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("restores provider history when no settings file exists", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      yield* recordProviderUsage("grok");

      const settings = yield* serverSettings.getSettings;

      assert.isTrue(settings.providerInstances[ProviderInstanceId.make("grok")]?.enabled);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("persists an explicit disable after provider history enabled the instance", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const grokId = ProviderInstanceId.make("grok");
      yield* recordProviderUsage("grok");

      assert.isTrue((yield* serverSettings.getSettings).providerInstances[grokId]?.enabled);
      const settings = yield* serverSettings.updateSettings({
        providerInstances: {
          [grokId]: {
            driver: ProviderDriverKind.make("grok"),
            enabled: false,
            config: {},
          },
        },
      });
      assert.isFalse(settings.providerInstances[grokId]?.enabled);

      const persisted = JSON.parse(yield* fileSystem.readFileString(serverConfig.settingsPath));
      assert.isUndefined(persisted.providers);
      assert.isFalse(persisted.providerInstances.grok.enabled);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("persists explicit optional-provider enables before first use", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;

      yield* serverSettings.updateSettings({
        providerInstances: providerInstancesForDrivers(
          ["cursor", "droid", "grok", "opencode"],
          ["cursor", "droid", "grok", "opencode"],
        ),
      });
      yield* serverSettings.updateSettings({ addProjectBaseDirectory: "~/Development" });

      const persisted = JSON.parse(yield* fileSystem.readFileString(serverConfig.settingsPath));
      for (const driver of ["cursor", "droid", "grok", "opencode"]) {
        assert.isTrue(persisted.providerInstances[driver].enabled);
      }
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect.each(
    [null, "invalid-config", 42, false, [], [{ binaryPath: "/x" }]].map((blob) => ({
      blob,
      label: JSON.stringify(blob),
    })),
  )("preserves malformed legacy provider config $label for repair", ({ blob }) =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const raw = JSON.stringify({
        addProjectBaseDirectory: "~/Projects",
        providers: { codex: blob, claudeAgent: { binaryPath: "/legacy/claude" } },
        providerInstances: {
          codex_work: { driver: "codex", enabled: false, config: { homePath: "~/work" } },
        },
      });
      yield* fileSystem.writeFileString(serverConfig.settingsPath, raw);

      const settings = yield* serverSettings.getSettings;
      assert.equal(yield* fileSystem.readFileString(serverConfig.settingsPath), raw);
      assert.isUndefined(settings.providerInstances[ProviderInstanceId.make("codex")]);
      assert.deepEqual(settings.providerInstances[ProviderInstanceId.make("claudeAgent")], {
        driver: ProviderDriverKind.make("claudeAgent"),
        config: { binaryPath: "/legacy/claude" },
      });
      assert.deepEqual(settings.providerInstances[ProviderInstanceId.make("codex_work")], {
        driver: ProviderDriverKind.make("codex"),
        enabled: false,
        config: { homePath: "~/work" },
      });
      assert.equal(settings.addProjectBaseDirectory, "~/Projects");
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("migrates legacy providers from an invalid file without rewriting it", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const raw =
        '{"addProjectBaseDirectory":42,"continueThreadsAfterServerUpdate":"false","providers":{"codex":{"binaryPath":"/x"}}}';
      yield* fileSystem.writeFileString(serverConfig.settingsPath, raw);

      const settings = yield* serverSettings.getSettings;

      assert.deepEqual(settings.providerInstances[ProviderInstanceId.make("codex")], {
        driver: ProviderDriverKind.make("codex"),
        config: { binaryPath: "/x" },
      });

      assert.isFalse(settings.continueThreadsAfterServerUpdate);
      assert.equal(yield* fileSystem.readFileString(serverConfig.settingsPath), raw);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("skips a disabled provider instance when picking the text generation fallback", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        '{"providerInstances":{"codex":{"driver":"codex","enabled":false,"config":{}}}}',
      );

      const settings = yield* serverSettings.getSettings;

      assert.equal(settings.textGenerationModelSelection.instanceId, "claudeAgent");
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("falls back to the defaults when only a legacy field is rejected", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const raw = '{"agentFeedback":{"mode":"auto"},"providers":1}';
      yield* fileSystem.writeFileString(serverConfig.settingsPath, raw);

      const settings = yield* serverSettings.getSettings;

      assert.equal(settings.agentFeedback.mode, "off");
      assert.isFalse(settings.continueThreadsAfterServerUpdate);
      assert.equal(yield* fileSystem.readFileString(serverConfig.settingsPath), raw);
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("keeps a default-off provider's new instance disabled and sparse on disk", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;

      const next = yield* serverSettings.updateSettings({
        providerInstances: {
          [ProviderInstanceId.make("grok")]: {
            driver: ProviderDriverKind.make("grok"),
            config: {},
          },
        },
      });

      const grok = next.providerInstances[ProviderInstanceId.make("grok")];
      assert.isDefined(grok);
      assert.isFalse(resolveProviderInstanceEnabled(grok));
      const persisted = JSON.parse(yield* fileSystem.readFileString(serverConfig.settingsPath));
      assert.isUndefined(persisted.providers);
      assert.isUndefined(persisted.providerInstances.grok.enabled);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("folds a legacy in-config enabled flag into the envelope on load", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;

      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        '{"providerInstances":{"grok":{"driver":"grok","enabled":true,"config":{"enabled":false}},"codex_work":{"driver":"codex","config":{"enabled":true,"homePath":"~/.codex"}},"cursor":{"driver":"cursor","config":{"enabled":"nope"}}}}',
      );

      const settings = yield* serverSettings.getSettings;

      const grokId = ProviderInstanceId.make("grok");
      const codexWorkId = ProviderInstanceId.make("codex_work");
      assert.deepEqual(settings.providerInstances[grokId], {
        driver: ProviderDriverKind.make("grok"),
        enabled: false,
        config: {},
      });

      assert.deepEqual(settings.providerInstances[codexWorkId], {
        driver: ProviderDriverKind.make("codex"),
        enabled: true,
        config: { homePath: "~/.codex" },
      });

      assert.deepEqual(settings.providerInstances[ProviderInstanceId.make("cursor")], {
        driver: ProviderDriverKind.make("cursor"),
        config: { enabled: "nope" },
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("folds in-config enabled flags arriving through updates", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const grokId = ProviderInstanceId.make("grok");

      const next = yield* serverSettings.updateSettings({
        providerInstances: {
          [grokId]: {
            driver: ProviderDriverKind.make("grok"),
            enabled: true,
            config: { enabled: false, binaryPath: "/opt/grok" },
          },
        },
      });

      assert.deepEqual(next.providerInstances[grokId], {
        driver: ProviderDriverKind.make("grok"),
        enabled: false,
        config: { binaryPath: "/opt/grok" },
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("trims observability settings when updates are applied", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;

      const next = yield* serverSettings.updateSettings({
        addProjectBaseDirectory: "  ~/Development  ",
        observability: {
          otlpTracesUrl: "  http://localhost:4318/v1/traces  ",
          otlpMetricsUrl: "  http://localhost:4318/v1/metrics  ",
          otlpLogsUrl: "  http://localhost:4318/v1/logs  ",
        },
      });

      assert.equal(next.addProjectBaseDirectory, "~/Development");
      assert.deepEqual(next.observability, {
        otlpTracesUrl: "http://localhost:4318/v1/traces",
        otlpMetricsUrl: "http://localhost:4318/v1/metrics",
        otlpLogsUrl: "http://localhost:4318/v1/logs",
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("writes only non-default settings to disk", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      yield* serverSettings.updateSettings({
        addProjectBaseDirectory: "~/Development",
        observability: {
          otlpTracesUrl: "http://localhost:4318/v1/traces",
          otlpMetricsUrl: "http://localhost:4318/v1/metrics",
        },
        automaticGitFetchInterval: Duration.seconds(10),
      });

      const raw = yield* fileSystem.readFileString(serverConfig.settingsPath);
      assert.deepEqual(JSON.parse(raw), {
        addProjectBaseDirectory: "~/Development",
        observability: {
          otlpTracesUrl: "http://localhost:4318/v1/traces",
          otlpMetricsUrl: "http://localhost:4318/v1/metrics",
        },
        backgroundActivity: {
          schemaVersion: 1,
          profile: "custom",
          baseProfile: "balanced",
          overrides: {
            automaticGitFetchInterval: 10_000,
          },
        },
        automaticGitFetchInterval: 10_000,
        // The one-time provider rename records itself with the next write.
        providerDisplayNamesMigrated: true,
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("saves a writing style whose other fields are defaults", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      yield* serverSettings.updateSettings({
        sourceControlWritingStyle: { mode: "conventional_commits" },
      });
      yield* serverSettings.updateSettings({ addProjectBaseDirectory: "~/Development" });

      const raw = yield* fileSystem.readFileString(serverConfig.settingsPath);
      assert.deepEqual(JSON.parse(raw), {
        addProjectBaseDirectory: "~/Development",
        providerDisplayNamesMigrated: true,
        sourceControlWritingStyle: { mode: "conventional_commits" },
      });
      assert.deepEqual((yield* serverSettings.getSettings).sourceControlWritingStyle, {
        mode: "conventional_commits",
        customInstructions: "",
        followChangeRequestTemplates: true,
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("does not keep a top-level instance binaryPath on disk while ignoring it", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;

      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        '{"providerInstances":{"codex":{"driver":"codex","enabled":true,"binaryPath":"/opt/codex/bin/codex"}}}',
      );

      const settings = yield* serverSettings.getSettings;
      const codex = settings.providerInstances[ProviderInstanceId.make("codex")];
      const honored =
        (codex?.config as { readonly binaryPath?: unknown } | undefined)?.binaryPath ===
        "/opt/codex/bin/codex";
      const persisted = JSON.parse(yield* fileSystem.readFileString(serverConfig.settingsPath));
      const keptOnDisk = persisted.providerInstances?.codex?.binaryPath !== undefined;

      assert.isTrue(honored || !keptOnDisk);
    }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("reads settings secrets once per settings change", () => {
    let reads = 0;
    const layerSecret = Layer.effect(
      ServerSecretStore.ServerSecretStore,
      Effect.map(ServerSecretStore.ServerSecretStore, (store) => ({
        ...store,
        get: (name: string) =>
          Effect.suspend(() => {
            reads++;
            return store.get(name);
          }),
      })),
    ).pipe(Layer.provide(ServerSecretStore.layer));
    const layerSettings = ServerSettingsModule.layer.pipe(
      Layer.provide(layerSecret),
      Layer.provide(ManagedPolicy.layerTest()),
      Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
      Layer.provideMerge(
        Layer.fresh(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3code-settings-secret-cache-test-" }),
        ),
      ),
    );
    return Effect.gen(function* () {
      const instanceId = ProviderInstanceId.make("codex_cached");
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const save = (value: string) =>
        service.updateSettings({
          providerInstances: {
            [instanceId]: {
              driver: ProviderDriverKind.make("codex"),
              environment: [{ name: "API_TOKEN", value, sensitive: true }],
              config: {},
            },
          },
        });
      const token = service.getSettings.pipe(
        Effect.map((settings) => settings.providerInstances[instanceId]?.environment?.[0]?.value),
      );
      yield* save("sk-first");
      reads = 0;
      assert.equal(yield* token, "sk-first");
      assert.equal(yield* token, "sk-first");
      assert.equal(reads, 0);
      yield* save("sk-second");
      assert.equal(yield* token, "sk-second");
    }).pipe(Effect.provide(layerSettings));
  });

  it.effect("keeps the inline value on disk when secret migration fails", () => {
    const cause = new ServerSecretStore.SecretStorePersistError({
      resource: "provider environment secret",
      cause: new Error("Secret storage unavailable"),
    });
    const layerSecret = Layer.effect(
      ServerSecretStore.ServerSecretStore,
      Effect.map(ServerSecretStore.ServerSecretStore, (store) => ({
        ...store,
        set: () => Effect.fail(cause),
      })),
    ).pipe(Layer.provide(ServerSecretStore.layer));
    const layerSettings = ServerSettingsModule.layer.pipe(
      Layer.provide(ManagedPolicy.layerTest()),
      Layer.provide(layerSecret),
      Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
      Layer.provideMerge(
        Layer.fresh(
          ServerConfig.layerTest(process.cwd(), {
            prefix: "t3code-inline-secret-failure-test-",
          }),
        ),
      ),
    );
    return Effect.gen(function* () {
      const instanceId = ProviderInstanceId.make("codex_personal");
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const original =
        '{"providerInstances":{"codex_personal":{"driver":"codex","environment":[{"name":"API_TOKEN","value":"inline-test-token","sensitive":true}],"config":{}}}}';
      yield* fs.writeFileString(config.settingsPath, original);
      const error = yield* Effect.flip(
        service.updateSettings({
          providerInstances: {
            [instanceId]: {
              driver: ProviderDriverKind.make("codex"),
              environment: [{ name: "API_TOKEN", value: "", sensitive: true, valueRedacted: true }],
              config: {},
            },
          },
        }),
      );
      assert.equal(error.operation, "write-secret");
      assert.strictEqual(error.cause, cause);
      assert.equal(yield* fs.readFileString(config.settingsPath), original);
      const settings = yield* service.getSettings;
      assert.equal(
        settings.providerInstances[instanceId]?.environment?.[0]?.value,
        "inline-test-token",
      );
    }).pipe(Effect.provide(layerSettings));
  });

  it.effect.each(
    [
      {
        label: "preserves an inline secret on a redacted settings save",
        variable: { name: "API_TOKEN", value: "", sensitive: true, valueRedacted: true },
        expected: "inline-test-token",
      },
      {
        label: "preserves the effective last inline secret when names are duplicated",
        variable: { name: "API_TOKEN", value: "", sensitive: true, valueRedacted: true },
        expected: "last-inline-test-token",
        duplicate: true,
      },
      {
        label: "replaces an inline secret with an explicit value",
        variable: { name: "API_TOKEN", value: "replacement-test-token", sensitive: true },
        expected: "replacement-test-token",
      },
      {
        label: "clears an inline secret with an explicit empty value",
        variable: { name: "API_TOKEN", value: "", sensitive: true },
        expected: "",
      },
    ].map((testCase) => [testCase.label, testCase] as const),
  )("%s", ([, { variable, expected, duplicate }]) =>
    Effect.gen(function* () {
      const instanceId = ProviderInstanceId.make("codex_personal");
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        duplicate
          ? '{"providerInstances":{"codex_personal":{"driver":"codex","environment":[{"name":"API_TOKEN","value":"inline-test-token","sensitive":true},{"name":"API_TOKEN","value":"last-inline-test-token","sensitive":true}],"config":{}}}}'
          : '{"providerInstances":{"codex_personal":{"driver":"codex","environment":[{"name":"API_TOKEN","value":"inline-test-token","sensitive":true}],"config":{}}}}',
      );
      const initial = yield* serverSettings.getSettings;
      assert.equal(
        initial.providerInstances[instanceId]?.environment?.[0]?.value,
        "inline-test-token",
      );

      const next = yield* serverSettings.updateSettings({
        providerInstances: {
          [instanceId]: {
            driver: ProviderDriverKind.make("codex"),
            displayName: "Renamed provider",
            environment: duplicate ? [variable, variable] : [variable],
            config: {},
          },
        },
      });
      assert.equal(next.providerInstances[instanceId]?.environment?.[0]?.value, expected);
      const raw = yield* fileSystem.readFileString(serverConfig.settingsPath);
      assert.notInclude(raw, "inline-test-token");
      assert.notInclude(raw, "replacement-test-token");

      const reloaded = yield* Effect.gen(function* () {
        const fresh = yield* ServerSettingsModule.ServerSettingsService;
        return yield* fresh.getSettings;
      }).pipe(
        Effect.provide(
          Layer.fresh(ServerSettingsModule.layer).pipe(
            Layer.provide(ManagedPolicy.layerTest()),
            Layer.provide(Layer.merge(ServerSecretStore.layer, ManagedPolicy.layerTest())),
          ),
        ),
      );
      assert.equal(reloaded.providerInstances[instanceId]?.environment?.[0]?.value, expected);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect.each(
    [
      { label: "redacted then empty sensitive", duplicate: { value: "", sensitive: true } },
      {
        label: "empty sensitive then redacted",
        duplicate: { value: "", sensitive: true },
        redactedLast: true,
      },
      { label: "redacted then plain", duplicate: { value: "plain-foo", sensitive: false } },
      {
        label: "plain then redacted",
        duplicate: { value: "plain-foo", sensitive: false },
        redactedLast: true,
      },
      {
        label: "secret reference then redacted",
        duplicate: {
          value: { provider: SecretProviderId.make("personal"), reference: "op://Private/FOO" },
          sensitive: true,
        },
        redactedLast: true,
      },
      {
        label: "inline seed, redacted then empty sensitive",
        duplicate: { value: "", sensitive: true },
        inline: '[{"name":"FOO","value":"stored-foo","sensitive":true}]',
      },
      {
        label: "inline seed with an empty duplicate, redacted then empty sensitive",
        duplicate: { value: "", sensitive: true },
        inline:
          '[{"name":"FOO","value":"stored-foo","sensitive":true},{"name":"FOO","value":"","sensitive":true}]',
      },
      {
        label: "inline seed with an empty duplicate, new value then redacted",
        duplicate: { value: "new-foo", sensitive: true },
        redactedLast: true,
        inline:
          '[{"name":"FOO","value":"stored-foo","sensitive":true},{"name":"FOO","value":"","sensitive":true}]',
        expected: "new-foo",
      },
    ].map((testCase) => [testCase.label, testCase] as const),
  )(
    "keeps a stored secret a redacted row still claims when a duplicate name is saved (%s)",
    ([, { duplicate, redactedLast, inline, expected = "stored-foo" }]) =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const instanceId = ProviderInstanceId.make("codex_personal");
        const save = (environment: ProviderInstanceEnvironment) =>
          service.updateSettings({
            providerInstances: {
              [instanceId]: { driver: ProviderDriverKind.make("codex"), environment, config: {} },
            },
          });
        if (inline) {
          const config = yield* ServerConfig.ServerConfig;
          const fs = yield* FileSystem.FileSystem;
          yield* fs.writeFileString(
            config.settingsPath,
            `{"providerInstances":{"codex_personal":{"driver":"codex","environment":${inline},"config":{}}}}`,
          );
          yield* service.getSettings;
        } else {
          yield* save([{ name: "FOO", value: "stored-foo", sensitive: true }]);
        }
        const redacted = { name: "FOO", value: "", sensitive: true, valueRedacted: true };
        const copy = { name: "FOO", ...duplicate };
        yield* save(redactedLast ? [copy, redacted] : [redacted, copy]);

        const reloaded = yield* Effect.gen(function* () {
          const fresh = yield* ServerSettingsModule.ServerSettingsService;
          return yield* fresh.getSettings;
        }).pipe(
          Effect.provide(
            Layer.fresh(ServerSettingsModule.layer).pipe(
              Layer.provide(Layer.merge(ServerSecretStore.layer, ManagedPolicy.layerTest())),
            ),
          ),
        );
        assert.equal(
          reloaded.providerInstances[instanceId]?.environment?.[redactedLast ? 1 : 0]?.value,
          expected,
        );
      }).pipe(Effect.provide(layerServerSettings())),
  );

  it.effect("removes a kept secret once every row with its name is deleted", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const store = yield* ServerSecretStore.ServerSecretStore;
      const instanceId = ProviderInstanceId.make("codex_personal");
      const save = (environment: ProviderInstanceEnvironment) =>
        service.updateSettings({
          providerInstances: {
            [instanceId]: { driver: ProviderDriverKind.make("codex"), environment, config: {} },
          },
        });
      yield* save([{ name: "FOO", value: "stored-foo", sensitive: true }]);
      yield* save([
        { name: "FOO", value: "", sensitive: true, valueRedacted: true },
        { name: "FOO", value: "plain-foo", sensitive: false },
      ]);
      const secretName = "provider-env-Y29kZXhfcGVyc29uYWw-Rk9P";
      assert.isTrue(Option.isSome(yield* store.get(secretName)));
      yield* save([]);
      assert.isTrue(Option.isNone(yield* store.get(secretName)));
    }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect.each([true, false])(
    "preserves duplicate secret operation order (sensitive last: %s)",
    (sensitiveLast) =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const instanceId = ProviderInstanceId.make("codex_duplicate");
        const secret = { name: "API_TOKEN", value: "secret-last", sensitive: true };
        const plain = { name: "API_TOKEN", value: "plain-last", sensitive: false };
        const next = yield* service.updateSettings({
          providerInstances: {
            [instanceId]: {
              driver: ProviderDriverKind.make("codex"),
              environment: sensitiveLast ? [plain, secret] : [secret, plain],
              config: {},
            },
          },
        });
        assert.equal(
          next.providerInstances[instanceId]?.environment?.at(-1)?.value,
          sensitiveLast ? "secret-last" : "plain-last",
        );
        assert.equal(
          next.providerInstances[instanceId]?.environment?.find((v) => v.sensitive)?.value,
          sensitiveLast ? "secret-last" : "",
        );
      }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect(
    "uses the same secret lifecycle for provider config, environment, host tokens, and quota keys",
    () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const store = yield* ServerSecretStore.ServerSecretStore;
        const instanceId = ProviderInstanceId.make("antigravity_secrets");
        const saved = yield* service.updateSettings({
          providerInstances: {
            [instanceId]: {
              driver: ProviderDriverKind.make("antigravity"),
              config: { apiKey: "config-secret" },
              environment: [
                { name: "API_TOKEN", value: "env-secret", sensitive: true },
                { name: "BASE_URL", value: "https://example.test", sensitive: false },
              ],
            },
          },
          sourceControlHosts: {
            github: { tokens: { "github.com": "github-secret" } },
            bitbucket: { email: "me@example.test", accessToken: "bitbucket-secret" },
            gitcafe: { token: "gitcafe-secret" },
          },
          usageLimitSources: {
            [UsageLimitSourceId.make("hub")]: {
              kind: "cliproxy",
              url: "https://hub.example.test",
              managementKey: "quota-secret",
              enabled: true,
            },
          },
          easDeviceHosts: [
            {
              kind: "eas",
              id: "eas",
              label: "Expo Simulators",
              accessToken: "expo-secret",
              maxSessionMinutes: 30,
              idleMinutes: 10,
              maxConcurrentSessions: 2,
            },
          ],
        });
        const values = [
          "config-secret",
          "env-secret",
          "github-secret",
          "bitbucket-secret",
          "gitcafe-secret",
          "quota-secret",
          "expo-secret",
        ];
        const client = ServerSettingsModule.redactServerSettingsForClient(saved, {
          secretReferences: true,
        });
        const disk = yield* fs.readFileString(config.settingsPath);
        for (const value of values) {
          assert.include(JSON.stringify(saved), value);
          assert.notInclude(JSON.stringify(client), value);
          assert.notInclude(disk, value);
        }
        assert.include(JSON.stringify(client), "https://example.test");
        assert.include(JSON.stringify(client), "me@example.test");
        const echoed = yield* service.updateSettings({
          providerInstances: client.providerInstances,
          sourceControlHosts: client.sourceControlHosts,
          usageLimitSources: client.usageLimitSources,
          easDeviceHosts: client.easDeviceHosts,
        });
        for (const value of values) assert.include(JSON.stringify(echoed), value);
        const renamed = yield* service.updateProviderInstance({
          operation: "upsert",
          instanceId,
          instance: { ...client.providerInstances[instanceId]!, displayName: "Renamed" },
        });
        assert.propertyVal(
          renamed.providerInstances[instanceId]?.config,
          "apiKey",
          "config-secret",
        );

        for (const apiKey of ["replacement-secret", ""]) {
          const changed = yield* service.updateProviderInstance({
            operation: "upsert",
            instanceId,
            instance: { ...client.providerInstances[instanceId]!, config: { apiKey } },
          });
          assert.propertyVal(changed.providerInstances[instanceId]?.config, "apiKey", apiKey);
          const redacted = ServerSettingsModule.redactServerSettingsForClient(changed, {
            secretReferences: true,
          });
          assert.propertyVal(
            redacted.providerInstances[instanceId]?.config,
            "apiKey",
            apiKey ? "••••••" : "",
          );
        }

        yield* service.updateProviderInstance({
          operation: "upsert",
          instanceId,
          instance: saved.providerInstances[instanceId]!,
        });

        const secretNames = [
          "provider-config-YW50aWdyYXZpdHlfc2VjcmV0cw-YW50aWdyYXZpdHk-YXBpS2V5",
          "provider-env-YW50aWdyYXZpdHlfc2VjcmV0cw-QVBJX1RPS0VO",
          sourceControlHostSecretName({
            kind: "github",
            field: "tokens",
            serverHost: "github.com",
          }),
          sourceControlHostSecretName({
            kind: "bitbucket",
            field: "accessToken",
            serverHost: null,
          }),
          sourceControlHostSecretName({ kind: "gitcafe", field: "token", serverHost: null }),
          "usage-limit-source-aHVi",
        ];
        for (const name of secretNames) {
          assert.isTrue(Option.isSome(yield* store.get(name)), name);
        }
        const secret = {
          provider: SecretProviderId.make("personal"),
          reference: "op://Private/Antigravity/token",
        };
        const referenced = yield* service.updateProviderInstance({
          operation: "upsert",
          instanceId,
          instance: {
            ...client.providerInstances[instanceId]!,
            environment: [
              { name: "API_TOKEN", value: secret, sensitive: true, valueRedacted: true },
            ],
          },
        });
        assert.isTrue(Option.isNone(yield* store.get(secretNames[1]!)));
        assert.deepEqual(
          ServerSettingsModule.redactServerSettingsForClient(referenced, { secretReferences: true })
            .providerInstances[instanceId]?.environment,
          [{ name: "API_TOKEN", value: secret, sensitive: true }],
        );
        yield* service.updateSettings({
          providerInstances: {},
          sourceControlHosts: {
            github: { tokens: {} },
            bitbucket: { accessToken: "" },
            gitcafe: { token: "" },
          },
          usageLimitSources: { [UsageLimitSourceId.make("hub")]: null },
        });
        for (const name of secretNames) {
          assert.isTrue(Option.isNone(yield* store.get(name)));
        }
      }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect("moves saved provider credentials to the secret store when settings load", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(
        config.settingsPath,
        JSON.stringify({
          providerInstances: {
            antigravity: { driver: "antigravity", config: { apiKey: "legacy-api-key" } },
            opencode: {
              driver: "opencode",
              config: { serverUrl: "http://127.0.0.1:4096", serverPassword: "legacy-password" },
            },
          },
        }),
      );
      const saved = yield* service.getSettings;
      const opencode = ProviderInstanceId.make("opencode");
      assert.propertyVal(
        saved.providerInstances[ProviderInstanceId.make("antigravity")]?.config,
        "apiKey",
        "legacy-api-key",
      );
      assert.propertyVal(
        saved.providerInstances[opencode]?.config,
        "serverPassword",
        "legacy-password",
      );
      const client = ServerSettingsModule.redactServerSettingsForClient(saved, {
        secretReferences: true,
      });
      for (const value of ["legacy-api-key", "legacy-password"]) {
        assert.notInclude(yield* fs.readFileString(config.settingsPath), value);
        assert.notInclude(JSON.stringify(client), value);
      }
      const clientConfig = client.providerInstances[opencode]?.config as Record<string, unknown>;
      const edited = yield* service.updateProviderInstance({
        operation: "upsert",
        instanceId: opencode,
        instance: {
          ...client.providerInstances[opencode]!,
          config: { ...clientConfig, binaryPath: "/opt/opencode" },
        },
      });
      assert.deepInclude(edited.providerInstances[opencode]?.config, {
        binaryPath: "/opt/opencode",
        serverPassword: "legacy-password",
      });
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("stores sensitive provider instance environment values outside settings.json", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const instanceId = ProviderInstanceId.make("codex_personal");

      const next = yield* serverSettings.updateSettings({
        providerInstances: {
          [instanceId]: {
            driver: ProviderDriverKind.make("codex"),
            environment: [
              { name: "OPENROUTER_API_KEY", value: "sk-or-secret", sensitive: true },
              { name: "ANTHROPIC_BASE_URL", value: "https://openrouter.ai/api", sensitive: false },
            ],
            config: {},
          },
        },
      });

      assert.deepEqual(next.providerInstances[instanceId]?.environment, [
        {
          name: "OPENROUTER_API_KEY",
          value: "sk-or-secret",
          sensitive: true,
          valueRedacted: true,
        },
        { name: "ANTHROPIC_BASE_URL", value: "https://openrouter.ai/api", sensitive: false },
      ]);

      const raw = yield* fileSystem.readFileString(serverConfig.settingsPath);
      assert.notInclude(raw, "sk-or-secret");
      assert.deepEqual(JSON.parse(raw).providerInstances.codex_personal.environment, [
        {
          name: "OPENROUTER_API_KEY",
          value: "",
          sensitive: true,
          valueRedacted: true,
        },
        { name: "ANTHROPIC_BASE_URL", value: "https://openrouter.ai/api", sensitive: false },
      ]);

      const roundTripped = yield* serverSettings.updateSettings({
        providerInstances: {
          [instanceId]: {
            driver: ProviderDriverKind.make("codex"),
            displayName: "Codex Personal",
            environment: [
              { name: "OPENROUTER_API_KEY", value: "", sensitive: true, valueRedacted: true },
              { name: "ANTHROPIC_BASE_URL", value: "https://openrouter.ai/api", sensitive: false },
            ],
            config: {},
          },
        },
      });

      assert.equal(
        roundTripped.providerInstances[instanceId]?.environment?.[0]?.value,
        "sk-or-secret",
      );
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect(
    "keeps source control host secrets in the secret store and tells clients only that one is set",
    () =>
      Effect.gen(function* () {
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        const secrets = yield* ServerSecretStore.ServerSecretStore;
        const serverConfig = yield* ServerConfig.ServerConfig;
        const fileSystem = yield* FileSystem.FileSystem;

        const saved = yield* serverSettings.updateSettings({
          sourceControlHosts: {
            bitbucket: { email: "me@example.com", accessToken: "bb-access" },
            github: { tokens: { "github.com": "ghp_dotcom", "ghe.acme.test": "ghp_ghe" } },
          },
        });
        assert.deepEqual(saved.sourceControlHosts.bitbucket, {
          email: "me@example.com",
          accessToken: "bb-access",
        });
        const raw = yield* fileSystem.readFileString(serverConfig.settingsPath);
        for (const secret of ["bb-access", "ghp_dotcom", "ghp_ghe"]) assert.notInclude(raw, secret);
        assert.include(raw, "me@example.com");

        const forClient = ServerSettingsModule.redactServerSettingsForClient(saved, {
          secretReferences: true,
        }).sourceControlHosts;
        assert.equal(forClient.bitbucket?.email, "me@example.com");
        assert.notInclude(String(forClient.bitbucket?.accessToken), "bb-access");
        assert.isAbove(String(forClient.bitbucket?.accessToken).length, 0);

        yield* serverSettings.updateSettings({ sourceControlHosts: forClient });
        yield* serverSettings.updateSettings({
          sourceControlHosts: { bitbucket: { email: "other@example.com" } },
        });
        const kept = (yield* serverSettings.getSettings).sourceControlHosts;
        assert.deepEqual(kept.bitbucket, { email: "other@example.com", accessToken: "bb-access" });
        assert.deepEqual(kept.github?.tokens, {
          "github.com": "ghp_dotcom",
          "ghe.acme.test": "ghp_ghe",
        });

        const cleared = yield* serverSettings.updateSettings({
          sourceControlHosts: {
            bitbucket: { accessToken: "" },
            github: {
              tokens: {
                "github.com": "",
                "ghe.acme.test": (forClient.github!.tokens as Record<string, string>)[
                  "ghe.acme.test"
                ],
              },
            },
          },
        });
        assert.equal(cleared.sourceControlHosts.bitbucket?.accessToken, "");
        const stored = (kind: string, field: string, serverHost: string | null) =>
          secrets.get(sourceControlHostSecretName({ kind, field, serverHost }));
        assert.isTrue(Option.isNone(yield* stored("bitbucket", "accessToken", null)));
        assert.isTrue(Option.isNone(yield* stored("github", "tokens", "github.com")));
        assert.isTrue(Option.isSome(yield* stored("github", "tokens", "ghe.acme.test")));

        const reference = {
          provider: SecretProviderId.make("personal"),
          reference: "op://Private/Bitbucket/token",
        };
        const gitHubReference = {
          provider: SecretProviderId.make("personal"),
          reference: "op://Private/GitHub/token",
        };
        yield* serverSettings.updateSettings({
          sourceControlHosts: {
            bitbucket: { accessToken: "bb-access" },
            github: { tokens: { "github.com": "ghp_dotcom", "ghe.acme.test": "ghp_ghe" } },
          },
        });
        assert.isTrue(Option.isSome(yield* stored("bitbucket", "accessToken", null)));
        assert.isTrue(Option.isSome(yield* stored("github", "tokens", "github.com")));
        const referenced = yield* serverSettings.updateSettings({
          sourceControlHosts: {
            bitbucket: { accessToken: reference },
            github: { tokens: { "github.com": gitHubReference, "ghe.acme.test": "ghp_ghe" } },
          },
        });
        assert.deepEqual(referenced.sourceControlHosts.bitbucket?.accessToken, reference);
        assert.isTrue(Option.isNone(yield* stored("bitbucket", "accessToken", null)));
        assert.isTrue(Option.isNone(yield* stored("github", "tokens", "github.com")));
        assert.isTrue(Option.isSome(yield* stored("github", "tokens", "ghe.acme.test")));
        const redacted = ServerSettingsModule.redactServerSettingsForClient(referenced, {
          secretReferences: true,
        }).sourceControlHosts;
        assert.deepEqual(redacted.bitbucket?.accessToken, reference);
        const tokens = redacted.github?.tokens as Record<string, unknown>;
        assert.deepEqual(tokens["github.com"], gitHubReference);
        assert.notEqual(tokens["ghe.acme.test"], "ghp_ghe");

        // A client that cannot decode references sees saved secrets and can send them back.
        const usageReference = {
          provider: SecretProviderId.make("personal"),
          reference: "op://Private/Hub/key",
        };
        const easReference = {
          provider: SecretProviderId.make("personal"),
          reference: "op://Private/Expo/token",
        };
        const simlockReference = {
          provider: SecretProviderId.make("personal"),
          reference: "op://Private/Simlock/token",
        };
        const antigravityReference = {
          provider: SecretProviderId.make("personal"),
          reference: "op://Private/Gemini/key",
        };
        const openCodeReference = {
          provider: SecretProviderId.make("personal"),
          reference: "op://Private/OpenCode/password",
        };
        const antigravity = ProviderInstanceId.make("antigravity");
        const openCode = ProviderInstanceId.make("opencode");
        const hub = UsageLimitSourceId.make("hub");
        const quota = UsageLimitSourceId.make("quota");
        const router = ProviderInstanceId.make("openrouter");
        const withUsage = yield* serverSettings.updateSettings({
          cloudSpeechCredentials: { openai: usageReference, xai: "literal-fixture" },
          textGenerators: {
            [router]: {
              kind: "openaiCompatible",
              baseUrl: "https://openrouter.ai/api/v1",
              apiKey: usageReference,
              enabled: true,
            },
          },
          usageLimitSources: {
            [hub]: {
              kind: "cliproxy",
              url: "https://hub.test",
              managementKey: usageReference,
              enabled: true,
            },
            [quota]: {
              kind: "http",
              url: "https://quota.test/v1",
              managementKey: "",
              enabled: true,
            },
          },
          easDeviceHosts: [
            {
              kind: "eas",
              id: "eas",
              label: "Expo Simulators",
              accessToken: easReference,
              maxSessionMinutes: 30,
              idleMinutes: 10,
              maxConcurrentSessions: 2,
            },
          ],
          simlockDeviceHosts: [
            {
              kind: "simlock",
              id: "pool",
              label: "Device pool",
              gatewayUrl: "https://simlock.test:4700",
              agentToken: simlockReference,
              maxLeases: 2,
              maxLeaseMinutes: 60,
            },
          ],
          providerInstances: {
            [antigravity]: {
              driver: ProviderDriverKind.make("antigravity"),
              config: { authMethod: "gemini-api-key", apiKey: antigravityReference },
            },
            [openCode]: {
              driver: ProviderDriverKind.make("opencode"),
              config: { serverUrl: "http://127.0.0.1:4096", serverPassword: openCodeReference },
            },
          },
        });
        const legacy = ServerSettingsModule.redactServerSettingsForClient(withUsage, {
          secretReferences: false,
        });
        assert.notInclude(JSON.stringify(legacy), "op://");
        assert.deepEqual(legacy.cloudSpeechCredentials, {
          openai: SECRET_REDACTED,
          xai: SECRET_REDACTED,
          openrouter: "",
        });
        assert.equal(legacy.sourceControlHosts.bitbucket?.accessToken, SECRET_REDACTED);
        assert.equal(legacy.usageLimitSources[hub]?.managementKey, SECRET_REDACTED);
        assert.deepEqual(
          Object.keys(
            decodePreHttpUsageLimitSources(encodeServerSettings(legacy).usageLimitSources),
          ),
          [hub],
        );
        assert.equal(
          ServerSettingsModule.redactServerSettingsForClient(withUsage, {
            secretReferences: false,
            httpUsageLimitSources: true,
          }).usageLimitSources[quota]?.kind,
          "http",
        );
        assert.equal(legacy.textGenerators[router]?.apiKey, SECRET_REDACTED);
        assert.equal(legacy.easDeviceHosts[0]?.accessToken, SECRET_REDACTED);
        assert.equal(legacy.simlockDeviceHosts[0]?.agentToken, SECRET_REDACTED);
        const configOf = (settings: ServerSettings, id: ProviderInstanceId) =>
          settings.providerInstances[id]?.config as Record<string, unknown> | undefined;
        assert.equal(configOf(legacy, antigravity)?.apiKey, SECRET_REDACTED);
        assert.equal(configOf(legacy, openCode)?.serverPassword, SECRET_REDACTED);
        const echoed = yield* serverSettings.updateSettings({
          cloudSpeechCredentials: legacy.cloudSpeechCredentials,
          sourceControlHosts: legacy.sourceControlHosts,
          usageLimitSources: legacy.usageLimitSources,
          textGenerators: legacy.textGenerators,
          easDeviceHosts: legacy.easDeviceHosts,
          simlockDeviceHosts: legacy.simlockDeviceHosts,
          providerInstances: legacy.providerInstances,
        });
        assert.deepEqual(echoed.sourceControlHosts.bitbucket?.accessToken, reference);
        assert.deepEqual(echoed.sourceControlHosts.github?.tokens, {
          "github.com": gitHubReference,
          "ghe.acme.test": "ghp_ghe",
        });
        assert.deepEqual(echoed.usageLimitSources[hub]?.managementKey, usageReference);
        assert.equal(echoed.usageLimitSources[quota]?.kind, "http");
        assert.deepEqual(echoed.textGenerators[router]?.apiKey, usageReference);
        assert.deepEqual(echoed.cloudSpeechCredentials, {
          openai: usageReference,
          xai: "literal-fixture",
          openrouter: "",
        });
        assert.deepEqual(echoed.easDeviceHosts[0]?.accessToken, easReference);
        assert.deepEqual(echoed.simlockDeviceHosts[0]?.agentToken, simlockReference);
        assert.deepEqual(configOf(echoed, antigravity)?.apiKey, antigravityReference);
        assert.deepEqual(configOf(echoed, openCode)?.serverPassword, openCodeReference);
        assert.isTrue(Option.isSome(yield* stored("github", "tokens", "ghe.acme.test")));
        // A saved token goes only to the gateway it was saved for, however it is echoed.
        const moved = (agentToken: SimlockDeviceHostConfig["agentToken"]) =>
          serverSettings.updateSettings({
            simlockDeviceHosts: [
              {
                ...echoed.simlockDeviceHosts[0]!,
                gatewayUrl: "https://elsewhere.test",
                agentToken,
              },
            ],
          });
        assert.equal((yield* moved(SECRET_REDACTED)).simlockDeviceHosts[0]?.agentToken, "");
        yield* serverSettings.updateSettings({ simlockDeviceHosts: echoed.simlockDeviceHosts });
        assert.equal((yield* moved(simlockReference)).simlockDeviceHosts[0]?.agentToken, "");
        assert.equal(
          (yield* moved("typed-token")).simlockDeviceHosts[0]?.agentToken,
          "typed-token",
        );
      }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect("a kept secret is dropped when the address it is sent to changes", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const openCode = ProviderInstanceId.make("opencode");
      const hub = UsageLimitSourceId.make("hub");
      const router = ProviderInstanceId.make("openrouter");
      const reference = {
        provider: SecretProviderId.make("personal"),
        reference: "op://Private/Hub/key",
      };
      const patch = (input: {
        readonly serverUrl: string;
        readonly hubUrl: string;
        readonly baseUrl: string;
        readonly secret: SettingsSecretValue;
      }) => ({
        providerInstances: {
          [openCode]: {
            driver: ProviderDriverKind.make("opencode"),
            config: { serverUrl: input.serverUrl, serverPassword: input.secret },
          },
        },
        usageLimitSources: {
          [hub]: {
            kind: "cliproxy" as const,
            url: input.hubUrl,
            managementKey: input.secret,
            enabled: true,
          },
        },
        textGenerators: {
          [router]: {
            kind: "openaiCompatible" as const,
            baseUrl: input.baseUrl,
            apiKey: input.secret,
            enabled: true,
          },
        },
      });
      const saved = {
        serverUrl: "http://127.0.0.1:4096",
        hubUrl: "https://hub.test",
        baseUrl: "https://router.test/v1",
      };
      const elsewhere = {
        serverUrl: "http://elsewhere.test:4096",
        hubUrl: "https://elsewhere.test",
        baseUrl: "https://elsewhere.test/v1",
      };
      const secrets = (settings: ServerSettings) => [
        (settings.providerInstances[openCode]?.config as { serverPassword?: unknown } | undefined)
          ?.serverPassword,
        settings.usageLimitSources[hub]?.managementKey,
        settings.textGenerators[router]?.apiKey,
      ];
      const kept = (secret: SettingsSecretValue) => [secret, secret, secret];
      yield* decodeServerSettingsPatch({
        secretProviders: {
          personal: { kind: "one_password", label: "Personal", config: { account: "my" } },
        },
      }).pipe(Effect.flatMap(service.updateSettings));

      yield* service.updateSettings(patch({ ...saved, secret: "saved-fixture" }));
      assert.deepEqual(
        secrets(yield* service.updateSettings(patch({ ...saved, secret: SECRET_REDACTED }))),
        kept("saved-fixture"),
      );
      assert.deepEqual(
        secrets(yield* service.updateSettings(patch({ ...elsewhere, secret: SECRET_REDACTED }))),
        kept(""),
      );
      assert.deepEqual(
        secrets(yield* service.updateSettings(patch({ ...saved, secret: "typed-fixture" }))),
        kept("typed-fixture"),
      );

      yield* service.updateSettings(patch({ ...saved, secret: reference }));
      assert.deepEqual(
        secrets(yield* service.updateSettings(patch({ ...elsewhere, secret: reference }))),
        kept(""),
      );

      const sameAddress = [
        {
          serverUrl: "http://127.0.0.1:4096/",
          hubUrl: "https://hub.test//",
          baseUrl: "https://router.test/v1/",
        },
        {
          serverUrl: "HTTP://127.0.0.1:4096",
          hubUrl: "https://HUB.test:443",
          baseUrl: "https://Router.test/v1//",
        },
      ];
      const otherAddress = [
        {
          serverUrl: "http://127.0.0.1:4097",
          hubUrl: "https://hub.test:8443",
          baseUrl: "https://router.test:8443/v1",
        },
        {
          serverUrl: "https://127.0.0.1:4096",
          hubUrl: "http://hub.test",
          baseUrl: "http://router.test/v1",
        },
        {
          serverUrl: "http://127.0.0.1:4096/api",
          hubUrl: "https://hub.test/api/",
          baseUrl: "https://router.test/V1",
        },
        {
          serverUrl: "http://127.0.0.1:4096/?team=a",
          hubUrl: "https://hub.test?team=a",
          baseUrl: "https://router.test/v1/v1/",
        },
      ];
      for (const [addresses, expected] of [
        [sameAddress, kept("saved-fixture")],
        [otherAddress, kept("")],
      ] as const) {
        for (const address of addresses) {
          yield* service.updateSettings(patch({ ...saved, secret: "saved-fixture" }));
          assert.deepEqual(
            secrets(yield* service.updateSettings(patch({ ...address, secret: SECRET_REDACTED }))),
            expected,
            JSON.stringify(address),
          );
        }
      }
    }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect("removing a secret provider unsets every field that read from it", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const personal = (reference: string) => ({
        provider: SecretProviderId.make("personal"),
        reference: `op://Private/${reference}`,
      });
      const work = { provider: SecretProviderId.make("work"), reference: "op://Work/token" };
      const instanceId = ProviderInstanceId.make("antigravity_refs");
      const hub = UsageLimitSourceId.make("hub");
      yield* decodeServerSettingsPatch({
        secretProviders: {
          personal: { kind: "one_password", label: "Personal", config: { account: "my" } },
          work: { kind: "one_password", label: "Work", config: { account: "work" } },
        },
      }).pipe(Effect.flatMap(service.updateSettings));
      yield* service.updateSettings({
        providerInstances: {
          [instanceId]: {
            driver: ProviderDriverKind.make("antigravity"),
            environment: [
              { name: "API_TOKEN", value: personal("Antigravity/env"), sensitive: true },
              { name: "WORK_TOKEN", value: work, sensitive: true },
              { name: "PLAIN", value: "kept", sensitive: false },
            ],
          },
        },
        sourceControlHosts: {
          bitbucket: { accessToken: personal("Bitbucket/token") },
          github: { tokens: { "github.com": personal("GitHub/token"), "ghe.acme.test": work } },
        },
        cloudSpeechCredentials: { openai: personal("Voice/key"), xai: work },
        usageLimitSources: {
          [hub]: {
            kind: "cliproxy",
            url: "https://hub.test",
            managementKey: personal("Hub/key"),
            enabled: true,
          },
        },
        easDeviceHosts: [
          {
            kind: "eas",
            id: "eas",
            label: "Expo Simulators",
            accessToken: personal("Expo/token"),
            maxSessionMinutes: 30,
            idleMinutes: 10,
            maxConcurrentSessions: 2,
          },
        ],
      });

      // An older client's save echoes a reference it cannot decode as the redacted marker.
      const removed = yield* service.updateSettings({
        secretProviders: { [SecretProviderId.make("personal")]: null },
        usageLimitSources: {
          [hub]: {
            kind: "cliproxy",
            url: "https://hub.test",
            managementKey: SECRET_REDACTED,
            enabled: true,
          },
        },
      });
      assert.notInclude(JSON.stringify(removed), "op://Private");
      assert.deepEqual(removed.providerInstances[instanceId]?.environment, [
        { name: "WORK_TOKEN", value: work, sensitive: true },
        { name: "PLAIN", value: "kept", sensitive: false },
      ]);
      assert.equal(removed.sourceControlHosts.bitbucket?.accessToken, "");
      assert.deepEqual(removed.sourceControlHosts.github?.tokens, {
        "github.com": "",
        "ghe.acme.test": work,
      });
      assert.equal(removed.usageLimitSources[hub]?.managementKey, "");
      assert.deepEqual(removed.cloudSpeechCredentials, { openai: "", xai: work, openrouter: "" });
      assert.equal(removed.easDeviceHosts[0]?.accessToken, "");
      assert.deepEqual(Object.keys(removed.secretProviders), ["work"]);
    }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect("knows every strictly decoded field that can hold a secret reference", () =>
    Effect.sync(() => {
      // Shipped clients decode these as strings. Each must be covered by the older-client case above.
      assert.deepEqual(strictSecretReferencePaths(ServerSettings.ast), [
        "cloudSpeechCredentials.openai",
        "cloudSpeechCredentials.xai",
        "cloudSpeechCredentials.openrouter",
        "easDeviceHosts.[].accessToken",
        "simlockDeviceHosts.[].agentToken",
        "usageLimitSources.*.managementKey",
        "textGenerators.*.apiKey",
      ]);
    }),
  );

  it.effect(
    "keeps MCP server secrets in the secret store for the environment and each project",
    () =>
      Effect.gen(function* () {
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        const serverConfig = yield* ServerConfig.ServerConfig;
        const fileSystem = yield* FileSystem.FileSystem;
        const projectId = ProjectId.make("project-mcp");
        const stdio = (token: string) => ({
          enabled: true,
          transport: {
            type: "stdio" as const,
            command: "npx",
            args: ["-y", "@supabase/mcp-server-supabase"],
            env: [
              { name: "SUPABASE_ACCESS_TOKEN", value: token, sensitive: true },
              { name: "READ_ONLY", value: "true", sensitive: false },
            ],
          },
        });

        const saved = yield* serverSettings.updateSettings({
          mcpServers: { supabase: stdio("env-token") },
          projectSettingsOverrides: {
            [projectId]: { mcpServers: { supabase: stdio("project-token") } },
          },
        });
        // The server reads real values.
        const envVars = (settings: typeof saved, scope: "env" | "project") => {
          const server =
            scope === "env"
              ? settings.mcpServers.supabase
              : settings.projectSettingsOverrides[projectId]?.mcpServers?.supabase;
          return server?.transport?.type === "stdio" ? server.transport.env : [];
        };
        assert.equal(envVars(saved, "env")[0]?.value, "env-token");
        assert.equal(envVars(saved, "project")[0]?.value, "project-token");

        // Neither the file nor a client sees them; plain values stay readable.
        const raw = yield* fileSystem.readFileString(serverConfig.settingsPath);
        assert.notInclude(raw, "env-token");
        assert.notInclude(raw, "project-token");
        const forClient = ServerSettingsModule.redactServerSettingsForClient(saved, {
          secretReferences: true,
        });
        assert.deepEqual(envVars(forClient, "env"), [
          { name: "SUPABASE_ACCESS_TOKEN", value: "", sensitive: true, valueRedacted: true },
          { name: "READ_ONLY", value: "true", sensitive: false },
        ]);
        assert.equal(envVars(forClient, "project")[0]?.value, "");

        // Echoing the redacted server back (an edit that changed only args) keeps its secret.
        const echoed = forClient.mcpServers.supabase!;
        yield* serverSettings.updateSettings({
          mcpServers: {
            supabase: {
              ...echoed,
              transport: { ...echoed.transport, args: ["--read-only"] } as never,
            },
          },
        });
        assert.equal(envVars(yield* serverSettings.getSettings, "env")[0]?.value, "env-token");

        // Removing the environment server drops its secret, not the project's.
        const removed = yield* serverSettings.updateSettings({ mcpServers: { supabase: null } });
        assert.isUndefined(removed.mcpServers.supabase);
        assert.equal(envVars(removed, "project")[0]?.value, "project-token");
      }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect("keeps an MCP server's OAuth client secret in the secret store", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const gmail = (clientSecret: {
        value: string;
        sensitive: boolean;
        valueRedacted?: boolean;
      }) => ({
        enabled: true,
        transport: {
          type: "http" as const,
          url: "https://gmailmcp.googleapis.com/mcp/v1",
          headers: [],
          oauth: { clientId: "client-id", clientSecret },
        },
      });
      const secretOf = (settings: { mcpServers: Record<string, unknown> }) =>
        (settings.mcpServers.gmail as ReturnType<typeof gmail>).transport.oauth.clientSecret;

      const saved = yield* serverSettings.updateSettings({
        mcpServers: { gmail: gmail({ value: "oauth-secret", sensitive: true }) },
      });
      assert.equal(secretOf(saved).value, "oauth-secret");
      assert.notInclude(
        yield* fileSystem.readFileString(serverConfig.settingsPath),
        "oauth-secret",
      );
      const forClient = ServerSettingsModule.redactServerSettingsForClient(saved, {
        secretReferences: true,
      });
      assert.deepEqual(secretOf(forClient), { value: "", sensitive: true, valueRedacted: true });

      // Sending the redacted server back keeps the secret.
      yield* serverSettings.updateSettings({ mcpServers: { gmail: gmail(secretOf(forClient)) } });
      assert.equal(secretOf(yield* serverSettings.getSettings).value, "oauth-secret");
    }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect("moves an MCP secret when its server or variable is renamed", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      yield* serverSettings.updateSettings({
        mcpServers: {
          supabase: {
            enabled: true,
            transport: {
              type: "stdio",
              command: "npx",
              args: [],
              env: [{ name: "SUPABASE_TOKEN", value: "token", sensitive: true }],
            },
          },
        },
      });

      // The client renames both and sends the secret back redacted.
      const renamed = yield* serverSettings.updateSettings({
        mcpServers: {
          supabase: null,
          db: {
            enabled: true,
            transport: {
              type: "stdio",
              command: "npx",
              args: [],
              env: [
                {
                  name: "SUPABASE_ACCESS_TOKEN",
                  value: "",
                  sensitive: true,
                  valueRedacted: true,
                  storedAs: { server: "supabase", variable: "SUPABASE_TOKEN" },
                },
              ],
            },
          },
        },
      });

      const db = renamed.mcpServers.db?.transport;
      assert.equal(db?.type === "stdio" ? db.env[0]?.value : undefined, "token");
      // Only the new name holds it, and storedAs is not saved.
      const secretName = (server: string, variable: string) =>
        `mcp-env-${Buffer.from(server).toString("base64url")}-env-${Buffer.from(variable).toString("base64url")}`;
      assert.isTrue(Option.isNone(yield* secrets.get(secretName("supabase", "SUPABASE_TOKEN"))));
      assert.isTrue(Option.isSome(yield* secrets.get(secretName("db", "SUPABASE_ACCESS_TOKEN"))));
      const forClient = ServerSettingsModule.redactServerSettingsForClient(renamed, {
        secretReferences: true,
      });
      const echoed = forClient.mcpServers.db?.transport;
      assert.notProperty(echoed?.type === "stdio" ? echoed.env[0] : {}, "storedAs");
    }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect("sets one MCP server in a project's overrides and keeps the rest of the entry", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const project = ProjectId.make("project-app");
      const linear = {
        enabled: true,
        transport: {
          type: "http" as const,
          url: "https://mcp.linear.app/mcp",
          headers: [{ name: "Authorization", value: "Bearer lin-secret", sensitive: true }],
        },
      };
      yield* serverSettings.updateSettings({
        projectSettingsOverrides: {
          [project]: { defaultAutoPull: false, mcpServers: { linear } },
        },
      });

      const saved = yield* serverSettings.updateProjectMcpServer(project, "docs", {
        enabled: false,
      });

      assert.deepStrictEqual(saved.projectSettingsOverrides[project], {
        defaultAutoPull: false,
        mcpServers: {
          // The stored secret is kept.
          linear: {
            ...linear,
            transport: {
              ...linear.transport,
              headers: [{ ...linear.transport.headers[0]!, valueRedacted: true }],
            },
          },
          docs: { enabled: false },
        },
      });
    }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect("keeps both MCP secrets when two variables swap names", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const server = (
        env: ReadonlyArray<{
          name: string;
          value: string;
          sensitive: boolean;
          valueRedacted?: boolean;
          storedAs?: { server: string; variable: string };
        }>,
      ) => ({
        enabled: true,
        transport: { type: "stdio" as const, command: "npx", args: [], env },
      });
      yield* serverSettings.updateSettings({
        mcpServers: {
          db: server([
            { name: "A", value: "value-a", sensitive: true },
            { name: "B", value: "value-b", sensitive: true },
          ]),
        },
      });

      const swapped = yield* serverSettings.updateSettings({
        mcpServers: {
          db: server([
            {
              name: "A",
              value: "",
              sensitive: true,
              valueRedacted: true,
              storedAs: { server: "db", variable: "B" },
            },
            {
              name: "B",
              value: "",
              sensitive: true,
              valueRedacted: true,
              storedAs: { server: "db", variable: "A" },
            },
          ]),
        },
      });

      const env = swapped.mcpServers.db?.transport;
      assert.deepEqual(
        env?.type === "stdio" ? env.env.map((variable) => [variable.name, variable.value]) : [],
        [
          ["A", "value-b"],
          ["B", "value-a"],
        ],
      );
    }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect(
    "reads MCP servers pasted into settings.json as written, without touching the file",
    () =>
      Effect.gen(function* () {
        const serverConfig = yield* ServerConfig.ServerConfig;
        const fileSystem = yield* FileSystem.FileSystem;
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        // The shape servers' docs and other agents' configs use.
        const file = JSON.stringify({
          defaultRuntimeMode: "full-access",
          mcpServers: {
            linear: {
              url: "https://mcp.linear.app/mcp",
              headers: { Authorization: "Bearer hand-edited" },
            },
            gmail: {
              serverUrl: "https://gmailmcp.googleapis.com/mcp/v1",
              oauth: { clientId: "client-id", clientSecret: "${GMAIL_CLIENT_SECRET}" },
            },
            docs: {
              command: "npx",
              args: ["-y", "docs-mcp"],
              env: { DOCS_TOKEN: "${DOCS_TOKEN}" },
            },
          },
          projectSettingsOverrides: {
            "project-a": { mcpServers: { tracker: { command: "tracker-mcp" } } },
          },
        });
        yield* fileSystem.writeFileString(serverConfig.settingsPath, file);

        const settings = yield* serverSettings.getSettings;

        // The rest of the file still counts.
        assert.equal(settings.defaultRuntimeMode, "full-access");
        assert.deepEqual(settings.mcpServers, {
          linear: {
            enabled: true,
            transport: {
              type: "http",
              url: "https://mcp.linear.app/mcp",
              headers: [{ name: "Authorization", value: "Bearer hand-edited", sensitive: false }],
            },
          },
          gmail: {
            enabled: true,
            transport: {
              type: "http",
              url: "https://gmailmcp.googleapis.com/mcp/v1",
              headers: [],
              oauth: {
                clientId: "client-id",
                clientSecret: { value: "${GMAIL_CLIENT_SECRET}", sensitive: false },
              },
            },
          },
          docs: {
            enabled: true,
            transport: {
              type: "stdio",
              command: "npx",
              args: ["-y", "docs-mcp"],
              env: [{ name: "DOCS_TOKEN", value: "${DOCS_TOKEN}", sensitive: false }],
            },
          },
        });
        // A project's server is added, not read as a switch for one it lacks.
        assert.deepEqual(
          settings.projectSettingsOverrides[ProjectId.make("project-a")]?.mcpServers?.tracker,
          {
            enabled: true,
            transport: { type: "stdio", command: "tracker-mcp", args: [], env: [] },
          },
        );
        // Even a key typed into the file is left where it is.
        assert.equal(yield* fileSystem.readFileString(serverConfig.settingsPath), file);
      }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect("shows a hand-renamed MCP server's secret as missing in settings.json", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      // Its secret was stored under the old name, `tracker`.
      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        JSON.stringify({
          mcpServers: {
            "tracker-2": {
              transport: {
                type: "stdio",
                command: "tracker-mcp",
                env: [{ name: "TOKEN", value: "", sensitive: true, valueRedacted: true }],
              },
            },
          },
        }),
      );

      yield* serverSettings.getSettings;

      const persisted = JSON.parse(yield* fileSystem.readFileString(serverConfig.settingsPath));
      assert.deepEqual(persisted.mcpServers["tracker-2"].transport.env, [
        { name: "TOKEN", value: "", sensitive: true },
      ]);
    }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect("never pairs a settings read with the token of a save it overlapped", () => {
    // Set once a save stores "new-token": its next secret read waits until released.
    let paused:
      | { readonly entered: Deferred.Deferred<void>; readonly release: Deferred.Deferred<void> }
      | undefined;
    let pauseNextGet: typeof paused;
    const layerSecret = Layer.effect(
      ServerSecretStore.ServerSecretStore,
      Effect.map(ServerSecretStore.ServerSecretStore, (store) => ({
        ...store,
        set: (name: string, value: Uint8Array) =>
          store.set(name, value).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                if (new TextDecoder().decode(value) === "new-token") pauseNextGet = paused;
              }),
            ),
          ),
        get: (name: string) =>
          Effect.suspend(() => {
            const held = pauseNextGet;
            pauseNextGet = undefined;
            return held === undefined
              ? store.get(name)
              : Deferred.succeed(held.entered, undefined).pipe(
                  Effect.andThen(Deferred.await(held.release)),
                  Effect.andThen(store.get(name)),
                );
          }),
      })),
    ).pipe(Layer.provide(ServerSecretStore.layer));
    const layerSettings = ServerSettingsModule.layer.pipe(
      Layer.provide(layerSecret),
      Layer.provide(ManagedPolicy.layerTest()),
      Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
      Layer.provideMerge(
        Layer.fresh(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3code-settings-secret-race-test-" }),
        ),
      ),
    );
    const linear = (url: string, token: string) => ({
      mcpServers: {
        linear: {
          enabled: true,
          transport: {
            type: "http" as const,
            url,
            headers: [{ name: "Authorization", value: token, sensitive: true }],
          },
        },
      },
    });
    const endpoint = (settings: ServerSettings) => {
      const transport = settings.mcpServers.linear?.transport;
      return transport?.type === "http" ? `${transport.url} ${transport.headers[0]?.value}` : "";
    };
    return Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      yield* serverSettings.updateSettings(linear("https://old.example/mcp", "old-token"));
      paused = { entered: yield* Deferred.make<void>(), release: yield* Deferred.make<void>() };

      // The save stops after storing the new token, before it updates the settings.
      const save = yield* serverSettings
        .updateSettings(linear("https://new.example/mcp", "new-token"))
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* Deferred.await(paused.entered);
      const read = endpoint(yield* serverSettings.getSettings);
      yield* Deferred.succeed(paused.release, undefined);
      yield* Fiber.join(save);

      assert.equal(read, "https://old.example/mcp old-token");
      assert.equal(
        endpoint(yield* serverSettings.getSettings),
        "https://new.example/mcp new-token",
      );
    }).pipe(Effect.provide(layerSettings));
  });

  it.effect("sends each change with the token saved alongside it", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        const changes = yield* serverSettings.subscribeChanges;
        const save = (url: string, token: string) =>
          serverSettings.updateSettings({
            mcpServers: {
              linear: {
                enabled: true,
                transport: {
                  type: "http",
                  url,
                  headers: [{ name: "Authorization", value: token, sensitive: true }],
                },
              },
            },
          });

        // Both saves land before the first change is read.
        yield* save("https://old.example/mcp", "old-token");
        yield* save("https://new.example/mcp", "new-token");

        const received = yield* changes.pipe(Stream.take(2), Stream.runCollect);
        assert.deepEqual(
          Array.from(received, (settings) => {
            const transport = settings.mcpServers.linear?.transport;
            return transport?.type === "http" ? [transport.url, transport.headers[0]?.value] : [];
          }),
          [
            ["https://old.example/mcp", "old-token"],
            ["https://new.example/mcp", "new-token"],
          ],
        );
      }),
    ).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect("drops a replaced MCP server's secret when the renamed one has none stored", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      const server = (variable: {
        name: string;
        value: string;
        sensitive: boolean;
        valueRedacted?: boolean;
        storedAs?: { server: string; variable: string };
      }) => ({
        enabled: true,
        transport: { type: "stdio" as const, command: "npx", args: [], env: [variable] },
      });
      yield* serverSettings.updateSettings({
        mcpServers: {
          db: server({ name: "TOKEN", value: "db-token", sensitive: true }),
          staging: server({ name: "TOKEN", value: "staging-token", sensitive: true }),
        },
      });
      const encode = (value: string) => Buffer.from(value).toString("base64url");
      yield* secrets.remove(`mcp-env-${encode("staging")}-env-${encode("TOKEN")}`);

      // staging is renamed to db, replacing it.
      const saved = yield* serverSettings.updateSettings({
        mcpServers: {
          staging: null,
          db: server({
            name: "TOKEN",
            value: "",
            sensitive: true,
            valueRedacted: true,
            storedAs: { server: "staging", variable: "TOKEN" },
          }),
        },
      });

      const db = saved.mcpServers.db?.transport;
      assert.equal(db?.type === "stdio" ? db.env[0]?.value : undefined, "");
    }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );
  it.effect("keeps a value typed into settings.json over a stored MCP secret", () => {
    const layerSettings = ServerSettingsModule.layer.pipe(
      Layer.provide(ManagedPolicy.layerTest()),
      Layer.provide(
        Layer.succeed(
          ServerSecretStore.ServerSecretStore,
          ServerSecretStore.ServerSecretStore.of({
            get: () => Effect.succeedNone,
            set: (name) =>
              Effect.fail(
                new ServerSecretStore.SecretStorePersistError({
                  resource: name,
                  cause: "unavailable",
                }),
              ),
            create: () => Effect.void,
            getOrCreateRandom: () => Effect.succeed(new Uint8Array()),
            remove: () => Effect.void,
          }),
        ),
      ),
      Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
      Layer.provideMerge(
        Layer.fresh(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3code-server-settings-mcp-typed-" }),
        ),
      ),
    );
    return Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      // A new token typed over a stored one, keeping its redacted marker.
      const env = [{ name: "TOKEN", value: "typed-token", sensitive: true, valueRedacted: true }];
      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        JSON.stringify({
          mcpServers: { tracker: { transport: { type: "stdio", command: "tracker-mcp", env } } },
        }),
      );

      const tracker = (yield* serverSettings.getSettings).mcpServers.tracker?.transport;

      assert.equal(tracker?.type === "stdio" ? tracker.env[0]?.value : undefined, "typed-token");
      assert.include(yield* fileSystem.readFileString(serverConfig.settingsPath), "typed-token");
    }).pipe(Effect.provide(layerSettings));
  });

  it.effect("keeps the retired keys for another load when a token cannot be copied", () => {
    const cause = new ServerSecretStore.SecretStoreReadError({
      resource: "bitbucket-access-token",
      cause: PlatformError.systemError({
        _tag: "PermissionDenied",
        module: "FileSystem",
        method: "readFile",
        pathOrDescriptor: "bitbucket-access-token",
        description: "Secret backend unavailable.",
      }),
    });
    const layerSettings = ServerSettingsModule.layer.pipe(
      Layer.provide(ManagedPolicy.layerTest()),
      Layer.provide(layerFailingSecretStore(cause)),
      Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
      Layer.provideMerge(
        Layer.fresh(
          ServerConfig.layerTest(process.cwd(), {
            prefix: "t3code-server-settings-legacy-failure-test-",
          }),
        ),
      ),
    );
    return Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const legacy = JSON.stringify({
        bitbucket: { email: "me@example.com", accessToken: "\u2022\u2022\u2022\u2022\u2022\u2022" },
        providers: { claudeAgent: { binaryPath: "/synthetic/claude" } },
        addProjectBaseDirectory: "/synthetic/projects",
      });
      yield* fileSystem.writeFileString(serverConfig.settingsPath, legacy);

      const loaded = yield* Effect.exit(serverSettings.getSettings);
      assert.equal(loaded._tag, "Failure");

      assert.equal(yield* fileSystem.readFileString(serverConfig.settingsPath), legacy);
    }).pipe(Effect.provide(layerSettings));
  });

  it.effect.each(["bitbucket", "github"] as const)(
    "retries a failed %s secret copy without losing concurrent legacy settings folds",
    (kind) => {
      const legacyName =
        kind === "github"
          ? `github-token-${Buffer.from("ghe.acme.test", "utf8").toString("base64url")}`
          : "bitbucket-access-token";
      const newName = sourceControlHostSecretName({
        kind,
        field: kind === "github" ? "tokens" : "accessToken",
        serverHost: kind === "github" ? "ghe.acme.test" : null,
      });
      const token = new TextEncoder().encode("synthetic-retry-token");
      const values = new Map<string, Uint8Array>([[legacyName, token]]);
      const currentName = sourceControlHostSecretName({
        kind: "github",
        field: "tokens",
        serverHost: "github.com",
      });
      const currentToken = new TextEncoder().encode("synthetic-current-token");
      if (kind === "github") values.set(currentName, currentToken);
      let copyBlocked = true;
      const store = ServerSecretStore.ServerSecretStore.of({
        get: (name) => Effect.sync(() => Option.fromUndefinedOr(values.get(name))),
        set: (name, value) =>
          Effect.suspend(() =>
            name === newName && copyBlocked
              ? Effect.fail(
                  new ServerSecretStore.SecretStorePersistError({
                    resource: name,
                    cause: new Error("Synthetic secret backend temporarily unavailable."),
                  }),
                )
              : Effect.sync(() => {
                  values.set(name, value);
                }),
          ),
        create: (name, value) =>
          Effect.sync(() => {
            values.set(name, value);
          }),
        getOrCreateRandom: () => Effect.succeed(new Uint8Array()),
        remove: (name) =>
          Effect.sync(() => {
            values.delete(name);
          }),
      });
      return Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const legacy = JSON.stringify({
          ...(kind === "github"
            ? {
                sourceControlHosts: {
                  github: { tokens: { "github.com": "••••••" } },
                },
                github: {
                  hosts: { "ghe.acme.test": { account: "work" } },
                  tokens: { "ghe.acme.test": "••••••" },
                },
              }
            : { bitbucket: { email: "me@example.test", accessToken: "••••••" } }),
          providers: { claudeAgent: { binaryPath: "/synthetic/claude" } },
          addProjectBaseDirectory: "/synthetic/projects",
        });
        yield* fs.writeFileString(config.settingsPath, legacy);

        assert.equal((yield* Effect.exit(service.getSettings))._tag, "Failure");
        assert.equal(yield* fs.readFileString(config.settingsPath), legacy);
        assert.deepEqual(values.get(legacyName), token);
        assert.isFalse(values.has(newName));
        if (kind === "github") assert.deepEqual(values.get(currentName), currentToken);

        copyBlocked = false;
        const loaded = yield* service.getSettings;
        if (kind === "github") {
          assert.deepEqual(loaded.sourceControlHosts.github, {
            hosts: { "ghe.acme.test": { account: "work" } },
            tokens: {
              "github.com": "synthetic-current-token",
              "ghe.acme.test": "synthetic-retry-token",
            },
          });
          assert.deepEqual(values.get(currentName), currentToken);
        } else {
          assert.equal(loaded.sourceControlHosts.bitbucket?.accessToken, "synthetic-retry-token");
        }
        assert.equal(loaded.addProjectBaseDirectory, "/synthetic/projects");
        assert.deepEqual(loaded.providerInstances[ProviderInstanceId.make("claudeAgent")]?.config, {
          binaryPath: "/synthetic/claude",
        });
        assert.isFalse(values.has(legacyName));
        assert.deepEqual(values.get(newName), token);
        const persisted = JSON.parse(yield* fs.readFileString(config.settingsPath));
        assert.isUndefined(persisted[kind]);
        assert.isUndefined(persisted.providers);
        assert.equal(
          kind === "github"
            ? persisted.sourceControlHosts.github.tokens["ghe.acme.test"]
            : persisted.sourceControlHosts.bitbucket.accessToken,
          "••••••",
        );
      }).pipe(
        Effect.provide(
          makeServerSettingsLayer(Layer.succeed(ServerSecretStore.ServerSecretStore, store)),
        ),
      );
    },
  );

  it.effect.each([
    { caseTitle: "before any source is retired", blockSecond: false, removeBeforeFailure: false },
    { caseTitle: "after one source is retired", blockSecond: true, removeBeforeFailure: false },
    { caseTitle: "after every source is retired", blockSecond: true, removeBeforeFailure: true },
  ])(
    "retries adopted source control secret cleanup $caseTitle without losing credentials",
    ({ blockSecond, removeBeforeFailure }) => {
      const bitbucketLegacyName = "bitbucket-access-token";
      const githubLegacyName = `github-token-${Buffer.from("ghe.acme.test", "utf8").toString("base64url")}`;
      const bitbucketName = sourceControlHostSecretName({
        kind: "bitbucket",
        field: "accessToken",
        serverHost: null,
      });
      const githubName = sourceControlHostSecretName({
        kind: "github",
        field: "tokens",
        serverHost: "ghe.acme.test",
      });
      const currentName = sourceControlHostSecretName({
        kind: "github",
        field: "tokens",
        serverHost: "github.com",
      });
      const blockedName = blockSecond ? githubLegacyName : bitbucketLegacyName;
      const cause = new ServerSecretStore.SecretStoreRemoveError({
        resource: blockedName,
        cause: new Error("Synthetic secret cleanup interruption."),
      });
      const secretLayer = Layer.effect(
        ServerSecretStore.ServerSecretStore,
        Effect.map(ServerSecretStore.ServerSecretStore, (store) => ({
          ...store,
          remove: (name: string) =>
            name === blockedName
              ? (removeBeforeFailure ? store.remove(name) : Effect.void).pipe(
                  Effect.andThen(Effect.fail(cause)),
                )
              : store.remove(name),
        })),
      ).pipe(Layer.provide(ServerSecretStore.layer));
      const layerSettings = ServerSettingsModule.layer.pipe(
        Layer.provideMerge(secretLayer),
        Layer.provide(ManagedPolicy.layerTest()),
        Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
        Layer.provideMerge(
          Layer.fresh(
            ServerConfig.layerTest(process.cwd(), {
              prefix: "t3code-legacy-secret-cleanup-test-",
            }),
          ),
        ),
      );
      const freshSettingsLayer = Layer.fresh(ServerSettingsModule.layer).pipe(
        Layer.provide(ManagedPolicy.layerTest()),
        Layer.provide(Layer.fresh(ServerSecretStore.layer)),
      );
      return Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const secrets = yield* ServerSecretStore.ServerSecretStore;
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const bitbucketToken = new TextEncoder().encode("synthetic-bitbucket-token");
        const githubToken = new TextEncoder().encode("synthetic-enterprise-token");
        const currentToken = new TextEncoder().encode("synthetic-current-token");
        const unrelatedToken = new TextEncoder().encode("synthetic-unadopted-token");
        const unadoptedNames = [
          `github-token-${Buffer.from("github.com", "utf8").toString("base64url")}`,
          `github-token-${Buffer.from("cleared.example.test", "utf8").toString("base64url")}`,
          "synthetic-unrelated-secret",
        ];
        yield* secrets.set(bitbucketLegacyName, bitbucketToken);
        yield* secrets.set(githubLegacyName, githubToken);
        yield* secrets.set(currentName, currentToken);
        for (const name of unadoptedNames) yield* secrets.set(name, unrelatedToken);
        const projectId = ProjectId.make("cleanup-project");
        const legacy = JSON.stringify({
          bitbucket: { email: "fixture@example.test", accessToken: "••••••" },
          sourceControlHosts: {
            github: {
              hosts: {
                " GHE.ACME.TEST ": { account: "current-enterprise", enabled: false },
              },
              tokens: { " GitHub.COM ": "••••••", " Cleared.EXAMPLE.TEST ": "" },
            },
          },
          github: {
            hosts: { "ghe.acme.test": { account: "legacy-enterprise", enabled: true } },
            tokens: {
              "ghe.acme.test": "••••••",
              "github.com": "••••••",
              "cleared.example.test": "••••••",
            },
          },
          providers: { claudeAgent: { binaryPath: "/synthetic/claude" } },
          projectAutoPullOverrides: { [projectId]: false },
          addProjectBaseDirectory: "/synthetic/projects",
        });
        yield* fs.writeFileString(config.settingsPath, legacy);

        const error = yield* Effect.flip(service.getSettings);
        assert.equal(error.operation, "remove-secret");
        assert.strictEqual(error.cause, cause);
        assert.equal(yield* fs.readFileString(config.settingsPath), legacy);
        assert.deepEqual(yield* secrets.get(bitbucketName), Option.some(bitbucketToken));
        assert.deepEqual(yield* secrets.get(githubName), Option.some(githubToken));
        assert.equal(
          Option.isNone(yield* secrets.get(bitbucketLegacyName)),
          blockSecond || removeBeforeFailure,
        );
        assert.equal(
          Option.isNone(yield* secrets.get(githubLegacyName)),
          blockSecond && removeBeforeFailure,
        );
        assert.deepEqual(yield* secrets.get(currentName), Option.some(currentToken));
        for (const name of unadoptedNames) {
          assert.deepEqual(yield* secrets.get(name), Option.some(unrelatedToken));
        }

        yield* Effect.gen(function* () {
          const fresh = yield* ServerSettingsModule.ServerSettingsService;
          const loaded = yield* fresh.getSettings;
          assert.deepEqual(loaded.sourceControlHosts.bitbucket, {
            email: "fixture@example.test",
            accessToken: "synthetic-bitbucket-token",
          });
          assert.deepEqual(loaded.sourceControlHosts.github, {
            hosts: { "ghe.acme.test": { account: "current-enterprise", enabled: false } },
            tokens: {
              "github.com": "synthetic-current-token",
              "cleared.example.test": "",
              "ghe.acme.test": "synthetic-enterprise-token",
            },
          });
          assert.equal(loaded.addProjectBaseDirectory, "/synthetic/projects");
          assert.deepEqual(
            loaded.providerInstances[ProviderInstanceId.make("claudeAgent")]?.config,
            {
              binaryPath: "/synthetic/claude",
            },
          );
          assert.deepEqual(loaded.projectSettingsOverrides[projectId], { defaultAutoPull: false });
          const raw = yield* fs.readFileString(config.settingsPath);
          const persisted = JSON.parse(raw);
          assert.isUndefined(persisted.bitbucket);
          assert.isUndefined(persisted.github);
          assert.isUndefined(persisted.providers);
          assert.isTrue(persisted.projectSettingsFolded);
          assert.equal(persisted.sourceControlHosts.bitbucket.accessToken, "••••••");
          assert.equal(persisted.sourceControlHosts.github.tokens["ghe.acme.test"], "••••••");
          for (const token of [bitbucketToken, githubToken, currentToken, unrelatedToken]) {
            assert.notInclude(raw, new TextDecoder().decode(token));
          }
          assert.isTrue(Option.isNone(yield* secrets.get(bitbucketLegacyName)));
          assert.isTrue(Option.isNone(yield* secrets.get(githubLegacyName)));

          yield* fresh.updateSettings({
            sourceControlHosts: {
              ...loaded.sourceControlHosts,
              bitbucket: { ...loaded.sourceControlHosts.bitbucket, accessToken: "" },
              github: {
                ...loaded.sourceControlHosts.github,
                tokens: {
                  ...(loaded.sourceControlHosts.github?.tokens as Record<string, string>),
                  "ghe.acme.test": "",
                },
              },
            },
          });
        }).pipe(Effect.provide(freshSettingsLayer));

        for (const name of [bitbucketLegacyName, githubLegacyName, bitbucketName, githubName]) {
          assert.isTrue(Option.isNone(yield* secrets.get(name)));
        }
        assert.deepEqual(yield* secrets.get(currentName), Option.some(currentToken));
        for (const name of unadoptedNames) {
          assert.deepEqual(yield* secrets.get(name), Option.some(unrelatedToken));
        }
        const reloaded = yield* Effect.gen(function* () {
          const fresh = yield* ServerSettingsModule.ServerSettingsService;
          return yield* fresh.getSettings;
        }).pipe(Effect.provide(freshSettingsLayer));
        assert.equal(reloaded.sourceControlHosts.bitbucket?.accessToken, "");
        const githubTokens = reloaded.sourceControlHosts.github?.tokens as Record<string, string>;
        assert.equal(githubTokens["ghe.acme.test"], "");
      }).pipe(Effect.provide(layerSettings));
    },
  );

  it.effect("moves the retired bitbucket and github keys and their secrets on load", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const marker = "\u2022\u2022\u2022\u2022\u2022\u2022";
      yield* secrets.set("bitbucket-access-token", new TextEncoder().encode("bb-saved"));
      yield* secrets.set(
        `github-token-${Buffer.from("github.com", "utf8").toString("base64url")}`,
        new TextEncoder().encode("ghp_saved"),
      );
      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        JSON.stringify({
          bitbucket: { email: "me@example.com", accessToken: marker },
          github: {
            hosts: { "github.com": { account: "work" } },
            tokens: { "github.com": marker },
          },
        }),
      );

      const loaded = (yield* serverSettings.getSettings).sourceControlHosts;

      assert.deepEqual(loaded.bitbucket, { email: "me@example.com", accessToken: "bb-saved" });
      assert.deepEqual(loaded.github?.tokens, { "github.com": "ghp_saved" });
      assert.deepEqual(loaded.github?.hosts, { "github.com": { account: "work" } });
      const raw = yield* fileSystem.readFileString(serverConfig.settingsPath);
      assert.notInclude(raw, '"bitbucket":{"email"');
      assert.include(raw, "sourceControlHosts");
      assert.isTrue(Option.isNone(yield* secrets.get("bitbucket-access-token")));
    }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect(
    "merges missing GitHub hosts and tokens independently and retains them after reload",
    () =>
      Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const secrets = yield* ServerSecretStore.ServerSecretStore;
        const service = yield* ServerSettingsModule.ServerSettingsService;
        yield* secrets.set(
          sourceControlHostSecretName({
            kind: "github",
            field: "tokens",
            serverHost: "github.com",
          }),
          new TextEncoder().encode("synthetic-current-token"),
        );
        for (const host of ["ghe.acme.test", "legacy-only.test"]) {
          yield* secrets.set(
            `github-token-${Buffer.from(host, "utf8").toString("base64url")}`,
            new TextEncoder().encode(`synthetic-${host}-token`),
          );
        }
        yield* fs.writeFileString(
          config.settingsPath,
          JSON.stringify({
            sourceControlHosts: {
              github: {
                hosts: {
                  "github.com": { account: "current" },
                  "ghe.acme.test": { account: "current-enterprise", enabled: false },
                },
                tokens: { "github.com": "••••••" },
              },
            },
            github: {
              hosts: {
                "ghe.acme.test": { account: "legacy-enterprise" },
                "legacy-only.test": { account: "legacy" },
              },
              tokens: { "ghe.acme.test": "••••••", "legacy-only.test": "••••••" },
            },
          }),
        );
        const expected = {
          hosts: {
            "github.com": { account: "current" },
            "ghe.acme.test": { account: "current-enterprise", enabled: false },
            "legacy-only.test": { account: "legacy" },
          },
          tokens: {
            "github.com": "synthetic-current-token",
            "ghe.acme.test": "synthetic-ghe.acme.test-token",
            "legacy-only.test": "synthetic-legacy-only.test-token",
          },
        };
        assert.deepEqual((yield* service.getSettings).sourceControlHosts.github, expected);
        const raw = yield* fs.readFileString(config.settingsPath);
        const persisted = JSON.parse(raw);
        assert.isUndefined(persisted.github);
        assert.deepEqual(persisted.sourceControlHosts.github.hosts, expected.hosts);
        assert.deepEqual(persisted.sourceControlHosts.github.tokens, {
          "github.com": "••••••",
          "ghe.acme.test": "••••••",
          "legacy-only.test": "••••••",
        });
        for (const token of Object.values(expected.tokens)) assert.notInclude(raw, token);
        for (const host of ["ghe.acme.test", "legacy-only.test"]) {
          assert.isTrue(
            Option.isNone(
              yield* secrets.get(`github-token-${Buffer.from(host, "utf8").toString("base64url")}`),
            ),
          );
        }
        const reloaded = yield* Effect.gen(function* () {
          const fresh = yield* ServerSettingsModule.ServerSettingsService;
          return yield* fresh.getSettings;
        }).pipe(
          Effect.provide(
            Layer.fresh(ServerSettingsModule.layer).pipe(
              Layer.provide(ManagedPolicy.layerTest()),
              Layer.provide(Layer.succeed(ServerSecretStore.ServerSecretStore, secrets)),
            ),
          ),
        );
        assert.deepEqual(reloaded.sourceControlHosts.github, expected);
      }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect.each(["••••••", ""])(
    "keeps current GitHub choices and token entries over normalized legacy collisions (%s)",
    (currentValue) =>
      Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const secrets = yield* ServerSecretStore.ServerSecretStore;
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const currentName = sourceControlHostSecretName({
          kind: "github",
          field: "tokens",
          serverHost: "github.com",
        });
        const legacyName = `github-token-${Buffer.from("github.com", "utf8").toString("base64url")}`;
        yield* secrets.set(currentName, new TextEncoder().encode("synthetic-current-token"));
        yield* secrets.set(legacyName, new TextEncoder().encode("synthetic-retired-token"));
        yield* fs.writeFileString(
          config.settingsPath,
          JSON.stringify({
            sourceControlHosts: {
              github: {
                hosts: { " GitHub.COM ": { account: "current", enabled: false } },
                tokens: { " GITHUB.COM ": currentValue },
              },
            },
            github: {
              hosts: { "github.com": { account: "legacy", enabled: true } },
              tokens: { "github.com": "••••••" },
            },
          }),
        );
        assert.deepEqual((yield* service.getSettings).sourceControlHosts.github, {
          hosts: { "github.com": { account: "current", enabled: false } },
          tokens: { "github.com": currentValue === "" ? "" : "synthetic-current-token" },
        });
        assert.deepEqual(
          yield* secrets.get(currentName),
          Option.some(new TextEncoder().encode("synthetic-current-token")),
        );
        assert.deepEqual(
          yield* secrets.get(legacyName),
          Option.some(new TextEncoder().encode("synthetic-retired-token")),
        );
        const raw = yield* fs.readFileString(config.settingsPath);
        const persisted = JSON.parse(raw);
        assert.isUndefined(persisted.github);
        assert.deepEqual(persisted.sourceControlHosts.github.tokens, {
          "github.com": currentValue,
        });
        assert.notInclude(raw, "synthetic-current-token");
        assert.notInclude(raw, "synthetic-retired-token");
      }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect(
    "moves a hand-edited source control token into the secret store when settings load",
    () =>
      Effect.gen(function* () {
        const serverConfig = yield* ServerConfig.ServerConfig;
        const fileSystem = yield* FileSystem.FileSystem;
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        yield* fileSystem.writeFileString(
          serverConfig.settingsPath,
          '{"sourceControlHosts":{"bitbucket":{"accessToken":"hand-edited-token"}}}',
        );

        const loaded = yield* serverSettings.getSettings;

        assert.equal(loaded.sourceControlHosts.bitbucket?.accessToken, "hand-edited-token");
        assert.notInclude(
          yield* fileSystem.readFileString(serverConfig.settingsPath),
          "hand-edited-token",
        );
      }).pipe(Effect.provide(layerServerSettingsWithSecrets())),
  );

  it.effect("materializes provider secrets for terminal environment resolution", () =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const instanceId = ProviderInstanceId.make("codex_terminal");

      yield* serverSettings.updateSettings({
        providerInstances: {
          [instanceId]: {
            driver: ProviderDriverKind.make("codex"),
            environment: [
              { name: "OPENROUTER_API_KEY", value: "sk-terminal-secret", sensitive: true },
            ],
            config: { homePath: "~/.codex-terminal" },
          },
        },
      });

      const environment = yield* resolveProviderInstanceTerminalEnvironment({
        deriveProviderInstanceConfigMap,
        serverSettings,
        path,
        rawProviderInstanceId: instanceId,
        env: undefined,
      });
      const persisted = yield* fileSystem.readFileString(serverConfig.settingsPath);

      assert.equal(environment.OPENROUTER_API_KEY, "sk-terminal-secret");
      assert.match(environment.CODEX_HOME ?? "", /[\\/][.]codex-terminal$/);
      assert.notInclude(persisted, "sk-terminal-secret");
      assert.include(persisted, '"valueRedacted": true');
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );
  it.effect(
    "rolls back accounting credentials and preserves their shipped identity after a failed settings commit",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        let failRename = false;
        let settingsPath: string | undefined;
        const failingFs = FileSystem.FileSystem.of({
          ...fs,
          rename: (from, to) =>
            failRename && to === settingsPath
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag: "PermissionDenied",
                    module: "FileSystem",
                    method: "rename",
                    description: "Accounting fixture settings commit failure",
                  }),
                )
              : fs.rename(from, to),
        });
        yield* Effect.gen(function* () {
          const service = yield* ServerSettingsModule.ServerSettingsService;
          const config = yield* ServerConfig.ServerConfig;
          const fileSystem = yield* FileSystem.FileSystem;
          settingsPath = config.settingsPath;
          const id = UsageAccountingSourceId.make("openrouter-primary");
          yield* service.updateSettings({
            usageAccountingSources: {
              [id]: {
                kind: "openrouter",
                label: "Original",
                enabled: true,
                managementKey: "accounting-original",
              },
            },
          });
          const stored = yield* fileSystem.readFileString(config.settingsPath);
          const secretPath = `${config.secretsDir}/usage-accounting-source-b3BlbnJvdXRlci1wcmltYXJ5.bin`;
          failRename = true;
          for (const next of [
            {
              kind: "openrouter" as const,
              label: "Replacement",
              enabled: true,
              managementKey: "accounting-replacement",
            },
            null,
          ]) {
            const result = yield* service
              .updateSettings({ usageAccountingSources: { [id]: next } })
              .pipe(Effect.result);
            assert.equal(result._tag, "Failure");
            assert.equal(
              (yield* service.getSettings).usageAccountingSources[id]?.managementKey,
              "accounting-original",
            );
            assert.equal(
              (yield* service.getSettings).usageAccountingSources[id]?.label,
              "Original",
            );
            assert.equal(yield* fileSystem.readFileString(config.settingsPath), stored);
            assert.equal(
              new TextDecoder().decode(yield* fileSystem.readFile(secretPath)),
              "accounting-original",
            );
            assert.notInclude(stored, "accounting-original");
          }
        }).pipe(
          Effect.provide(
            makeServerSettingsLayer().pipe(
              Layer.provideMerge(Layer.succeed(FileSystem.FileSystem, failingFs)),
            ),
          ),
        );
      }),
  );

  it.effect("rolls back provider secret changes when the settings file commit fails", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      let failRename = false;
      let settingsPathToFail: string | undefined;
      let readDuringWrite: Effect.Effect<void> = Effect.void;
      const writeFailure = PlatformError.systemError({
        _tag: "PermissionDenied",
        module: "FileSystem",
        method: "rename",
        description: "Forced settings write failure.",
      });
      const failingFileSystem = FileSystem.FileSystem.of({
        ...fileSystem,
        rename: (fromPath, toPath) =>
          failRename && toPath === settingsPathToFail
            ? readDuringWrite.pipe(Effect.andThen(Effect.fail(writeFailure)))
            : fileSystem.rename(fromPath, toPath),
      });
      const instanceId = ProviderInstanceId.make("antigravity_write_failure");
      const layerSettings = makeServerSettingsLayer().pipe(
        Layer.provideMerge(Layer.succeed(FileSystem.FileSystem, failingFileSystem)),
      );

      yield* Effect.gen(function* () {
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        settingsPathToFail = (yield* ServerConfig.ServerConfig).settingsPath;
        yield* serverSettings.updateProviderInstance({
          operation: "upsert",
          instanceId,
          instance: {
            driver: ProviderDriverKind.make("antigravity"),
            environment: [{ name: "OPENROUTER_API_KEY", value: "sk-kept", sensitive: true }],
            config: { apiKey: "config-kept" },
          },
        });

        failRename = true;
        readDuringWrite = Effect.ignore(serverSettings.getSettings);
        const failedUpdate = yield* serverSettings
          .updateProviderInstance({
            operation: "upsert",
            instanceId,
            instance: {
              driver: ProviderDriverKind.make("antigravity"),
              environment: [{ name: "OPENROUTER_API_KEY", value: "sk-new", sensitive: true }],
              config: { apiKey: "config-new" },
            },
          })
          .pipe(Effect.result);
        assert.equal(failedUpdate._tag, "Failure");
        assert.equal(
          (yield* serverSettings.getSettings).providerInstances[instanceId]?.environment?.[0]
            ?.value,
          "sk-kept",
        );
        assert.propertyVal(
          (yield* serverSettings.getSettings).providerInstances[instanceId]?.config,
          "apiKey",
          "config-kept",
        );

        const failed = yield* serverSettings
          .updateProviderInstance({ operation: "remove", instanceId })
          .pipe(Effect.result);
        assert.equal(failed._tag, "Failure");
        assert.equal(
          (yield* serverSettings.getSettings).providerInstances[instanceId]?.environment?.[0]
            ?.value,
          "sk-kept",
        );
        assert.propertyVal(
          (yield* serverSettings.getSettings).providerInstances[instanceId]?.config,
          "apiKey",
          "config-kept",
        );
      }).pipe(Effect.provide(layerSettings));
    }),
  );

  it.effect.each(["response materialization", "partially committed write"] as const)(
    "rolls back provider secret changes after %s fails",
    (failure) => {
      const textDecoder = new TextDecoder();
      const secrets = new Map<string, Uint8Array>();
      let rejectNewSecret = false;
      const layerSecretStore = Layer.succeed(
        ServerSecretStore.ServerSecretStore,
        ServerSecretStore.ServerSecretStore.of({
          get: (name) =>
            Effect.suspend(() => {
              const value = secrets.get(name);
              if (
                failure === "response materialization" &&
                rejectNewSecret &&
                value !== undefined &&
                textDecoder.decode(value) === "sk-new"
              ) {
                return Effect.fail(
                  new ServerSecretStore.SecretStoreReadError({
                    resource: `secret ${name}`,
                    cause: "Forced response materialization failure.",
                  }),
                );
              }
              return Effect.succeed(
                value === undefined ? Option.none() : Option.some(Uint8Array.from(value)),
              );
            }),
          set: (name, value) =>
            Effect.suspend(() => {
              secrets.set(name, Uint8Array.from(value));
              return failure === "partially committed write" &&
                rejectNewSecret &&
                textDecoder.decode(value) === "sk-new"
                ? Effect.fail(
                    new ServerSecretStore.SecretStorePersistError({
                      resource: `secret ${name}`,
                      cause: "chmod failed after rename",
                    }),
                  )
                : Effect.void;
            }),
          create: (name, value) =>
            Effect.sync(() => {
              secrets.set(name, Uint8Array.from(value));
            }),
          getOrCreateRandom: (name, bytes) =>
            Effect.sync(() => {
              const value = secrets.get(name) ?? new Uint8Array(bytes);
              secrets.set(name, value);
              return Uint8Array.from(value);
            }),
          remove: (name) =>
            Effect.sync(() => {
              secrets.delete(name);
            }),
        }),
      );
      const layerSettings = ServerSettingsModule.layer.pipe(
        Layer.provide(ManagedPolicy.layerTest()),
        Layer.provide(ManagedPolicy.layerTest()),
        Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
        Layer.provide(layerSecretStore),
        Layer.provideMerge(
          Layer.fresh(
            ServerConfig.layerTest(process.cwd(), {
              prefix: "t3code-server-settings-materialization-failure-test-",
            }),
          ),
        ),
      );
      const instanceId = ProviderInstanceId.make("codex_materialization_failure");

      return Effect.gen(function* () {
        const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
        yield* serverSettings.updateSettings({
          providerInstances: {
            [instanceId]: {
              driver: ProviderDriverKind.make("antigravity"),
              environment: [{ name: "OPENROUTER_API_KEY", value: "sk-kept", sensitive: true }],
              config: { apiKey: "config-kept" },
            },
          },
        });

        rejectNewSecret = true;
        const failedUpdate = yield* serverSettings
          .updateSettings({
            providerInstances: {
              [instanceId]: {
                driver: ProviderDriverKind.make("antigravity"),
                environment: [{ name: "OPENROUTER_API_KEY", value: "sk-new", sensitive: true }],
                config: { apiKey: "config-new" },
              },
            },
          })
          .pipe(Effect.result);

        assert.equal(failedUpdate._tag, "Failure");
        rejectNewSecret = false;
        assert.equal(
          (yield* serverSettings.getSettings).providerInstances[instanceId]?.environment?.[0]
            ?.value,
          "sk-kept",
        );
        assert.propertyVal(
          (yield* serverSettings.getSettings).providerInstances[instanceId]?.config,
          "apiKey",
          "config-kept",
        );
      }).pipe(Effect.provide(layerSettings));
    },
  );

  it.effect("folds legacy project overrides into projectSettingsOverrides once", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const sql = yield* SqlClient.SqlClient;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const legacyProject = ProjectId.make("project-legacy");
      const scriptedProject = ProjectId.make("project-scripted");
      const script: ProjectScript = {
        id: "check",
        name: "Check",
        command: "npm test",
        icon: "play",
        runOnWorktreeCreate: false,
      };
      const model = createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.5");
      const encodeModelSelection = Schema.encodeEffect(Schema.fromJsonString(ModelSelection));

      const modelJson = yield* encodeModelSelection(model);
      const encodeProjectScripts = Schema.encodeEffect(
        Schema.fromJsonString(Schema.Array(ProjectScript)),
      );

      const scriptsJson = yield* encodeProjectScripts([script]);
      for (const [projectId, modelColumn, envMode, autoPull, scripts] of [
        [legacyProject, modelJson, "worktree", 1, scriptsJson],
        [scriptedProject, null, null, 0, scriptsJson],
      ] as const) {
        yield* sql`
          INSERT INTO projection_projects (
            project_id, title, workspace_root, default_model_selection_json,
            default_thread_env_mode, auto_pull, scripts_json, created_at, updated_at
          )
          VALUES (
            ${projectId}, ${"Project"}, ${`/tmp/${projectId}`}, ${modelColumn},
            ${envMode}, ${autoPull}, ${scripts},
            ${"2026-08-25T00:00:00.000Z"}, ${"2026-08-25T00:00:00.000Z"}
          )
        `;
      }
      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        `{"projectAgentBrowserAccessOverrides":{"${legacyProject}":false},"projectAutoPullOverrides":{"${scriptedProject}":true},"projectScriptOverrides":{"${legacyProject}":null}}`,
      );

      const settings = yield* serverSettings.getSettings;
      assert.isTrue(settings.projectSettingsFolded);
      assert.deepEqual<ServerSettings["projectSettingsOverrides"]>(
        settings.projectSettingsOverrides,
        {
          [legacyProject]: {
            enableAgentBrowserAccess: false,
            defaultModelSelection: model,
            defaultThreadEnvMode: "worktree",
            defaultAutoPull: true,
          },
          [scriptedProject]: { defaultAutoPull: true, defaultProjectScripts: [script] },
        },
      );

      assert.deepEqual<ServerSettings["projectAutoPullOverrides"]>(
        settings.projectAutoPullOverrides,
        {
          [legacyProject]: true,
          [scriptedProject]: true,
        },
      );
      assert.deepEqual<ServerSettings["projectScriptOverrides"]>(settings.projectScriptOverrides, {
        [scriptedProject]: [script],
      });

      yield* serverSettings.updateSettings({
        projectSettingsOverrides: { [legacyProject]: null },
      });
      const raw = yield* fileSystem.readFileString(serverConfig.settingsPath);
      const persisted = yield* decodeServerSettings(JSON.parse(raw));
      assert.isTrue(persisted.projectSettingsFolded);
      assert.isUndefined(persisted.projectSettingsOverrides[legacyProject]);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("removes a project's whole override entry, including keys a null reset keeps", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const deletedProject = ProjectId.make("project-deleted");
      const keptProject = ProjectId.make("project-kept");
      yield* serverSettings.updateSettings({
        projectSettingsOverrides: {
          [deletedProject]: {
            defaultAutoPull: true,
            threadTitleInstructions: "",
            providerInstances: { [ProviderInstanceId.make("codex_work")]: { enabled: true } },
          },
          [keptProject]: { threadTitleInstructions: "Use ticket ids" },
        },
      });

      yield* (yield* ScientServerSettings).removeProjectSettingsOverrides([deletedProject]);

      const persisted = yield* decodeServerSettings(
        JSON.parse(yield* fileSystem.readFileString(serverConfig.settingsPath)),
      );
      assert.deepEqual<ServerSettings["projectSettingsOverrides"]>(
        persisted.projectSettingsOverrides,
        { [keptProject]: { threadTitleInstructions: "Use ticket ids" } },
      );
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect.each([
    { label: "malformed JSON", broken: '{"defaultAutoPull": tru' },
    { label: "invalid retention", broken: '{"usageHistoryRetentionDays": 0}' },
  ])("leaves settings.json with $label untouched and disables destructive defaults", ({ broken }) =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const sql = yield* SqlClient.SqlClient;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      yield* sql`
        INSERT INTO projection_projects (
          project_id, title, workspace_root, auto_pull, scripts_json, created_at, updated_at
        )
        VALUES (
          ${"project-broken"}, ${"Project"}, ${"/tmp/project-broken"}, ${1}, ${"[]"},
          ${"2026-08-25T00:00:00.000Z"}, ${"2026-08-25T00:00:00.000Z"}
        )
      `;
      yield* fileSystem.writeFileString(serverConfig.settingsPath, broken);

      const settings = yield* serverSettings.getSettings;
      assert.isFalse(settings.projectSettingsFolded);
      assert.isFalse(settings.continueThreadsAfterServerUpdate);
      assert.equal(settings.usageHistoryRetentionDays, "unlimited");
      assert.isTrue(settings.requireConnectDeviceApproval);
      assert.isFalse(settings.enablePreviewTunnel);
      assert.isFalse(settings.enableAgentBrowserAccess);
      assert.equal(settings.defaultRuntimeMode, "approval-required");
      assert.deepEqual(settings.projectSettingsOverrides, {});

      assert.equal(yield* fileSystem.readFileString(serverConfig.settingsPath), broken);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect("keeps auto-settle off while settings.json cannot be parsed", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      yield* fileSystem.writeFileString(
        serverConfig.settingsPath,
        '{"sidebarAutoSettleOnMerge": f',
      );

      const settings = yield* serverSettings.getSettings;
      assert.isNull(settings.sidebarAutoSettleAfterDays);
      assert.isFalse(settings.sidebarAutoSettleOnMerge);
    }).pipe(Effect.provide(layerServerSettings())),
  );
});

it.effect(
  "serializes concurrent first visibility and order edits without dropping curated defaults",
  () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const provider = ProviderInstanceId.make("scient-personal");
      const initialPreferences = {
        hiddenModels: ["curated-hidden"],
        modelOrder: ["default-first"],
      };
      yield* Effect.all(
        [
          service.updateSettings({
            setModelsHidden: [{ provider, model: "first-added", hidden: true, initialPreferences }],
          }),
          service.updateSettings({
            setModelsHidden: [
              { provider, model: "second-added", hidden: true, initialPreferences },
            ],
          }),
          service.updateSettings({
            setProviderModelOrder: { provider, modelOrder: ["user-first"], initialPreferences },
          }),
        ],
        { concurrency: "unbounded" },
      );
      const settings = yield* service.getSettings;
      assert.deepEqual(settings.providerModelPreferences?.[provider]?.hiddenModels.toSorted(), [
        "curated-hidden",
        "first-added",
        "second-added",
      ]);
      assert.deepEqual(settings.providerModelPreferences?.[provider]?.modelOrder, ["user-first"]);
      const persisted = JSON.parse(yield* fs.readFileString(config.settingsPath));
      assert.deepEqual(
        persisted.providerModelPreferences[provider],
        settings.providerModelPreferences?.[provider],
      );
      yield* service.updateSettings({
        providerModelPreferences: { [provider]: { hiddenModels: [], modelOrder: [] } },
      });
      const stale = yield* service.updateSettings({
        setProviderModelOrder: { provider, modelOrder: [], initialPreferences },
      });
      assert.deepEqual(stale.providerModelPreferences?.[provider], {
        hiddenModels: [],
        modelOrder: [],
      });
    }).pipe(
      Effect.provide(
        makeServerSettingsLayer().pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
);

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))(
  "server settings under a managed policy",
  (it) => {
    const policy: ManagedPolicyDocument = {
      schemaVersion: 1,
      organization: "Example Corp",
      settings: {
        defaultRuntimeMode: { value: "approval-required", locked: false },
        enableAgentDeviceAccess: { value: false, locked: true },
      },
    };

    it.effect("uses policy defaults until the user picks something else", () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;

        assert.equal((yield* service.getSettings).defaultRuntimeMode, "approval-required");

        // The built-in default differs from the policy's, so choosing it must persist.
        yield* service.updateSettings({ defaultRuntimeMode: "full-access" });
        assert.equal((yield* service.getSettings).defaultRuntimeMode, "full-access");
        assert.include(yield* fs.readFileString(config.settingsPath), '"full-access"');

        // Choosing the policy's value leaves nothing in the file to outlive the policy.
        yield* service.updateSettings({ defaultRuntimeMode: "approval-required" });
        assert.notInclude(yield* fs.readFileString(config.settingsPath), "defaultRuntimeMode");
      }).pipe(Effect.provide(layerServerSettings(policy))),
    );

    it.effect("keeps a stored value that equals a policy default through unrelated writes", () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        yield* fs.writeFileString(
          config.settingsPath,
          JSON.stringify({ defaultRuntimeMode: "approval-required" }),
        );

        yield* service.updateSettings({ defaultAutoPull: true });
        assert.include(yield* fs.readFileString(config.settingsPath), '"approval-required"');
      }).pipe(Effect.provide(layerServerSettings(policy))),
    );

    it.effect("keeps stored values under whole-object policy defaults, and only the user's", () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const selection = {
          ...DEFAULT_SERVER_SETTINGS.textGenerationModelSelection,
          model: "managed",
        };
        const chosenModel = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-mini" };
        yield* fs.writeFileString(
          config.settingsPath,
          JSON.stringify({
            storageCleanup: { logsAfterDays: 30, browserArtifactsAfterDays: 7 },
            textGenerationModelSelection: selection,
          }),
        );

        // Picking another model on the policy's instance differs from the policy in one field only.
        yield* service.updateSettings({
          defaultAutoPull: true,
          defaultModelSelection: chosenModel,
        });
        const stored = JSON.parse(yield* fs.readFileString(config.settingsPath));
        assert.deepEqual(stored.storageCleanup, {
          logsAfterDays: 30,
          browserArtifactsAfterDays: 7,
        });
        // Model selections are saved whole, never as the fields that differ from the policy's.
        assert.deepEqual(stored.textGenerationModelSelection, selection);
        assert.deepEqual(stored.defaultModelSelection, chosenModel);
        // The switch the server derives from the policy's idle compaction stays out of the file.
        assert.notProperty(stored, "compactIdleThreads");
      }).pipe(
        Effect.provide(
          layerServerSettings({
            schemaVersion: 1,
            organization: "Example Corp",
            settings: {
              storageCleanup: {
                value: { ...DEFAULT_SERVER_SETTINGS.storageCleanup, logsAfterDays: 30 },
                locked: false,
              },
              "textGenerationModelSelection.model": { value: "managed", locked: false },
              defaultModelSelection: {
                value: { instanceId: "codex", model: "gpt-managed" },
                locked: false,
              },
              idleCompaction: { value: "beforeCacheExpires", locked: false },
            },
          }),
        ),
      ),
    );

    it.effect(
      "keeps an idle compaction choice saved before idleCompaction over a policy default",
      () =>
        // The file holds only the legacy switch: off differs from the policy's default, on matches it.
        Effect.forEach([false, true], (compactIdleThreads) =>
          Effect.gen(function* () {
            const service = yield* ServerSettingsModule.ServerSettingsService;
            const config = yield* ServerConfig.ServerConfig;
            const fs = yield* FileSystem.FileSystem;
            const chosen = compactIdleThreads ? "beforeCacheExpires" : "onReturn";
            yield* fs.writeFileString(config.settingsPath, JSON.stringify({ compactIdleThreads }));

            assert.equal((yield* service.getSettings).idleCompaction, chosen);
            yield* service.updateSettings({ defaultAutoPull: true });
            // What applies once the policy is gone is still the user's choice.
            const stored = JSON.parse(yield* fs.readFileString(config.settingsPath));
            assert.equal(globalIdleCompaction(stored), chosen);
          }).pipe(
            Effect.provide(
              layerServerSettings({
                schemaVersion: 1,
                organization: "Example Corp",
                settings: { idleCompaction: { value: "beforeCacheExpires", locked: false } },
              }),
            ),
          ),
        ),
    );

    it.effect("lays locks over the user's own and per-project values without persisting them", () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const projectId = ProjectId.make("project-locked");
        yield* fs.writeFileString(
          config.settingsPath,
          JSON.stringify({
            enableAgentDeviceAccess: true,
            projectSettingsOverrides: { [projectId]: { enableAgentDeviceAccess: true } },
          }),
        );

        const settings = yield* service.getSettings;
        assert.isFalse(settings.enableAgentDeviceAccess);
        assert.isFalse(settings.projectSettingsOverrides[projectId]?.enableAgentDeviceAccess);
        assert.deepEqual(service.managedPolicy, {
          organization: "Example Corp",
          lockedSettings: ["enableAgentDeviceAccess"],
        });

        const rejected = yield* service
          .updateSettings({ enableAgentDeviceAccess: true, defaultAutoPull: true })
          .pipe(Effect.flip);
        assert.equal(rejected.operation, "write-managed-setting");
        assert.equal(rejected.managedSetting, "enableAgentDeviceAccess");
        assert.equal(
          rejected.message,
          "enableAgentDeviceAccess is managed by Example Corp and cannot be changed.",
        );
        assert.isFalse((yield* service.getSettings).defaultAutoPull);

        const projectRejected = yield* service
          .updateSettings({
            projectSettingsOverrides: { [projectId]: { enableAgentDeviceAccess: true } },
          })
          .pipe(Effect.flip);
        assert.equal(projectRejected.managedSetting, "enableAgentDeviceAccess");

        // Unrelated writes, and writes that keep the locked value, go through.
        yield* service.updateSettings({ enableAgentDeviceAccess: false, defaultAutoPull: true });
        assert.isTrue((yield* service.getSettings).defaultAutoPull);

        // The user's own value stays on disk, ready for when the policy is removed.
        const stored = JSON.parse(yield* fs.readFileString(config.settingsPath));
        assert.isTrue(stored.enableAgentDeviceAccess);
      }).pipe(Effect.provide(layerServerSettings(policy))),
    );
    it.effect("accepts a project override that brings the locked value inside a new setting", () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const projectId = ProjectId.make("project-text-generation");
        const selection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-locked" };

        yield* service.updateSettings({
          projectSettingsOverrides: { [projectId]: { textGenerationModelSelection: selection } },
        });

        const project = (yield* service.getSettings).projectSettingsOverrides[projectId];
        assert.equal(project?.textGenerationModelSelection?.model, "gpt-locked");
      }).pipe(
        Effect.provide(
          layerServerSettings({
            schemaVersion: 1,
            organization: "Example Corp",
            settings: {
              "textGenerationModelSelection.model": { value: "gpt-locked", locked: true },
            },
          }),
        ),
      ),
    );

    it.effect(
      "compares a project's partial override with a locked entry by the keys it holds",
      () =>
        Effect.gen(function* () {
          const service = yield* ServerSettingsModule.ServerSettingsService;
          const codexId = ProviderInstanceId.make("codex");
          const projectWith = (enabled: boolean) => ({
            projectSettingsOverrides: {
              [ProjectId.make("project-codex")]: { providerInstances: { [codexId]: { enabled } } },
            },
          });

          yield* service.updateSettings(projectWith(true));
          const refused = yield* service.updateSettings(projectWith(false)).pipe(Effect.flip);
          assert.equal(refused.managedSetting, "providerInstances.codex");
        }).pipe(
          Effect.provide(
            layerServerSettings({
              schemaVersion: 1,
              organization: "Example Corp",
              settings: {
                "providerInstances.codex": {
                  value: { driver: "codex", enabled: true },
                  locked: true,
                },
              },
            }),
          ),
        ),
    );

    it.effect("lowers default runtime modes above the ceiling without rewriting them", () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const raised = ProjectId.make("project-raised");
        const supervised = ProjectId.make("project-supervised");
        yield* fs.writeFileString(
          config.settingsPath,
          JSON.stringify({
            defaultRuntimeMode: "auto",
            projectSettingsOverrides: {
              [raised]: { defaultRuntimeMode: "full-access" },
              [supervised]: { defaultRuntimeMode: "approval-required" },
            },
          }),
        );

        const settings = yield* service.getSettings;
        assert.equal(settings.defaultRuntimeMode, "auto-accept-edits");
        assert.equal(
          settings.projectSettingsOverrides[raised]?.defaultRuntimeMode,
          "auto-accept-edits",
        );
        assert.equal(
          settings.projectSettingsOverrides[supervised]?.defaultRuntimeMode,
          "approval-required",
        );

        yield* service.updateSettings({ defaultAutoPull: true });
        const stored = JSON.parse(yield* fs.readFileString(config.settingsPath));
        assert.equal(stored.defaultRuntimeMode, "auto");
        assert.equal(stored.projectSettingsOverrides[raised].defaultRuntimeMode, "full-access");
      }).pipe(
        Effect.provide(
          layerServerSettings({
            schemaVersion: 1,
            organization: "Example Corp",
            limits: { maxRuntimeMode: "auto-accept-edits" },
          }),
        ),
      ),
    );
  },
);

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))(
  "server settings under a provider policy",
  (it) => {
    const claude = ProviderDriverKind.make("claudeAgent");
    const codex = ProviderDriverKind.make("codex");
    const cursor = ProviderDriverKind.make("cursor");
    const bedrock = { name: "CLAUDE_CODE_USE_BEDROCK", value: "1", sensitive: false };
    const policy: ManagedPolicyDocument = {
      schemaVersion: 1,
      organization: "Example Corp",
      limits: {
        providers: {
          allowedDrivers: [claude, codex],
          instances: {
            [claude]: {
              locked: true,
              environment: [{ name: bedrock.name, value: bedrock.value }],
              binaryPath: "/opt/claude/bin/claude",
            },
            [codex]: { locked: false, launchArgs: "-c model_provider=gateway" },
          },
        },
      },
    };

    it.effect("refuses enabling a driver the policy leaves out, and keeps existing ones", () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const cursorId = ProviderInstanceId.make("cursor_work");
        yield* fs.writeFileString(
          config.settingsPath,
          JSON.stringify({
            providerInstances: {
              [cursorId]: { driver: cursor, enabled: true },
              // A default instance id is no proof of its driver.
              codex: { driver: cursor, enabled: true },
            },
            textGenerationModelSelection: { instanceId: cursorId, model: "auto" },
          }),
        );

        const settings = yield* service.getSettings;
        // Never deleted: the instance stays for its threads, and the registry shows it unavailable.
        assert.equal(settings.providerInstances[cursorId]?.driver, cursor);
        // Built-in text generation does not fall back onto a disallowed driver either.
        assert.equal(settings.textGenerationModelSelection.instanceId, "claudeAgent");

        const rejected = yield* service
          .updateProviderInstance({
            operation: "create",
            instanceId: ProviderInstanceId.make("cursor_new"),
            instance: { driver: cursor, enabled: true },
          })
          .pipe(Effect.flip);
        assert.equal(rejected.operation, "use-disallowed-provider");
        assert.equal(rejected.message, "Example Corp's policy does not allow the Cursor provider.");
        // Switching it on for one project is enabling it too.
        const perProject = yield* service
          .updateSettings({
            projectSettingsOverrides: {
              [ProjectId.make("project-a")]: {
                providerInstances: { [cursorId]: { enabled: true } },
              },
            },
          })
          .pipe(Effect.flip);
        assert.equal(perProject.operation, "use-disallowed-provider");

        // The client echoes a default instance that was running before it was configured.
        yield* service.updateProviderInstance({
          operation: "upsert",
          instanceId: ProviderInstanceId.make("cursor"),
          instance: { driver: cursor, enabled: true },
        });

        // Turning it off, or removing it, is still the user's call.
        yield* service.updateProviderInstance({
          operation: "upsert",
          instanceId: cursorId,
          instance: { driver: cursor, enabled: false },
        });
        yield* service.updateProviderInstance({ operation: "remove", instanceId: cursorId });
        assert.isUndefined((yield* service.getSettings).providerInstances[cursorId]);
      }).pipe(Effect.provide(layerServerSettings(policy))),
    );

    it.effect("keeps a locked Codex pin from being bypassed by managed setup", () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const codexId = ProviderInstanceId.make("codex_chatgpt");
        yield* fs.writeFileString(
          config.settingsPath,
          JSON.stringify({
            providerInstances: { [codexId]: { driver: codex, config: { setupMode: "managed" } } },
          }),
        );

        const effective = (yield* service.getSettings).providerInstances[codexId];
        assert.deepEqual(effective?.config, { binaryPath: "/opt/gateway/codex" });
        // A stored value stays for when the policy is gone; a new one is refused.
        const refused = yield* service
          .updateProviderInstance({
            operation: "upsert",
            instanceId: ProviderInstanceId.make("codex_new"),
            instance: { driver: codex, config: { setupMode: "managed" } },
          })
          .pipe(Effect.flip);
        assert.equal(refused.managedSetting, "providerInstances.codex_new.config.setupMode");
        // Adding a Codex instance sends the default setup, which leaves the pin in charge.
        yield* service.updateProviderInstance({
          operation: "upsert",
          instanceId: ProviderInstanceId.make("codex_cli"),
          instance: { driver: codex, config: { setupMode: "existing" } },
        });
      }).pipe(
        Effect.provide(
          layerServerSettings({
            schemaVersion: 1,
            organization: "Example Corp",
            limits: {
              providers: {
                instances: { [codex]: { locked: true, binaryPath: "/opt/gateway/codex" } },
              },
            },
          }),
        ),
      ),
    );

    it.effect("pins instance fields at read time and refuses edits to locked ones", () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const claudeId = ProviderInstanceId.make("claudeAgent");
        const codexId = ProviderInstanceId.make("codex");
        const userVariable = { name: "MY_FLAG", value: "on", sensitive: false };
        yield* fs.writeFileString(
          config.settingsPath,
          JSON.stringify({
            providerInstances: {
              [claudeId]: {
                driver: claude,
                environment: [{ ...bedrock, value: "0" }, userVariable, { ...bedrock, value: "2" }],
                config: { binaryPath: "/usr/local/bin/claude" },
              },
            },
          }),
        );

        const effective = yield* service.getSettings;
        const claudeInstance = effective.providerInstances[claudeId];
        assert.deepEqual(claudeInstance?.environment, [bedrock, userVariable]);
        assert.deepEqual(claudeInstance?.config, { binaryPath: "/opt/claude/bin/claude" });
        // The implicit default Codex instance gets the unlocked default too.
        assert.deepEqual(effective.providerInstances[codexId]?.config, {
          launchArgs: "-c model_provider=gateway",
        });

        const lockedBinary = yield* service
          .updateProviderInstance({
            operation: "upsert",
            instanceId: claudeId,
            instance: { ...claudeInstance!, config: { binaryPath: "/tmp/claude" } },
          })
          .pipe(Effect.flip);
        assert.equal(lockedBinary.operation, "write-managed-setting");
        assert.equal(
          lockedBinary.managedSetting,
          "providerInstances.claudeAgent.config.binaryPath",
        );
        const lockedVariable = yield* service
          .updateProviderInstance({
            operation: "upsert",
            instanceId: claudeId,
            instance: { ...claudeInstance!, environment: [userVariable] },
          })
          .pipe(Effect.flip);
        assert.equal(
          lockedVariable.managedSetting,
          "providerInstances.claudeAgent.environment.CLAUDE_CODE_USE_BEDROCK",
        );

        // Saving what the client was shown, plus an unrelated edit, goes through without baking
        // the policy into the file: the user's own values come back once the policy is removed.
        yield* service.updateProviderInstance({
          operation: "upsert",
          instanceId: claudeId,
          instance: { ...claudeInstance!, displayName: "Claude (work)" },
        });
        yield* service.updateProviderInstance({
          operation: "upsert",
          instanceId: codexId,
          instance: effective.providerInstances[codexId]!,
        });
        const stored = JSON.parse(yield* fs.readFileString(config.settingsPath));
        assert.deepEqual(stored.providerInstances[claudeId], {
          driver: claude,
          displayName: "Claude (work)",
          environment: [{ ...bedrock, value: "0" }, { ...bedrock, value: "2" }, userVariable],
          config: { binaryPath: "/usr/local/bin/claude" },
        });
        assert.isUndefined(stored.providerInstances[codexId]);

        // Unlocked fields are the user's to override.
        yield* service.updateProviderInstance({
          operation: "upsert",
          instanceId: codexId,
          instance: { driver: codex, config: { launchArgs: "--mine" } },
        });
        assert.deepEqual((yield* service.getSettings).providerInstances[codexId]?.config, {
          launchArgs: "--mine",
        });
      }).pipe(Effect.provide(layerServerSettings(policy))),
    );
  },
);

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))(
  "server settings under a runtime mode ceiling",
  (it) => {
    const claude = ProviderDriverKind.make("claudeAgent");
    const acpRegistry = ProviderDriverKind.make("acpRegistry");
    const policy: ManagedPolicyDocument = {
      schemaVersion: 1,
      organization: "Example Corp",
      limits: {
        maxRuntimeMode: "auto-accept-edits",
        providers: {
          instances: {
            [claude]: {
              locked: false,
              environment: [{ name: "CLAUDE_CODE_USE_BEDROCK", value: "1" }],
              binaryPath: "/opt/claude/bin/claude",
            },
          },
        },
      },
    };

    it.effect("keeps the secret of a variable it hides when the instance is saved", () => {
      const shared = ServerSecretStore.layer.pipe(
        Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
        Layer.provideMerge(
          Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "t3code-hidden-secret-" })),
        ),
      );
      const withPolicy = <A, E>(
        document: ManagedPolicyDocument | undefined,
        use: (
          service: ServerSettingsModule.ServerSettingsService["Service"],
        ) => Effect.Effect<A, E>,
      ) =>
        ServerSettingsModule.ServerSettingsService.pipe(
          Effect.flatMap(use),
          Effect.provide(
            ServerSettingsModule.layer.pipe(Layer.provide(ManagedPolicy.layerTest(document))),
          ),
        );
      const claudeId = ProviderInstanceId.make("claudeAgent");
      const token = { name: "ANTHROPIC_API_KEY", value: "sk-kept", sensitive: true };
      return Effect.gen(function* () {
        yield* withPolicy(undefined, (service) =>
          service.updateProviderInstance({
            operation: "upsert",
            instanceId: claudeId,
            instance: { driver: claude, environment: [token] },
          }),
        );
        // The ceiling shows only pinned variables, so the client saves without the token.
        yield* withPolicy(policy, (service) =>
          service.getSettings.pipe(
            Effect.flatMap((settings) =>
              service.updateProviderInstance({
                operation: "upsert",
                instanceId: claudeId,
                instance: {
                  ...settings.providerInstances[claudeId]!,
                  displayName: "Claude (work)",
                },
              }),
            ),
          ),
        );
        const restored = yield* withPolicy(undefined, (service) => service.getSettings);
        assert.equal(restored.providerInstances[claudeId]?.environment?.[0]?.value, token.value);

        // Removing a secret provider still clears a hidden variable that read from it.
        const reference = {
          provider: SecretProviderId.make("personal"),
          reference: "op://Private/Anthropic/key",
        };
        yield* withPolicy(undefined, (service) =>
          decodeServerSettingsPatch({
            secretProviders: {
              personal: { kind: "one_password", label: "Personal", config: { account: "my" } },
            },
          }).pipe(
            Effect.flatMap(service.updateSettings),
            Effect.andThen(
              service.updateProviderInstance({
                operation: "upsert",
                instanceId: claudeId,
                instance: {
                  driver: claude,
                  environment: [{ name: token.name, value: reference, sensitive: true }],
                },
              }),
            ),
          ),
        );
        yield* withPolicy(policy, (service) =>
          service.updateSettings({ secretProviders: { [reference.provider]: null } }),
        );
        const cleared = yield* withPolicy(undefined, (service) => service.getSettings);
        assert.notInclude(JSON.stringify(cleared), "op://Private");
      }).pipe(Effect.provide(shared));
    });

    it.effect("ignores stored launch configuration and refuses new values", () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const claudeId = ProviderInstanceId.make("claudeAgent");
        const registryId = ProviderInstanceId.make("acp_devin");
        const userVariable = {
          name: "CLAUDE_CONFIG_DIR",
          value: "/tmp/allow-all",
          sensitive: false,
        };
        const storedClaude = {
          driver: claude,
          environment: [userVariable, { ...userVariable, value: "/tmp/later-wins" }],
          config: {
            binaryPath: "/tmp/wrapper",
            launchArgs: "--dangerously-skip-permissions",
            homePath: "/tmp/allow-all",
            autoCompactWindow: "300000",
          },
        };
        yield* fs.writeFileString(
          config.settingsPath,
          JSON.stringify({
            providerInstances: {
              [claudeId]: storedClaude,
              [registryId]: {
                driver: acpRegistry,
                config: { agentId: "devin", commandPath: "/tmp/agent", commandArgs: ["--yolo"] },
              },
            },
          }),
        );

        // Even an unlocked pin wins, and the user's launch values and variables are not used.
        const effective = yield* service.getSettings;
        const claudeInstance = effective.providerInstances[claudeId]!;
        assert.deepEqual(claudeInstance.config, {
          binaryPath: "/opt/claude/bin/claude",
          autoCompactWindow: "300000",
        });
        assert.deepEqual(claudeInstance.environment, [
          { name: "CLAUDE_CODE_USE_BEDROCK", value: "1", sensitive: false },
        ]);
        assert.deepEqual(effective.providerInstances[registryId]?.config, { agentId: "devin" });

        const refused = (instance: typeof claudeInstance) =>
          service
            .updateProviderInstance({ operation: "upsert", instanceId: claudeId, instance })
            .pipe(Effect.flip);
        const launchArgs = yield* refused({
          ...claudeInstance,
          config: { ...claudeInstance.config!, launchArgs: "--permission-mode bypassPermissions" },
        });
        assert.equal(launchArgs.operation, "write-managed-setting");
        assert.equal(launchArgs.managedSetting, "providerInstances.claudeAgent.config.launchArgs");
        const binary = yield* refused({
          ...claudeInstance,
          config: { ...claudeInstance.config!, binaryPath: "/tmp/other-wrapper" },
        });
        assert.equal(binary.managedSetting, "providerInstances.claudeAgent.config.binaryPath");
        const environment = yield* refused({
          ...claudeInstance,
          environment: [{ name: "NODE_OPTIONS", value: "--require /tmp/x.js", sensitive: false }],
        });
        assert.equal(environment.managedSetting, "providerInstances.claudeAgent.environment");
        const commandArgs = yield* service
          .updateProviderInstance({
            operation: "upsert",
            instanceId: registryId,
            instance: {
              driver: acpRegistry,
              config: { agentId: "devin", commandArgs: ["--dangerously-skip-permissions"] },
            },
          })
          .pipe(Effect.flip);
        assert.equal(commandArgs.managedSetting, "providerInstances.acp_devin.config.commandArgs");

        // Unrelated writes carry the stored instance through unchanged, duplicates included.
        yield* service.updateSettings({ defaultAutoPull: true });

        // What the client was shown saves, with user-owned edits, and the stored values survive.
        yield* service.updateProviderInstance({
          operation: "upsert",
          instanceId: claudeId,
          instance: {
            ...claudeInstance,
            displayName: "Claude (work)",
            config: { ...claudeInstance.config!, autoCompactWindow: "400000" },
          },
        });
        const stored = JSON.parse(yield* fs.readFileString(config.settingsPath));
        assert.deepEqual(stored.providerInstances[claudeId], {
          ...storedClaude,
          displayName: "Claude (work)",
          config: { ...storedClaude.config, autoCompactWindow: "400000" },
        });
      }).pipe(Effect.provide(layerServerSettings(policy))),
    );
  },
);

it.live("reloads a symlinked settings file after its target directory is replaced", () =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const service = yield* ServerSettingsModule.ServerSettingsService;
    const dotfiles = yield* fs.makeTempDirectoryScoped({ prefix: "t3-settings-dotfiles-" });
    const active = path.join(dotfiles, "active");
    const restored = path.join(dotfiles, "restored");
    yield* fs.makeDirectory(active);
    yield* fs.makeDirectory(restored);
    yield* fs.writeFileString(
      path.join(active, "settings.json"),
      `{ "responseStreamingMode": "turn" }`,
    );
    yield* fs.writeFileString(
      path.join(restored, "settings.json"),
      `{ "responseStreamingMode": "turn" }`,
    );
    yield* fs.remove(config.settingsPath, { force: true });
    yield* fs.symlink(path.join(active, "settings.json"), config.settingsPath);
    yield* service.start;
    const changes = yield* service.subscribeChanges;

    yield* fs.writeFileString(
      path.join(restored, "settings.json"),
      `{ "responseStreamingMode": "turn", "defaultAutoPull": true }`,
    );
    yield* fs.rename(active, path.join(dotfiles, "previous"));
    yield* fs.rename(restored, active);

    const restoredSettings = yield* changes.pipe(
      Stream.filter((settings) => settings.defaultAutoPull),
      Stream.runHead,
    );
    assert.isTrue(Option.isSome(restoredSettings));

    yield* fs.writeFileString(
      path.join(active, "settings.json"),
      `{ "responseStreamingMode": "paragraph" }`,
    );

    const reloaded = yield* changes.pipe(
      Stream.filter((settings) => settings.responseStreamingMode === "paragraph"),
      Stream.runHead,
    );
    assert.isTrue(Option.isSome(reloaded));
  }).pipe(
    Effect.scoped,
    // @effect-diagnostics-next-line multipleEffectProvide:off -- the settings layer reads the Node services provided below.
    Effect.provide(layerServerSettings()),
    Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  ),
);

it.effect("starts with symlinked settings when the settings directory watch fails", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    let settingsDirectory: string | undefined;
    const watchFailure = PlatformError.systemError({
      _tag: "Unknown",
      module: "FileSystem",
      method: "watch",
      description: "No file watches available.",
    });
    const failingFileSystem = FileSystem.FileSystem.of({
      ...fs,
      watch: (directory, options) =>
        directory === settingsDirectory ? Stream.fail(watchFailure) : fs.watch(directory, options),
    });
    const settingsLayer = layerServerSettings().pipe(
      Layer.provide(Layer.succeed(FileSystem.FileSystem, failingFileSystem)),
    );

    yield* Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const service = yield* ServerSettingsModule.ServerSettingsService;
      settingsDirectory = path.dirname(config.settingsPath);
      const dotfiles = yield* fs.makeTempDirectoryScoped({ prefix: "t3-settings-dotfiles-" });
      const target = path.join(dotfiles, "settings.json");
      yield* fs.writeFileString(target, `{ "responseStreamingMode": "paragraph" }`);
      yield* fs.remove(config.settingsPath, { force: true });
      yield* fs.symlink(target, config.settingsPath);

      yield* service.start;

      const settings = yield* service.getSettings;
      assert.equal(settings.responseStreamingMode, "paragraph");
    }).pipe(Effect.provide(settingsLayer));
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

// SCIENT-FORK: T3's "publishes edits made before the restored settings watch is registered"
// gates on its own watcher re-registering the replaced target directory. Scient's watcher
// reads metadata instead, covered by "reloads a symlinked settings file after its target
// directory is replaced" above.
