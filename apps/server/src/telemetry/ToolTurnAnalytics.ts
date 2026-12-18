import * as Context from "effect/Context";

import { rememberBounded } from "./BoundedMap.ts";

/** How one agent tool call ended: the agent got a result, an error, or the call was cancelled. */
export type ToolCallOutcome = "ok" | "error" | "cancelled";

/** One finished tool call as the turn summary counts it: its tool, outcome and time only. */
export interface ToolCall {
  readonly at: number;
  readonly tool: string;
  readonly outcome: ToolCallOutcome;
  readonly durationMs: number;
}

/** A cancelled call ends with no result; Scient's tool outcome names it with the `cancelled` code. */
export function toolCallOutcome(outcome: {
  readonly outcome: string;
  readonly errorCode?: string;
}): ToolCallOutcome {
  if (outcome.outcome === "ok") return "ok";
  return outcome.errorCode === "cancelled" ? "cancelled" : "error";
}

const MAX_TRACKED_THREADS = 1_000;
const MAX_CALLS_PER_THREAD = 10_000;

/**
 * Every agent tool call per calling thread, kept in memory until the thread's turn ends. Agents
 * call read and status tools in loops, so successes are counted here and reported once per turn
 * (`mcp.turn.summary`) rather than as an event per call. Nothing is written to disk.
 */
export class ToolCallLedger {
  private readonly calls = new Map<string, Array<ToolCall>>();

  record(threadId: string, call: ToolCall): void {
    let entries = this.calls.get(threadId);
    if (entries === undefined) {
      entries = [];
      rememberBounded(this.calls, threadId, entries, MAX_TRACKED_THREADS);
    }
    if (entries.length >= MAX_CALLS_PER_THREAD) entries.shift();
    entries.push(call);
  }

  /** The calls a thread made up to `until`; later ones belong to its next turn. */
  take(threadId: string, until: number): ReadonlyArray<ToolCall> {
    const entries = this.calls.get(threadId) ?? [];
    const taken = entries.filter((entry) => entry.at <= until);
    const kept = entries.filter((entry) => entry.at > until);
    if (kept.length === 0) this.calls.delete(threadId);
    else this.calls.set(threadId, kept);
    return taken;
  }

  clear(): void {
    this.calls.clear();
  }
}

export class ToolCalls extends Context.Reference<ToolCallLedger>("scient/telemetry/ToolCalls", {
  defaultValue: () => new ToolCallLedger(),
}) {}

/** Wire arrays hold at most 32 items; the rest of a turn's tools are summed in `otherTools*`. */
const MAX_SUMMARY_TOOLS = 32;
/**
 * Upper edges of the turn's call-time buckets in milliseconds, as the browser summary's; the last
 * bucket holds slower calls. `msBuckets` counts every call of the turn in each bucket.
 */
const CALL_MS_BUCKETS = [250, 1_000, 3_000, 10_000, 30_000, 60_000] as const;

type Tally = { calls: number; failures: number; cancelled: number; ms: number; maxMs: number };

/**
 * What a turn's agent tool calls looked like: per tool (most called first), its calls, failures,
 * cancellations, total and slowest call time, so each tool's success rate has a denominator, and
 * whether the agent got past a failure by calling the same tool again.
 */
export function toolTurnSummary(
  entries: ReadonlyArray<ToolCall>,
): Readonly<Record<string, number | boolean | ReadonlyArray<string | number>>> {
  const tallies = new Map<string, Tally>();
  const msBuckets = Array.from({ length: CALL_MS_BUCKETS.length + 1 }, () => 0);
  const lastSuccess = new Map<string, number>();
  entries.forEach((entry, index) => {
    if (entry.outcome === "ok") lastSuccess.set(entry.tool, index);
  });
  let recoveredFailures = 0;
  entries.forEach((entry, index) => {
    const tally = tallies.get(entry.tool) ?? {
      calls: 0,
      failures: 0,
      cancelled: 0,
      ms: 0,
      maxMs: 0,
    };
    tally.calls += 1;
    tally.ms += entry.durationMs;
    tally.maxMs = Math.max(tally.maxMs, entry.durationMs);
    if (entry.outcome === "error") {
      tally.failures += 1;
      if ((lastSuccess.get(entry.tool) ?? -1) > index) recoveredFailures += 1;
    }
    if (entry.outcome === "cancelled") tally.cancelled += 1;
    tallies.set(entry.tool, tally);
    const bucket = CALL_MS_BUCKETS.findIndex((edge) => entry.durationMs < edge);
    msBuckets[bucket === -1 ? CALL_MS_BUCKETS.length : bucket]! += 1;
  });
  const ranked = [...tallies.entries()].toSorted((left, right) => right[1].calls - left[1].calls);
  const listed = ranked.slice(0, MAX_SUMMARY_TOOLS);
  const rest = ranked.slice(MAX_SUMMARY_TOOLS).map(([, tally]) => tally);
  const sum = (key: keyof Tally, tallies: ReadonlyArray<Tally>) =>
    tallies.reduce((total, tally) => total + tally[key], 0);
  const all = [...tallies.values()];
  return {
    calls: entries.length,
    failures: sum("failures", all),
    cancelled: sum("cancelled", all),
    recoveredFailures,
    endedOnFailure: entries.at(-1)?.outcome === "error",
    toolCount: tallies.size,
    tools: listed.map(([tool]) => tool),
    toolCalls: listed.map(([, tally]) => tally.calls),
    toolFailures: listed.map(([, tally]) => tally.failures),
    toolCancelled: listed.map(([, tally]) => tally.cancelled),
    toolMs: listed.map(([, tally]) => tally.ms),
    toolMaxMs: listed.map(([, tally]) => tally.maxMs),
    msBuckets,
    ...(rest.length === 0
      ? {}
      : {
          otherToolCalls: sum("calls", rest),
          otherToolFailures: sum("failures", rest),
          otherToolCancelled: sum("cancelled", rest),
        }),
  };
}
