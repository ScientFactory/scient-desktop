import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AccountId,
  AccountsError,
  type AccountKeyLink,
  DEFAULT_SERVER_SETTINGS,
  type ManagedPolicyDocument,
  type CustomModel,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ServerSettings,
  UsageAccountingSourceId,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import { vi } from "vite-plus/test";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Redacted from "effect/Redacted";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { migrateLegacyModelPreferences } from "@t3tools/shared/model";
import { customModelRuntimeChange } from "./customModelCapabilities.ts";
import { customModelSecretName } from "./customModels.ts";
import { ScientServerSettings, withCommittedKeyVersions } from "./scientServerSettings.ts";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import { sourceControlHostSecretName } from "./sourceControl/sourceControlHostSecrets.ts";
import * as ServerConfig from "./config.ts";
import * as SqlitePersistence from "./persistence/Sqlite.ts";
import * as ServerSettingsModule from "./serverSettings.ts";
import { SettingsFileMetadata } from "./settingsDirectoryWatch.ts";
import * as ManagedPolicy from "./policy/ManagedPolicy.ts";
import { fakeAccounts } from "./scient/accounts/Accounts.testkit.ts";
import { makeAccountKeyLinks } from "./scient/accounts/keyLinks.ts";
import { makeKeptAgentKeys } from "./scient/accounts/keptAgentKeys.ts";
import type { RemovedAgent } from "./scient/accounts/removedAgentKeys.ts";

// Clients from before HTTP sources decode only "cliproxy" and reject the whole settings payload.

const decodeServerSettings = Schema.decodeUnknownEffect(ServerSettings);
const decodeSettingsJson = Schema.decodeUnknownEffect(Schema.fromJsonString(ServerSettings));
const encodeSettingsJson = Schema.encodeEffect(Schema.fromJsonString(ServerSettings));

const decodeServerSettingsJson = Schema.decodeUnknownEffect(Schema.fromJsonString(ServerSettings));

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

