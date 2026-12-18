import * as Context from "effect/Context";

import { rememberBounded } from "./BoundedMap.ts";

/** How one agent tool call ended: the agent got a result, an error, or the call was cancelled. */
export type ToolCallOutcome = "ok" | "error" | "cancelled";

/** One finished tool call as the turn summary counts it: its tool, outcome and time only. */
export interface ToolCall {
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
/**
 * Upper edges of the turn's call-time buckets in milliseconds, as the browser summary's; the last
 * bucket holds slower calls. `msBuckets` counts every call of the turn in each bucket.
 */
const CALL_MS_BUCKETS = [250, 1_000, 3_000, 10_000, 30_000, 60_000] as const;

type Tally = {
  calls: number;
  failures: number;
  cancelled: number;
  ms: number;
  maxMs: number;
  /** Failures since this tool last worked: recovered if it works again later in the turn. */
  unrecovered: number;
};

/** One turn's tool calls, as running totals: its size never grows with the number of calls. */
export class TurnToolCalls {
  readonly tallies = new Map<string, Tally>();
  readonly msBuckets: Array<number> = Array.from({ length: CALL_MS_BUCKETS.length + 1 }, () => 0);
  calls = 0;
  recoveredFailures = 0;
  endedOnFailure = false;

  add(call: ToolCall): this {
    const tally = this.tallies.get(call.tool) ?? {
      calls: 0,
      failures: 0,
      cancelled: 0,
      ms: 0,
      maxMs: 0,
      unrecovered: 0,
    };
    tally.calls += 1;
    tally.ms += call.durationMs;
    tally.maxMs = Math.max(tally.maxMs, call.durationMs);
    if (call.outcome === "ok") {
      this.recoveredFailures += tally.unrecovered;
      tally.unrecovered = 0;
    } else if (call.outcome === "error") {
      tally.failures += 1;
      tally.unrecovered += 1;
    } else tally.cancelled += 1;
    this.tallies.set(call.tool, tally);
    this.calls += 1;
    this.endedOnFailure = call.outcome === "error";
    const bucket = CALL_MS_BUCKETS.findIndex((edge) => call.durationMs < edge);
    this.msBuckets[bucket === -1 ? CALL_MS_BUCKETS.length : bucket]! += 1;
    return this;
  }
}

/**
 * Every agent tool call per calling thread, as running totals until the thread's turn ends.
 * Agents call read and status tools in loops, so successes are counted here and reported once per
 * turn (`mcp.turn.summary`) rather than as an event per call. Nothing is written to disk, and a
 * thread's totals stay the same size however many calls it makes.
 */
export class ToolCallLedger {
  /** Each thread's calls, stamped with the run that was working when they started. */
  private readonly turns = new Map<
    string,
    { readonly runId?: string; readonly calls: TurnToolCalls }
  >();
  /** The run each thread last started. */
  private readonly working = new Map<string, string>();

  /** A thread's run started: its calls from now on are this run's, and a previous run's are let go. */
  begin(threadId: string, runId: string): void {
    if (this.working.get(threadId) === runId) return;
    this.working.delete(threadId);
    rememberBounded(this.working, threadId, runId, MAX_TRACKED_THREADS);
    const turn = this.turns.get(threadId);
    if (turn === undefined) return;
    // Calls recorded before any run was seen starting are taken to be this run's; calls an
    // earlier run recorded after it ended are not, so they are let go.
    if (turn.runId === undefined) this.turns.set(threadId, { runId, calls: turn.calls });
    else this.turns.delete(threadId);
  }

  /** The run a thread is working on now: a call reads it when it starts, and is recorded with it. */
  runOf(threadId: string): string | undefined {
    return this.working.get(threadId);
  }

  /**
   * Counts a call for the run that was working when it started (`startedIn`, from `runOf`). A call
   * whose run has since ended, cancelled while the call ran, counts in no run.
   */
  record(threadId: string, call: ToolCall, startedIn: string | undefined): void {
    const runId = this.working.get(threadId);
    if (startedIn !== undefined && startedIn !== runId) return;
    let turn = this.turns.get(threadId);
    if (turn === undefined || turn.runId !== runId) {
      this.turns.delete(threadId);
      turn = { ...(runId === undefined ? {} : { runId }), calls: new TurnToolCalls() };
      rememberBounded(this.turns, threadId, turn, MAX_TRACKED_THREADS);
    }
    turn.calls.add(call);
  }

  /** The calls a run made, which then start over; another run's calls stay where they are. */
  take(threadId: string, runId: string): TurnToolCalls | undefined {
    const turn = this.turns.get(threadId);
    if (turn === undefined || (turn.runId !== undefined && turn.runId !== runId)) return undefined;
    this.turns.delete(threadId);
    return turn.calls;
  }

  clear(): void {
    this.turns.clear();
    this.working.clear();
  }
}

export class ToolCalls extends Context.Reference<ToolCallLedger>("scient/telemetry/ToolCalls", {
  defaultValue: () => new ToolCallLedger(),
}) {}

/** Wire arrays hold at most 32 items; the rest of a turn's tools are summed in `otherTools*`. */
const MAX_SUMMARY_TOOLS = 32;

/**
 * What a turn's agent tool calls looked like: per tool (most called first), its calls, failures,
 * cancellations, total and slowest call time, so each tool's success rate has a denominator, and
 * whether the agent got past a failure by calling the same tool again.
 */
export function toolTurnSummary(
  turn: TurnToolCalls,
): Readonly<Record<string, number | boolean | ReadonlyArray<string | number>>> {
  const ranked = [...turn.tallies.entries()].toSorted(
    (left, right) => right[1].calls - left[1].calls,
  );
  const listed = ranked.slice(0, MAX_SUMMARY_TOOLS);
  const rest = ranked.slice(MAX_SUMMARY_TOOLS).map(([, tally]) => tally);
  const sum = (key: keyof Tally, tallies: ReadonlyArray<Tally>) =>
    tallies.reduce((total, tally) => total + tally[key], 0);
  const all = [...turn.tallies.values()];
  return {
    calls: turn.calls,
    failures: sum("failures", all),
    cancelled: sum("cancelled", all),
    recoveredFailures: turn.recoveredFailures,
    endedOnFailure: turn.endedOnFailure,
    toolCount: turn.tallies.size,
    tools: listed.map(([tool]) => tool),
    toolCalls: listed.map(([, tally]) => tally.calls),
    toolFailures: listed.map(([, tally]) => tally.failures),
    toolCancelled: listed.map(([, tally]) => tally.cancelled),
    toolMs: listed.map(([, tally]) => tally.ms),
    toolMaxMs: listed.map(([, tally]) => tally.maxMs),
    msBuckets: [...turn.msBuckets],
    ...(rest.length === 0
      ? {}
      : {
          otherToolCalls: sum("calls", rest),
          otherToolFailures: sum("failures", rest),
          otherToolCancelled: sum("cancelled", rest),
        }),
  };
}
