// SCIENT-OWNED: cross-OS resource throttle for background update preparation (macOS & Windows).
// Defers or pauses heavy background unpack/verification under resource pressure, active Compute,
// battery power, thermal pressure, or low disk space.
// oxlint-disable effecttsgo/node-builtin-import -- fs.statfs and os metrics inspect host disk/memory/CPU pressure.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";

export type ThermalPressure = "nominal" | "fair" | "serious" | "critical" | "unknown";

export type PreparationThrottleReason =
  | "low-disk"
  | "active-compute"
  | "battery"
  | "thermal-pressure"
  | "cpu-pressure"
  | "memory-pressure";

export interface PreparationResourceSample {
  /** Whether the host is currently running on battery power. */
  readonly onBatteryPower: boolean;
  /** OS thermal pressure state from powerMonitor. */
  readonly thermalState: ThermalPressure;
  /** 1-minute load average divided by logical CPU count (0..N). */
  readonly cpuLoadRatio: number;
  /** Free memory bytes on the host. */
  readonly freeMemoryBytes: number;
  /** Total memory bytes on the host. */
  readonly totalMemoryBytes: number;
  /** Available disk space bytes on the target/staging filesystem, or null if unknown. */
  readonly freeDiskBytes: number | null;
  /** Estimated unpacked payload size in bytes (used to compute safe disk headroom). */
  readonly estimatedPayloadBytes: number;
  /** Number of active Compute / analysis runs currently executing, or null when unknown (fail closed). */
  readonly activeComputeCount: number | null;
  /** True when the user explicitly consented (click) — only hard disk safety still blocks. */
  readonly urgentConsented?: boolean;
}

export type PreparationThrottleDecision =
  | { readonly allowed: true; readonly priority: "background" | "normal" }
  | {
      readonly allowed: false;
      readonly reason: PreparationThrottleReason;
      readonly retryAfterMs: number;
    };

export const MIN_FREE_DISK_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB floor
const DISK_HEADROOM_MULTIPLIER = 2.5;
const MAX_BACKGROUND_CPU_LOAD_RATIO = 0.8;
const MIN_FREE_MEMORY_RATIO = 0.12;
const MIN_FREE_MEMORY_BYTES = 512 * 1024 * 1024; // 512 MiB floor

export function requiredDiskHeadroomBytes(estimatedPayloadBytes: number): number {
  const safePayload =
    Number.isFinite(estimatedPayloadBytes) && estimatedPayloadBytes > 0 ? estimatedPayloadBytes : 0;
  return Math.max(MIN_FREE_DISK_BYTES, Math.ceil(safePayload * DISK_HEADROOM_MULTIPLIER));
}

/**
 * Pure policy decision for whether background update unpack/verification may proceed right now.
 * Shared across macOS (Workstream C) and Windows (Workstream D).
 */
export function evaluatePreparationThrottle(
  sample: PreparationResourceSample,
): PreparationThrottleDecision {
  const requiredDisk = requiredDiskHeadroomBytes(sample.estimatedPayloadBytes);
  if (sample.freeDiskBytes !== null && sample.freeDiskBytes < requiredDisk) {
    return {
      allowed: false,
      reason: "low-disk",
      retryAfterMs: 15 * 60_000,
    };
  }

  // User explicitly clicked Restart: proceed at normal priority once disk headroom is safe.
  if (sample.urgentConsented) {
    return { allowed: true, priority: "normal" };
  }

  if (sample.activeComputeCount === null || sample.activeComputeCount > 0) {
    return {
      allowed: false,
      reason: "active-compute",
      retryAfterMs: 2 * 60_000,
    };
  }

  if (sample.onBatteryPower) {
    return {
      allowed: false,
      reason: "battery",
      retryAfterMs: 10 * 60_000,
    };
  }

  if (sample.thermalState === "serious" || sample.thermalState === "critical") {
    return {
      allowed: false,
      reason: "thermal-pressure",
      retryAfterMs: 5 * 60_000,
    };
  }

  if (
    Number.isFinite(sample.cpuLoadRatio) &&
    sample.cpuLoadRatio >= MAX_BACKGROUND_CPU_LOAD_RATIO
  ) {
    return {
      allowed: false,
      reason: "cpu-pressure",
      retryAfterMs: 2 * 60_000,
    };
  }

  const freeRatio =
    sample.totalMemoryBytes > 0 ? sample.freeMemoryBytes / sample.totalMemoryBytes : 1;
  if (sample.freeMemoryBytes < MIN_FREE_MEMORY_BYTES || freeRatio < MIN_FREE_MEMORY_RATIO) {
    return {
      allowed: false,
      reason: "memory-pressure",
      retryAfterMs: 3 * 60_000,
    };
  }

  return { allowed: true, priority: "background" };
}

export async function readFreeDiskBytes(targetPath: string): Promise<number | null> {
  try {
    const stat = await NodeFSP.statfs(targetPath);
    const available = Number(stat.bavail) * Number(stat.bsize);
    return Number.isFinite(available) && available >= 0 ? available : null;
  } catch {
    return null;
  }
}

export function sampleHostCpuAndMemory(): {
  readonly cpuLoadRatio: number;
  readonly freeMemoryBytes: number;
  readonly totalMemoryBytes: number;
} {
  const cpuCount = Math.max(1, NodeOS.cpus().length);
  const load1m = NodeOS.loadavg()[0] ?? 0;
  return {
    cpuLoadRatio: load1m / cpuCount,
    freeMemoryBytes: NodeOS.freemem(),
    totalMemoryBytes: NodeOS.totalmem(),
  };
}