const layerSettings = ServerSettingsModule.layer.pipe(
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
  Layer.provideMerge(
    Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "t3code-removed-agent-keys-" })),
  ),
);

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("removed agent keys", (it) => {
  const instanceId = ProviderInstanceId.make("codex_work");
  const add = (service: ServerSettingsModule.ServerSettingsService["Service"]) =>
    service.updateProviderInstance({
      operation: "create",
      instanceId,
      instance: {
        driver: ProviderDriverKind.make("codex"),
        environment: [{ name: "OPENAI_API_KEY", value: "sk-typed", sensitive: true }],
      },
    });
  const token = (settings: { providerInstances: Record<string, RemovedAgent["instance"]> }) =>
    settings.providerInstances[instanceId]?.environment?.[0]?.value;

  it.effect("hands a removed agent's stored keys to the keeper before deleting them", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const seen: Array<RemovedAgent> = [];
      yield* service.setRemovedAgentKeeper!((removed) =>
        Effect.sync(() => {
          seen.push(...removed);
        }),
      );
      yield* add(service);
      yield* service.updateProviderInstance({ operation: "remove", instanceId });
      assert.deepEqual(
        seen.map((agent) => [
          agent.instanceId,
          token({ providerInstances: { [instanceId]: agent.instance } }),
        ]),
        [[instanceId, "sk-typed"]],
      );
    }).pipe(Effect.provide(layerSettings)),
  );

  it.effect("leaves the agent and its key in place when the keeper fails", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      yield* service.setRemovedAgentKeeper!(() =>
        Effect.fail(new AccountsError({ reason: "unavailable", message: "Accounts is locked." })),
      );
      yield* add(service);
      const error = yield* service
        .updateProviderInstance({ operation: "remove", instanceId })
        .pipe(Effect.flip);
      assert.equal(error.operation, "keep-removed-agent-keys");
      assert.equal(
        error.message,
        "Scient couldn't keep this agent's keys in Accounts, so it wasn't removed. Accounts is locked.",
      );
      assert.equal(token(yield* service.getSettings), "sk-typed");
    }).pipe(Effect.provide(layerSettings)),
  );

  it.effect("keeps a failed removal's key links, and drops them once a removal commits", () => {
    let failRemove = false;
    const layerSecret = Layer.effect(
      ServerSecretStore.ServerSecretStore,
      Effect.map(ServerSecretStore.ServerSecretStore, (store) => ({
        ...store,
        remove: (name: string) =>
          failRemove
            ? Effect.fail(
                new ServerSecretStore.SecretStorePersistError({
                  resource: "provider environment secret",
                  cause: new Error("Disk full"),
                }),
              )
            : store.remove(name),
      })),
    ).pipe(Layer.provide(ServerSecretStore.layer));
    const layerFailingRemove = ServerSettingsModule.layer.pipe(
      Layer.provide(layerSecret),
      Layer.provide(ManagedPolicy.layerTest()),
      Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
      Layer.provideMerge(
        Layer.fresh(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3code-removed-agent-links-" }),
        ),
      ),
    );
    return Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const linked: AccountKeyLink = {
        instanceId,
        variable: "OPENAI_API_KEY",
        accountId: AccountId.make("acc_linked01"),
        // Owns nothing, so the take-back at startup leaves the typed key alone.
        copies: [],
      };
      let keyLinks: ReadonlyArray<AccountKeyLink> = [linked];
      const dropped = yield* Deferred.make<void>();
      const fake = fakeAccounts();
      const accounts = {
        ...fake.service,
        snapshot: fake.service.snapshot.pipe(Effect.map((snapshot) => ({ ...snapshot, keyLinks }))),
        setKeyLink: (target: Pick<AccountKeyLink, "instanceId" | "variable">) =>
          Effect.sync(() => {
            keyLinks = keyLinks.filter(
              (link) => link.instanceId !== target.instanceId || link.variable !== target.variable,
            );
          }).pipe(Effect.andThen(Deferred.succeed(dropped, undefined)), Effect.asVoid),
      };
      yield* add(service);
      yield* makeKeptAgentKeys(accounts);
      yield* makeAccountKeyLinks(accounts);
      failRemove = true;
      const error = yield* service
        .updateProviderInstance({ operation: "remove", instanceId })
        .pipe(Effect.flip);
      assert.notEqual(error.operation, "keep-removed-agent-keys");
      assert.equal(token(yield* service.getSettings), "sk-typed");
      assert.deepEqual(keyLinks, [linked]);
      failRemove = false;
      yield* service.updateProviderInstance({ operation: "remove", instanceId });
      yield* Deferred.await(dropped);
      assert.deepEqual(keyLinks, []);
    }).pipe(Effect.scoped, Effect.provide(layerFailingRemove));
  });
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))(
  "agent device access default",
  (it) => {
    it.effect("reads an older file with no stored value as on and keeps a stored off", () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        yield* fs.writeFileString(
          config.settingsPath,
          JSON.stringify({ enableDeviceSupport: true }),
        );
        assert.isTrue((yield* service.getSettings).enableAgentDeviceAccess);

        yield* service.updateSettings({ enableAgentDeviceAccess: false });
        yield* service.updateSettings({ defaultAutoPull: true });
        assert.isFalse((yield* service.getSettings).enableAgentDeviceAccess);
        assert.isFalse(
          JSON.parse(yield* fs.readFileString(config.settingsPath)).enableAgentDeviceAccess,
        );
      }).pipe(Effect.provide(layerSettings)),
    );
  },
);

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))(
  "continue threads after restarts",
  (it) => {
    const projectOff = ProjectId.make("project-off");
    const projectOther = ProjectId.make("project-other");
    // Scient shipped this off; the first load after it became the default turns it on once.
    it.effect("turns it on once for everyone, including where it was switched off", () =>
      Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        yield* fs.writeFileString(
          config.settingsPath,
          JSON.stringify({
            continueThreadsAfterServerUpdate: false,
            projectSettingsOverrides: {
              [projectOff]: { continueThreadsAfterServerUpdate: false },
              [projectOther]: {
                continueThreadsAfterServerUpdate: false,
                threadTitleInstructions: "Use ticket ids",
              },
            },
          }),
        );
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const settings = yield* service.getSettings;
        assert.isTrue(settings.continueThreadsAfterServerUpdate);
        assert.isTrue(settings.continueThreadsAfterServerUpdateTurnedOn);
        assert.deepEqual(settings.projectSettingsOverrides, {
          [projectOther]: { threadTitleInstructions: "Use ticket ids" },
        });
        const stored = JSON.parse(yield* fs.readFileString(config.settingsPath));
        assert.isUndefined(stored.continueThreadsAfterServerUpdate);
        assert.deepEqual(stored.projectSettingsOverrides, {
          [projectOther]: { threadTitleInstructions: "Use ticket ids" },
        });
        // Switching it off now is kept, with the record that the switch-on already ran.
        yield* service.updateSettings({ continueThreadsAfterServerUpdate: false });
        const off = JSON.parse(yield* fs.readFileString(config.settingsPath));
        assert.isFalse(off.continueThreadsAfterServerUpdate);
        assert.isTrue(off.continueThreadsAfterServerUpdateTurnedOn);
      }).pipe(Effect.provide(layerSettings)),
    );

    it.effect("keeps it off when it is switched off after it was turned on", () =>
      Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        yield* fs.writeFileString(
          config.settingsPath,
          JSON.stringify({
            continueThreadsAfterServerUpdate: false,
            continueThreadsAfterServerUpdateTurnedOn: true,
            projectSettingsOverrides: {
              [projectOff]: { continueThreadsAfterServerUpdate: false },
            },
          }),
        );
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const settings = yield* service.getSettings;
        assert.isFalse(settings.continueThreadsAfterServerUpdate);
        assert.deepEqual(settings.projectSettingsOverrides, {
          [projectOff]: { continueThreadsAfterServerUpdate: false },
        });
        yield* service.updateSettings({ continueThreadsAfterServerUpdate: true });
        yield* service.updateSettings({ continueThreadsAfterServerUpdate: false });
        assert.isFalse((yield* service.getSettings).continueThreadsAfterServerUpdate);
        assert.include(
          yield* fs.readFileString(config.settingsPath),
          '"continueThreadsAfterServerUpdate": false',
        );
      }).pipe(Effect.provide(layerSettings)),
    );
  },
);

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))(
  "model visibility in a provider update",
  (it) => {
    const instanceId = ProviderInstanceId.make("scient_team");
    const switches = [
      { provider: instanceId, model: "openai-codex/gpt-6.1-terra", hidden: true },
      { provider: instanceId, model: "openai-codex/gpt-6.2-astra", hidden: false },
    ];
    it.effect("keeps switches made while an id is reused for a curated driver", () =>
      Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        yield* service.updateProviderInstance(
          {
            operation: "create",
            instanceId,
            instance: { driver: ProviderDriverKind.make("codex") },
          },
          { setProviderModelOrder: { provider: instanceId, modelOrder: ["gpt-6.1-sol"] } },
        );
        yield* service.updateProviderInstance({ operation: "remove", instanceId });
        yield* service.updateProviderInstance(
          {
            operation: "create",
            instanceId,
            instance: { driver: ProviderDriverKind.make("scient") },
          },
          { setModelsHidden: switches },
        );
        const settings = yield* service.getSettings;
        // Removing the earlier instance cleared the order it saved; the new switches stay.
        const expected = {
          hiddenModels: ["openai-codex/gpt-6.1-terra"],
          modelOrder: [],
          shownModels: ["openai-codex/gpt-6.2-astra"],
        };
        assert.deepEqual(settings.providerModelPreferences?.[instanceId], expected);
        // The next load's migration leaves it as written.
        assert.deepEqual(
          migrateLegacyModelPreferences(settings).providerModelPreferences?.[instanceId],
          expected,
        );
      }).pipe(Effect.provide(layerSettings)),
    );
  },
);

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("agent feedback hold", (it) => {
  const layerWithPolicy = (policy?: Parameters<typeof ManagedPolicy.layerTest>[0]) =>
    ServerSettingsModule.layer.pipe(
      Layer.provide(ServerSecretStore.layer),
      Layer.provide(ManagedPolicy.layerTest(policy)),
      Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
      Layer.provideMerge(
        Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "scient-agent-feedback-" })),
      ),
    );
  const readModes = Effect.gen(function* () {
    const service = yield* ServerSettingsModule.ServerSettingsService;
    const settings = yield* service.getSettings;
    const snapshot = yield* service.withSettingsSnapshot(
      (current) => Effect.succeed(current.agentFeedback.mode),
      { allowUnresolvedSecrets: true },
    );
    return [settings.agentFeedback.mode, snapshot];
  });

  it.effect("reads a saved mode as off", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(config.settingsPath, '{"agentFeedback":{"mode":"auto"}}');
      assert.deepEqual(yield* readModes, ["off", "off"]);
    }).pipe(Effect.provide(layerWithPolicy())),
  );

  it.effect("lets an unrelated write through a saved and locked mode", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(config.settingsPath, '{"agentFeedback":{"mode":"auto"}}');
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const updated = yield* service.updateSettings({ workflowsEnabled: true });
      assert.isTrue(updated.workflowsEnabled);
      assert.deepEqual(yield* readModes, ["off", "off"]);
    }).pipe(
      Effect.provide(
        layerWithPolicy({
          schemaVersion: 1,
          organization: "Example Corp",
          settings: { "agentFeedback.mode": { value: "auto", locked: true } },
        }),
      ),
    ),
  );

  const readMcpGateway = Effect.gen(function* () {
    const service = yield* ServerSettingsModule.ServerSettingsService;
    const settings = yield* service.getSettings;
    const snapshot = yield* service.withSettingsSnapshot(
      (current) => Effect.succeed(current.mcpGatewayEnabled),
      { allowUnresolvedSecrets: true },
    );
    return [settings.mcpGatewayEnabled, snapshot];
  });

  it.effect("reads a locked MCP gateway as off", () =>
    readMcpGateway.pipe(
      Effect.map((values) => assert.deepEqual(values, [false, false])),
      Effect.provide(
        layerWithPolicy({
          schemaVersion: 1,
          organization: "Example Corp",
          settings: { mcpGatewayEnabled: { value: true, locked: true } },
        }),
      ),
    ),
  );
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("MCP server edits", (it) => {
  it.effect("never pairs a new key with the address an older copy of the server had", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const mail = (url: string, value: string, enabled = true) => ({
        enabled,
        transport: {
          type: "http" as const,
          url,
          headers: [{ name: "Authorization", value, sensitive: true }],
        },
      });
      const forClient = Effect.map(
        service.getSettings,
        (settings) =>
          ServerSettingsModule.redactServerSettingsForClient(settings, { secretReferences: true })
            .mcpServers.mail!,
      );
      const destination = ({ mcpServers: { mail: saved } }: ServerSettings) =>
        saved?.transport.type === "http"
          ? [saved.enabled, saved.transport.url, saved.transport.headers[0]?.value]
          : undefined;
      yield* service.updateSettings({ mcpServers: { mail: mail("https://old.example", "key-1") } });
      const opened = yield* forClient;

      // Another client moves the server and replaces its key before this one turns it off.
      yield* service.updateSettings({ mcpServers: { mail: mail("https://new.example", "key-2") } });
      for (const next of [{ ...opened, enabled: false }, null]) {
        const refused = yield* service
          .updateSettings({ mcpServers: { mail: next }, mcpServersExpected: { mail: opened } })
          .pipe(Effect.flip);
        assert.equal(refused.operation, "mcp-server-changed");
        assert.deepEqual(destination(yield* service.getSettings), [
          true,
          "https://new.example",
          "key-2",
        ]);
      }

      // A replaced key alone is no conflict, and turning the server off keeps it.
      const current = yield* forClient;
      yield* service.updateSettings({ mcpServers: { mail: mail("https://new.example", "key-3") } });
      const off = yield* service.updateSettings({
        mcpServers: { mail: { ...current, enabled: false } },
        mcpServersExpected: { mail: current },
      });
      assert.deepEqual(destination(off), [false, "https://new.example", "key-3"]);
    }).pipe(Effect.provide(layerSettings)),
  );
});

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

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("server settings (Scient)", (it) => {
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

  it.effect("keeps a linked key's version when the settings file is read again", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const settings = yield* ServerSettingsModule.ServerSettingsService;
        const scient = yield* ScientServerSettings;
        const accounts = scient.customModelAccounts!;
        const accountId = AccountId.make("acc_reread_models");
        const saved = yield* scient.saveCustomModel({ revision: 0, connection: modelConnection });
        yield* accounts.setBinding(saved.connections[0]!, { accountId, credentialId: null });
        yield* accounts.install(
          () => Effect.succeed({ token: Redacted.make("synthetic") }),
          Effect.void,
        );
        const version = () => scient.committedCustomModels().connections[0]!.accountKeyVersion;
        const stamped = version();
        assert.isDefined(stamped);

        yield* settings.updateSettings({ sidebarAutoSettleAfterDays: 9 });
        assert.equal(version(), stamped);

        yield* accounts.invalidate(new Set([accountId]), "replaced");
        yield* settings.updateSettings({ sidebarAutoSettleAfterDays: 11 });
        assert.equal(version(), "replaced");
      }).pipe(Effect.provide(makeServerSettingsLayer())),
    ),
  );

  it("takes another account's key version from the settings file", () => {
    const connection = (accountId: string, accountKeyVersion?: string) => ({
      ...modelConnection,
      id: "router",
      credentialId: null,
      accountId: AccountId.make(accountId),
      ...(accountKeyVersion === undefined ? {} : { accountKeyVersion }),
    });
    const loaded = {
      ...DEFAULT_SERVER_SETTINGS,
      customModels: { revision: 2, connections: [connection("acc_second_key", "second")] },
    };
    const committed = { revision: 1, connections: [connection("acc_first_key", "first")] };
    assert.equal(
      withCommittedKeyVersions(loaded, committed).customModels.connections[0]!.accountKeyVersion,
      "second",
    );
  });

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

  it.effect(
    "routes Intel Antigravity from native history even with missing or broken settings",
    () =>
      Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const sql = yield* SqlClient.SqlClient;
        const legacy = (id: string) =>
          service.hasLegacyAntigravityHistory(ProviderInstanceId.make(id));
        const v1 = (id: string | null, cursor: string) => sql`
        INSERT INTO provider_session_runtime
          (thread_id, provider_name, provider_instance_id, adapter_key, status, last_seen_at, resume_cursor_json)
        VALUES (${id ?? "default"}, 'antigravity', ${id}, 'antigravity', 'ready', '2026-08-01', ${cursor})
      `;
        const v2 = (id: string, metadata: unknown, bound = true) => sql`
        INSERT INTO orchestration_v2_projection_provider_threads
          (provider_thread_id, driver, provider, provider_instance_id, status, updated_at, payload_json)
        VALUES (${id}, 'antigravity', ${id}, ${id}, 'idle', '2026-12-01', ${JSON.stringify({
          nativeThreadRef: bound
            ? { driver: "antigravity", nativeId: "native", strength: "strong" }
            : null,
          nativeMetadata: metadata,
        })})
      `;
        yield* v1(null, '{"schemaVersion":2,"conversationId":"old"}');
        yield* v1("paired", '{"schemaVersion":1,"sessionId":"acp"}');
        yield* v1("damaged", "{");
        yield* v1("upgraded", '{"schemaVersion":2,"conversationId":"earlier"}');
        yield* v2("work", {});
        yield* v2("upgraded", { itemIdentityVersion: 2 });
        yield* v2("unbound", {}, false);
        yield* recordProviderUsage("antigravity", "projection-only");
        for (const state of ["missing", "broken", "repaired"]) {
          if (state !== "missing")
            yield* fs.writeFileString(config.settingsPath, state === "broken" ? "{" : "{}");
          assert.isTrue(yield* legacy("antigravity"));
          assert.isTrue(yield* legacy("work"));
          for (const id of ["new", "paired", "damaged", "upgraded", "unbound", "projection-only"])
            assert.isFalse(yield* legacy(id), id);
          if (state === "missing") yield* v2("new", { itemIdentityVersion: 2 });
          if (state === "broken") assert.equal(yield* fs.readFileString(config.settingsPath), "{");
        }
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

  it.effect("persists an explicit disable after provider history enabled the instance", () =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      const openCodeId = ProviderInstanceId.make("opencode");
      yield* recordProviderUsage("opencode");

      assert.isTrue((yield* serverSettings.getSettings).providerInstances[openCodeId]?.enabled);
      const settings = yield* serverSettings.updateSettings({
        providerInstances: {
          [openCodeId]: {
            driver: ProviderDriverKind.make("opencode"),
            enabled: false,
            config: {},
          },
        },
      });
      assert.isFalse(settings.providerInstances[openCodeId]?.enabled);

      const persisted = JSON.parse(yield* fileSystem.readFileString(serverConfig.settingsPath));
      assert.isUndefined(persisted.providers);
      assert.isFalse(persisted.providerInstances.opencode.enabled);
    }).pipe(Effect.provide(makeServerSettingsLayer())),
  );

  it.effect.each(
    [null, "invalid-config", [{ binaryPath: "/x" }]].map((blob) => ({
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
});

it.effect("migrates a saved complete hidden list once and persists the person's changes", () =>
  Effect.gen(function* () {
    const service = yield* ServerSettingsModule.ServerSettingsService;
    const config = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const scient = ProviderInstanceId.make("scient");
    const codex = ProviderInstanceId.make("codex");
    yield* fs.writeFileString(
      config.settingsPath,
      JSON.stringify({
        providerModelPreferences: {
          [scient]: {
            hiddenModels: ["openai-codex/gpt-5.6-sol", "openrouter/qwen/qwen4-max"],
            modelOrder: ["openai-codex/gpt-5.6-sol", "openai-codex/gpt-6-sol"],
          },
          [codex]: { hiddenModels: ["gpt-6-luna"], modelOrder: [] },
        },
      }),
    );
    const expected = {
      [scient]: {
        hiddenModels: ["openrouter/qwen/qwen4-max"],
        modelOrder: ["openai-codex/gpt-5.6-sol", "openai-codex/gpt-6-sol"],
        shownModels: [],
      },
      [codex]: { hiddenModels: ["gpt-6-luna"], modelOrder: [] },
    };
    assert.deepEqual((yield* service.getSettings).providerModelPreferences, expected);
    const persisted = JSON.parse(yield* fs.readFileString(config.settingsPath));
    assert.deepEqual(persisted.providerModelPreferences, expected);
  }).pipe(
    Effect.provide(
      makeServerSettingsLayer().pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

it.effect("serializes concurrent first visibility and order edits as the person's changes", () =>
  Effect.gen(function* () {
    const service = yield* ServerSettingsModule.ServerSettingsService;
    const config = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const provider = ProviderInstanceId.make("scient");
    yield* Effect.all(
      [
        service.updateSettings({
          setModelsHidden: [{ provider, model: "anthropic/claude-sonnet-5-5", hidden: true }],
        }),
        service.updateSettings({
          setModelsHidden: [{ provider, model: "openai-codex/gpt-6.2-astra", hidden: false }],
        }),
        service.updateSettings({
          setProviderModelOrder: { provider, modelOrder: ["user-first"] },
        }),
      ],
      { concurrency: "unbounded" },
    );
    const settings = yield* service.getSettings;
    assert.deepEqual(settings.providerModelPreferences?.[provider], {
      hiddenModels: ["anthropic/claude-sonnet-5-5"],
      modelOrder: ["user-first"],
      shownModels: ["openai-codex/gpt-6.2-astra"],
    });
    const persisted = JSON.parse(yield* fs.readFileString(config.settingsPath));
    assert.deepEqual(
      persisted.providerModelPreferences[provider],
      settings.providerModelPreferences?.[provider],
    );
  }).pipe(
    Effect.provide(
      makeServerSettingsLayer().pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);
