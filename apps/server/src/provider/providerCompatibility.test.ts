import { BUILT_IN_DRIVERS } from "./builtInDrivers.ts";
import { assert, describe, expect, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as ServerConfig from "../config.ts";
import * as ModelManifest from "./ModelManifest.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as ProviderInstanceRegistry from "./ProviderInstanceRegistry.ts";
import * as ProviderInstanceRegistryMutator from "./ProviderInstanceRegistryMutator.ts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import * as Schema from "effect/Schema";
import { OMP_MINIMUM_VERSION, OMP_SUPPORTED_MAJOR } from "@scientfactory/provider-runtime";
import { satisfiesSemverRange } from "@t3tools/shared/semver";
import {
  applyProviderCompatibility,
  ProviderCompatibilityPolicy,
  releaseScopedCompatibilityPolicies,
  resolveManifestProviderCompatibility,
  resolveProviderCompatibility,
} from "./providerCompatibility.ts";
import preReleaseScopingCompatibility from "./testFixtures/pre-release-scoping-compatibility.json" with { type: "json" };
import bundledManifest from "./model-manifest.json" with { type: "json" };

const decodeCompatibilityPolicies = Schema.decodeUnknownSync(
  Schema.Array(ProviderCompatibilityPolicy),
);
const driver = ProviderDriverKind.make("codex");
const policy: ProviderCompatibilityPolicy = {
  driver,
  t3CodeRange: ">=0.0.42",
  recommendedVersion: "2.0.0",
  recommendedRange: ">=2.0.0 <3.0.0",
  ranges: [
    { range: "<1.0.0", status: "broken" },
    { range: ">=1.0.0 <1.5.0", status: "unsupported" },
    { range: ">=1.5.0 <2.0.0", status: "graceful" },
    { range: ">=2.0.0 <3.0.0", status: "supported" },
  ],
};
const provider: ServerProvider = {
  driver,
  instanceId: ProviderInstanceId.make("codex-work"),
  enabled: true,
  installed: true,
  version: "0.9.0",
  status: "error",
  message: "Authentication failed",
  checkedAt: "2026-09-22T00:00:00Z",
  auth: { status: "unauthenticated" },
  models: [],
  skills: [],
  slashCommands: [],
};

const V2_RELEASE = "0.6.18";

describe("provider compatibility", () => {
  it("offers Homebrew metadata recovery only while installed and latest versions are incompatible", () => {
    const versionAdvisory = {
      status: "current",
      currentVersion: "1.0.0",
      latestVersion: "1.0.0",
      canUpdate: true,
      updateCommand: "brew upgrade --cask codex",
      checkedAt: provider.checkedAt,
      message: null,
    } as const;
    for (const [version, command] of [
      ["1.0.0", "brew upgrade --cask codex"],
      ["0.9.0", "brew upgrade codex"],
    ] as const) {
      const stale = {
        ...provider,
        version,
        versionAdvisory: {
          ...versionAdvisory,
          currentVersion: version,
          latestVersion: version,
          updateCommand: command,
        },
      };
      const result = applyProviderCompatibility(stale, [policy], []);
      assert.include(result.compatibilityAdvisory?.message ?? "", `brew update && ${command}`);
      assert.include(result.compatibilityAdvisory?.message ?? "", "environment's host");
      assert.include(result.compatibilityAdvisory?.message ?? "", "refresh provider status");
      assert.strictEqual(result.message, provider.message);
      assert.deepStrictEqual(result.versionAdvisory, stale.versionAdvisory);

      const refreshed = applyProviderCompatibility(
        { ...result, versionAdvisory: { ...stale.versionAdvisory, latestVersion: "2.0.0" } },
        [policy],
        [],
      );
      assert.strictEqual(refreshed.compatibilityAdvisory?.latestVersionStatus, "supported");
      assert.notInclude(refreshed.compatibilityAdvisory?.message ?? "", "brew update");
    }

    for (const advisory of [
      { ...versionAdvisory, updateCommand: "npm install -g @openai/codex@latest" },
      { ...versionAdvisory, updateCommand: null, canUpdate: false },
      { ...versionAdvisory, latestVersion: null },
      { ...versionAdvisory, latestVersion: "9.0.0" },
    ]) {
      const result = applyProviderCompatibility(
        { ...provider, versionAdvisory: advisory },
        [policy],
        [],
      );
      assert.notInclude(result.compatibilityAdvisory?.message ?? "", "brew update");
    }
  });

  it("bundles a compatibility policy for every versioned built-in harness", () => {
    for (const builtIn of BUILT_IN_DRIVERS) {
      // Droid is an arbitrary external ACP runtime. Its native release channel
      // does not have a stable semver contract that can be classified here.
      if (builtIn.driverKind === "droid") continue;
      if (builtIn.driverKind === "acpRegistry") continue;
      assert.isDefined(
        resolveProviderCompatibility(
          ModelManifest.BUNDLED_MODEL_MANIFEST.compatibility,
          builtIn.driverKind,
          null,
          builtIn.driverKind === "scient" ? "0.6.21" : V2_RELEASE,
        ),
        `Missing bundled compatibility policy for ${builtIn.driverKind}`,
      );
    }
  });

  it("introduces independent Scient Agent compatibility at its owned release", () => {
    const scient = ProviderDriverKind.make("scient");
    expect(
      resolveProviderCompatibility(
        ModelManifest.BUNDLED_MODEL_MANIFEST.compatibility,
        scient,
        null,
        "0.6.20",
      ),
    ).toBeUndefined();
    expect(
      resolveProviderCompatibility(
        ModelManifest.BUNDLED_MODEL_MANIFEST.compatibility,
        scient,
        "0.1.0",
        "0.6.21",
      ),
    ).toBeDefined();
  });

  it("supports Scient Agent 1.x only from the Scient release that drives it", () => {
    const status = (agent: string, scientRelease: string) =>
      resolveProviderCompatibility(
        ModelManifest.BUNDLED_MODEL_MANIFEST.compatibility,
        ProviderDriverKind.make("scient"),
        agent,
        scientRelease,
      )?.status;
    // Installed releases read this manifest from main: 0.6.31 cannot run 1.x.
    expect(status("1.0.0", "0.6.31")).toBe("unsupported");
    expect(status("0.1.13", "0.6.31")).toBe("supported");
    expect(status("1.0.0", "0.6.32")).toBe("supported");
    expect(status("2.0.0", "0.6.32")).toBe("unsupported");
  });

  it("uses Scient's documented Pi runtime floor", () => {
    const pi = ProviderDriverKind.make("pi");
    for (const [version, expected] of [
      ["0.84.2", "broken"],
      ["0.84.3", "unsupported"],
      ["0.84.4", "supported"],
      ["0.85.1", "supported"],
    ] as const) {
      assert.strictEqual(
        resolveProviderCompatibility(
          ModelManifest.BUNDLED_MODEL_MANIFEST.compatibility,
          pi,
          version,
        )?.status,
        expected,
      );
    }
  });

  it("scopes the Oh My Pi policy to Scient releases and caps it at the supported major", () => {
    const omp = ProviderDriverKind.make("omp");
    const bundled = ModelManifest.BUNDLED_MODEL_MANIFEST;
    const policy = bundled.compatibility?.find((entry) => entry.driver === omp);
    assert.strictEqual(policy?.t3CodeRange, ">=0.6.18");
    assert.strictEqual(
      policy?.recommendedRange,
      `>=${OMP_MINIMUM_VERSION} <${OMP_SUPPORTED_MAJOR + 1}.0.0`,
    );
    for (const t3CodeVersion of ["0.0.42", "0.6.18", "0.7.0"]) {
      for (const [version, expected] of [
        ["18.2.7", "unsupported"],
        [OMP_MINIMUM_VERSION, "supported"],
        ["18.99.0", "supported"],
        [`${OMP_SUPPORTED_MAJOR + 1}.0.0`, "unsupported"],
        ["20.1.0", "unsupported"],
      ] as const) {
        assert.strictEqual(
          resolveProviderCompatibility(bundled.compatibility, omp, version, t3CodeVersion)?.status,
          expected,
          `Scient ${t3CodeVersion} with Oh My Pi ${version}`,
        );
      }
    }
    // No shipped release before 0.6.18 contains Oh My Pi.
    assert.isUndefined(
      resolveProviderCompatibility(bundled.compatibility, omp, "18.3.1", "0.6.17"),
    );
    // The Oh My Pi policy edit is newer than the previous bundled manifest.
    assert.isAbove(Date.parse(bundled.updatedAt ?? ""), Date.parse("2026-09-26T14:30:00Z"));
  });

  it("supports Codex 0.156 and marks Codex without Thread.projectId broken", () => {
    const bundled = ModelManifest.BUNDLED_MODEL_MANIFEST.compatibility;
    for (const [t3CodeVersion, codexVersion, expected] of [
      ["0.0.42", "0.148.0", "broken"],
      ["0.0.42", "0.149.0", "unsupported"],
      ["0.0.42", "0.155.0", "unsupported"],
      ["0.0.42", "0.156.0", "supported"],
      ["0.0.43-nightly.20260924.2200", "0.153.3", "unsupported"],
      ["0.0.43-nightly.20260924.2200", "0.156.1", "supported"],
      ["0.6.18", "0.155.1", "unsupported"],
      ["0.6.18", "0.156.0", "supported"],
    ] as const) {
      assert.strictEqual(
        resolveProviderCompatibility(bundled, driver, codexVersion, t3CodeVersion)?.status,
        expected,
        `T3 Code ${t3CodeVersion} with Codex ${codexVersion}`,
      );
    }
  });

  it("keeps the Codex protocol floor of releases that predate the 0.156 protocol", () => {
    const bundled = ModelManifest.BUNDLED_MODEL_MANIFEST.compatibility;
    for (const [t3CodeVersion, codexVersion, expected] of [
      ["0.6.17", "0.128.0", "broken"],
      ["0.6.17", "0.129.0", "supported"],
      ["0.6.17", "0.155.1", "supported"],
      ["0.6.17", "0.157.1", "supported"],
    ] as const) {
      assert.strictEqual(
        resolveProviderCompatibility(bundled, driver, codexVersion, t3CodeVersion)?.status,
        expected,
        `Scient ${t3CodeVersion} with Codex ${codexVersion}`,
      );
    }
  });

  it("keeps what releases before release scoping resolve from main unchanged", () => {
    // 0.6.17 and earlier apply every fetched policy by literal version match.
    // Changing this fixture changes installed builds; do it only on purpose.
    const resolved = preReleaseScopingCompatibility.policies.map(({ driver }) => {
      const policy = ModelManifest.BUNDLED_MODEL_MANIFEST.compatibility?.find(
        (entry) => entry.driver === driver && satisfiesSemverRange("0.6.17", entry.t3CodeRange),
      );
      if (!policy) return { driver };
      // Those releases do not read `versionPattern`; the schema drops it when they decode.
      const { t3CodeRange: _range, versionPattern: _pattern, ...rest } = policy;
      return rest;
    });
    assert.deepStrictEqual(resolved, preReleaseScopingCompatibility.policies);
  });

  it("applies only fetched policies that name a Scient release to release builds", () => {
    const upstream = { ...policy, t3CodeRange: ">=0.0.42" };
    const upstreamBounded = { ...policy, t3CodeRange: ">=0.0.42 <1.0.0" };
    const scoped = { ...policy, t3CodeRange: ">=0.6.17 <0.7.0" };
    const unscopedUpper = { ...policy, t3CodeRange: "<0.6.18" };
    const upstreamUpper = { ...policy, t3CodeRange: "<0.1.0" };
    assert.deepStrictEqual(
      releaseScopedCompatibilityPolicies(
        [upstream, upstreamBounded, scoped, unscopedUpper, upstreamUpper],
        "0.6.18",
      ),
      [scoped, unscopedUpper],
    );
    assert.deepStrictEqual(releaseScopedCompatibilityPolicies([upstream, scoped], "0.0.42"), [
      upstream,
      scoped,
    ]);
  });

  it("lets a release keep its bundled policy when main changes an upstream policy", () => {
    const bundled = [{ ...policy, t3CodeRange: ">=0.0.42" }];
    const fetched = [
      {
        ...policy,
        t3CodeRange: ">=0.0.42",
        ranges: [{ range: ">=0.0.0", status: "broken" as const }],
        recommendedVersion: undefined,
        recommendedRange: undefined,
      },
    ].map(({ recommendedVersion: _version, recommendedRange: _range, ...entry }) => entry);
    const resolve = (t3CodeVersion: string) =>
      resolveManifestProviderCompatibility({
        manifest: fetched,
        bundled,
        driver,
        version: "2.0.0",
        t3CodeVersion,
      })?.status;
    assert.strictEqual(resolve("0.6.18"), "supported");
    assert.strictEqual(resolve("0.0.42"), "broken");
  });

  it("matches development builds as newer than every Scient release", () => {
    const scoped = (t3CodeRange: string, status: "supported" | "broken") => ({
      ...policy,
      t3CodeRange,
      recommendedVersion: undefined,
      recommendedRange: undefined,
      ranges: [{ range: ">=0.0.0", status }],
    });
    const policies = [scoped("<0.6.18", "supported"), scoped(">=0.6.18", "broken")].map(
      ({ recommendedVersion: _version, recommendedRange: _range, ...entry }) => entry,
    );
    for (const [t3CodeVersion, expected] of [
      ["0.0.42", "broken"],
      ["0.0.43-nightly.20260924.2200", "broken"],
      ["0.6.17", "supported"],
      ["0.6.18", "broken"],
      ["0.7.0", "broken"],
    ] as const) {
      assert.strictEqual(
        resolveProviderCompatibility(policies, driver, "1.0.0", t3CodeVersion)?.status,
        expected,
        `build ${t3CodeVersion}`,
      );
    }
  });

  it("keeps releases before V2 on the OpenCode 1 policy they shipped with", () => {
    // Older builds fetch main's manifest; their V1 orchestrator cannot drive OpenCode 2.
    const opencode = ProviderDriverKind.make("opencode");
    for (const [version, expected] of [
      ["1.14.19", "supported"],
      ["2.0.18", "broken"],
      ["1.14.18", "broken"],
    ] as const) {
      const advisory = resolveProviderCompatibility(
        ModelManifest.BUNDLED_MODEL_MANIFEST.compatibility,
        opencode,
        version,
        "0.6.17",
      );
      assert.strictEqual(advisory?.status, expected, `OpenCode ${version} on 0.6.17`);
      assert.strictEqual(advisory?.recommendedVersion, "1.14.19");
    }
    // The current policy rates a prerelease or build by its base version.
    for (const [version, expected] of [
      ["1.13.0-beta.1", "broken"],
      ["1.13.0+abc123", "broken"],
      ["2.1.0-rc.1", "supported"],
    ] as const) {
      assert.strictEqual(
        resolveProviderCompatibility(
          ModelManifest.BUNDLED_MODEL_MANIFEST.compatibility,
          opencode,
          version,
        )?.status,
        expected,
        `OpenCode ${version}`,
      );
    }
    // Pi remains available to Scient releases that already shipped its driver.
    assert.isDefined(
      resolveProviderCompatibility(
        ModelManifest.BUNDLED_MODEL_MANIFEST.compatibility,
        ProviderDriverKind.make("pi"),
        "1.0.0",
        "0.6.17",
      ),
    );
  });

  it("supports OpenCode 2 and gives OpenCode 1.x limited support", () => {
    const opencode = ProviderDriverKind.make("opencode");
    for (const [version, expected] of [
      ["2.0.18", "supported"],
      ["2.1.0", "supported"],
      ["2.0.17", "unsupported"],
      ["2.0.0", "unsupported"],
      ["1.99.0", "graceful"],
      ["1.14.19", "graceful"],
      ["1.14.18", "broken"],
    ] as const) {
      for (const t3CodeVersion of [V2_RELEASE, "0.0.46-preview.20261002.2598"]) {
        const advisory = resolveProviderCompatibility(
          ModelManifest.BUNDLED_MODEL_MANIFEST.compatibility,
          opencode,
          version,
          t3CodeVersion,
        );
        assert.strictEqual(advisory?.status, expected, `OpenCode ${version} on ${t3CodeVersion}`);
        assert.strictEqual(advisory?.recommendedRange, ">=2.0.18");
      }
    }
    const ready = applyProviderCompatibility(
      { ...provider, driver: opencode, version: "1.18.33", status: "ready", message: undefined },
      undefined,
      ModelManifest.BUNDLED_MODEL_MANIFEST.compatibility,
    );
    assert.strictEqual(ready.status, "ready");
    assert.strictEqual(
      ready.compatibilityAdvisory?.status,
      resolveProviderCompatibility(
        ModelManifest.BUNDLED_MODEL_MANIFEST.compatibility,
        opencode,
        "1.18.33",
      )?.status,
    );
  });
  it("compares Cursor build dates without treating semver prereleases as stable", () => {
    const cursor = ProviderDriverKind.make("cursor");
    const cursorPolicy: ProviderCompatibilityPolicy = {
      driver: cursor,
      t3CodeRange: policy.t3CodeRange,
      versionPattern: "^(\\d{4}\\.\\d{2}\\.\\d{2})-[a-f0-9]+$",
      ranges: [
        { range: "<2026.05.09", status: "unsupported" },
        { range: ">=2026.05.09", status: "supported" },
      ],
    };
    for (const [version, expected] of [
      ["2026.05.08-a1b2c3d", "unsupported"],
      ["2026.05.09-a1b2c3d", "supported"],
      ["2026.09.22-f2b0fcd", "supported"],
      ["2026.05.09", "supported"],
      ["2026.05.09-beta.1", "unknown"],
    ] as const) {
      assert.strictEqual(
        resolveProviderCompatibility([cursorPolicy], cursor, version)?.status,
        expected,
      );
    }
    assert.strictEqual(
      resolveProviderCompatibility([policy], driver, "2.0.0-a1b2c3d")?.status,
      "unknown",
    );
  });

  // SCIENT-FORK: Scient's managed Antigravity runtime is the 1.4.5 ACP harness, so T3's
  // "below 1.5 is broken" policy is not taken; the 1.5 native CLI stays supported.
  it("keeps Scient's managed Antigravity harness supported beside the 1.5 CLI", () => {
    const policies = decodeCompatibilityPolicies(bundledManifest.compatibility);
    const antigravity = ProviderDriverKind.make("antigravity");
    for (const [version, expected] of [
      ["1.4.5", "supported"],
      ["agy_acp_server_1.4.5", "supported"],
      ["1.4.9", "unknown"],
      ["1.5.11", "supported"],
    ] as const) {
      assert.strictEqual(
        resolveProviderCompatibility(policies, antigravity, version)?.status,
        expected,
        version,
      );
    }
    const supported = resolveProviderCompatibility(policies, antigravity, "1.5.11");
    assert.strictEqual(supported?.status, "supported");
    assert.strictEqual(supported?.recommendedRange, ">=1.5.22 <2");
    // Stable releases before 0.1.10 cannot install the CLI, so they keep the policy they shipped with.
    assert.strictEqual(
      resolveProviderCompatibility(policies, antigravity, "1.4.5", "0.1.9")?.status,
      "supported",
    );
  });

  it("classifies boundaries and treats unlisted versions and release tags as unknown", () => {
    for (const [version, expected] of [
      ["0.9.9", "broken"],
      ["1.0.0", "unsupported"],
      ["1.5.0", "graceful"],
      ["2.0.0", "supported"],
      ["v2.0.0", "supported"],
      ["3.0.0", "unknown"],
      ["2.0.0-beta.1", "unknown"],
      [null, "unknown"],
    ] as const) {
      assert.strictEqual(resolveProviderCompatibility([policy], driver, version)?.status, expected);
    }
    assert.strictEqual(
      resolveProviderCompatibility([policy], driver, "0.9.0")?.message,
      "This provider version is known to be incompatible with this Scient release. Use 2.0.0.",
    );
    assert.isUndefined(
      resolveProviderCompatibility(
        [{ ...policy, t3CodeRange: ">=0.7.0" }],
        driver,
        "0.9.0",
        "0.6.17",
      ),
    );
  });

  it("relaxes remote policy without losing probe errors, and falls back when a policy is omitted", () => {
    const broken = applyProviderCompatibility(provider, [], [policy]);
    assert.strictEqual(broken.compatibilityAdvisory?.status, "broken");
    const relaxed = { ...policy, ranges: [{ range: ">=0.0.0", status: "supported" as const }] };
    const supported = applyProviderCompatibility(broken, [relaxed], [policy]);
    assert.strictEqual(supported.compatibilityAdvisory?.status, "supported");
    assert.strictEqual(supported.status, "error");
    assert.strictEqual(supported.message, "Authentication failed");
    assert.strictEqual(
      applyProviderCompatibility(supported, [{ ...policy, t3CodeRange: "<0.0.42" }], [policy])
        .compatibilityAdvisory?.status,
      "broken",
    );
    const removed = applyProviderCompatibility(supported, [], []);
    assert.isUndefined(removed.compatibilityAdvisory);
    assert.strictEqual(removed.status, "error");
    assert.strictEqual(removed.message, "Authentication failed");
    assert.isUndefined(
      applyProviderCompatibility({ ...broken, enabled: false }, [], [policy]).compatibilityAdvisory,
    );
    assert.isUndefined(
      applyProviderCompatibility({ ...broken, installed: false }, [], [policy])
        .compatibilityAdvisory,
    );
  });

  it("rejects invalid ranges and recommendations outside the first supported match", () => {
    const decode = Schema.decodeUnknownSync(ProviderCompatibilityPolicy);
    assert.doesNotThrow(() => decode(policy));
    const prefixed = decode({
      ...policy,
      t3CodeRange: ">=v0.6 || <v0.1",
      recommendedRange: "^v2",
      ranges: [{ range: ">=v2.0 <v3", status: "supported" }],
    });
    assert.strictEqual(
      resolveProviderCompatibility([prefixed], driver, "2.0.0", "0.0.45")?.status,
      "supported",
    );
    assert.strictEqual(
      resolveProviderCompatibility([prefixed], driver, "3.0.0", "0.0.45")?.status,
      "unknown",
    );
    for (const invalid of [
      { ...policy, t3CodeRange: "*" },
      { ...policy, recommendedVersion: "3.0.0" },
      { ...policy, ranges: [{ range: ">=2.0.0 garbage", status: "supported" }] },
      { ...policy, recommendedVersion: "2.0.0; echo unsafe" },
      { ...policy, ranges: [{ range: ">=0.0.0", status: "broken" }, ...policy.ranges] },
    ])
      assert.throws(() => decode(invalid));
  });
});

it.effect("a remote policy refresh preserves a newer health result on the registry stream", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const health = yield* Ref.make<ServerProvider>({
      ...provider,
      status: "ready" as ServerProvider["status"],
      message: "Healthy",
    });
    const manifest = yield* Ref.make<ModelManifest.ModelManifestData>({
      version: 1,
      currentModels: {},
      compatibility: [policy],
    });
    const instance: ProviderInstance = {
      instanceId: provider.instanceId,
      driverKind: driver,
      enabled: true,
      displayName: undefined,
      continuationIdentity: { driverKind: driver, continuationKey: "test-codex" },
      snapshot: {
        getSnapshot: Ref.get(health),
        refresh: Ref.get(health),
        streamChanges: Stream.empty,
        applyUsageLimits: () => Effect.void,
        resolveMaintenance: () =>
          Effect.succeed(
            makeManualOnlyProviderMaintenanceCapabilities({ provider: driver, packageName: null }),
          ),
      },
      orchestrationAdapter: {} as ProviderInstance["orchestrationAdapter"],
      textGeneration: {} as ProviderInstance["textGeneration"],
    };
    const refresh = Deferred.succeed(started, undefined).pipe(
      Effect.andThen(Deferred.await(release)),
      Effect.andThen(
        Ref.updateAndGet(manifest, (current) => ({
          ...current,
          compatibility: [
            { ...policy, ranges: [{ range: ">=0.0.0", status: "supported" as const }] },
          ],
        })),
      ),
    );
    const layerDependencies = Layer.mergeAll(
      ProviderLatestVersions.layer,
      Layer.succeed(ModelManifest.ModelManifest, {
        current: Ref.get(manifest),
        refresh,
        forceRefresh: refresh,
        refreshOnDemand: refresh,
        refreshInBackground: Effect.void,
      }),
      Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
        getInstance: (id) => Effect.succeed(id === instance.instanceId ? instance : undefined),
        listInstances: Effect.succeed([instance]),
        listUnavailable: Effect.succeed([]),
        streamChanges: Stream.empty,
        subscribeChanges: Effect.flatMap(PubSub.unbounded<void>(), PubSub.subscribe),
      }),
      ServerConfig.layerTest(process.cwd(), { prefix: "compatibility-registry-test" }).pipe(
        Layer.provideMerge(NodeServices.layer),
      ),
    );
    yield* Effect.gen(function* () {
      const registry = yield* ProviderRegistry.ProviderRegistry;
      yield* Deferred.await(started);
      assert.strictEqual(
        (yield* registry.getProviders)[0]?.compatibilityAdvisory?.status,
        "broken",
      );
      yield* Ref.set(health, provider);
      const latestHealth = yield* registry.refreshInstance(provider.instanceId);
      assert.strictEqual(latestHealth[0]?.message, "Authentication failed");
      const supported = yield* Stream.toPull(
        registry.streamChanges.pipe(
          Stream.filter((snapshots) => snapshots[0]?.compatibilityAdvisory?.status === "supported"),
        ),
      );
      const subscribed = yield* supported.pipe(Effect.forkScoped({ startImmediately: true }));
      yield* Deferred.succeed(release, undefined);
      const updated = (yield* Fiber.join(subscribed))[0]?.[0];
      assert.strictEqual(updated?.compatibilityAdvisory?.status, "supported");
      assert.strictEqual(updated?.status, "error");
      assert.strictEqual(updated?.message, "Authentication failed");
    }).pipe(
      Effect.provide(
        ProviderRegistry.layer.pipe(
          Layer.provide(layerDependencies),
          Layer.provide(
            Layer.mock(ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutator)({}),
          ),
        ),
      ),
      // A login shell that prints nothing, so the refresh never takes PATH from the developer's profile.
      Effect.provideService(HostProcess.Environment, { ...process.env, SHELL: "/usr/bin/true" }),
    );
  }),
);
