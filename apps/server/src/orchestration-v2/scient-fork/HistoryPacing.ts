import type { BackgroundPolicySnapshot } from "@t3tools/contracts/background";

export type HistorySpeed = "background" | "idle" | "boost";
export type HistoryPhase =
  | "history"
  | "summaries"
  | "turn_items"
  | "forks"
  | "imports"
  | "context_handoffs"
  | "reclaim";

// Only the database host can establish idle time. A remote foreground lease overrides
// local idle. Missing power information must never opt a machine into automatic acceleration.
export function historySpeed(
  snapshot: BackgroundPolicySnapshot | undefined,
  active: boolean,
  requested: boolean,
): HistorySpeed {
  const power = snapshot?.hostPower;
  if (!power || power.stale) return requested ? "idle" : "background";
  if (
    power.onBattery === "true" ||
    power.lowPowerMode === "true" ||
    power.suspended ||
    power.thermalState === "fair" ||
    power.thermalState === "serious" ||
    power.thermalState === "critical"
  )
    return "background";
  if (requested) return active || power.onBattery !== "false" ? "idle" : "boost";
  return !active &&
    power.idle === "true" &&
    power.onBattery === "false" &&
    snapshot.activeForegroundLeaseCount === 0
    ? "idle"
    : "background";
}

// One controller per database. Grow only after sustained healthy batches. A long wait
// is a reason to yield and sample again, never a debt of many seconds of sleep.
export class HistoryPacing {
  readonly adaptive: boolean;
  constructor(adaptive = true) {
    this.adaptive = adaptive;
  }
  readonly timing = { waitMs: 0, writerMs: 0 };
  requested = false;
  blocked = false;
  phase: HistoryPhase = "history";
  speed: HistorySpeed = "background";
  minutes: number | undefined;
  private sample:
    | { at: number; left: number; rate: number; phase: HistoryPhase; speed: HistorySpeed }
    | undefined;
  // Estimate only a single measurable phase. Require two consistent windows and
  // withdraw the estimate when the job, speed or workload changes.
  estimate(at: number, left: number) {
    const prev = this.sample;
    this.minutes = undefined;
    if (
      !prev ||
      prev.phase !== this.phase ||
      prev.speed !== this.speed ||
      left >= prev.left ||
      left <= 0 ||
      at <= prev.at ||
      at - prev.at > 30000
    ) {
      this.sample = { at, left, rate: 0, phase: this.phase, speed: this.speed };
      return;
    }
    const rate = (prev.left - left) / (at - prev.at);
    if (prev.rate > 0 && rate >= prev.rate * 0.7 && rate <= prev.rate * 1.3)
      this.minutes = Math.max(1, Math.ceil(left / ((rate + prev.rate) / 2) / 60000));
    this.sample = { at, left, rate, phase: this.phase, speed: this.speed };
  }

  resetEstimate() {
    this.minutes = undefined;
    this.sample = undefined;
  }

  backOff() {
    this.healthy = 0;
    this.cooldown = 4;
    this.reduced = 24;
    this.speed = "background";
    this.resetEstimate();
  }

  private healthy = 0;
  private cooldown = 0;
  private reduced = 0;
  private target: HistorySpeed = "background";

  select(target: HistorySpeed) {
    if (!this.adaptive) target = "background";
    if (this.target !== target) {
      this.healthy = 0;
      this.resetEstimate();
    }
    this.target = target;
    this.speed =
      this.healthy < 4 ? "background" : target === "boost" && this.healthy < 12 ? "idle" : target;
  }

  get limited() {
    return this.target === "background" || this.cooling;
  }
  get cooling() {
    return this.cooldown > 0;
  }
  get smallBatches() {
    return this.reduced > 0;
  }
  get reclaimBatch() {
    return this.speed === "background" ? 4 : this.healthy < 12 ? 8 : this.healthy < 24 ? 16 : 32;
  }

  observe(timing: { waitMs: number; writerMs: number }, work: number) {
    const { waitMs, writerMs } = timing;
    timing.waitMs = timing.writerMs = 0;
    if (waitMs > 8 || writerMs > 20 || work > 100) {
      this.backOff();
    } else if (this.cooldown > 0) this.cooldown--;
    else this.healthy = Math.min(24, this.healthy + 1);
    if (!this.cooling && this.reduced > 0) this.reduced--;
    this.select(this.target);
  }
  delay(elapsed: number, active: boolean) {
    const { waitMs } = this.timing;
    const work = Math.max(0, elapsed - waitMs);
    this.observe(this.timing, work);
    // Bound the cost of waiting independently. An expensive batch still owes
    // foreground work a proportional yield, even during cooldown. The 10s
    // ceiling protects against a suspend or a stalled system clock.
    const background = Math.min(10_000, Math.max(10, work * (active ? 49 : 9)));
    if (this.cooling) return Math.max(40, background, Math.min(250, waitMs));
    switch (this.speed) {
      case "boost":
        return Math.min(50, Math.max(1, work * 0.25));
      case "idle":
        return Math.min(100, Math.max(2, work * 1.5));
      case "background":
        return background;
    }
  }
}
