import type * as Redacted from "effect/Redacted";
import { LEGACY_WORDS_TRANSITION_ENABLED } from "@t3tools/contracts/transcriptionWords";
import { mergeLegacySpeechWords } from "@t3tools/shared/serverSettings";
import { migrateLegacyModelPreferences } from "@t3tools/shared/model"; // SCIENT-FORK
/** External settings edits require scoped directory watches and serialized persistence.
 * @module ServerSettings
 */
import {
  DEFAULT_SERVER_SETTINGS,
  keepUnknownOverrideKeys,
  ProjectSettingsOverrides,
  resolveProviderInstanceEnabled,
  ResponseStreamingMode,
  ServerSettings,
  ServerSettingsError,
  type ServerSettingsPatch,
  globalIdleCompaction,
  withIdleCompaction,
} from "@t3tools/contracts/settings";
import type { AccountId } from "@t3tools/contracts/scient/accounts";
import { SettingsSecretValue, isSecretReference } from "@t3tools/contracts/settingsSecretValue";
import type { McpServerName, McpServerProjectOverride } from "@t3tools/contracts/agentTools";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProjectScript } from "@t3tools/contracts/project";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import {
  type ProviderInstanceConfig,
  type ProviderInstanceMutation,
  defaultInstanceIdForDriver,
  isProviderDriverKind,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import type { ManagedPolicySummary } from "@t3tools/contracts/managedPolicy";
import type { SecretReference } from "@t3tools/contracts/secretReference";
import * as Cache from "effect/Cache";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Equal from "effect/Equal";
import * as Effect from "effect/Effect";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Predicate from "effect/Predicate";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import * as Semaphore from "effect/Semaphore";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import type { LegacySpeechProvider } from "./speech/LegacySpeechKeys.ts";
// SCIENT-FORK:START — agent feedback and the MCP gateway stay off in Scient.
import { SCIENT_MCP_GATEWAY_ENABLED } from "./scient/ScientMcpGatewayGate.ts";
import { withScientAgentFeedbackOff } from "./scient/ScientAgentFeedbackGate.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — scoped native hints and authoritative settings metadata fallback.
import {
  SettingsDirectoryWatch,
  SettingsFileMetadata,
  acquireSettingsMetadataChanges,
} from "./settingsDirectoryWatch.ts";
// SCIENT-FORK:END
import { redactConfiguredUrl } from "@t3tools/shared/httpObservability";
import { resolveSymlinkTarget } from "@t3tools/shared/symlink";
import { isAgentMcpServerOff } from "@t3tools/shared/agentTools";
import * as ServerConfig from "./config.ts";
import { type DeepPartial, deepMerge } from "@t3tools/shared/Struct";
import { fromJsonStringPretty, fromLenientJson } from "@t3tools/shared/schemaJson";
import {
  applyServerSettingsPatch,
  setProjectMcpServer,
  deriveLegacyProjectOverrides,
  isModelSelectionProviderEnabled,
} from "@t3tools/shared/serverSettings";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import * as ManagedPolicy from "./policy/ManagedPolicy.ts";
import { secretProviderDefinitions } from "./secrets/secretProviderDefinitions.ts";
// SCIENT-FORK:START
import { applyMcpServersPrecondition } from "./scient/extensions/mcpServersPrecondition.ts";
import {
  applyThreadSectionsPrecondition,
  withDeletedSections,
} from "./scient/threadSections/settingsPrecondition.ts";
import {
  makeThreadSectionSettingsGate,
  type WithThreadSectionCatalog,
} from "./scient/threadSections/settingsGate.ts";
// SCIENT-FORK:END
import {
  CODEX_SUBSCRIPTION_SHARING_UNAVAILABLE,
  newlyRequestedCodexSubscriptionSharing,
} from "./scient/providerLifecycle/codexSubscriptionSharingPolicy.ts";
import { makeCustomModelReasoning } from "./customModelReasoning.ts";
// SCIENT-FORK:START — Scient Accounts: encrypt only Custom models credentials through the shared vault.
import {
  AccountsSecretStore,
  layer as accountsSecretStoreLayer,
} from "./scient/accounts/AccountsSecretStore.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — Scient Accounts: keep a removed agent's keys before its secrets are deleted.
import { type RemovedAgentKeeper, removedAgentIds } from "./scient/accounts/removedAgentKeys.ts";
// SCIENT-FORK:END
import { resolveCustomModelKey, withCustomModelKeyHints } from "./customModels.ts";
// SCIENT-FORK:START — custom-model methods and text-generation fallback
import {
  customModelsTestMethods,
  fallbackTextGenerationProvider,
  makeCustomModelSettingsMethods,
  ScientServerSettings,
  withCommittedKeyVersions,
} from "./scientServerSettings.ts";
// SCIENT-FORK:END
import {
  readSecretFieldValues,
  sourceControlHostSecretName,
} from "./sourceControl/sourceControlHostSecrets.ts";
import {
  forgetMissingMcpServerSecrets,
  materializeMcpServerSecrets,
  mcpServerSecretNames,
  planMcpServerSecrets,
  redactMcpServerSecrets,
} from "./mcpServerSecrets.ts";

import {
  mapSettingsSecrets,
  mapSettingsSecretValues,
  withoutRemovedSecretProviderReferences,
  withoutRedirectedSecrets,
  SECRET_REDACTED,
  type SettingsSecret,
} from "./settingsSecrets.ts";

export {
  resolveReviewGuideModelSelection,
  resolveSourceControlWriterModelSelection,
} from "@t3tools/shared/serverSettings";

const encodeServerSettings = Schema.encodeEffect(ServerSettings);
const encodeSparseServerSettings = Schema.encodeUnknownEffect(ServerSettings);
const encodeServerSettingsJson = Schema.encodeUnknownEffect(fromJsonStringPretty(ServerSettings));
const encodeUnknownJson = Schema.encodeUnknownEffect(fromJsonStringPretty(Schema.Unknown));
const decodeServerSettings = Schema.decodeUnknownEffect(ServerSettings);

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

// Conflicting flags resolve to false to preserve user disables.
const foldProviderInstanceEnabledFlags = (settings: ServerSettings): ServerSettings => {
  let changed = false;
  const providerInstances: Record<string, ProviderInstanceConfig> = {};
  for (const [instanceId, instance] of Object.entries(settings.providerInstances)) {
    const config = instance.config;
    // Leave malformed flags for driver schema validation rather than silently repairing them.
    if (
      config === null ||
      typeof config !== "object" ||
      Array.isArray(config) ||
      typeof (config as { readonly enabled?: unknown }).enabled !== "boolean"
    ) {
      providerInstances[instanceId] = instance;
      continue;
    }
    const { enabled: configEnabled, ...restConfig } = config as Record<string, unknown> & {
      readonly enabled: boolean;
    };
    const resolved =
      instance.enabled === false || configEnabled === false
        ? false
        : (instance.enabled ?? configEnabled);
    changed = true;
    providerInstances[instanceId] = {
      ...instance,
      enabled: resolved,
      config: restConfig,
    } satisfies ProviderInstanceConfig;
  }
  if (!changed) {
    return settings;
  }
  return {
    ...settings,
    providerInstances: providerInstances as ServerSettings["providerInstances"],
  };
};

// Older builds named these providers "Cursor" and "Grok". The flag is saved with the next write,
// so the rename happens once and users can pick those names again.
function migrateProviderDisplayNames(settings: ServerSettings): ServerSettings {
  if (settings.providerDisplayNamesMigrated) return settings;
  const providerInstances = Object.fromEntries(
    Object.entries(settings.providerInstances).map(([instanceId, instance]) => [
      instanceId,
      (instance.driver === "cursor" && instance.displayName === "Cursor") ||
      (instance.driver === "grok" && instance.displayName === "Grok")
        ? {
            ...instance,
            displayName: PROVIDER_DISPLAY_NAMES[instance.driver] ?? instance.displayName,
          }
        : instance,
    ]),
  );
  return { ...settings, providerInstances, providerDisplayNamesMigrated: true };
}

const normalizeServerSettings = (
  settings: ServerSettings,
): Effect.Effect<ServerSettings, ServerSettingsError> =>
  encodeServerSettings(settings).pipe(
    Effect.flatMap(decodeServerSettings),
    Effect.map(foldProviderInstanceEnabledFlags),
    Effect.map((next) => withIdleCompaction(next, globalIdleCompaction(next))),
    Effect.map((next) => ({ ...next, ...deriveLegacyProjectOverrides(next) })),
    Effect.mapError(
      (cause) =>
        new ServerSettingsError({
          settingsPath: "<memory>",
          operation: "normalize",
          cause,
        }),
    ),
  );

export interface SettingsClient {
  readonly secretReferences: boolean;
  readonly httpUsageLimitSources?: boolean;
}

export function redactServerSettingsForClient(
  settings: ServerSettings,
  client: SettingsClient,
): ServerSettings {
  const redacted = mapSettingsSecrets(settings, (secret) =>
    secret.sensitive
      ? { value: "", redacted: secret.redacted || secret.value.length > 0 }
      : { value: secret.value, redacted: false },
  );
  // Older clients decode secret fields as strings and fail on a reference, so they see a saved secret.
  const shaped = client.secretReferences
    ? redacted
    : mapSettingsSecretValues(redacted, (value) =>
        isSecretReference(value) ? SECRET_REDACTED : value,
      );
  return redactMcpServerSecrets({
    ...shaped,
    legacyProjectSpeechWordWrites: {},
    // SCIENT-FORK: section Undo history stays on the server.
    threadSectionsDeleted: [],
    ...(LEGACY_WORDS_TRANSITION_ENABLED
      ? {}
      : {
          speechProjectCustomWords: [],
          legacySpeechWordsReceipts: [],
          projectSettingsOverrides: Object.fromEntries(
            Object.entries(shaped.projectSettingsOverrides).map(
              ([id, { speechProjectCustomWords: _legacy, ...entry }]) => [id, entry],
            ),
          ),
        }),
    observability: mapObservabilityUrls(shaped.observability, redactConfiguredUrl),
    secretProviders: withoutUnknownSecretProviderConfigs(shaped),
    // Older clients decode only "cliproxy" sources and reject the whole settings payload otherwise.
    usageLimitSources: client.httpUsageLimitSources
      ? shaped.usageLimitSources
      : Object.fromEntries(
          Object.entries(shaped.usageLimitSources).filter(
            ([, source]) => source.kind === "cliproxy",
          ),
        ),
  });
}

const mapObservabilityUrls = (
  observability: ServerSettings["observability"],
  f: (url: string, key: keyof ServerSettings["observability"]) => string,
): ServerSettings["observability"] => ({
  otlpTracesUrl: f(observability.otlpTracesUrl, "otlpTracesUrl"),
  otlpMetricsUrl: f(observability.otlpMetricsUrl, "otlpMetricsUrl"),
  otlpLogsUrl: f(observability.otlpLogsUrl, "otlpLogsUrl"),
});

/** A client shown a saved OTLP URL redacted can send that form back; it keeps the saved URL. */
function withEchoedObservabilityUrls(
  current: ServerSettings,
  next: ServerSettings,
): ServerSettings {
  return {
    ...next,
    observability: mapObservabilityUrls(next.observability, (url, key) => {
      const saved = current.observability[key];
      return url !== saved && url === redactConfiguredUrl(saved) ? saved : url;
    }),
  };
}

/** A client shown a reference as a saved secret sends that marker back; it keeps the reference. */
function withEchoedSecretReferences(current: ServerSettings, next: ServerSettings): ServerSettings {
  const references = new Map<string, SecretReference>();
  mapSettingsSecretValues(current, (value, secretName) => {
    if (isSecretReference(value)) references.set(secretName, value);
    return value;
  });
  if (references.size === 0) return next;
  return mapSettingsSecretValues(next, (value, secretName) =>
    value === SECRET_REDACTED ? (references.get(secretName) ?? value) : value,
  );
}

// A newer kind's config may hold credentials this build cannot recognize, so it never leaves the server.
function withoutUnknownSecretProviderConfigs(
  settings: ServerSettings,
): ServerSettings["secretProviders"] {
  return Object.fromEntries(
    Object.entries(settings.secretProviders).map(([id, entry]) => {
      if (secretProviderConfigGuards.has(entry.kind)) return [id, entry];
      const { config: _config, ...envelope } = entry;
      return [id, envelope];
    }),
  ) as ServerSettings["secretProviders"];
}

export function applyProviderInstanceMutation(
  settings: ServerSettings,
  mutation: ProviderInstanceMutation,
): ServerSettings {
  const providerInstances = { ...settings.providerInstances };
  if (mutation.operation === "upsert" || mutation.operation === "create") {
    providerInstances[mutation.instanceId] = mutation.instance;
    return { ...settings, providerInstances };
  }
  const driver = providerInstances[mutation.instanceId]?.driver;
  delete providerInstances[mutation.instanceId];
  // Resetting a built-in default keeps its per-project switches; a custom id may be reused.
  if (driver === undefined || mutation.instanceId === defaultInstanceIdForDriver(driver)) {
    return { ...settings, providerInstances };
  }
  // A new instance given the same id must not inherit anything that named the removed one.
  const names = (selection: ModelSelection | null | undefined) =>
    selection?.instanceId === mutation.instanceId;
  const projectSettingsOverrides = { ...settings.projectSettingsOverrides };
  for (const [projectId, entry] of Object.entries(settings.projectSettingsOverrides)) {
    if (entry === undefined) continue;
    const next = { ...entry };
    if (next.providerInstances?.[mutation.instanceId] !== undefined) {
      const { [mutation.instanceId]: _removed, ...others } = next.providerInstances;
      next.providerInstances = others;
    }
    for (const key of PROJECT_MODEL_SELECTION_KEYS) {
      if (names(next[key])) delete next[key];
    }
    projectSettingsOverrides[ProjectId.make(projectId)] = next;
  }
  const { [mutation.instanceId]: _preferences, ...providerModelPreferences } =
    settings.providerModelPreferences ?? {};
  const cleared = Object.fromEntries(
    NULLABLE_MODEL_SELECTION_KEYS.flatMap((key) => (names(settings[key]) ? [[key, null]] : [])),
  );
  return {
    ...settings,
    ...cleared,
    providerInstances,
    projectSettingsOverrides,
    favorites:
      settings.favorites?.filter((favorite) => favorite.provider !== mutation.instanceId) ?? null,
    providerModelPreferences:
      settings.providerModelPreferences === null ? null : providerModelPreferences,
    textGenerationModelSelection: names(settings.textGenerationModelSelection)
      ? DEFAULT_SERVER_SETTINGS.textGenerationModelSelection
      : settings.textGenerationModelSelection,
  };
}

const NULLABLE_MODEL_SELECTION_KEYS = [
  "defaultModelSelection",
  "fallbackModelSelection",
  "sourceControlWriterModelSelection",
  "reviewGuideModelSelection",
  "speechPostProcessingModelSelection",
  // SCIENT-FORK: Scient's recording correction model is cleared like T3's model settings.
  "recordingCorrectionModelSelection",
] as const satisfies ReadonlyArray<keyof ServerSettings>;

const PROJECT_MODEL_SELECTION_KEYS = [
  "defaultModelSelection",
  "textGenerationModelSelection",
  "sourceControlWriterModelSelection",
  "reviewGuideModelSelection",
] as const satisfies ReadonlyArray<keyof ProjectSettingsOverrides>;

// SCIENT-FORK:START — the providers a provider update leaves: its patch, then its mutation.
function providerInstancesAfterMutation(
  current: ServerSettings,
  patch: ServerSettingsPatch,
  mutation: ProviderInstanceMutation,
): ServerSettings["providerInstances"] {
  return applyProviderInstanceMutation(
    { ...current, providerInstances: patch.providerInstances ?? current.providerInstances },
    mutation,
  ).providerInstances;
}
// SCIENT-FORK:END

// SCIENT-FORK: section and MCP server edits apply only to what they were based on. `seen` is
// `current` as clients read it.
const translateEdit = (
  current: ServerSettings,
  seen: ServerSettings,
  patch: ServerSettingsPatch,
  settingsPath: string,
) =>
  applyMcpServersPrecondition(
    seen,
    applyThreadSectionsPrecondition(seen, patch),
    settingsPath,
  ).pipe(
    Effect.flatMap((applicable) =>
      translateLegacyProviderSettingsPatch(current, applicable, settingsPath),
    ),
  );

const secretProviderConfigGuards = new Map(
  secretProviderDefinitions.definitions.map((definition) => [
    definition.kind as string,
    Schema.is(definition.configSchema),
  ]),
);

// Rejects a kind this server has not loaded rather than storing a config it cannot check.
function ensureSecretProviderWritesAllowed(
  patch: ServerSettingsPatch,
  settingsPath: string,
): Effect.Effect<void, ServerSettingsError> {
  for (const [id, entry] of Object.entries(patch.secretProviders ?? {})) {
    if (entry === null) continue;
    const isConfig = secretProviderConfigGuards.get(entry.kind);
    const problem =
      isConfig === undefined
        ? `Unsupported secret provider kind: ${entry.kind}.`
        : isConfig(entry.config)
          ? undefined
          : `Invalid ${entry.kind} config for secret provider ${id}.`;
    if (problem !== undefined) {
      return Effect.fail(
        new ServerSettingsError({
          settingsPath,
          operation: "write-secret-provider",
          cause: new Error(problem),
        }),
      );
    }
  }
  return Effect.void;
}

function ensureProviderInstanceMutationAllowed(
  settings: ServerSettings,
  mutation: ProviderInstanceMutation,
  settingsPath: string,
): Effect.Effect<void, ServerSettingsError> {
  if (
    mutation.operation === "create" &&
    Object.hasOwn(settings.providerInstances, mutation.instanceId)
  ) {
    return Effect.fail(
      new ServerSettingsError({
        settingsPath,
        operation: "create-provider-instance",
        providerInstanceId: mutation.instanceId,
      }),
    );
  }
  return Effect.void;
}

// SCIENT-FORK:START — a `null` patch entry keeps keys released clients cannot see; deletion
// removes the whole entry.
function withoutProjectSettingsOverrides(
  settings: ServerSettings,
  projectIds: ReadonlyArray<ProjectId>,
): ServerSettings {
  const projectSettingsOverrides = { ...settings.projectSettingsOverrides };
  for (const projectId of projectIds) delete projectSettingsOverrides[projectId];
  return { ...settings, projectSettingsOverrides };
}
// SCIENT-FORK:END
/** Applies an updater to one project's overrides without replacing concurrent changes. */
function applyProjectSettingsOverridesUpdate(
  settings: ServerSettings,
  projectId: ProjectId,
  update: (current: ProjectSettingsOverrides | undefined) => ProjectSettingsOverrides,
): ServerSettings {
  return {
    ...settings,
    projectSettingsOverrides: {
      ...settings.projectSettingsOverrides,
      [projectId]: update(settings.projectSettingsOverrides[projectId]),
    },
  };
}

export class ServerSettingsService extends Context.Service<
  ServerSettingsService,
  {
    readonly start: Effect.Effect<void, ServerSettingsError>;

    readonly ready: Effect.Effect<void, ServerSettingsError>;

    /** The administrator's policy as clients see it; absent when unmanaged. */
    readonly managedPolicy?: ManagedPolicySummary | undefined;
    /** SCIENT-FORK: the production connector runtime owns sign-in (Decision A). */
    readonly mcpGatewayDisabled?: boolean;

    readonly replaceLegacySpeechReference?: (
      provider: LegacySpeechProvider,
      next: SettingsSecretValue,
    ) => Effect.Effect<ServerSettings, ServerSettingsError>;
    readonly commitLegacySpeechTransfer?: (
      provider: LegacySpeechProvider,
      expected: SettingsSecretValue,
      accountId: AccountId,
    ) => Effect.Effect<ServerSettings, ServerSettingsError>;
    readonly resolveSpeechCustomModelKey?: (
      connectionId: string,
      origin: string,
    ) => Effect.Effect<
      { name: string; token: Redacted.Redacted<string> } | undefined,
      ServerSettingsError
    >;
    readonly getSettings: Effect.Effect<ServerSettings, ServerSettingsError>;
    // SCIENT-FORK: Intel Antigravity instances must resume with their original transport.
    readonly hasLegacyAntigravityHistory: (
      instanceId: ProviderInstanceId,
    ) => Effect.Effect<boolean, ServerSettingsError>;

    readonly updateSettings: (
      patch: ServerSettingsPatch,
      guard?: (current: ServerSettings) => boolean,
    ) => Effect.Effect<ServerSettings, ServerSettingsError>;

    // SCIENT-FORK: serialize thread filing with catalog edits from clients and agents.
    readonly withThreadSectionCatalog: WithThreadSectionCatalog;

    readonly updateProviderInstance: (
      mutation: ProviderInstanceMutation,
      patch?: ServerSettingsPatch,
    ) => Effect.Effect<ServerSettings, ServerSettingsError>;

    /** One MCP server in a project's overrides, set on the latest settings so no other change is lost. */
    readonly updateProjectMcpServer: (
      projectId: ProjectId,
      name: McpServerName,
      server: McpServerProjectOverride | null,
    ) => Effect.Effect<ServerSettings, ServerSettingsError>;

    /** Updates one project's overrides on the latest settings so no other change is lost. */
    readonly updateProjectSettingsOverrides: (
      projectId: ProjectId,
      update: (current: ProjectSettingsOverrides | undefined) => ProjectSettingsOverrides,
      patch?: ProjectSettingsOverrides,
    ) => Effect.Effect<ServerSettings, ServerSettingsError>;

    // SCIENT-FORK:START — provider revocation can read current unresolved settings without trusting an older emission.
    /** `requireDecoded` fails where reads give defaults or leave out an instance with a bad key. */
    readonly withSettingsSnapshot: <A, E, R>(
      use: (settings: ServerSettings) => Effect.Effect<A, E, R>,
      options?: { readonly requireDecoded?: boolean; readonly allowUnresolvedSecrets?: boolean },
    ) => Effect.Effect<A, E | ServerSettingsError, R>;
    // SCIENT-FORK:END

    // SCIENT-FORK:START — Scient Accounts: keep a removed agent's keys before its secrets are deleted.
    readonly setRemovedAgentKeeper?: (keeper: RemovedAgentKeeper) => Effect.Effect<void>;
    /**
     * Changes one provider variable to what `next` returns for its current value, in the same
     * write that reads it; `undefined` leaves it. False when the variable or agent is gone.
     */
    readonly updateProviderVariable?: (
      instanceId: ProviderInstanceId,
      name: string,
      next: (
        value: NonNullable<ProviderInstanceConfig["environment"]>[number]["value"],
      ) => string | undefined,
    ) => Effect.Effect<boolean, ServerSettingsError>;
    // SCIENT-FORK:END

    readonly streamChanges: Stream.Stream<ServerSettings>;

    /** Subscribe before reading a snapshot to retain changes before lazy stream startup. */
    readonly subscribeChanges: Effect.Effect<Stream.Stream<ServerSettings>, never, Scope.Scope>;
  }
>()("t3/serverSettings/ServerSettingsService") {
  static readonly layerTest = (
    overrides: DeepPartial<ServerSettings> = {},
    managedPolicy?: ManagedPolicySummary,
  ) => layerTest(overrides, managedPolicy);
}

const replaceLegacySpeechReference = (
  current: ServerSettings,
  provider: LegacySpeechProvider,
  next: SettingsSecretValue,
): ServerSettings => {
  const legacySpeechAccountIds = { ...current.legacySpeechAccountIds };
  delete legacySpeechAccountIds[provider];
  return {
    ...current,
    legacySpeechAccountIds,
    cloudSpeechCredentials: { ...current.cloudSpeechCredentials, [provider]: next },
  };
};

const transferLegacySpeechSettings = (
  settingsPath: string,
  stored: ServerSettings,
  effective: ServerSettings,
  provider: LegacySpeechProvider,
  expected: SettingsSecretValue,
  accountId: AccountId,
): Effect.Effect<ServerSettings, ServerSettingsError> =>
  Schema.toEquivalence(SettingsSecretValue)(effective.cloudSpeechCredentials[provider], expected)
    ? Effect.succeed({
        ...stored,
        legacySpeechAccountIds: { ...stored.legacySpeechAccountIds, [provider]: accountId },
        cloudSpeechCredentials: { ...stored.cloudSpeechCredentials, [provider]: "" },
      })
    : Effect.fail(
        new ServerSettingsError({
          settingsPath,
          operation: "normalize",
          cause: new Error("The legacy speech key changed during transfer."),
        }),
      );

const makeTest = Effect.fn("serverSettings.makeTest")(function* (
  overrides: DeepPartial<ServerSettings> = {},
  managedPolicy?: ManagedPolicySummary,
) {
  const { automaticGitFetchInterval, providerHealthRefreshInterval, ...overridesForMerge } =
    overrides;
  const merged = deepMerge(DEFAULT_SERVER_SETTINGS, overridesForMerge);
  const initialSettings = yield* normalizeServerSettings({
    ...merged,
    ...(automaticGitFetchInterval !== undefined
      ? { automaticGitFetchInterval: automaticGitFetchInterval as Duration.Duration }
      : {}),
    ...(providerHealthRefreshInterval !== undefined
      ? { providerHealthRefreshInterval: providerHealthRefreshInterval as Duration.Duration }
      : {}),
  });
  const currentSettingsRef = yield* Ref.make<ServerSettings>(initialSettings);
  const changesPubSub = yield* PubSub.unbounded<ServerSettings>();
  const writeSemaphore = yield* Semaphore.make(1);
  // SCIENT-FORK: serialize thread filing with catalog edits.
  const sectionSettings = yield* makeThreadSectionSettingsGate();
  // SCIENT-FORK:START — agent feedback reads as off, as in the live service.
  const toTestEffective = (settings: ServerSettings) =>
    withScientAgentFeedbackOff(resolveTextGenerationProvider(settings));
  const getSettings = Ref.get(currentSettingsRef).pipe(Effect.map(toTestEffective));
  // SCIENT-FORK:END

  const updateTestSettings = (
    update: (current: ServerSettings) => Effect.Effect<ServerSettings, ServerSettingsError>,
    guard?: (current: ServerSettings) => boolean,
  ): Effect.Effect<ServerSettings, ServerSettingsError> =>
    writeSemaphore.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* Ref.get(currentSettingsRef);
        if (guard && !guard(current)) return toTestEffective(current);
        return yield* update(current).pipe(
          Effect.flatMap(normalizeServerSettings),
          Effect.tap((nextSettings) => Ref.set(currentSettingsRef, nextSettings)),
          Effect.map(toTestEffective),
          Effect.tap((resolved) => PubSub.publish(changesPubSub, resolved)),
        );
      }),
    );

  // SCIENT-FORK:START — Scient's settings capabilities share the snapshot and writer.
  const scient = ScientServerSettings.of({
    ...customModelsTestMethods,
    committedCustomModels: () => Ref.getUnsafe(currentSettingsRef).customModels,
    readLibraryKeys: getSettings.pipe(Effect.map(({ scientSources }) => scientSources.keys)),
    removeProjectSettingsOverrides: Effect.fn("serverSettings.removeProjectSettingsOverrides")(
      (projectIds: ReadonlyArray<ProjectId>) =>
        updateTestSettings((currentSettings) =>
          Effect.succeed(withoutProjectSettingsOverrides(currentSettings, projectIds)),
        ),
    ),
  });
  // SCIENT-FORK:END

  const updateSettings = (
    patch: ServerSettingsPatch,
    deletedSections?: ServerSettings["threadSectionsDeleted"],
    guard?: (current: ServerSettings) => boolean,
  ) =>
    updateTestSettings(
      (currentSettings) =>
        translateEdit(currentSettings, currentSettings, patch, "test settings").pipe(
          Effect.map((translatedPatch) =>
            withDeletedSections(
              applyServerSettingsPatch(currentSettings, translatedPatch),
              translatedPatch,
              deletedSections,
            ),
          ),
        ),
      guard,
    );

  const service = {
    managedPolicy,
    start: Effect.void,
    ready: Effect.void,
    replaceLegacySpeechReference: (provider, next) =>
      updateTestSettings((current) =>
        Effect.succeed(replaceLegacySpeechReference(current, provider, next)),
      ),
    commitLegacySpeechTransfer: (provider, expected, accountId) =>
      updateTestSettings((current) =>
        transferLegacySpeechSettings(
          "test settings",
          current,
          current,
          provider,
          expected,
          accountId,
        ),
      ),
    getSettings,
    hasLegacyAntigravityHistory: () => Effect.succeed(false),
    // SCIENT-FORK:START — catalog settings and membership use the same gate.
    withThreadSectionCatalog: sectionSettings.withCatalog(getSettings, updateSettings),
    updateSettings: (patch, guard) =>
      sectionSettings.write(patch, updateSettings(patch, undefined, guard)),
    // SCIENT-FORK:END
    updateProviderInstance: (mutation, patch = {}) =>
      sectionSettings.write(
        patch,
        updateTestSettings((currentSettings) =>
          Effect.gen(function* () {
            yield* ensureProviderInstanceMutationAllowed(
              currentSettings,
              mutation,
              "test settings",
            );
            const translatedPatch = yield* translateEdit(
              currentSettings,
              currentSettings,
              patch,
              "test settings",
            );
            // SCIENT-FORK: as the live layer.
            const patched = applyServerSettingsPatch(
              currentSettings,
              translatedPatch,
              providerInstancesAfterMutation(currentSettings, translatedPatch, mutation),
            );
            return applyProviderInstanceMutation(patched, mutation);
          }),
        ),
      ),
    updateProjectMcpServer: (projectId, name, server) =>
      updateTestSettings((currentSettings) =>
        Effect.succeed(setProjectMcpServer(currentSettings, projectId, name, server)),
      ),
    updateProjectSettingsOverrides: (projectId, update) =>
      updateTestSettings((currentSettings) =>
        Effect.succeed(applyProjectSettingsOverridesUpdate(currentSettings, projectId, update)),
      ),
    withSettingsSnapshot: (use) =>
      writeSemaphore.withPermits(1)(getSettings.pipe(Effect.flatMap(use))),
    get streamChanges() {
      return Stream.fromPubSub(changesPubSub);
    },
    get subscribeChanges() {
      return PubSub.subscribe(changesPubSub).pipe(
        Effect.map((subscription) => Stream.fromSubscription(subscription)),
      );
    },
  } satisfies ServerSettingsService["Service"];
  // SCIENT-FORK:START — Scient's settings capabilities come from the same build.
  return Context.make(ServerSettingsService, service).pipe(
    Context.add(ScientServerSettings, scient),
  );
  // SCIENT-FORK:END
});

