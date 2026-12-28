import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { ProviderDriverKind, type ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as ProviderInstallationGate from "../../provider/ProviderInstallationGate.ts";
import { ProviderInstanceRegistry } from "../../provider/ProviderInstanceRegistry.ts";
import { deriveProviderInstanceConfigMap } from "../../provider/ProviderInstanceRegistryHydration.ts";
import { SourceControlProviderRegistry } from "../../sourceControl/SourceControlProviderRegistry.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as TextGeneration from "../TextGeneration.ts";
import * as TextGenerators from "../TextGenerators.ts";

/** Run caller-level metadata tests through the real instance/model resolver. */
export const makeNativeTextGeneration = (
  driver: "pi" | "omp",
  instanceId: ProviderInstanceId,
  overrides: Partial<TextGeneration.TextGeneration["Service"]>,
) => {
  const textGeneration = TextGeneration.TextGeneration.of({
    generateCommitMessage: Effect.fn("TextGeneration.generateCommitMessage")(function () {
      return Effect.die("Unexpected commit generation");
    }),
    generatePrContent: Effect.fn("TextGeneration.generatePrContent")(function () {
      return Effect.die("Unexpected pull-request generation");
    }),
    generateBranchName: Effect.fn("TextGeneration.generateBranchName")(function () {
      return Effect.die("Unexpected branch generation");
    }),
    generateThreadTitle: Effect.fn("TextGeneration.generateThreadTitle")(function () {
      return Effect.die("Unexpected title generation");
    }),
    generateReviewGuide: Effect.fn("TextGeneration.generateReviewGuide")(function () {
      return Effect.die("Unexpected review guide generation");
    }),
    generateTranscriptionPostProcessing: Effect.fn(
      "TextGeneration.generateTranscriptionPostProcessing",
    )(function () {
      return Effect.die("Unexpected transcript cleanup");
    }),
    ...overrides,
  });
  const instance: ProviderInstance = {
    instanceId,
    driverKind: ProviderDriverKind.make(driver),
    continuationIdentity: { driverKind: ProviderDriverKind.make(driver), continuationKey: "test" },
    displayName: undefined,
    enabled: true,
    snapshot: {
      resolveMaintenance: () => Effect.die("Automatic generation must not resolve maintenance"),
      refresh: Effect.die("Automatic generation must not launch discovery"),
      streamChanges: Stream.empty,
      applyUsageLimits: () => Effect.void,
      getSnapshot: Effect.succeed({
        instanceId,
        driver: ProviderDriverKind.make(driver),
        enabled: true,
        installed: true,
        version: "1.0.0",
        status: "ready",
        auth: { status: "unknown" },
        checkedAt: "2026-10-02T00:00:00.000Z",
        models: [
          {
            slug: "local/native",
            name: "Local",
            isCustom: false,
            capabilities: null,
            isDefault: true,
          },
        ],
        slashCommands: [],
        skills: [],
      }),
    },
    orchestrationAdapter: {
      instanceId,
      driver: ProviderDriverKind.make(driver),
      getCapabilities: () => Effect.die("Metadata generation must not use orchestration"),
      planSelectionTransition: () => Effect.die("Metadata generation must not switch sessions"),
      openSession: () => Effect.die("Metadata generation must not open an agent session"),
    },
    textGeneration,
  };
  return TextGeneration.make.pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.mock(ProviderInstanceRegistry)({
          getInstance: (id) => Effect.succeed(id === instanceId ? instance : undefined),
          listInstances: Effect.succeed([instance]),
        }),
        ServerSettings.layerTest(),
        ProviderInstallationGate.layer,
        Layer.mock(TextGenerators.TextGenerators)({ runner: () => Effect.undefined }),
        Layer.mock(SourceControlProviderRegistry)({
          resolveLink: () => Effect.die("No source-control link expected"),
        }),
      ),
    ),
  );
};

/** No explicit metadata selection: only this native instance is enabled. */
export const nativeOnlySettings = (driver: "pi" | "omp", instanceId: ProviderInstanceId) => {
  const disabledDefaults = Object.fromEntries(
    Object.entries(deriveProviderInstanceConfigMap(DEFAULT_SERVER_SETTINGS)).map(
      ([defaultId, instance]) => [defaultId, { ...instance, enabled: false }],
    ),
  );
  return {
    providerInstances: {
      ...disabledDefaults,
      [instanceId]: { driver: ProviderDriverKind.make(driver), enabled: true },
    },
  };
};
