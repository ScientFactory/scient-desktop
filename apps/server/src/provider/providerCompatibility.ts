import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ProviderSetupError } from "@t3tools/contracts/providerSetup";
import {
  ServerProviderCompatibilityStatus,
  type ServerProvider,
  type ServerProviderCompatibilityAdvisory,
} from "@t3tools/contracts/server";
import { brokenVersionDetail } from "@t3tools/provider-core/server/compatibility";
import {
  compareSemverVersions,
  normalizeSemverVersion,
  satisfiesSemverRange,
} from "@t3tools/shared/semver";
import * as Schema from "effect/Schema";
import packageJson from "../../package.json" with { type: "json" };

const StableVersion = TrimmedNonEmptyString.pipe(
  Schema.check(Schema.makeFilter((value) => /^\d+\.\d+\.\d+$/.test(value))),
);
const VersionRange = TrimmedNonEmptyString.pipe(
  Schema.check(
    Schema.makeFilter((value) =>
      value.split("||").every((group) => {
        const tokens = group.trim().split(/\s+/);
        return tokens.every((token) => /^(?:\^|>=|>|<=|<|=)?v?\d+(?:\.\d+){0,2}$/.test(token));
      }),
    ),
  ),
);
const compilePattern = (pattern: string) => {
  try {
    return new RegExp(pattern, "u");
  } catch {
    return undefined;
  }
};
const Policy = Schema.Struct({
  driver: TrimmedNonEmptyString,
  t3CodeRange: VersionRange,
  /** Matches a reported version that is not plain `X.Y.Z`; its first group is the version to rate. */
  versionPattern: Schema.optionalKey(
    TrimmedNonEmptyString.pipe(
      Schema.check(Schema.makeFilter((value) => compilePattern(value) !== undefined)),
    ),
  ),
  recommendedRange: Schema.optionalKey(VersionRange),
  recommendedVersion: Schema.optionalKey(StableVersion),
  ranges: Schema.Array(
    Schema.Struct({
      range: VersionRange,
      status: ServerProviderCompatibilityStatus,
    }),
  ),
});

export const ProviderCompatibilityPolicy = Policy.pipe(
  Schema.check(
    Schema.makeFilter(
      (policy) => {
        const version = policy.recommendedVersion;
        if (version === undefined) return true;
        return (
          (policy.recommendedRange === undefined ||
            satisfiesSemverRange(version, policy.recommendedRange)) &&
          policy.ranges.find((entry) => satisfiesSemverRange(version, entry.range))?.status ===
            "supported"
        );
      },
      { expected: "a recommended version in a supported range" },
    ),
  ),
);
export type ProviderCompatibilityPolicy = typeof ProviderCompatibilityPolicy.Type;

const FIRST_SCIENT_RELEASE_VERSION = "0.6.0";
const DEVELOPMENT_BUILD_VERSION = `${Number.MAX_SAFE_INTEGER}.0.0`;

/** Installed builds fetch main's manifest, so new policies target the next Scient release.
 * Stamped releases use their Scient version; unstamped development builds sort above releases. */
function compatibilityBuildVersion(buildVersion: string): string {
  return compareSemverVersions(buildVersion, FIRST_SCIENT_RELEASE_VERSION) < 0
    ? DEVELOPMENT_BUILD_VERSION
    : buildVersion;
}

export function resolveProviderCompatibility(
  policies: ReadonlyArray<ProviderCompatibilityPolicy> | undefined,
  driver: ProviderDriverKind,
  version: string | null,
  t3CodeVersion = packageJson.version,
): ServerProviderCompatibilityAdvisory | undefined {
  const buildVersion = compatibilityBuildVersion(t3CodeVersion);
  const policy = policies?.find(
    (entry) => entry.driver === driver && satisfiesSemverRange(buildVersion, entry.t3CodeRange),
  );
  if (!policy) return undefined;
  const unprefixed = version?.replace(/^v/, "");
  // Without a pattern, build hashes, revisions and prereleases stay unknown.
  const pattern = policy.versionPattern ? compilePattern(policy.versionPattern) : undefined;
  const stable = (pattern && unprefixed?.match(pattern)?.[1]) || unprefixed;
  const status =
    stable && /^\d+\.\d+\.\d+$/.test(stable)
      ? (policy.ranges.find((entry) => satisfiesSemverRange(stable, entry.range))?.status ??
        "unknown")
      : "unknown";
  const message =
    status === "broken"
      ? "This provider version is known to be incompatible with this Scient release."
      : status === "unsupported"
        ? "This provider version is outside the supported range for this Scient release."
        : status === "graceful"
          ? "This provider version has limited compatibility with this Scient release."
          : null;
  const recommendedVersion = policy.recommendedVersion ?? null;
  const recommendedRange = policy.recommendedRange ?? null;
  const recommendation = recommendedVersion ?? recommendedRange;
  return {
    status,
    message: message && recommendation ? `${message} Use ${recommendation}.` : message,
    recommendedVersion,
    recommendedRange,
  };
}