/** Test settings; `managedPolicy` only tells consumers a policy applies, it does not lock values. */
export const layerTest = (
  overrides: DeepPartial<ServerSettings> = {},
  managedPolicy?: ManagedPolicySummary,
) => Layer.effectContext(makeTest(overrides, managedPolicy)); // SCIENT-FORK: and ScientServerSettings

// Accept retired token delivery only on load so one old value cannot reset all settings.
const PersistedResponseStreamingMode = Schema.Union([
  ResponseStreamingMode,
  Schema.Literal("token"),
]).pipe(
  Schema.decodeTo(
    ResponseStreamingMode,
    SchemaTransformation.transform({
      decode: (mode) => (mode === "token" ? "paragraph" : mode),
      encode: (mode) => mode,
    }),
  ),
);
const PersistedServerSettings = Schema.Struct({
  ...ServerSettings.fields,
  responseStreamingMode: PersistedResponseStreamingMode.pipe(
    Schema.withDecodingDefault(Effect.succeed("paragraph" as const)),
  ),
  projectSettingsOverrides: Schema.Record(
    ProjectId,
    keepUnknownOverrideKeys(
      Schema.Struct({
        ...ProjectSettingsOverrides.fields,
        responseStreamingMode: Schema.optionalKey(PersistedResponseStreamingMode),
      }),
    ),
  ).pipe(Schema.withDecodingDefault(Effect.succeed({}))),
});
// Parse first and decode second, so a managed policy can fill its defaults in between.
const decodeSettingsFileJsonExit = Schema.decodeUnknownExit(fromLenientJson(Schema.Unknown));
const decodePersistedServerSettingsExit = Schema.decodeUnknownExit(PersistedServerSettings);
const decodeProviderInstanceIdExit = Schema.decodeUnknownExit(ProviderInstanceId);

