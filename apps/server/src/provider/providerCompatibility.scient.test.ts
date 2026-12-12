import { assert, describe, it } from "@effect/vitest";
import { ProviderDriverKind } from "@t3tools/contracts";
import { satisfiesSemverRange } from "@t3tools/shared/semver";
import * as ModelManifest from "./ModelManifest.ts";
import {
  ProviderCompatibilityPolicy,
  releaseScopedCompatibilityPolicies,
  resolveManifestProviderCompatibility,
  resolveProviderCompatibility,
} from "./providerCompatibility.ts";
import preReleaseScopingCompatibility from "./testFixtures/pre-release-scoping-compatibility.json" with { type: "json" };

// Fetched compatibility policies are live production config for every installed Scient build.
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

describe("provider compatibility release scoping", () => {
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
});
