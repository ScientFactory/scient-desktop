import { describe, expect, it } from "vite-plus/test";

import {
  evaluatePreparationThrottle,
  MIN_FREE_DISK_BYTES,
  requiredDiskHeadroomBytes,
  type PreparationResourceSample,
} from "./throttle.ts";

function nominalSample(
  overrides: Partial<PreparationResourceSample> = {},
): PreparationResourceSample {
  return {
    onBatteryPower: false,
    thermalState: "nominal",
    cpuLoadRatio: 0.25,
    freeMemoryBytes: 4 * 1024 * 1024 * 1024,
    totalMemoryBytes: 16 * 1024 * 1024 * 1024,
    freeDiskBytes: 20 * 1024 * 1024 * 1024,
    estimatedPayloadBytes: 500 * 1024 * 1024,
    activeComputeCount: 0,
    ...overrides,
  };
}

describe("updatePreparation throttle (macOS & Windows)", () => {
  it("allows background preparation when host resources and disk are healthy", () => {
    expect(evaluatePreparationThrottle(nominalSample())).toEqual({
      allowed: true,
      priority: "background",
    });
  });

  it("throttles on low disk, active Compute, battery, thermal, CPU, and memory pressure", () => {
    expect(
      evaluatePreparationThrottle(nominalSample({ freeDiskBytes: MIN_FREE_DISK_BYTES - 1 })),
    ).toMatchObject({ allowed: false, reason: "low-disk" });

    expect(evaluatePreparationThrottle(nominalSample({ activeComputeCount: 1 }))).toMatchObject({
      allowed: false,
      reason: "active-compute",
    });

    expect(evaluatePreparationThrottle(nominalSample({ onBatteryPower: true }))).toMatchObject({
      allowed: false,
      reason: "battery",
    });

    expect(evaluatePreparationThrottle(nominalSample({ thermalState: "serious" }))).toMatchObject({
      allowed: false,
      reason: "thermal-pressure",
    });

    expect(evaluatePreparationThrottle(nominalSample({ cpuLoadRatio: 0.9 }))).toMatchObject({
      allowed: false,
      reason: "cpu-pressure",
    });

    expect(
      evaluatePreparationThrottle(
        nominalSample({
          freeMemoryBytes: 200 * 1024 * 1024,
          totalMemoryBytes: 16 * 1024 * 1024 * 1024,
        }),
      ),
    ).toMatchObject({ allowed: false, reason: "memory-pressure" });
  });

  it("allows urgent consented restarts despite battery/Compute while still enforcing hard disk safety", () => {
    expect(
      evaluatePreparationThrottle(
        nominalSample({
          onBatteryPower: true,
          activeComputeCount: 2,
          thermalState: "serious",
          urgentConsented: true,
        }),
      ),
    ).toEqual({ allowed: true, priority: "normal" });

    expect(
      evaluatePreparationThrottle(
        nominalSample({
          freeDiskBytes: requiredDiskHeadroomBytes(1_000_000_000) - 1,
          estimatedPayloadBytes: 1_000_000_000,
          urgentConsented: true,
        }),
      ),
    ).toMatchObject({ allowed: false, reason: "low-disk" });
  });
});