/**
 * The settings on disk with the managed policy laid over them, read without the service: no
 * database, no write, no legacy migration. Only a missing file is a first run and reads as the
 * defaults. A file that exists but cannot be read or decoded may hold an opt-out, so it reads with
 * opt-in behaviour off.
 */
export const readServerSettingsFromDisk = Effect.gen(function* () {
  const { settingsPath } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const { settings: managed } = yield* ManagedPolicy.ManagedPolicy;
  const settings = yield* fs.readFileString(settingsPath).pipe(
    Effect.map((raw) => decodeSettingsFile(raw, managed).settings),
    Effect.catch((error) =>
      Effect.succeed(
        error.reason._tag === "NotFound" ? managed.defaults : unreadableSettings(managed),
      ),
    ),
  );
  // SCIENT-FORK: Scient keeps agent feedback off after applying policy.
  return withScientAgentFeedbackOff(managed.applyLocks(settings));
}).pipe(Effect.withSpan("ServerSettings.readServerSettingsFromDisk"));

type ServerSettingsFileReport =
  | { readonly _tag: "Unreadable"; readonly settingsPath: string; readonly reason: string }
  | { readonly _tag: "Rejected"; readonly settingsPath: string; readonly reason: string }
  | {
      readonly _tag: "SkippedProviderInstances";
      readonly settingsPath: string;
      readonly skippedProviderInstanceIds: ReadonlyArray<string>;
    };

/** Report read errors, rejected settings and skipped provider instances. A missing file is normal. */
export const readServerSettingsFileReport = Effect.gen(function* () {
  const { settingsPath } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const { settings: managed } = yield* ManagedPolicy.ManagedPolicy;
  const raw = yield* Effect.result(fs.readFileString(settingsPath));
  if (raw._tag === "Failure") {
    const reason = raw.failure.reason._tag;
    if (reason === "NotFound") return Option.none<ServerSettingsFileReport>();
    return Option.some<ServerSettingsFileReport>({ _tag: "Unreadable", settingsPath, reason });
  }
  const { failure, skippedProviderInstances } = decodeSettingsFile(raw.success, managed);
  if (failure !== undefined) {
    const squashed = Cause.squash(failure);
    return Option.some<ServerSettingsFileReport>({
      _tag: "Rejected",
      settingsPath,
      reason: squashed instanceof Error ? squashed.message : String(squashed),
    });
  }
  if (skippedProviderInstances.ids.length > 0) {
    return Option.some<ServerSettingsFileReport>({
      _tag: "SkippedProviderInstances",
      settingsPath,
      skippedProviderInstanceIds: skippedProviderInstances.ids,
    });
  }
  return Option.none<ServerSettingsFileReport>();
}).pipe(Effect.withSpan("ServerSettings.readServerSettingsFileReport"));
const LegacyProviderSettingsJson = fromLenientJson(
  Schema.Struct({
    providers: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
    bitbucket: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
    github: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  }),
);
const decodeLegacyProviderSettingsJsonExit = Schema.decodeUnknownExit(LegacyProviderSettingsJson);
const isLegacyProviderConfig = Schema.is(Schema.Record(Schema.String, Schema.Unknown));

/**
 * An MCP server written the way other agents' configs and server docs write one, as
 * `{command, args, env}` or `{url, headers, oauth}`, read as T3's shape. Headers (often a login)
 * and the OAuth client secret read as sensitive: clients see them redacted, and saving the
 * redacted entry moves the value to the secret store.
 */
function readMcpServerSnippet(entry: unknown): unknown {
  if (!Predicate.isObject(entry) || "transport" in entry) return entry;
  const variables = (values: unknown, sensitive?: true) =>
    Predicate.isObject(values)
      ? Object.entries(values).map(([name, value]) => ({
          name,
          value,
          ...(sensitive && { sensitive }),
        }))
      : values;
  // Other agents' configs write `disabled`; an explicit `enabled` still wins.
  const enabled =
    "enabled" in entry
      ? { enabled: entry.enabled }
      : entry.disabled === true
        ? { enabled: false }
        : {};
  if (typeof entry.command === "string") {
    const { args, env } = entry;
    const transport = { type: "stdio", command: entry.command, args, env: variables(env) };
    return { ...enabled, transport: withoutUndefined(transport) };
  }
  // Google's docs and some editors write `serverUrl`.
  const url = typeof entry.url === "string" ? entry.url : entry.serverUrl;
  if (typeof url === "string") {
    const { oauth } = entry;
    const transport = {
      type: "http",
      url,
      headers: variables(entry.headers, true),
      oauth:
        Predicate.isObject(oauth) && typeof oauth.clientSecret === "string"
          ? { ...oauth, clientSecret: { value: oauth.clientSecret, sensitive: true } }
          : oauth,
    };
    return { ...enabled, transport: withoutUndefined(transport) };
  }
  return entry;
}

const withoutUndefined = (value: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined));

function readMcpServerSnippets(file: unknown): unknown {
  if (!Predicate.isObject(file)) return file;
  const servers = (value: unknown) =>
    Predicate.isObject(value)
      ? Object.fromEntries(
          Object.entries(value).map(([name, entry]) => [name, readMcpServerSnippet(entry)]),
        )
      : value;
  const projects = file.projectSettingsOverrides;
  return withoutUndefined({
    ...file,
    mcpServers: servers(file.mcpServers),
    projectSettingsOverrides: Predicate.isObject(projects)
      ? Object.fromEntries(
          Object.entries(projects).map(([id, overrides]) => [
            id,
            Predicate.isObject(overrides) && overrides.mcpServers !== undefined
              ? { ...overrides, mcpServers: servers(overrides.mcpServers) }
              : overrides,
          ]),
        )
      : projects,
  });
}

const PROVIDER_INSTANCE_MAP_KEYS = [
  "providerInstances",
  "providerModelPreferences",
  "textGenerators",
] as const;
type ProviderInstanceMapKey = (typeof PROVIDER_INSTANCE_MAP_KEYS)[number];
type SkippedRawEntries = ReadonlyArray<readonly [string, unknown]>;

interface SkippedProviderInstances {
  readonly ids: ReadonlyArray<string>;
  readonly topLevel: ReadonlyArray<readonly [ProviderInstanceMapKey, SkippedRawEntries]>;
  readonly projectProviderInstances: ReadonlyArray<readonly [string, SkippedRawEntries]>;
}

const EMPTY_SKIPPED_PROVIDER_INSTANCES: SkippedProviderInstances = {
  ids: [],
  topLevel: [],
  projectProviderInstances: [],
};

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  Predicate.isObject(value) && !Array.isArray(value);

function filterValidProviderInstanceKeys(
  record: unknown,
  skippedIds: Set<string>,
): { readonly value: unknown; readonly skipped: SkippedRawEntries } {
  if (!isPlainRecord(record)) return { value: record, skipped: [] };
  const kept: Array<readonly [string, unknown]> = [];
  const skipped: Array<readonly [string, unknown]> = [];
  for (const entry of Object.entries(record)) {
    if (Exit.isSuccess(decodeProviderInstanceIdExit(entry[0]))) {
      kept.push(entry);
    } else {
      skippedIds.add(entry[0]);
      skipped.push(entry);
    }
  }
  return skipped.length === 0
    ? { value: record, skipped: [] }
    : { value: Object.fromEntries(kept), skipped };
}

/** Drops invalid `ProviderInstanceId` keys so one bad entry does not discard the whole file. */
function skipInvalidProviderInstances(file: unknown): {
  readonly file: unknown;
  readonly skipped: SkippedProviderInstances;
} {
  if (!isPlainRecord(file)) return { file, skipped: EMPTY_SKIPPED_PROVIDER_INSTANCES };
  const skippedIds = new Set<string>();
  const topLevel: Array<readonly [ProviderInstanceMapKey, SkippedRawEntries]> = [];
  const nextFile: Record<string, unknown> = { ...file };
  for (const key of PROVIDER_INSTANCE_MAP_KEYS) {
    const filtered = filterValidProviderInstanceKeys(file[key], skippedIds);
    if (filtered.skipped.length > 0) {
      nextFile[key] = filtered.value;
      topLevel.push([key, filtered.skipped]);
    }
  }
  const projectProviderInstances: Array<readonly [string, SkippedRawEntries]> = [];
  if (isPlainRecord(file.projectSettingsOverrides)) {
    const nextProjects = Object.fromEntries(
      Object.entries(file.projectSettingsOverrides).map(([projectId, overrides]) => {
        if (!isPlainRecord(overrides)) return [projectId, overrides];
        const filtered = filterValidProviderInstanceKeys(overrides.providerInstances, skippedIds);
        if (filtered.skipped.length === 0) return [projectId, overrides];
        projectProviderInstances.push([projectId, filtered.skipped]);
        return [projectId, { ...overrides, providerInstances: filtered.value }];
      }),
    );
    if (projectProviderInstances.length > 0) nextFile.projectSettingsOverrides = nextProjects;
  }
  if (skippedIds.size === 0) return { file, skipped: EMPTY_SKIPPED_PROVIDER_INSTANCES };
  return {
    file: nextFile,
    skipped: { ids: [...skippedIds], topLevel, projectProviderInstances },
  };
}

function mergeSkippedEntries(
  existing: unknown,
  skipped: SkippedRawEntries,
): Record<string, unknown> {
  const base = isPlainRecord(existing) ? existing : {};
  return Object.fromEntries([
    ...Object.entries(base),
    ...skipped.filter(([id]) => !Object.hasOwn(base, id)),
  ]);
}

