import { soakLeaks, type Run } from "./report.ts";

// The harness takes six intervals. Leave at least two full workloads between samples.
export const MIN_SOAK = 12;

export function soakFailure({ soak, skipped }: Pick<Run, "soak" | "skipped">, iterations: number) {
  if (skipped?.length)
    return `Incomplete soak; skipped: ${skipped.map((entry) => entry.case).join(", ")}`;
  if (!Number.isInteger(iterations) || iterations < MIN_SOAK) return "Incomplete soak samples";
  const every = Math.floor(iterations / 6);
  if (
    !soak ||
    soak.length !== Math.ceil(iterations / every) + 1 ||
    soak.some(
      ({ iteration, heapMB, domNodes, listeners }, index) =>
        iteration !== Math.min(index * every, iterations) ||
        !Number.isFinite(heapMB) ||
        !Number.isFinite(domNodes) ||
        !Number.isFinite(listeners),
    )
  ) {
    return "Incomplete soak samples";
  }
  const growing = soakLeaks(soak);
  return growing.length ? `Sustained growth after GC: ${growing.join(", ")}` : undefined;
}

// The timing and retention passes use different browsers. Report both passes' skips,
// but only a missing workload in the second browser invalidates the retention result.
export function combineSoak(measured: Run, soaked: Run, iterations: number) {
  const skipped = [
    ...(measured.skipped ?? []),
    ...(soaked.skipped ?? []).map((entry) => ({
      case: entry.case,
      reason: `in the soak: ${entry.reason}`,
    })),
  ];
  return {
    run: {
      ...measured,
      ...(soaked.soak === undefined ? {} : { soak: soaked.soak }),
      ...(skipped.length === 0 ? {} : { skipped }),
    },
    failure: soakFailure(soaked, iterations),
  };
}
