// SCIENT-OWNED: deterministic per-platform progressive rollout gate for 2h background-inactivity
// quiet automatic updates. Each platform stays gated until quiet fast activation is proven.
// oxlint-disable effecttsgo/node-builtin-import -- Uses SHA-256 for deterministic rollout bucketing.
import * as NodeCrypto from "node:crypto";

export type RolloutPlatformKey =
  | "mac-arm64"
  | "mac-x64"
  | "win-x64"
  | "win-arm64"
  | "linux-x64"
  | "linux-arm64"
  | "other";

export interface PlatformRolloutPolicy {
  /** Master per-platform enablement flag. Linux stays off until quiet fast activation is proven. */
  readonly enabled: boolean;
  /** Percentage of installations (0..100) admitted into 2h background-idle quiet updates. */
  readonly rolloutPercent: number;
  /** When true, requires reversible pre-staging/verification (`preparedForRestart`) before running. */
  readonly requirePreparedForRestart: boolean;
}

// Every platform defaults OFF until quiet fast activation is proven by signed native qualification.
// Opt in per platform for qualification or progressive rollout via SCIENT_BACKGROUND_UPDATE_PLATFORMS
// (and optional SCIENT_BACKGROUND_UPDATE_ROLLOUT_PERCENT).
const DEFAULT_BACKGROUND_IDLE_ROLLOUT: Readonly<Record<RolloutPlatformKey, PlatformRolloutPolicy>> =
  {
    "mac-arm64": { enabled: false, rolloutPercent: 0, requirePreparedForRestart: true },
    "mac-x64": { enabled: false, rolloutPercent: 0, requirePreparedForRestart: true },
    "win-x64": { enabled: false, rolloutPercent: 0, requirePreparedForRestart: true },
    "win-arm64": { enabled: false, rolloutPercent: 0, requirePreparedForRestart: true },
    "linux-x64": { enabled: false, rolloutPercent: 0, requirePreparedForRestart: true },
    "linux-arm64": { enabled: false, rolloutPercent: 0, requirePreparedForRestart: true },
    other: { enabled: false, rolloutPercent: 0, requirePreparedForRestart: true },
  };

export function resolveRolloutPlatformKey(
  platform: NodeJS.Platform,
  arch: string,
): RolloutPlatformKey {
  if (platform === "darwin") return arch === "x64" ? "mac-x64" : "mac-arm64";
  if (platform === "win32") return arch === "arm64" ? "win-arm64" : "win-x64";
  if (platform === "linux") return arch === "arm64" ? "linux-arm64" : "linux-x64";
  return "other";
}

/** Deterministic bucket in [0, 99] from a non-PII local installation identifier. */
export function computeRolloutBucket(installationId: string, salt = "background-idle-v1"): number {
  const digest = NodeCrypto.createHash("sha256").update(`${salt}:${installationId}`).digest();
  const value = digest.readUInt32BE(0);
  return value % 100;
}

export type BackgroundIdleRolloutDecision =
  | { readonly allowed: true; readonly platformKey: RolloutPlatformKey; readonly bucket: number }
  | {
      readonly allowed: false;
      readonly platformKey: RolloutPlatformKey;
      readonly bucket: number;
      readonly reason:
        | "platform-disabled"
        | "kill-switch"
        | "outside-rollout-bucket"
        | "unprepared-fast-activation";
    };

export function evaluateBackgroundIdleRollout(input: {
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly bucket: number;
  readonly preparedForRestart: boolean;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly overrides?: Partial<Record<RolloutPlatformKey, Partial<PlatformRolloutPolicy>>>;
}): BackgroundIdleRolloutDecision {
  const platformKey = resolveRolloutPlatformKey(input.platform, input.arch);
  const bucket = Math.max(0, Math.min(99, Math.floor(input.bucket)));
  const base = DEFAULT_BACKGROUND_IDLE_ROLLOUT[platformKey];
  const override = input.overrides?.[platformKey];
  let enabled = override?.enabled ?? base.enabled;
  let rolloutPercent = override?.rolloutPercent ?? base.rolloutPercent;
  const requirePreparedForRestart =
    override?.requirePreparedForRestart ?? base.requirePreparedForRestart;

  // Environment kill-switch / explicit opt-in / progressive canary percentage overrides.
  const env = input.env ?? {};
  const rawPlatforms = env.SCIENT_BACKGROUND_UPDATE_PLATFORMS;
  const rawPercent = env.SCIENT_BACKGROUND_UPDATE_ROLLOUT_PERCENT;
  let explicitPlatformOptIn = false;
  if (rawPlatforms !== undefined) {
    const trimmed = rawPlatforms.trim().toLowerCase();
    if (trimmed === "none" || trimmed === "off" || trimmed === "0") {
      return { allowed: false, platformKey, bucket, reason: "kill-switch" };
    }
    const allowlist = trimmed
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
    enabled = allowlist.includes(platformKey) || allowlist.includes("all");
    explicitPlatformOptIn = enabled;
  }

  if (rawPercent !== undefined && rawPercent.trim().length > 0) {
    const parsed = Number(rawPercent.trim());
    if (Number.isFinite(parsed)) {
      rolloutPercent = Math.max(0, Math.min(100, Math.floor(parsed)));
    }
  } else if (
    explicitPlatformOptIn &&
    rolloutPercent === 0 &&
    override?.rolloutPercent === undefined
  ) {
    // Explicit platform opt-in (e.g. qualification run) enables 100% unless capped by rolloutPercent.
    rolloutPercent = 100;
  }

  if (!enabled) {
    return { allowed: false, platformKey, bucket, reason: "platform-disabled" };
  }
  if (rolloutPercent <= 0) {
    return { allowed: false, platformKey, bucket, reason: "kill-switch" };
  }
  if (bucket >= rolloutPercent) {
    return { allowed: false, platformKey, bucket, reason: "outside-rollout-bucket" };
  }
  if (requirePreparedForRestart && !input.preparedForRestart) {
    return { allowed: false, platformKey, bucket, reason: "unprepared-fast-activation" };
  }
  return { allowed: true, platformKey, bucket };
}