/** Re-attaches skipped raw entries on write so migrations and saves do not erase them. */
function restoreSkippedProviderInstances(
  encoded: unknown,
  skipped: SkippedProviderInstances,
): unknown {
  if (skipped.ids.length === 0 || !isPlainRecord(encoded)) return encoded;
  const next: Record<string, unknown> = { ...encoded };
  for (const [key, entries] of skipped.topLevel) {
    next[key] = mergeSkippedEntries(next[key], entries);
  }
  if (skipped.projectProviderInstances.length > 0) {
    const mergedProjects = new Map<string, unknown>(
      Object.entries(
        isPlainRecord(next.projectSettingsOverrides) ? next.projectSettingsOverrides : {},
      ),
    );
    for (const [projectId, entries] of skipped.projectProviderInstances) {
      const existing = mergedProjects.get(projectId);
      const overrides = isPlainRecord(existing) ? existing : {};
      mergedProjects.set(projectId, {
        ...overrides,
        providerInstances: mergeSkippedEntries(overrides.providerInstances, entries),
      });
    }
    next.projectSettingsOverrides = Object.fromEntries(mergedProjects);
  }
  return next;
}

/** Drivers read `config.binaryPath` only, so one written beside `driver` moves into `config`. */
function readInstanceBinaryPaths(file: unknown): unknown {
  if (!Predicate.isObject(file) || !Predicate.isObject(file.providerInstances)) return file;
  const providerInstances = Object.fromEntries(
    Object.entries(file.providerInstances).map(([id, instance]) => {
      if (!Predicate.isObject(instance) || typeof instance.binaryPath !== "string") {
        return [id, instance];
      }
      const { binaryPath, ...rest } = instance;
      const config = rest.config ?? {};
      if (!Predicate.isObject(config) || Array.isArray(config) || config.binaryPath !== undefined) {
        return [id, instance];
      }
      return [id, { ...rest, config: { ...config, binaryPath } }];
    }),
  );
  return { ...file, providerInstances };
}

/** The file may hold choices we cannot read, so opt-in behaviour stays off. */
const unreadableSettings = (
  managed: ManagedPolicy.ManagedPolicy["Service"]["settings"],
): ServerSettings => ({
  ...managed.defaults,
  continueThreadsAfterServerUpdate: false,
  usageHistoryRetentionDays: "unlimited",
  deleteOldToolCalls: false,
  requireConnectDeviceApproval: true,
  enablePreviewTunnel: false,
  enableAgentBrowserAccess: false,
  defaultRuntimeMode: "approval-required",
  sidebarAutoSettleAfterDays: null,
  sidebarAutoSettleOnMerge: false,
  promptSuggestionsEnabled: false,
  telemetryTier: "off",
});

/**
 * A settings file as the server reads it: its settings, or the defaults when the file or its
 * legacy fields are rejected, with the cause. Pure, so the CLI reads files as the server does.
 */
function decodeSettingsFile(
  raw: string,
  managed: ManagedPolicy.ManagedPolicy["Service"]["settings"],
) {
  const parsed = decodeSettingsFileJsonExit(raw);
  const sanitized = Exit.isFailure(parsed)
    ? parsed
    : Exit.succeed(skipInvalidProviderInstances(parsed.value));
  const decoded = Exit.isFailure(sanitized)
    ? sanitized
    : decodePersistedServerSettingsExit(
        managed.withDefaults(readInstanceBinaryPaths(readMcpServerSnippets(sanitized.value.file))),
      );
  const legacy = decodeLegacyProviderSettingsJsonExit(raw);
  const failure = Exit.isFailure(decoded)
    ? decoded.cause
    : Exit.isFailure(legacy)
      ? legacy.cause
      : undefined;
  const settings: ServerSettings =
    Exit.isSuccess(decoded) && failure === undefined ? decoded.value : unreadableSettings(managed);
  return {
    settings,
    legacy: Exit.isSuccess(legacy) ? legacy.value : undefined,
    failure,
    skippedProviderInstances:
      failure === undefined && Exit.isSuccess(sanitized)
        ? sanitized.value.skipped
        : EMPTY_SKIPPED_PROVIDER_INSTANCES,
  };
}

const LEGACY_BITBUCKET_SECRET_NAMES: Readonly<Record<string, string>> = {
  accessToken: "bitbucket-access-token",
  apiToken: "bitbucket-api-token",
};
const legacyGitHubTokenSecretName = (host: string) =>
  `github-token-${Buffer.from(host.trim().toLowerCase(), "utf8").toString("base64url")}`;

/**
 * Folds the retired `bitbucket` and `github` keys into `sourceControlHosts`. Current Bitbucket
 * settings and normalized GitHub host/token entries win. Returns adopted secrets to copy.
 */
function migrateLegacySourceControlSettings(
  settings: ServerSettings,
  legacy: {
    readonly bitbucket?: Readonly<Record<string, unknown>> | undefined;
    readonly github?: Readonly<Record<string, unknown>> | undefined;
  },
): {
  readonly settings: ServerSettings;
  readonly secretMoves: ReadonlyArray<{ readonly from: string; readonly to: string }>;
} {
  const sourceControlHosts = { ...settings.sourceControlHosts };
  const secretMoves: Array<{ readonly from: string; readonly to: string }> = [];
  if (legacy.bitbucket !== undefined && sourceControlHosts.bitbucket === undefined) {
    sourceControlHosts.bitbucket = legacy.bitbucket;
    for (const [field, from] of Object.entries(LEGACY_BITBUCKET_SECRET_NAMES)) {
      if (legacy.bitbucket[field] !== SECRET_REDACTED) continue;
      secretMoves.push({
        from,
        to: sourceControlHostSecretName({ kind: "bitbucket", field, serverHost: null }),
      });
    }
  }
  if (legacy.github !== undefined) {
    const currentGitHub = sourceControlHosts.github;
    const github = { ...legacy.github, ...currentGitHub };
    for (const field of ["hosts", "tokens"] as const) {
      const legacyEntries = legacy.github[field];
      const currentEntries = currentGitHub?.[field];
      if (
        !isLegacyProviderConfig(legacyEntries) ||
        (currentEntries !== undefined && !isLegacyProviderConfig(currentEntries))
      ) {
        continue;
      }
      const legacyHosts = Object.fromEntries(
        Object.entries(legacyEntries).map(([host, value]) => [host.trim().toLowerCase(), value]),
      );
      const currentHosts = Object.fromEntries(
        Object.entries(currentEntries ?? {}).map(([host, value]) => [
          host.trim().toLowerCase(),
          value,
        ]),
      );
      github[field] = { ...legacyHosts, ...currentHosts };
      if (field !== "tokens") continue;
      for (const [serverHost, value] of readSecretFieldValues(legacyHosts)) {
        if (
          serverHost === null ||
          Object.hasOwn(currentHosts, serverHost) ||
          value !== SECRET_REDACTED
        ) {
          continue;
        }
        secretMoves.push({
          from: legacyGitHubTokenSecretName(serverHost),
          to: sourceControlHostSecretName({ kind: "github", field: "tokens", serverHost }),
        });
      }
    }
    sourceControlHosts.github = github;
  }
  return { settings: { ...settings, sourceControlHosts }, secretMoves };
}

const HISTORY_RESTORED_DRIVERS: ReadonlySet<ProviderDriverKind> = new Set(
  ["cursor", "droid", "opencode"].map((driver) => ProviderDriverKind.make(driver)),
);

/** Explicit provider instances win over legacy blobs; drop blobs matching fresh defaults.
 * Retain history opt-in for default-off providers after removing the legacy map.
 * Prior use enables only slots without an explicit flag; explicit disables always win. */
function migrateLegacyProviderSettings(
  settings: ServerSettings,
  legacyProviders: Readonly<Record<string, unknown>>,
  providerHistory: ReadonlyArray<{
    readonly providerName: string;
    readonly providerInstanceId: string | null;
  }>,
): ServerSettings {
  const usedProviders = new Set<string>(providerHistory.map(({ providerName }) => providerName));
  const usedProviderInstances = new Set<string>(
    providerHistory.map(
      ({ providerName, providerInstanceId }) => providerInstanceId ?? providerName,
    ),
  );

  const providerInstances: Record<ProviderInstanceId, ProviderInstanceConfig> = {};
  for (const [instanceId, instance] of Object.entries(settings.providerInstances) as Array<
    [ProviderInstanceId, ProviderInstanceConfig]
  >) {
    providerInstances[instanceId] =
      instance.enabled === undefined &&
      HISTORY_RESTORED_DRIVERS.has(instance.driver) &&
      usedProviderInstances.has(instanceId)
        ? { ...instance, enabled: true }
        : instance;
  }

  // History restores a never-configured default-off slot too.
  const legacyEntries = new Map(Object.entries(legacyProviders));
  for (const driver of HISTORY_RESTORED_DRIVERS) {
    if (!legacyEntries.has(driver)) legacyEntries.set(driver, {});
  }
  for (const [kind, blob] of legacyEntries) {
    if (!isProviderDriverKind(kind) || !isLegacyProviderConfig(blob)) continue;
    const driver = kind;
    const instanceId = defaultInstanceIdForDriver(driver);
    const { enabled: rawEnabled, ...remainingConfig } = blob as Record<string, unknown>;
    const existing = providerInstances[instanceId];
    if (existing !== undefined) {
      // Older builds saved enabled-only default instances and still read config from the legacy blob.
      if (
        existing.config === undefined &&
        existing.driver === driver &&
        Object.keys(remainingConfig).length > 0
      ) {
        providerInstances[instanceId] = { ...existing, config: remainingConfig };
      }
      continue;
    }

    const explicitEnabled = typeof rawEnabled === "boolean" ? rawEnabled : undefined;
    // Preserve malformed legacy values so the provider's own settings schema
    // can reject them. Only a valid boolean is lifted into the instance
    // envelope and removed from the provider config.
    const config =
      explicitEnabled === undefined ? (blob as Record<string, unknown>) : remainingConfig;
    const enabled =
      explicitEnabled ??
      (HISTORY_RESTORED_DRIVERS.has(driver) && usedProviders.has(driver) ? true : undefined);
    const restoreFromHistory = HISTORY_RESTORED_DRIVERS.has(driver) && usedProviders.has(driver);
    const driverDefault = resolveProviderInstanceEnabled({ driver, config: {} });
    if (
      Object.keys(config).length === 0 &&
      (enabled === undefined || enabled === driverDefault) &&
      explicitEnabled !== true &&
      !restoreFromHistory
    ) {
      continue;
    }
    providerInstances[instanceId] = {
      driver,
      ...(enabled === undefined ? {} : { enabled }),
      config,
    } satisfies ProviderInstanceConfig;
  }

  return {
    ...settings,
    providerInstances,
  };
}

const isSettingsRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * Translate a pre-provider-instance RPC patch into the driver's canonical
 * default instance. Legacy patches are nested partial updates, so merge only
 * the addressed default config and preserve named instances and envelope
 * metadata. When a modern whole-map patch is also present it is authoritative.
 */
const translateLegacyProviderSettingsPatch = Effect.fn(
  "ServerSettings.translateLegacyProviderSettingsPatch",
)(function* (
  current: ServerSettings,
  rawPatch: ServerSettingsPatch,
  settingsPath: string,
): Effect.fn.Return<ServerSettingsPatch, ServerSettingsError> {
  const legacyProviders = rawPatch.providers;
  if (legacyProviders === undefined) return rawPatch;

  const { providers: _legacyProviders, ...patch } = rawPatch;
  if (patch.providerInstances !== undefined) return patch;

  const providerInstances = { ...current.providerInstances };
  for (const [driverName, legacyConfig] of Object.entries(legacyProviders)) {
    if (!isProviderDriverKind(driverName)) continue;

    const instanceId = defaultInstanceIdForDriver(driverName);
    const existing = providerInstances[instanceId];
    // An instance id can be user-chosen. Do not change the driver identity of
    // an existing non-default instance to satisfy a legacy single-slot write.
    if (existing !== undefined && existing.driver !== driverName) {
      return yield* new ServerSettingsError({
        settingsPath,
        operation: "normalize",
        providerInstanceId: instanceId,
        cause: new Error(
          `Legacy ${driverName} settings cannot update the default instance because ${instanceId} belongs to ${existing.driver}.`,
        ),
      });
    }

    let configPatch = legacyConfig;
    let enabledPatch: boolean | undefined;
    if (isSettingsRecord(legacyConfig)) {
      const { enabled, ...configWithoutEnabled } = legacyConfig;
      if (typeof enabled === "boolean") {
        enabledPatch = enabled;
        configPatch = configWithoutEnabled;
      }
    }

    const config = isSettingsRecord(configPatch)
      ? deepMerge(isSettingsRecord(existing?.config) ? existing.config : {}, configPatch)
      : configPatch;
    providerInstances[instanceId] = {
      ...existing,
      driver: driverName,
      ...(enabledPatch === undefined ? {} : { enabled: enabledPatch }),
      config,
    };
  }

  return { ...patch, providerInstances };
});

type DriverAllowed = (driver: ProviderDriverKind) => boolean;
const anyDriver: DriverAllowed = () => true;

function resolveTextGenerationProvider(
  settings: ServerSettings,
  isDriverAllowed: DriverAllowed = anyDriver,
): ServerSettings {
  const selection = settings.textGenerationModelSelection;
  return isModelSelectionProviderEnabled(settings, selection) &&
    isDriverAllowed(
      settings.providerInstances[selection.instanceId]?.driver ??
        ProviderDriverKind.make(selection.instanceId),
    )
    ? settings
    : fallbackTextGenerationProvider(settings, isDriverAllowed);
}

const ATOMIC_SETTINGS_KEYS: ReadonlySet<string> = new Set([
  "backgroundActivity",
  "automaticGitFetchInterval",
  "providerHealthRefreshInterval",
  "sourceControlWriterModelSelection",
  "reviewGuideModelSelection",
  "textGenerationModelSelection",
  "fallbackModelSelection",
  "pullRequestMergeMethod",
  // Empty by default, these hold one whole value, which a managed policy can default.
  ...Object.entries(DEFAULT_SERVER_SETTINGS).flatMap(([key, value]) =>
    value === null ? [key] : [],
  ),
]);

