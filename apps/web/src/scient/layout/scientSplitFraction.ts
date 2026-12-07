export interface ScientSplitFractionBounds {
  readonly minimum: number;
  readonly fallback: number;
}

export type ScientSplitAxis = "x" | "y";

export function clampScientSplitFraction(value: number, bounds: ScientSplitFractionBounds): number {
  if (!Number.isFinite(value)) return bounds.fallback;
  return Math.min(Math.max(value, bounds.minimum), 1 - bounds.minimum);
}

export function scientSplitFractionFromPointer(
  input:
    | {
        readonly pointerX: number;
        readonly left: number;
        readonly width: number;
      }
    | {
        readonly pointerY: number;
        readonly top: number;
        readonly height: number;
      },
  bounds: ScientSplitFractionBounds,
): number {
  const [pointer, start, size] =
    "pointerY" in input
      ? [input.pointerY, input.top, input.height]
      : [input.pointerX, input.left, input.width];
  if (size <= 0) return bounds.fallback;
  return clampScientSplitFraction((pointer - start) / size, bounds);
}

export function nudgeScientSplitFraction(
  current: number,
  key: string,
  bounds: ScientSplitFractionBounds,
  step: number,
  axis: ScientSplitAxis = "x",
): number | null {
  const [decrease, increase] =
    axis === "y" ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
  switch (key) {
    case decrease:
      return clampScientSplitFraction(current - step, bounds);
    case increase:
      return clampScientSplitFraction(current + step, bounds);
    case "Home":
      return bounds.minimum;
    case "End":
      return 1 - bounds.minimum;
    default:
      return null;
  }
}
