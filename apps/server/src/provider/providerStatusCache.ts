import { compareProviderDriverKinds } from "@t3tools/contracts/model";
import {
  defaultInstanceIdForDriver,
  type ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import {
  type ServerProvider,
  ServerProvider as ServerProviderSchema,
} from "@t3tools/contracts/server";
import { causeErrorTag } from "@t3tools/shared/observability";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";

const decodeProviderStatusCache = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ServerProviderSchema),
);

const CLAUDE_AGENT_DRIVER = "claudeAgent";

/**
 * Runtime operations and initial probe placeholders are owned by the current
 * server process. Persisting them can resurrect work that no longer exists
 * after a restart, leaving clients permanently stuck in a transient state.
 */
const withoutTransientProviderState = (provider: ServerProvider): ServerProvider => {
  const {
    probePending: _probePending,
    statusFromCache: _statusFromCache,
    updateState: _updateState,
    ...providerWithoutTransientState
  } = provider;
  if (!providerWithoutTransientState.connection) return providerWithoutTransientState;
  // An account sign-in is as transient as any other, and carries its link.
  const { accountOperation: _accountOperation, ...connection } =
    providerWithoutTransientState.connection;

  return {
    ...providerWithoutTransientState,
    connection: {
      ...connection,
      operation: null,
      ...(connection.runtime
        ? {
            runtime: {
              ...connection.runtime,
              operation: null,
            },
          }
        : {}),
    },
  };
};

const mergeProviderModels = (
  provider: ServerProvider,
  fallbackModels: ReadonlyArray<ServerProvider["models"][number]>,
  cachedModels: ReadonlyArray<ServerProvider["models"][number]>,
): ReadonlyArray<ServerProvider["models"][number]> => {
  // Claude's fallback is built from T3's curated catalog plus the current
  // settings-defined custom models. Cached additions are not authoritative and
  // may contain moving SDK aliases such as `default`, `sonnet`, or `haiku`.
  if (provider.driver === CLAUDE_AGENT_DRIVER) {
    return fallbackModels;
  }

  const fallbackSlugs = new Set(fallbackModels.map((model) => model.slug));
  // Settings already supply current custom models; cached rows could resurrect removed ones.
  return [
    ...fallbackModels,
    ...cachedModels.filter((model) => !model.isCustom && !fallbackSlugs.has(model.slug)),
  ];
};

export const orderProviderSnapshots = (
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<ServerProvider> =>
  [...providers].toSorted((left, right) => {
    const driverOrder = compareProviderDriverKinds(left.driver, right.driver);
    if (driverOrder !== 0) return driverOrder;

    const leftIsDefault = left.instanceId === defaultInstanceIdForDriver(left.driver);
    const rightIsDefault = right.instanceId === defaultInstanceIdForDriver(right.driver);
    if (leftIsDefault !== rightIsDefault) return leftIsDefault ? -1 : 1;

    // Stable sorting preserves user-authored order among custom instances.
    return 0;
  });

export const isCachedProviderCorrelated = (input: {
  readonly cachedProvider: ServerProvider;
  readonly fallbackProvider: ServerProvider;
}): boolean =>
  input.cachedProvider.instanceId === input.fallbackProvider.instanceId &&
  input.cachedProvider.driver === input.fallbackProvider.driver;

export const hydrateCachedProvider = (input: {
  readonly cachedProvider: ServerProvider;
  readonly fallbackProvider: ServerProvider;
}): ServerProvider => {
  if (!isCachedProviderCorrelated(input)) {
    return input.fallbackProvider;
  }

  if (
    !input.fallbackProvider.enabled ||
    input.cachedProvider.enabled !== input.fallbackProvider.enabled ||
    input.cachedProvider.auth.subscriptionSharing !==
      input.fallbackProvider.auth.subscriptionSharing
  ) {
    return input.fallbackProvider;
  }

  const {
    message: _fallbackMessage,
    probePending: _fallbackProbePending,
    ...fallbackWithoutTransientState
  } = input.fallbackProvider;
  const models = mergeProviderModels(
    input.fallbackProvider,
    input.fallbackProvider.models,
    input.cachedProvider.models,
  );
  const hydratedProvider: ServerProvider = {
    ...fallbackWithoutTransientState,
    statusFromCache: true,
    models: input.fallbackProvider.auth.subscriptionSharing
      ? models.map((model) =>
          model.supportsAudioInput ? { ...model, supportsAudioInput: false } : model,
        )
      : models,
    installed: input.cachedProvider.installed,
    version: input.cachedProvider.version,
    status: input.cachedProvider.status,
    auth: input.cachedProvider.auth,
    checkedAt: input.cachedProvider.checkedAt,
    slashCommands: input.cachedProvider.slashCommands,
    skills: input.cachedProvider.skills,
    // SCIENT-FORK: what `version` loads of Agent Plugins, so a session that starts before the first
    // check still gets plugin hooks. Saved without a version, it says nothing about this build.
    ...(input.cachedProvider.agentPlugins === undefined || input.cachedProvider.version === null
      ? {}
      : { agentPlugins: input.cachedProvider.agentPlugins }),
    // Not from a probe of this run. An older build can have saved it without an endpoint marker,
    // so analytics does not trust its model names. The first probe replaces it.
    modelsIncomplete: true,
  };

  return input.cachedProvider.message
    ? { ...hydratedProvider, message: input.cachedProvider.message }
    : hydratedProvider;
};

/** Require matching instanceId and driver before hydration; filenames alone cannot authorize routing. */
export const resolveProviderStatusCachePath = Effect.fn("resolveProviderStatusCachePath")(
  function* (input: {
    readonly cacheDir: string;
    readonly instanceId: ProviderInstanceId;
  }): Effect.fn.Return<string, never, Path.Path> {
    const path = yield* Path.Path;
    return path.join(input.cacheDir, `${input.instanceId}.json`);
  },
);

export const readProviderStatusCache = Effect.fn("providerStatusCache.readProviderStatusCache")(
  function* (filePath: string) {
    const fs = yield* FileSystem.FileSystem;
    const exists = yield* fs.exists(filePath).pipe(Effect.orElseSucceed(() => false));
    if (!exists) {
      return undefined;
    }

    const raw = yield* fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => ""));
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      return undefined;
    }

    return yield* decodeProviderStatusCache(trimmed).pipe(
      Effect.matchCauseEffect({
        onFailure: (cause) =>
          Effect.logWarning("failed to parse provider status cache, ignoring", {
            path: filePath,
            errorTag: causeErrorTag(cause),
          }).pipe(Effect.as(undefined)),
        // Older builds could persist in-flight lifecycle operations. Never
        // hydrate those process-local states into a new server process.
        onSuccess: (provider) => Effect.succeed(withoutTransientProviderState(provider)),
      }),
    );
  },
);

export const writeProviderStatusCache = (input: {
  readonly filePath: string;
  readonly provider: ServerProvider;
}) => {
  const durableProvider = withoutTransientProviderState(input.provider);
  return writeFileStringAtomically({
    filePath: input.filePath,
    contents: `${JSON.stringify(durableProvider, null, 2)}\n`,
  });
};
