import { describe, expect, it } from "@effect/vitest";
import { AntigravitySettings } from "@t3tools/contracts/settings";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfigMap,
} from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  defaultProviderContinuationIdentity,
  type AnyProviderDriver,
  type ProviderDriverCreateInput,
  type ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { SECRET_REDACTED } from "../settingsSecrets.ts";
import { makeProviderInstanceRegistry } from "./ProviderInstanceRegistry.ts";

const decodeAntigravitySettingsForTest = Schema.decodeSync(AntigravitySettings);

/** Explicit disables in either the settings envelope or raw config always win.
 * Otherwise prefer the envelope, decoded config (including driver defaults), then true.
 * Antigravity's decoded default enables first-run onboarding. */
describe("ProviderInstanceRegistryLive — enabled resolution", () => {
  const antigravityDriverKind = ProviderDriverKind.make("antigravity");
  const layerUnusedSecretResolver = Layer.mock(SecretResolver.SecretResolver)({});

  /**
   * Envelope `config` payloads are *raw* blobs — the registry decodes them
   * through `driver.configSchema` itself. Fixtures must therefore stay raw:
   * pre-decoding would inject Antigravity's `enabled:true` decoding
   * default into cases that are supposed to carry no flag at all.
   */
  const makeAntigravityConfig = (enabled?: boolean): unknown => ({
    binaryPath: "agy",
    customModels: [],
    ...(enabled === undefined ? {} : { enabled }),
  });

  const makeRecordingDriver = (
    created: Array<{ readonly instanceId: string; readonly enabled: boolean }>,
  ): AnyProviderDriver => ({
    driverKind: antigravityDriverKind,
    metadata: { displayName: "Antigravity", supportsMultipleInstances: true },
    configSchema: AntigravitySettings,
    defaultConfig: (): AntigravitySettings =>
      decodeAntigravitySettingsForTest({}) as AntigravitySettings,
    create: ({ instanceId, enabled }: ProviderDriverCreateInput<AntigravitySettings>) =>
      Effect.sync(() => {
        created.push({ instanceId, enabled });
        return {
          instanceId,
          driverKind: antigravityDriverKind,
          continuationIdentity: defaultProviderContinuationIdentity({
            driverKind: antigravityDriverKind,
            instanceId,
          }),
          displayName: undefined,
          enabled,
          snapshot: {} as ProviderInstance["snapshot"],
          orchestrationAdapter: {} as ProviderInstance["orchestrationAdapter"],
          textGeneration: {} as ProviderInstance["textGeneration"],
        } satisfies ProviderInstance;
      }),
  });

  it.effect("advertises podcast writing only for an instance with the actual operation", () =>
    Effect.gen(function* () {
      const supported = ProviderInstanceId.make("with_podcast_writer");
      const unsupported = ProviderInstanceId.make("without_podcast_writer");
      const base = makeRecordingDriver([]);
      const driver: AnyProviderDriver = {
        ...base,
        create: (input) =>
          base.create(input).pipe(
            Effect.map((instance) => {
              const snapshot: ServerProvider = {
                instanceId: input.instanceId,
                driver: instance.driverKind,
                enabled: true,
                installed: true,
                status: "ready",
                auth: { status: "authenticated" },
                version: null,
                checkedAt: "2026-01-01T00:00:00Z",
                models: [],
                slashCommands: [],
                skills: [],
                ...(input.instanceId === unsupported
                  ? { supportsPodcastTextGeneration: true }
                  : {}),
              };
              return {
                ...instance,
                snapshot: { ...instance.snapshot, getSnapshot: Effect.succeed(snapshot) },
                textGeneration: {
                  ...instance.textGeneration,
                  ...(input.instanceId === supported
                    ? { generatePodcastText: () => Effect.succeed({ reply: "A script." }) }
                    : {}),
                },
              };
            }),
          ),
      };
      const { registry } = yield* makeProviderInstanceRegistry({
        drivers: [driver],
        configMap: {
          [supported]: { driver: antigravityDriverKind, config: {} },
          [unsupported]: { driver: antigravityDriverKind, config: {} },
        },
      });
      const read = (instanceId: ProviderInstanceId) =>
        registry
          .getInstance(instanceId)
          .pipe(Effect.flatMap((instance) => instance!.snapshot.getSnapshot));
      expect((yield* read(supported)).supportsPodcastTextGeneration).toBe(true);
      expect((yield* read(unsupported)).supportsPodcastTextGeneration).toBeUndefined();
    }).pipe(Effect.provide(layerUnusedSecretResolver)),
  );

  it.effect("withholds unresolved credentials before creation and preserves config errors", () =>
    Effect.gen(function* () {
      const created: Array<{ readonly instanceId: string; readonly enabled: boolean }> = [];
      const { registry } = yield* makeProviderInstanceRegistry({
        drivers: [makeRecordingDriver(created)],
        configMap: {
          [ProviderInstanceId.make("config_marker")]: {
            driver: antigravityDriverKind,
            config: { apiKey: SECRET_REDACTED },
          },
          [ProviderInstanceId.make("invalid_config")]: {
            driver: antigravityDriverKind,
            config: { apiKey: SECRET_REDACTED, binaryPath: false },
          },
          [ProviderInstanceId.make("env_marker")]: {
            driver: antigravityDriverKind,
            environment: [{ name: "TOKEN", value: "", sensitive: true, valueRedacted: true }],
          },
          [ProviderInstanceId.make("materialized_env")]: {
            driver: antigravityDriverKind,
            environment: [
              { name: "TOKEN", value: "materialized-token", sensitive: true, valueRedacted: true },
            ],
          },
          [ProviderInstanceId.make("ordinary_empty_env")]: {
            driver: antigravityDriverKind,
            environment: [{ name: "OPTION", value: "", sensitive: false }],
          },
          [ProviderInstanceId.make("explicit_empty_secret")]: {
            driver: antigravityDriverKind,
            config: { apiKey: "" },
          },
          [ProviderInstanceId.make("nonsecret_marker")]: {
            driver: antigravityDriverKind,
            config: { binaryPath: SECRET_REDACTED, apiKey: "actual-key" },
          },
        },
      });
      expect(created.map((entry) => entry.instanceId).toSorted()).toEqual(
        [
          "materialized_env",
          "ordinary_empty_env",
          "explicit_empty_secret",
          "nonsecret_marker",
        ].toSorted(),
      );
      const unavailable = yield* registry.listUnavailable;
      expect(unavailable).toHaveLength(3);
      expect(
        unavailable.find((entry) => entry.instanceId === "invalid_config")?.unavailableReason,
      ).toContain("Invalid config");
      for (const id of ["config_marker", "env_marker"]) {
        const snapshot = unavailable.find((entry) => entry.instanceId === id);
        expect(snapshot?.availability).toBe("unavailable");
        expect(snapshot?.enabled).toBe(false);
        expect(snapshot?.unavailableReason).toContain("credentials could not be read");
        expect(snapshot?.unavailableReason).not.toContain(SECRET_REDACTED);
      }
    }).pipe(Effect.provide(layerUnusedSecretResolver)),
  );

  it.effect("resolves every envelope/config flag combination per most-restrictive-wins", () =>
    Effect.gen(function* () {
      const created: Array<{ readonly instanceId: string; readonly enabled: boolean }> = [];
      const cases: ReadonlyArray<{
        readonly id: string;
        readonly envelope: boolean | undefined;
        readonly configFlag: boolean | undefined;
        readonly expected: boolean;
      }> = [
        { id: "ag_cfg_false", envelope: undefined, configFlag: false, expected: false },
        { id: "ag_env_true_cfg_false", envelope: true, configFlag: false, expected: false },
        { id: "ag_env_false_cfg_true", envelope: false, configFlag: true, expected: false },
        { id: "ag_no_flags", envelope: undefined, configFlag: undefined, expected: true },
      ];

      const configMap: ProviderInstanceConfigMap = Object.fromEntries(
        cases.map((testCase) => [
          testCase.id,
          {
            driver: antigravityDriverKind,
            ...(testCase.envelope === undefined ? {} : { enabled: testCase.envelope }),
            config: makeAntigravityConfig(testCase.configFlag),
          },
        ]),
      );

      const { registry } = yield* makeProviderInstanceRegistry({
        drivers: [makeRecordingDriver(created)],
        configMap,
      });

      const instances = yield* registry.listInstances;
      expect(instances).toHaveLength(cases.length);
      expect(created.map((entry) => entry.instanceId).toSorted()).toEqual(
        cases.map((testCase) => testCase.id).toSorted(),
      );
      for (const testCase of cases) {
        const recorded = created.find((entry) => entry.instanceId === testCase.id);
        expect(recorded?.enabled).toBe(testCase.expected);
        const instance = yield* registry.getInstance(ProviderInstanceId.make(testCase.id));
        expect(instance?.enabled).toBe(testCase.expected);
      }

      // No entry may leak into the unavailable bucket — every case decodes
      // cleanly through the real schema.
      const unavailable = yield* registry.listUnavailable;
      expect(unavailable).toEqual([]);
    }).pipe(
      Effect.provide(layerUnusedSecretResolver),
      Effect.provideService(
        ProviderEventLoggers.ProviderEventLoggers,
        ProviderEventLoggers.NoOpProviderEventLoggers,
      ),
    ),
  );
});