function stripDefaultServerSettings(current: unknown, defaults: unknown): unknown | undefined {
  if (Array.isArray(current) || Array.isArray(defaults)) {
    return Equal.equals(current, defaults) ? undefined : current;
  }

  if (
    current !== null &&
    defaults !== null &&
    typeof current === "object" &&
    typeof defaults === "object"
  ) {
    const currentRecord = current as Record<string, unknown>;
    const defaultsRecord = defaults as Record<string, unknown>;
    const next: Record<string, unknown> = {};

    for (const key of Object.keys(currentRecord)) {
      if (ATOMIC_SETTINGS_KEYS.has(key)) {
        if (!Equal.equals(currentRecord[key], defaultsRecord[key])) {
          next[key] = currentRecord[key];
        }
      } else {
        const stripped = stripDefaultServerSettings(currentRecord[key], defaultsRecord[key]);
        if (stripped !== undefined) {
          next[key] = stripped;
        }
      }
    }

    return Object.keys(next).length > 0 ? next : undefined;
  }

  return Object.is(current, defaults) ? undefined : current;
}

const decodeProjectScriptsJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(ProjectScript)),
);
const decodeModelSelectionJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.NullOr(ModelSelection)),
);

interface LegacyProjectSettingsRow {
  readonly projectId: string;
  readonly defaultModelSelection: string | null;
  readonly defaultThreadEnvMode: string | null;
  readonly autoPull: number;
  readonly scripts: string;
}

// SCIENT-FORK:START — Scient shipped "Continue threads after restarts" off, so most people never
// chose it. The first load after the default became on turns it on everywhere, including where it
// was switched off, and records that it did so; a later choice is kept.
function turnOnThreadContinuation(
  settings: ServerSettings,
  defaults: ServerSettings,
): { readonly settings: ServerSettings; readonly changed: boolean } {
  if (settings.continueThreadsAfterServerUpdateTurnedOn) return { settings, changed: false };
  let changed =
    settings.continueThreadsAfterServerUpdate !== defaults.continueThreadsAfterServerUpdate;
  const projectSettingsOverrides = Object.fromEntries(
    Object.entries(settings.projectSettingsOverrides).flatMap(([projectId, entry]) => {
      if (entry.continueThreadsAfterServerUpdate !== false) return [[projectId, entry]];
      changed = true;
      const { continueThreadsAfterServerUpdate: _off, ...rest } = entry;
      return Object.keys(rest).length === 0 ? [] : [[projectId, rest]];
    }),
  );
  return {
    settings: {
      ...settings,
      // A managed policy's own default still decides.
      continueThreadsAfterServerUpdate: defaults.continueThreadsAfterServerUpdate,
      projectSettingsOverrides: changed
        ? projectSettingsOverrides
        : settings.projectSettingsOverrides,
      continueThreadsAfterServerUpdateTurnedOn: true,
    },
    changed,
  };
}

// The record only guards a stored "off", so a file without one carries no record either.
function keepThreadContinuationRecordWithChoice(stripped: unknown): unknown {
  if (typeof stripped !== "object" || stripped === null) return stripped;
  const record = stripped as Record<string, unknown>;
  if (record.continueThreadsAfterServerUpdateTurnedOn === undefined) return stripped;
  const projects = record.projectSettingsOverrides;
  const storesOff =
    record.continueThreadsAfterServerUpdate === false ||
    (typeof projects === "object" &&
      projects !== null &&
      Object.values(projects).some(
        (entry) =>
          typeof entry === "object" &&
          entry !== null &&
          (entry as Record<string, unknown>).continueThreadsAfterServerUpdate === false,
      ));
  if (storesOff) return stripped;
  const { continueThreadsAfterServerUpdateTurnedOn: _record, ...rest } = record;
  return rest;
}
// SCIENT-FORK:END

// projectSettingsFolded prevents restarts from undoing later UI resets.
function foldLegacyProjectSettings(
  settings: ServerSettings,
  rows: ReadonlyArray<LegacyProjectSettingsRow>,
): ServerSettings {
  if (settings.projectSettingsFolded) return settings;
  if (
    rows.length === 0 &&
    Object.keys(settings.projectAgentBrowserAccessOverrides).length === 0 &&
    Object.keys(settings.projectAutoPullOverrides).length === 0 &&
    Object.keys(settings.projectScriptOverrides).length === 0
  ) {
    return settings;
  }
  const entries: Record<string, ProjectSettingsOverrides> = {
    ...settings.projectSettingsOverrides,
  };
  const set = <K extends keyof ProjectSettingsOverrides>(
    projectId: string,
    key: K,
    value: ProjectSettingsOverrides[K] | undefined,
  ) => {
    if (value === undefined) return;
    const entry = entries[projectId] ?? {};
    if (Object.hasOwn(entry, key)) return;
    entries[projectId] = { ...entry, [key]: value };
  };
  for (const [projectId, value] of Object.entries(settings.projectAgentBrowserAccessOverrides)) {
    set(projectId, "enableAgentBrowserAccess", value);
  }
  for (const [projectId, value] of Object.entries(settings.projectAutoPullOverrides)) {
    set(projectId, "defaultAutoPull", value);
  }
  // A stored null resets to machine defaults, so the project's aggregate scripts must not resurface.
  const resetScripts = new Set<string>();
  for (const [projectId, value] of Object.entries(settings.projectScriptOverrides)) {
    if (value === null) resetScripts.add(projectId);
    else set(projectId, "defaultProjectScripts", value);
  }
  for (const row of rows) {
    const model = decodeModelSelectionJson(row.defaultModelSelection ?? "null");
    if (Option.isSome(model) && model.value !== null) {
      set(row.projectId, "defaultModelSelection", model.value);
    }
    if (row.defaultThreadEnvMode === "local" || row.defaultThreadEnvMode === "worktree") {
      set(row.projectId, "defaultThreadEnvMode", row.defaultThreadEnvMode);
    }
    if (row.autoPull === 1) set(row.projectId, "defaultAutoPull", true);
    const scripts = decodeProjectScriptsJson(row.scripts);
    if (Option.isSome(scripts) && scripts.value.length > 0 && !resetScripts.has(row.projectId)) {
      set(row.projectId, "defaultProjectScripts", scripts.value);
    }
  }
  const projectSettingsOverrides = Object.fromEntries(
    Object.entries(entries).filter(([, entry]) => Object.keys(entry).length > 0),
  );
  return {
    ...settings,
    projectSettingsOverrides,
    projectSettingsFolded: true,
    ...deriveLegacyProjectOverrides({ projectSettingsOverrides }),
  };
}