const isScientVersion = (version: string) =>
  compareSemverVersions(normalizeSemverVersion(version), FIRST_SCIENT_RELEASE_VERSION) >= 0;

/**
 * A range is written for Scient releases when every alternative is bounded in
 * Scient's version space: its lower bound is a Scient release, or it has only
 * an upper bound above the first release (`<0.6.18`). Upstream ranges start in
 * T3's 0.0.x space (`>=0.0.42`, `>=0.0.42 <1.0.0`).
 */
function namesScientRelease(range: string): boolean {
  return range.split("||").every((group) => {
    const comparators = [...group.matchAll(/(\^|>=|>|<=|<|=)?\s*v?(\d+(?:\.\d+){0,2})/g)];
    const lower = comparators.filter(([, operator]) => operator !== "<" && operator !== "<=");
    const bounds = lower.length > 0 ? lower : comparators;
    return (
      bounds.length > 0 &&
      bounds.every(([, , version]) => version !== undefined && isScientVersion(version))
    );
  });
}

/**
 * The fetched manifest's policies that may apply to this build. The manifest
 * is fetched from `main`, where upstream policies use T3's 0.0.x version space
 * and describe `main`'s code. A release build therefore applies only policies
 * whose range names a Scient release; everything else comes from its bundle.
 */
export function releaseScopedCompatibilityPolicies(
  policies: ReadonlyArray<ProviderCompatibilityPolicy> | undefined,
  t3CodeVersion = packageJson.version,
): ReadonlyArray<ProviderCompatibilityPolicy> | undefined {
  if (compatibilityBuildVersion(t3CodeVersion) !== t3CodeVersion) return policies;
  return policies?.filter((policy) => namesScientRelease(policy.t3CodeRange));
}

/** A fetched policy scoped to this build replaces its bundled policy; omission keeps the bundle. */
export function resolveManifestProviderCompatibility(input: {
  readonly manifest: ReadonlyArray<ProviderCompatibilityPolicy> | undefined;
  readonly bundled: ReadonlyArray<ProviderCompatibilityPolicy> | undefined;
  readonly driver: ProviderDriverKind;
  readonly version: string | null;
  readonly t3CodeVersion?: string;
}): ServerProviderCompatibilityAdvisory | undefined {
  const t3CodeVersion = input.t3CodeVersion ?? packageJson.version;
  return (
    resolveProviderCompatibility(
      releaseScopedCompatibilityPolicies(input.manifest, t3CodeVersion),
      input.driver,
      input.version,
      t3CodeVersion,
    ) ?? resolveProviderCompatibility(input.bundled, input.driver, input.version, t3CodeVersion)
  );
}

/** The one refusal for a runtime the policy rates `broken`; `action` names how this runtime is updated. */
export function brokenRuntimeError(input: {
  readonly instanceId: ProviderInstanceId;
  readonly name: string;
  readonly version: string;
  readonly advisory: ServerProviderCompatibilityAdvisory | undefined;
  readonly action?: string;
}): ProviderSetupError | undefined {
  const detail = brokenVersionDetail(input);
  return detail === undefined
    ? undefined
    : new ProviderSetupError({ instanceId: input.instanceId, operation: "runtime", detail });
}

export function applyProviderCompatibility(
  snapshot: ServerProvider,
  policies: ReadonlyArray<ProviderCompatibilityPolicy> | undefined,
  fallback: ReadonlyArray<ProviderCompatibilityPolicy> | undefined,
): ServerProvider {
  const { compatibilityAdvisory: _previous, ...base } = snapshot;
  if (!snapshot.enabled || !snapshot.installed) return base;
  const resolve = (version: string | null) =>
    resolveManifestProviderCompatibility({
      manifest: policies,
      bundled: fallback,
      driver: snapshot.driver,
      version,
    });
  const advisory = resolve(snapshot.version);
  const latestVersion = snapshot.versionAdvisory?.latestVersion;
  const latestAdvisory = latestVersion ? resolve(latestVersion) : undefined;
  const updateCommand = snapshot.versionAdvisory?.updateCommand;
  // The maintenance resolver emits this command only for confirmed Homebrew installs.
  const needsHomebrewRefresh =
    updateCommand?.startsWith("brew upgrade ") &&
    (advisory?.status === "unsupported" || advisory?.status === "broken") &&
    (latestAdvisory?.status === "unsupported" || latestAdvisory?.status === "broken");
  return advisory
    ? {
        ...base,
        compatibilityAdvisory: {
          ...advisory,
          message: needsHomebrewRefresh
            ? `${advisory.message} Homebrew's local package metadata may be stale. Run brew update && ${updateCommand} on this environment's host, then refresh provider status.`
            : advisory.message,
          ...(latestAdvisory ? { latestVersionStatus: latestAdvisory.status } : {}),
        },
      }
    : base;
}
