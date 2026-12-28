import { soakLeaks, type Run } from "./report.ts";

// The harness takes six intervals. Leave at least two full workloads between samples.
export const MIN_SOAK = 12;

export function soakFailure({ soak, skipped }: Pick<Run, "soak" | "skipped">, iterations: number) {
  if (skipped?.length)
    return `Incomplete soak; skipped: ${skipped.map((entry) => entry.case).join(", ")}`;
  const every = Math.floor(iterations / 6);
  if (
    iterations < MIN_SOAK ||
    !soak ||
    soak.length !== Math.ceil(iterations / every) + 1 ||
    soak.some(({ iteration }, index) => iteration !== Math.min(index * every, iterations))
  ) {
    return "Incomplete soak samples";
  }
  const growing = soakLeaks(soak);
  return growing.length ? `Sustained growth after GC: ${growing.join(", ")}` : undefined;
}