const make = Effect.gen(function* () {
  const { settingsPath } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const pathService = yield* Path.Path;
  // SCIENT-FORK:START — readiness-aware Node settings watcher.
  const directoryWatch = yield* SettingsDirectoryWatch;
  const settingsMetadata = yield* SettingsFileMetadata;
  // SCIENT-FORK:END
  const secretStore = yield* ServerSecretStore.ServerSecretStore;
  // SCIENT-FORK:START — Scient Accounts: Custom models alone uses the encrypted secret-store port.
  const customModelSecrets = yield* AccountsSecretStore;
  // SCIENT-FORK:END
  const modelReasoning = makeCustomModelReasoning();
  const sql = yield* SqlClient.SqlClient;
  const {
    settings: managed,
    providers: managedProviders,
    summary: managedPolicy,
  } = yield* ManagedPolicy.ManagedPolicy;
  // Locks are laid over every settings value that leaves this service, never persisted.
  const toEffective = (settings: ServerSettings) =>
    // SCIENT-FORK:START — Scient keeps agent feedback off, whatever is saved or locked.
    withScientAgentFeedbackOff(
      // SCIENT-FORK:END
      resolveTextGenerationProvider(
        managedProviders.applyLimits(managed.applyLocks(settings)),
        managedProviders.isDriverAllowed,
      ),
    );
  const writeSemaphore = yield* Semaphore.make(1);
  // SCIENT-FORK: serialize thread filing with catalog edits.
  const sectionSettings = yield* makeThreadSectionSettingsGate();
  const cacheKey = "settings" as const;
  const changesPubSub = yield* PubSub.unbounded<ServerSettings>();
  const startedRef = yield* Ref.make(false);
  const startedDeferred = yield* Deferred.make<void, ServerSettingsError>();
  const watcherScope = yield* Scope.make("sequential");
  yield* Effect.addFinalizer(() => Scope.close(watcherScope, Exit.void));

  const emitChange = (settings: ServerSettings) =>
    PubSub.publish(changesPubSub, settings).pipe(Effect.asVoid);

  const readConfigExists = fs.exists(settingsPath).pipe(
    Effect.mapError(
      (cause) =>
        new ServerSettingsError({
          settingsPath,
          operation: "check-exists",
          cause,
        }),
    ),
  );

  const readRawConfig = fs.readFileString(settingsPath).pipe(
    Effect.mapError(
      (cause) =>
        new ServerSettingsError({
          settingsPath,
          operation: "read-file",
          cause,
        }),
    ),
  );

  // The file before this write, parsed; only read when policy defaults need it.
  const readStoredSettings = Effect.gen(function* () {
    if (!(yield* readConfigExists)) return undefined;
    const parsed = decodeSettingsFileJsonExit(yield* readRawConfig);
    return Exit.isSuccess(parsed) ? parsed.value : undefined;
  });

  const writeSettingsAtomically = Effect.fnUntraced(
    function* (
      settings: ServerSettings,
      skippedProviderInstances: SkippedProviderInstances = EMPTY_SKIPPED_PROVIDER_INSTANCES,
    ) {
      const stripped = keepThreadContinuationRecordWithChoice(
        stripDefaultServerSettings(
          settings,
          withIdleCompaction(managed.defaults, globalIdleCompaction(managed.defaults)),
        ) ?? {},
      );
      const sparseSettings =
        managed.keepStored === undefined
          ? stripped
          : managed.keepStored(stripped, settings, yield* readStoredSettings, (key) =>
              ATOMIC_SETTINGS_KEYS.has(key),
            );
      const sparseSettingsJson =
        skippedProviderInstances.ids.length === 0
          ? yield* encodeServerSettingsJson(sparseSettings)
          : yield* encodeUnknownJson(
              restoreSkippedProviderInstances(
                yield* encodeSparseServerSettings(sparseSettings),
                skippedProviderInstances,
              ),
            );

      return yield* writeFileStringAtomically({
        filePath: settingsPath,
        contents: `${sparseSettingsJson}\n`,
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, pathService),
      );
    },
    Effect.mapError(
      (cause) =>
        new ServerSettingsError({
          settingsPath,
          operation: "write-file",
          cause,
        }),
    ),
  );

  const moveInlineSettingsSecrets = Effect.fn("serverSettings.moveInlineSettingsSecrets")(
    function* (settings: ServerSettings) {
      const pending: SettingsSecret[] = [];
      mapSettingsSecrets(settings, (secret) => {
        if (secret.kind === "field" && !secret.redacted && secret.value.length > 0) {
          pending.push(secret);
        }
        return secret;
      });
      const moved = new Set<string>();
      for (const secret of pending) {
        const stored = yield* secretStore
          .set(secret.secretName, textEncoder.encode(secret.value))
          .pipe(
            Effect.as(true),
            Effect.catch(() =>
              Effect.logWarning("failed to move a settings secret into the secret store").pipe(
                Effect.as(false),
              ),
            ),
          );
        if (stored) moved.add(secret.secretName);
      }
      const withMoved =
        moved.size === 0
          ? settings
          : mapSettingsSecrets(settings, (secret) =>
              moved.has(secret.secretName) ? { value: "", redacted: true } : secret,
            );
      // MCP values written into the file stay as written: T3 Code never rewrites a value it was given.
      // A redacted value with nothing stored (a server renamed by hand) shows as empty, so the
      // file stops claiming a secret the server can't send. A failed read counts as stored.
      const stored = new Set<string>();
      for (const secretName of mcpServerSecretNames(withMoved)) {
        const value = yield* secretStore.get(secretName).pipe(Effect.option);
        if (Option.isNone(value) || Option.isSome(value.value)) stored.add(secretName);
      }
      const checked = forgetMissingMcpServerSecrets(withMoved, stored);
      if (checked.missing.length > 0) {
        yield* Effect.logWarning("MCP server secrets missing from the secret store", {
          variables: checked.missing,
        });
      }
      return checked.settings;
    },
  );

  const loadSettingsFromDisk = Effect.gen(function* () {
    let settings = managed.defaults;
    let legacyProviders: Readonly<Record<string, unknown>> | undefined;
    let legacySourceControl: Parameters<typeof migrateLegacySourceControlSettings>[1] = {};
    let parseFailure = Option.none<unknown>();
    // SCIENT-FORK:START — malformed legacy blobs must also preserve the original file.
    let settingsFileTrusted = true;
    // SCIENT-FORK:END
    let skippedProviderInstances = EMPTY_SKIPPED_PROVIDER_INSTANCES;

    if (yield* readConfigExists) {
      const file = decodeSettingsFile(yield* readRawConfig, managed);
      if (file.legacy !== undefined) {
        legacyProviders = file.legacy.providers;
        legacySourceControl = { bitbucket: file.legacy.bitbucket, github: file.legacy.github };
      }
      settings = file.settings;
      skippedProviderInstances = file.skippedProviderInstances;
      if (file.failure !== undefined) {
        parseFailure = Option.some(Cause.squash(file.failure));
        yield* Effect.logWarning("failed to parse settings.json, using defaults", {
          path: settingsPath,
          issues: Cause.pretty(file.failure),
          cause: file.failure,
        });
      } else if (skippedProviderInstances.ids.length > 0) {
        yield* Effect.logWarning("skipped invalid provider instance keys in settings.json", {
          path: settingsPath,
          skippedCount: skippedProviderInstances.ids.length,
          instanceIds: skippedProviderInstances.ids
            .slice(0, 20)
            .map((id) => (id.length > 128 ? `${id.slice(0, 125)}...` : id)),
        });
      }
      // A valid outer document can still carry an unreadable legacy provider
      // blob. Keep the original file for repair while using its readable settings.
      if (
        legacyProviders !== undefined &&
        Object.entries(legacyProviders).some(
          ([kind, blob]) => isProviderDriverKind(kind) && !isLegacyProviderConfig(blob),
        )
      ) {
        settingsFileTrusted = false;
        yield* Effect.logWarning("malformed legacy provider settings retained for repair", {
          path: settingsPath,
        });
      }
    }
    // Settings saved by a server that kept the mode in `compactIdleThreads` move
    // it to `idleCompaction`, so that switch goes to clients as a boolean. The
    // defaults gain the field too, which tells clients this server reads modes.
    settings = withIdleCompaction(settings, globalIdleCompaction(settings));

    // A file that failed to decode must stay on disk for the user to repair.
    settingsFileTrusted &&= Option.isNone(parseFailure);
    const providerHistory = yield* sql<{
      readonly providerName: string;
      readonly providerInstanceId: string | null;
    }>`
      SELECT DISTINCT
        provider_name AS "providerName",
        provider_instance_id AS "providerInstanceId"
      FROM projection_thread_sessions
      WHERE provider_name IN ('cursor', 'droid', 'opencode')
      UNION
      SELECT DISTINCT
        provider_name AS "providerName",
        provider_instance_id AS "providerInstanceId"
      FROM provider_session_runtime
      WHERE provider_name IN ('cursor', 'droid', 'opencode')
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError(
        (cause) =>
          new ServerSettingsError({
            settingsPath,
            operation: "read-provider-history",
            cause,
          }),
      ),
    );

    // SCIENT-FORK:START — Scient Accounts: derive Custom models hints after decryption or legacy sealing.
    settings = {
      ...settings,
      customModels: yield* withCustomModelKeyHints(settings.customModels, customModelSecrets),
    };
    // SCIENT-FORK:END
    const legacyProjectRows =
      settings.projectSettingsFolded || !settingsFileTrusted
        ? []
        : yield* sql<LegacyProjectSettingsRow>`
          SELECT
            project_id AS "projectId",
            default_model_selection_json AS "defaultModelSelection",
            default_thread_env_mode AS "defaultThreadEnvMode",
            auto_pull AS "autoPull",
            scripts_json AS "scripts"
          FROM projection_projects
          WHERE deleted_at IS NULL
        `.pipe(
            NodeSqliteClient.readOnly,
            Effect.mapError(
              (cause) =>
                new ServerSettingsError({
                  settingsPath,
                  operation: "read-project-settings",
                  cause,
                }),
            ),
          );

    // Preserve the prior runtime behavior where historical use opts a default-off provider instance
    // back in after settings have moved to the provider-instance schema. Explicit disables still
    // take precedence.
    const providerFolded = migrateProviderDisplayNames(
      foldProviderInstanceEnabledFlags(
        migrateLegacyProviderSettings(settings, legacyProviders ?? {}, providerHistory),
      ),
    );
    // SCIENT-FORK:START — model visibility records saved as complete hidden lists become the
    // person's changes once, so later curated defaults reach them.
    const visibilityMigrated = migrateLegacyModelPreferences(providerFolded);
    const visibilityChanged = settingsFileTrusted && visibilityMigrated !== providerFolded;
    // The one-time switch-on runs only on a readable settings file, and
    // rewrites it only when it removed a stored "off".
    const continuation = settingsFileTrusted
      ? turnOnThreadContinuation(visibilityMigrated, managed.defaults)
      : { settings: visibilityMigrated, changed: false };
    const loaded = continuation.settings;
    // SCIENT-FORK:END
    const folded = settingsFileTrusted
      ? foldLegacyProjectSettings(loaded, legacyProjectRows)
      : loaded;
    // Copy every adopted token before retiring any source. Keep the legacy file until cleanup
    // succeeds so a failed removal or interrupted rewrite retries from the same metadata;
    // sources already removed on a prior attempt leave their copied destinations untouched.
    const legacySecretsCopied = yield* Effect.forEach(
      settingsFileTrusted
        ? migrateLegacySourceControlSettings(folded, legacySourceControl).secretMoves
        : [],
      (move) =>
        secretStore.get(move.from).pipe(
          Effect.flatMap((secret) =>
            Option.isNone(secret) ? Effect.void : secretStore.set(move.to, secret.value),
          ),
          Effect.as(true),
          Effect.catch(() =>
            Effect.logWarning("failed to copy a source control secret to its new name", {
              secretName: move.to,
            }).pipe(Effect.as(false)),
          ),
        ),
    ).pipe(Effect.map((copied) => copied.every(Boolean)));
    if (!legacySecretsCopied) {
      return yield* new ServerSettingsError({
        settingsPath,
        operation: "write-secret",
        cause: new Error(
          "Source control credentials could not be migrated. Retry loading settings.",
        ),
      });
    }
    const hasLegacySourceControl =
      settingsFileTrusted &&
      legacySecretsCopied &&
      (legacySourceControl.bitbucket !== undefined || legacySourceControl.github !== undefined);
    const sourceControlMigration = hasLegacySourceControl
      ? migrateLegacySourceControlSettings(folded, legacySourceControl)
      : { settings: folded, secretMoves: [] };
    const migratedSecrets = settingsFileTrusted
      ? yield* moveInlineSettingsSecrets(sourceControlMigration.settings)
      : folded;
    const migrated =
      LEGACY_WORDS_TRANSITION_ENABLED &&
      settingsFileTrusted &&
      !settings.legacyEnvironmentSpeechWordsMigrated &&
      settings.speechProjectCustomWords.length > 0
        ? {
            ...migratedSecrets,
            legacyEnvironmentSpeechWordsMigrated: true,
            transcriptionWords: mergeLegacySpeechWords(
              migratedSecrets.transcriptionWords,
              settings.speechProjectCustomWords,
            ),
          }
        : migratedSecrets;
    if (
      migrated !== loaded ||
      continuation.changed || // SCIENT-FORK
      visibilityChanged || // SCIENT-FORK
      (settingsFileTrusted && legacyProviders !== undefined) ||
      hasLegacySourceControl
    ) {
      for (const move of sourceControlMigration.secretMoves) {
        yield* secretStore.remove(move.from).pipe(
          Effect.mapError(
            (cause) =>
              new ServerSettingsError({
                settingsPath,
                operation: "remove-secret",
                cause,
              }),
          ),
        );
      }
      yield* writeSettingsAtomically(migrated, skippedProviderInstances);
    }
    return { settings: migrated, parseFailure, skippedProviderInstances };
  });

  // SCIENT-FORK:START — custom models read the same committed snapshot as the settings cache.
  const committedCustomModels = Ref.makeUnsafe(DEFAULT_SERVER_SETTINGS.customModels);
  const committedSkippedProviderInstances = Ref.makeUnsafe(EMPTY_SKIPPED_PROVIDER_INSTANCES);
  const loadCommittedSettings = loadSettingsFromDisk.pipe(
    Effect.map((loaded) => ({
      ...loaded,
      settings: withCommittedKeyVersions(loaded.settings, Ref.getUnsafe(committedCustomModels)),
    })),
    Effect.tap(({ settings }) => Ref.set(committedCustomModels, settings.customModels)),
    Effect.tap(({ skippedProviderInstances }) =>
      Ref.set(committedSkippedProviderInstances, skippedProviderInstances),
    ),
  );
  // SCIENT-FORK:END
  const settingsCache = yield* Cache.makeWith((_key: typeof cacheKey) => loadCommittedSettings, {
    capacity: 1,
    timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
  });

  const getSettingsFromCache = Cache.get(settingsCache, cacheKey).pipe(
    Effect.map((loaded) => loaded.settings),
  );
  const reloadSettings = Cache.invalidate(settingsCache, cacheKey).pipe(
    Effect.andThen(Cache.get(settingsCache, cacheKey)),
  );
  // SCIENT-FORK:START — custom-model mutations commit to the same parsed-cache shape.
  const writeCachedSettings = (settings: ServerSettings) =>
    Ref.get(committedSkippedProviderInstances).pipe(
      Effect.flatMap((skipped) => writeSettingsAtomically(settings, skipped)),
    );
  const cacheSettings = (settings: ServerSettings) =>
    Ref.set(committedCustomModels, settings.customModels).pipe(
      Effect.andThen(Ref.get(committedSkippedProviderInstances)),
      Effect.flatMap((skippedProviderInstances) =>
        Cache.set(settingsCache, cacheKey, {
          settings,
          parseFailure: Option.none(),
          skippedProviderInstances,
        }),
      ),
    );
  // SCIENT-FORK:END
  const reloadDecodedSettings = reloadSettings.pipe(
    Effect.tap(({ parseFailure }) =>
      Option.isSome(parseFailure)
        ? Effect.fail(
            new ServerSettingsError({
              settingsPath,
              operation: "read-file",
              cause: parseFailure.value,
            }),
          )
        : Effect.void,
    ),
  );

  const materializeSettingsSecrets = Effect.fn("serverSettings.materializeSettingsSecrets")(
    function* (settings: ServerSettings): Effect.fn.Return<ServerSettings, ServerSettingsError> {
      const storedSecrets = new Map<string, string>();
      const pending = new Map<string, SettingsSecret>();
      mapSettingsSecrets(settings, (secret) => {
        if (secret.sensitive && secret.redacted) pending.set(secret.secretName, secret);
        return secret;
      });
      for (const secret of pending.values()) {
        const value = yield* secretStore.get(secret.secretName).pipe(
          Effect.mapError(
            (cause) =>
              new ServerSettingsError({
                settingsPath,
                operation: "read-secret",
                providerInstanceId: secret.providerInstanceId,
                environmentVariable: secret.environmentVariable,
                cause,
              }),
          ),
        );
        storedSecrets.set(
          secret.secretName,
          Option.isSome(value) ? textDecoder.decode(value.value) : "",
        );
      }
      const mcpSecrets = new Map<string, string>();
      for (const secretName of mcpServerSecretNames(settings)) {
        const value = yield* secretStore
          .get(secretName)
          .pipe(
            Effect.mapError(
              (cause) => new ServerSettingsError({ settingsPath, operation: "read-secret", cause }),
            ),
          );
        if (Option.isSome(value)) mcpSecrets.set(secretName, textDecoder.decode(value.value));
      }
      return materializeMcpServerSecrets(
        mapSettingsSecrets(settings, (secret) => ({
          value:
            secret.sensitive && secret.redacted
              ? (storedSecrets.get(secret.secretName) ?? "")
              : secret.value,
          redacted: secret.sensitive && secret.kind === "environment" && secret.redacted,
        })),
        mcpSecrets,
      );
    },
  );

  // SCIENT-FORK:START — Scient Accounts: keep a removed agent's keys before its secrets are deleted.
  let removedAgentKeeper: RemovedAgentKeeper | undefined;
  const keepRemovedAgentSemaphore = yield* Semaphore.make(1);
  const prepareRemovedAgentKeys = Effect.fn("serverSettings.prepareRemovedAgentKeys")(function* (
    current: ServerSettings,
    next: ServerSettings,
  ) {
    const removed = removedAgentIds(current, next);
    if (removed.length === 0 || removedAgentKeeper === undefined) return [];
    const materialized = yield* materializeSettingsSecrets(current);
    return removed.flatMap((instanceId) => {
      const instance = materialized.providerInstances[instanceId as ProviderInstanceId];
      return instance ? [{ instanceId, instance }] : [];
    });
  });

  // SCIENT-FORK:END

  // Background sweeps read settings every few seconds; reading secret files each time is wasted.
  // Every secret write rewrites the settings file, so a new cached object implies fresh secrets.
  let materialized: { readonly source: ServerSettings; readonly value: ServerSettings } | null =
    null;
  // Odd while a save changes secrets. A read overlapping one may pair the old settings with the
  // new secrets, so it returns the last whole snapshot instead, or waits when there is none.
  let secretWriteGeneration = 0;
  const bumpSecretWriteGeneration = Effect.sync(() => {
    secretWriteGeneration++;
  });
  const getMaterializedSettings: Effect.Effect<ServerSettings, ServerSettingsError> =
    Effect.suspend(() => {
      const generation = secretWriteGeneration;
      return getSettingsFromCache.pipe(
        Effect.flatMap((source) => {
          if (materialized?.source === source) return Effect.succeed(materialized.value);
          return materializeSettingsSecrets(source).pipe(
            Effect.flatMap((settings) => {
              if (generation % 2 === 0 && generation === secretWriteGeneration) {
                materialized = { source, value: toEffective(settings) };
                return Effect.succeed(materialized.value);
              }
              return materialized === null
                ? writeSemaphore.withPermits(1)(getMaterializedSettings)
                : Effect.succeed(materialized.value);
            }),
          );
        }),
      );
    });

  type SecretChange = {
    readonly secretName: string;
    readonly providerInstanceId?: string;
    readonly environmentVariable?: string;
  } & (
    | { readonly kind: "write"; readonly value: Uint8Array }
    // A renamed MCP server or variable: the value moves to the new name.
    | { readonly kind: "copy"; readonly from: string }
    | { readonly kind: "remove"; readonly operation: "remove-secret" | "remove-stale-secret" }
  );

  const persistSettingsSecrets = (current: ServerSettings, next: ServerSettings) =>
    Effect.sync(() => {
      // Only sensitive rows own a stored secret; a plain duplicate must not hide one from cleanup.
      const previous = new Map<string, SettingsSecret>();
      const inlineValues = new Map<string, string>();
      mapSettingsSecrets(current, (secret) => {
        if (!secret.sensitive) return secret;
        previous.set(secret.secretName, secret);
        if (!secret.redacted && secret.value.length > 0) {
          inlineValues.set(secret.secretName, secret.value);
        }
        return secret;
      });
      const changes: SecretChange[] = [];
      const nextSecretNames = new Set<string>();
      const keptSecretNames = new Set<string>();
      const writtenSecretNames = new Set<string>();
      const inlineWrites = new Map<string, SecretChange>();
      const settings = mapSettingsSecrets(withEchoedSecretReferences(current, next), (secret) => {
        const metadata = {
          secretName: secret.secretName,
          ...(secret.providerInstanceId !== undefined
            ? { providerInstanceId: secret.providerInstanceId }
            : {}),
          ...(secret.environmentVariable !== undefined
            ? { environmentVariable: secret.environmentVariable }
            : {}),
        };
        if (!secret.sensitive) {
          changes.push({ ...metadata, kind: "remove", operation: "remove-secret" });
          return { value: secret.value, redacted: false };
        }
        if (secret.redacted) {
          keptSecretNames.add(secret.secretName);
          nextSecretNames.add(secret.secretName);
          const inlineValue = inlineValues.get(secret.secretName);
          if (inlineValue !== undefined) {
            inlineWrites.set(secret.secretName, {
              ...metadata,
              kind: "write",
              value: textEncoder.encode(inlineValue),
            });
          }
          return { value: "", redacted: true };
        }
        if (secret.value.length === 0) {
          changes.push({ ...metadata, kind: "remove", operation: "remove-secret" });
          return { value: "", redacted: false };
        }
        nextSecretNames.add(secret.secretName);
        writtenSecretNames.add(secret.secretName);
        changes.push({ ...metadata, kind: "write", value: textEncoder.encode(secret.value) });
        return { value: "", redacted: true };
      });
      // A legacy inline value only moves to the store when no row in this save replaces it.
      for (const [secretName, change] of inlineWrites) {
        if (!writtenSecretNames.has(secretName)) changes.push(change);
      }
      for (const secret of previous.values()) {
        if (nextSecretNames.has(secret.secretName)) continue;
        if (changes.some((change) => change.secretName === secret.secretName)) continue;
        changes.push({
          kind: "remove",
          secretName: secret.secretName,
          operation: "remove-stale-secret",
          ...(secret.providerInstanceId !== undefined
            ? { providerInstanceId: secret.providerInstanceId }
            : {}),
          ...(secret.environmentVariable !== undefined
            ? { environmentVariable: secret.environmentVariable }
            : {}),
        });
      }
      // A redacted row still claims its stored secret, so a duplicate row must not remove it.
      const kept = changes.filter(
        (change) => change.kind === "write" || !keptSecretNames.has(change.secretName),
      );
      // MCP server variables keep their own secret names, which follow a rename.
      const mcp = planMcpServerSecrets(current, settings);
      for (const change of mcp.changes) {
        kept.push(
          change.kind === "write"
            ? {
                kind: "write",
                secretName: change.secretName,
                value: textEncoder.encode(change.value),
              }
            : change.kind === "copy"
              ? { kind: "copy", secretName: change.secretName, from: change.from }
              : { kind: "remove", secretName: change.secretName, operation: "remove-secret" },
        );
      }
      return { settings: mcp.settings, changes: kept };
    });

  const rollbackSettingsSecretWrites = (
    writes: ReadonlyArray<{
      readonly secretName: string;
      readonly previousValue: Option.Option<Uint8Array>;
      readonly providerInstanceId?: string;
      readonly environmentVariable?: string;
    }>,
  ) =>
    Effect.forEach(
      writes.toReversed(),
      (write) =>
        (Option.isSome(write.previousValue)
          ? secretStore.set(write.secretName, write.previousValue.value)
          : secretStore.remove(write.secretName)
        ).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("failed to roll back settings secret", {
              providerInstanceId: write.providerInstanceId,
              environmentVariable: write.environmentVariable,
              cause,
            }),
          ),
        ),
      { discard: true },
    );

  const applySettingsSecretChanges = (changes: ReadonlyArray<SecretChange>) => {
    const applied: Array<{
      readonly secretName: string;
      readonly previousValue: Option.Option<Uint8Array>;
      readonly providerInstanceId?: string;
      readonly environmentVariable?: string;
    }> = [];
    const rollback = Effect.suspend(() => rollbackSettingsSecretWrites(applied));
    const readSecret = (change: SecretChange, secretName: string) =>
      secretStore.get(secretName).pipe(
        Effect.mapError(
          (cause) =>
            new ServerSettingsError({
              settingsPath,
              operation: "read-secret",
              providerInstanceId: change.providerInstanceId,
              environmentVariable: change.environmentVariable,
              cause,
            }),
        ),
      );
    const apply = (copied: ReadonlyMap<string, Option.Option<Uint8Array>>) =>
      Effect.forEach(
        changes,
        (change) =>
          Effect.gen(function* () {
            let value: Uint8Array | undefined;
            if (change.kind === "write") value = change.value;
            if (change.kind === "copy") {
              const source = copied.get(change.secretName) ?? Option.none();
              // With nothing to copy, the target is removed: its value belongs to the replaced config.
              if (Option.isSome(source)) value = source.value;
            }
            const previousValue = yield* readSecret(change, change.secretName);
            // A store operation may mutate before reporting an error (for example chmod after rename).
            applied.push({ ...change, previousValue });
            yield* (
              value !== undefined
                ? secretStore.set(change.secretName, value)
                : secretStore.remove(change.secretName)
            ).pipe(
              Effect.mapError(
                (cause) =>
                  new ServerSettingsError({
                    settingsPath,
                    operation:
                      change.kind === "remove"
                        ? change.operation
                        : value === undefined
                          ? "remove-secret"
                          : "write-secret",
                    providerInstanceId: change.providerInstanceId,
                    environmentVariable: change.environmentVariable,
                    cause,
                  }),
              ),
            );
          }),
        { discard: true },
      );
    // Every copy reads its source before anything is written or removed, so a
    // rename that swaps two names, or drops the old one, still moves both values.
    return Effect.forEach(
      changes.filter((change) => change.kind === "copy"),
      (change) =>
        readSecret(change, change.from).pipe(
          Effect.map((source) => [change.secretName, source] as const),
        ),
    ).pipe(
      Effect.flatMap((sources) => apply(new Map(sources))),
      Effect.tapError(() => rollback),
      Effect.as(rollback),
    );
  };

  const updateAndPersistSettings = Effect.fn("serverSettings.updateAndPersistSettings")(function* (
    patch: ServerSettingsPatch,
    update: (current: ServerSettings) => Effect.Effect<ServerSettings, ServerSettingsError>,
    guard?: (current: ServerSettings) => boolean,
    beforeSecretChanges?: (current: ServerSettings) => Effect.Effect<void, ServerSettingsError>,
  ): Effect.fn.Return<ServerSettings, ServerSettingsError> {
    let kept: Effect.Success<ReturnType<typeof prepareRemovedAgentKeys>> = [];
    for (;;) {
      const result = yield* writeSemaphore.withPermits(1)(
        Effect.gen(function* () {
          const { settings: current, skippedProviderInstances } = yield* reloadDecodedSettings;
          if (guard) {
            // Stored settings contain redaction markers in place of the credentials being compared.
            const snapshot = yield* getMaterializedSettings;
            if (!guard(snapshot)) return { resolved: snapshot } as const;
          }
          // An older client echoes a reference as the redacted marker; restore it before vetting so
          // a removed provider's reference is cleared below rather than restored by persistence.
          const updated = withoutRedirectedSecrets(
            current,
            withEchoedObservabilityUrls(
              current,
              withEchoedSecretReferences(current, yield* update(current)),
            ),
          );
          // Vet before secrets: a variable the policy hides from clients is not one they removed.
          const vetted = managed.vetWrite(current, yield* normalizeServerSettings(updated), patch);
          if (vetted._tag === "Locked") {
            return yield* new ServerSettingsError({
              settingsPath,
              operation: "write-managed-setting",
              managedSetting: vetted.path,
              managedBy: managedPolicy?.organization,
            });
          }
          const vettedProviders = managedProviders.vetWrite(current, vetted.settings);
          if (vettedProviders._tag === "Locked") {
            return yield* new ServerSettingsError({
              settingsPath,
              operation: "write-managed-setting",
              managedSetting: vettedProviders.path,
              managedBy: managedPolicy?.organization,
            });
          }
          if (vettedProviders._tag === "Disallowed") {
            return yield* new ServerSettingsError({
              settingsPath,
              operation: "use-disallowed-provider",
              providerInstanceId: vettedProviders.instanceId,
              providerLabel: vettedProviders.label,
              managedBy: managedPolicy?.organization,
            });
          }
          const deferredInstance = newlyRequestedCodexSubscriptionSharing(
            current,
            vettedProviders.settings,
          );
          if (deferredInstance !== undefined)
            return yield* new ServerSettingsError({
              settingsPath,
              operation: "normalize",
              providerInstanceId: deferredInstance,
              cause: new Error(CODEX_SUBSCRIPTION_SHARING_UNAVAILABLE),
            });
          const removed = yield* prepareRemovedAgentKeys(current, vettedProviders.settings);
          if (!Equal.equals(kept, removed)) return { removed } as const;
          // After vetting, which can keep stored variables a policy hides from clients.
          const persisted = yield* persistSettingsSecrets(
            current,
            withoutRemovedSecretProviderReferences(current, vettedProviders.settings),
          );
          const next = yield* normalizeServerSettings(persisted.settings);
          const resolved = yield* Effect.uninterruptibleMask(() =>
            Effect.gen(function* () {
              if (beforeSecretChanges) yield* beforeSecretChanges(current);
              yield* bumpSecretWriteGeneration;
              const rollbackSecretChanges = yield* applySettingsSecretChanges(persisted.changes);
              const materializedExit = yield* Effect.exit(materializeSettingsSecrets(next));
              if (Exit.isFailure(materializedExit)) {
                yield* rollbackSecretChanges;
                return yield* Effect.failCause(materializedExit.cause);
              }
              const writeExit = yield* Effect.exit(
                writeSettingsAtomically(next, skippedProviderInstances),
              );
              if (Exit.isFailure(writeExit)) {
                yield* rollbackSecretChanges;
                return yield* Effect.failCause(writeExit.cause);
              }
              yield* cacheSettings(next);
              materialized = { source: next, value: toEffective(materializedExit.value) };
              return materialized.value;
            }).pipe(Effect.ensuring(bumpSecretWriteGeneration)),
          );
          yield* emitChange(resolved);
          return { resolved } as const;
        }),
      );
      if ("resolved" in result) return result.resolved;
      // Accounts can publish model-key invalidations through settings while keeping a key.
      // Protect the candidate with a fresh comparison on the next locked pass.
      if (result.removed.length && removedAgentKeeper) {
        yield* keepRemovedAgentSemaphore
          .withPermits(1)(removedAgentKeeper(result.removed))
          .pipe(
            Effect.mapError(
              (cause) =>
                new ServerSettingsError({
                  settingsPath,
                  operation: "keep-removed-agent-keys",
                  providerInstanceId: result.removed[0]?.instanceId,
                  cause,
                }),
            ),
          );
      }
      kept = result.removed;
    }
  });

  // SCIENT-FORK:START — unresolved credentials stay redacted; ordinary snapshot readers still fail closed.
  const withSettingsSnapshot: ServerSettingsService["Service"]["withSettingsSnapshot"] = (
    use,
    options,
  ) =>
    writeSemaphore.withPermits(1)(
      (options?.requireDecoded
        ? reloadDecodedSettings.pipe(
            Effect.filterOrFail(
              ({ skippedProviderInstances }) => skippedProviderInstances.ids.length === 0,
              () =>
                new ServerSettingsError({
                  settingsPath,
                  operation: "read-file",
                  cause: "Invalid provider instance keys",
                }),
            ),
          )
        : Effect.void
      ).pipe(
        Effect.andThen(
          getMaterializedSettings.pipe(
            Effect.catchIf(
              (error) =>
                options?.allowUnresolvedSecrets === true && error.operation === "read-secret",
              () =>
                getSettingsFromCache.pipe(
                  Effect.map((settings) =>
                    withScientAgentFeedbackOff(resolveTextGenerationProvider(settings)),
                  ),
                ),
            ),
          ),
        ),
        Effect.flatMap(use),
      ),
    );
  // SCIENT-FORK:END

  // Changes carry secrets read under the lock, so a late consumer can't pair them with a later save.
  const revalidateAndEmit = writeSemaphore.withPermits(1)(
    Effect.gen(function* () {
      const { settings } = yield* reloadSettings;
      const value = yield* getMaterializedSettings.pipe(
        Effect.catch((error) =>
          Effect.logWarning("failed to materialize settings secrets", {
            operation: error.operation,
            providerInstanceId: error.providerInstanceId,
            environmentVariable: error.environmentVariable,
            cause: error.cause,
          }).pipe(Effect.as(toEffective(settings))),
        ),
      );
      yield* emitChange(value);
    }),
  );

  // SCIENT-FORK:START — buffer native hints; metadata covers asynchronous OS establishment gaps.
  const acquireFileChanges = Effect.fnUntraced(
    function* (filePath: string) {
      const directory = pathService.dirname(filePath);
      const fileName = pathService.basename(filePath);
      const resolvedFilePath = pathService.resolve(filePath);
      const events = yield* directoryWatch.acquire(directory);
      return events.pipe(
        Stream.filter(
          (eventPath) =>
            eventPath === fileName ||
            eventPath === filePath ||
            pathService.resolve(directory, eventPath) === resolvedFilePath,
        ),
      );
    },
    Effect.catch((error) =>
      Effect.logError(error).pipe(
        Effect.as<Stream.Stream<string, PlatformError.PlatformError>>(Stream.empty),
      ),
    ),
  );

  const watchFileChanges = (filePath: string, ready: Deferred.Deferred<void>) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const events = yield* acquireFileChanges(filePath);
        yield* revalidateAndEmit.pipe(Effect.ignoreCause({ log: true }));
        yield* Deferred.succeed(ready, undefined);
        return events;
      }),
    );
  // SCIENT-FORK:END

  const startWatcher = Effect.gen(function* () {
    const settingsDir = pathService.dirname(settingsPath);

    yield* fs.makeDirectory(settingsDir, { recursive: true }).pipe(
      Effect.mapError(
        (cause) =>
          new ServerSettingsError({
            settingsPath,
            operation: "prepare-directory",
            cause,
          }),
      ),
    );

    const revalidateAndEmitSafely = revalidateAndEmit.pipe(Effect.ignoreCause({ log: true }));
    // SCIENT-FORK:START — metadata baseline precedes every startup re-read.
    const metadataChanges = yield* acquireSettingsMetadataChanges(
      settingsPath,
      settingsMetadata.readFingerprint,
    );
    // SCIENT-FORK:END

    // Watch symlink targets' directories for rewrites; re-resolve link changes to follow repointing.
    const watchLinkTarget = Effect.gen(function* () {
      const linkTargetPath = yield* resolveSymlinkTarget(settingsPath).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, pathService),
      );
      if (linkTargetPath === pathService.resolve(settingsPath)) {
        return Option.none<string>();
      }
      yield* fs
        .makeDirectory(pathService.dirname(linkTargetPath), { recursive: true })
        .pipe(Effect.ignore({ log: true }));
      return Option.some(linkTargetPath);
    }).pipe(Effect.orElseSucceed(() => Option.none<string>()));

    // SCIENT-FORK:START — resolve the initial link only after parent registration.
    const parentWatchScope = yield* Scope.fork(watcherScope, "sequential");
    const settingsFileEvents = yield* Scope.provide(
      acquireFileChanges(settingsPath),
      parentWatchScope,
    );
    const linkEvents = yield* Scope.provide(acquireFileChanges(settingsPath), parentWatchScope);
    const targetWatchReady = yield* Deferred.make<void>();
    // SCIENT-FORK:END
    const initialLinkTarget = yield* watchLinkTarget;
    const linkTargetEvents = Stream.make(initialLinkTarget).pipe(
      Stream.concat(linkEvents.pipe(Stream.mapEffect(() => watchLinkTarget))),
      Stream.changes,
      Stream.switchMap(
        Option.match({
          // SCIENT-FORK:START — re-read only after the new destination is registered.
          onNone: () =>
            Stream.fromEffect(Deferred.succeed(targetWatchReady, undefined)).pipe(Stream.drain),
          onSome: (linkTargetPath) =>
            watchFileChanges(linkTargetPath, targetWatchReady).pipe(Stream.ignore({ log: true })),
          // SCIENT-FORK:END
        }),
      ),
    );

    // Saves emit multiple events; fs.watch may fire before content is flushed.
    // SCIENT-FORK:START — all hints and metadata changes share the existing debounce/read owner.
    const debouncedSettingsEvents = Stream.merge(
      Stream.merge(settingsFileEvents, linkTargetEvents),
      metadataChanges,
    ).pipe(Stream.debounce(Duration.millis(100)));
    // SCIENT-FORK:END

    yield* Stream.runForEach(debouncedSettingsEvents, () => revalidateAndEmitSafely).pipe(
      // SCIENT-FORK:START — consumer failure stops native hints and metadata; no implicit retry owner.
      Effect.ensuring(
        Scope.close(parentWatchScope, Exit.void).pipe(
          Effect.andThen(Deferred.succeed(targetWatchReady, undefined)),
        ),
      ),
      // SCIENT-FORK:END
      Effect.ignoreCause({ log: true }),
      Effect.forkIn(watcherScope),
      Effect.asVoid,
    );
    // SCIENT-FORK:START — startup refresh follows adapter acquisition; metadata handles OS lag.
    yield* Deferred.await(targetWatchReady);
    // SCIENT-FORK:END
  });

  const start = Effect.gen(function* () {
    const shouldStart = yield* Ref.modify(startedRef, (started) => [!started, true]);
    if (!shouldStart) {
      return yield* Deferred.await(startedDeferred);
    }

    const startup = Effect.gen(function* () {
      yield* startWatcher;
      yield* reloadSettings;
    });

    // SCIENT-FORK:START — cancelled/failed startup cannot leave registered watches behind.
    const startupExit = yield* Effect.exit(
      startup.pipe(
        Effect.onExit((exit) =>
          Exit.isFailure(exit)
            ? Scope.close(watcherScope, Exit.void).pipe(
                Effect.andThen(Deferred.failCause(startedDeferred, exit.cause)),
              )
            : Effect.void,
        ),
      ),
    );
    // SCIENT-FORK:END
    if (startupExit._tag === "Failure") {
      yield* Deferred.failCause(startedDeferred, startupExit.cause).pipe(Effect.orDie);
      return yield* Effect.failCause(startupExit.cause);
    }

    yield* Deferred.succeed(startedDeferred, undefined).pipe(Effect.orDie);
  });

  // SCIENT-FORK:START — Scient's settings capabilities share the cache, writer and committed catalog.
  // `getSettings` answers defaults for a file that does not read; these say it did not.
  const readableSettings = Cache.get(settingsCache, cacheKey).pipe(
    Effect.flatMap(({ settings, parseFailure }) =>
      Option.match(parseFailure, {
        onNone: () => Effect.succeed(settings),
        onSome: (cause) =>
          Effect.fail(new ServerSettingsError({ settingsPath, operation: "read-file", cause })),
      }),
    ),
  );
  const scient = ScientServerSettings.of({
    ...makeCustomModelSettingsMethods({
      secretStore: customModelSecrets,
      modelReasoning,
      writeSemaphore,
      getSettingsFromCache,
      readCustomModels: readableSettings.pipe(Effect.map(({ customModels }) => customModels)),
      normalizeServerSettings,
      writeSettingsAtomically: writeCachedSettings,
      cacheSettings,
      emitChange: (settings) =>
        materializeSettingsSecrets(settings).pipe(
          Effect.orElseSucceed(() => settings),
          Effect.map(toEffective),
          Effect.flatMap(emitChange),
        ),
      committedCustomModels,
    }),
    readLibraryKeys: readableSettings.pipe(
      Effect.map((settings) => toEffective(settings).scientSources.keys),
    ),
    removeProjectSettingsOverrides: Effect.fn("serverSettings.removeProjectSettingsOverrides")(
      function* (projectIds: ReadonlyArray<ProjectId>) {
        return yield* updateAndPersistSettings({}, (current) =>
          Effect.succeed(withoutProjectSettingsOverrides(current, projectIds)),
        );
      },
    ),
  });
  // SCIENT-FORK:END

  const updateSettings = (
    patch: ServerSettingsPatch,
    deletedSections?: ServerSettings["threadSectionsDeleted"],
    guard?: (current: ServerSettings) => boolean,
  ) =>
    updateAndPersistSettings(
      patch,
      (current) =>
        ensureSecretProviderWritesAllowed(patch, settingsPath).pipe(
          // SCIENT-FORK:START — thread-section edits apply only to the catalog they were based on.
          Effect.andThen(
            translateEdit(
              current,
              // Callers read the catalog with the administrator's locks applied.
              managed.applyLocks(current),
              patch,
              settingsPath,
            ),
          ),
          Effect.map((translatedPatch) =>
            withDeletedSections(
              applyServerSettingsPatch(current, translatedPatch),
              translatedPatch,
              deletedSections,
            ),
          ),
          // SCIENT-FORK:END
        ),
      guard,
    );

  const service = {
    managedPolicy,
    mcpGatewayDisabled: !SCIENT_MCP_GATEWAY_ENABLED,
    start,
    ready: Deferred.await(startedDeferred),
    // SCIENT-FORK:START — Legacy speech keys share the settings writer.
    replaceLegacySpeechReference: (provider, next) =>
      updateAndPersistSettings({ cloudSpeechCredentials: { [provider]: next } }, (current) =>
        Effect.succeed(replaceLegacySpeechReference(current, provider, next)),
      ),
    commitLegacySpeechTransfer: (provider, expected, accountId) =>
      updateAndPersistSettings(
        { cloudSpeechCredentials: { [provider]: "" } },
        Effect.fnUntraced(function* (current) {
          const effective = yield* materializeSettingsSecrets(current);
          return yield* transferLegacySpeechSettings(
            settingsPath,
            current,
            effective,
            provider,
            expected,
            accountId,
          );
        }),
        undefined,
        Effect.fnUntraced(function* (current) {
          if (current.legacySpeechAccountIds?.[provider] === accountId) return;
          // Publish the verified reference before the settings writer removes the old vault slot.
          const switched = {
            ...current,
            legacySpeechAccountIds: { ...current.legacySpeechAccountIds, [provider]: accountId },
          };
          yield* writeCachedSettings(switched);
          yield* cacheSettings(switched);
        }),
      ),
    resolveSpeechCustomModelKey: Effect.fn("ServerSettings.resolveSpeechCustomModelKey")(
      function* (connectionId, origin) {
        const settings = yield* getSettingsFromCache;
        const connection = settings.customModels.connections.find(({ id }) => id === connectionId);
        if (
          !connection?.credentialId ||
          !URL.canParse(connection.baseUrl) ||
          new URL(connection.baseUrl).origin !== origin
        )
          return undefined;
        const { apiKey } = yield* resolveCustomModelKey(connection, customModelSecrets);
        return apiKey ? { name: connection.name, token: apiKey } : undefined;
      },
    ),
    // SCIENT-FORK:END
    getSettings: getMaterializedSettings,
    // SCIENT-FORK:START — derive the transport independently of settings.json, even during repair.
    // V2 ACP creates threads with itemIdentityVersion 2. The native stream-json adapter
    // writes a metadata object without that field and binds a strong ID on the first reply.
    // Use the old V1 cursor only when there is no current native binding.
    hasLegacyAntigravityHistory: (instanceId) =>
      sql<{ readonly legacy: number }>`
      SELECT COALESCE((
        SELECT CASE WHEN json_type(payload_json, '$.nativeMetadata') = 'object'
                       AND json_type(payload_json, '$.nativeMetadata.itemIdentityVersion') IS NULL
                    THEN 1 ELSE 0 END
        FROM orchestration_v2_projection_provider_threads
        WHERE provider_instance_id = ${instanceId} AND driver = 'antigravity'
          AND json_valid(payload_json)
          AND json_extract(payload_json, '$.nativeThreadRef.strength') = 'strong'
          AND json_extract(payload_json, '$.nativeThreadRef.driver') = 'antigravity'
          AND length(trim(json_extract(payload_json, '$.nativeThreadRef.nativeId'))) > 0
        ORDER BY updated_at DESC, provider_thread_id DESC LIMIT 1
      ), EXISTS (
        SELECT 1 FROM provider_session_runtime
        WHERE provider_name = 'antigravity'
          AND COALESCE(provider_instance_id, provider_name) = ${instanceId}
          AND json_valid(resume_cursor_json)
          AND json_extract(resume_cursor_json, '$.schemaVersion') = 2
          AND json_type(resume_cursor_json, '$.conversationId') = 'text'
          AND length(trim(json_extract(resume_cursor_json, '$.conversationId'))) > 0
      )) AS legacy
    `.pipe(
        NodeSqliteClient.readOnly,
        Effect.map((rows) => rows[0]?.legacy === 1),
        Effect.mapError(
          (cause) =>
            new ServerSettingsError({ settingsPath, operation: "read-provider-history", cause }),
        ),
      ),
    // SCIENT-FORK:END
    // SCIENT-FORK:START — catalog settings and membership use the same gate.
    withThreadSectionCatalog: sectionSettings.withCatalog(
      getSettingsFromCache.pipe(Effect.map(managed.applyLocks)),
      updateSettings,
    ),
    updateSettings: (patch, guard) =>
      sectionSettings.write(patch, updateSettings(patch, undefined, guard)),
    // SCIENT-FORK:END
    updateProviderInstance: (mutation, patch = {}) =>
      sectionSettings.write(
        patch,
        updateAndPersistSettings(patch, (current) =>
          Effect.gen(function* () {
            yield* ensureSecretProviderWritesAllowed(patch, settingsPath);
            yield* ensureProviderInstanceMutationAllowed(current, mutation, settingsPath);
            const translatedPatch = yield* translateEdit(
              current,
              managed.applyLocks(current),
              patch,
              settingsPath,
            );
            // SCIENT-FORK: model visibility records follow the providers this write leaves.
            const patched = applyServerSettingsPatch(
              current,
              translatedPatch,
              providerInstancesAfterMutation(current, translatedPatch, mutation),
            );
            return applyProviderInstanceMutation(patched, mutation);
          }),
        ),
      ),
    updateProjectMcpServer: (projectId, name, server) =>
      updateAndPersistSettings({}, (current) =>
        Effect.succeed(setProjectMcpServer(current, projectId, name, server)),
      ),
    updateProjectSettingsOverrides: (projectId, update, patch) =>
      updateAndPersistSettings(
        patch === undefined ? {} : { projectSettingsOverrides: { [projectId]: patch } },
        (current) =>
          Effect.succeed(applyProjectSettingsOverridesUpdate(current, projectId, update)),
      ),
    withSettingsSnapshot,
    // SCIENT-FORK:START — Scient Accounts: keep a removed agent's keys before its secrets are deleted.
    setRemovedAgentKeeper: (keeper) =>
      Effect.sync(() => {
        removedAgentKeeper = keeper;
      }),
    updateProviderVariable: (instanceId, name, next) => {
      let found = false;
      return updateAndPersistSettings({}, (current) =>
        Effect.gen(function* () {
          const instance = (yield* materializeSettingsSecrets(current)).providerInstances[
            instanceId
          ];
          const variable = instance?.environment?.find((item) => item.name === name);
          found = variable !== undefined;
          const value = variable ? next(variable.value) : undefined;
          if (!instance || value === undefined) return current;
          const mutation = {
            operation: "upsert" as const,
            instanceId,
            instance: {
              ...instance,
              environment: (instance.environment ?? []).map((item) =>
                item.name === name ? { name, value, sensitive: true } : item,
              ),
            },
          };
          yield* ensureProviderInstanceMutationAllowed(current, mutation, settingsPath);
          return applyProviderInstanceMutation(current, mutation);
        }),
      ).pipe(Effect.map(() => found));
    },
    // SCIENT-FORK:END
    get streamChanges() {
      return Stream.fromPubSub(changesPubSub);
    },
    get subscribeChanges() {
      return PubSub.subscribe(changesPubSub).pipe(
        Effect.map((subscription) => Stream.fromSubscription(subscription)),
      );
    },
  } satisfies ServerSettingsService["Service"];
  // SCIENT-FORK:START — Scient's settings capabilities come from the same build.
  return Context.make(ServerSettingsService, service).pipe(
    Context.add(ScientServerSettings, scient),
  );
  // SCIENT-FORK:END
});

// SCIENT-FORK:START — Scient Accounts: share encrypted Custom models storage without changing other secret-store users.
// ScientServerSettings comes from the same build as the settings service.
export const layer = Layer.effectContext(make).pipe(Layer.provide(accountsSecretStoreLayer));
// SCIENT-FORK:END

/**
 * Whether the user turned off `server`'s MCP sign-in notice on this environment, or turned the
 * agent's own server of that name off.
 */
export const mcpSignInNoticeDismissed = (
  settings: Option.Option<ServerSettingsService["Service"]>,
  server: string,
) =>
  Option.isNone(settings)
    ? Effect.succeed(false)
    : settings.value.getSettings.pipe(
        Effect.map(
          (current) =>
            current.dismissedMcpSignIns.includes(server) || isAgentMcpServerOff(current, server),
        ),
        Effect.orElseSucceed(() => false),
      );
