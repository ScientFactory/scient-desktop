import { describe, expect, it } from "@effect/vitest";
import {
  ToolCallLedger,
  toolCallOutcome,
  toolTurnSummary,
  TurnToolCalls,
  type ToolCall,
} from "./ToolTurnAnalytics.ts";

const call = (tool: string, outcome: "ok" | "error" | "cancelled", durationMs = 100): ToolCall => ({
  tool,
  outcome,
  durationMs,
});

const summarize = (calls: ReadonlyArray<ToolCall>) =>
  toolTurnSummary(calls.reduce((turn, entry) => turn.add(entry), new TurnToolCalls()));

describe("toolTurnSummary", () => {
  it("gives every tool its calls, so a failure has a denominator", () => {
    // A theme change that failed once and worked on the retry is one failure in two calls.
    const summary = summarize([
      call("scient_theme_set", "error", 50),
      call("scient_theme_set", "ok", 70),
      call("scient_thread_inspect", "ok", 20),
      call("scient_thread_inspect", "ok", 30),
      call("scient_thread_inspect", "ok", 1_500),
    ]);
    expect(summary).toMatchObject({
      calls: 5,
      failures: 1,
      cancelled: 0,
      recoveredFailures: 1,
      endedOnFailure: false,
      toolCount: 2,
      tools: ["scient_thread_inspect", "scient_theme_set"],
      toolCalls: [3, 2],
      toolFailures: [0, 1],
      toolMs: [1_550, 120],
      toolMaxMs: [1_500, 70],
      msBuckets: [4, 0, 1, 0, 0, 0, 0],
    });
  });

  it("does not count a failure as recovered when only another tool worked after it", () => {
    const summary = summarize([
      call("scient_background_wait", "ok"),
      call("scient_transcription_start", "error"),
      call("scient_background_wait", "ok"),
    ]);
    expect(summary).toMatchObject({ failures: 1, recoveredFailures: 0, endedOnFailure: false });
    expect(summarize([call("preview_like", "ok"), call("request_secret", "error")])).toMatchObject({
      endedOnFailure: true,
    });
  });

  it("keeps cancellations apart from failures", () => {
    expect(
      summarize([call("request_secret", "cancelled"), call("request_secret", "ok")]),
    ).toMatchObject({ failures: 0, cancelled: 1, toolCancelled: [1] });
  });

  it("sums tools past the wire's list limit instead of dropping them", () => {
    const summary = summarize(
      Array.from({ length: 40 }, (_, index) =>
        call(`tool_${index}`, index % 2 === 0 ? "ok" : "error"),
      ),
    );
    expect(summary.tools).toHaveLength(32);
    expect(summary).toMatchObject({
      calls: 40,
      failures: 20,
      toolCount: 40,
      otherToolCalls: 8,
      otherToolFailures: 4,
    });
  });
});

describe("ToolCallLedger", () => {
  it("keeps each thread's totals until its turn ends, then starts over", () => {
    const ledger = new ToolCallLedger();
    ledger.record("thread", call("scient_compute_run", "ok", 10), ledger.stamp("thread"));
    ledger.record("thread", call("scient_compute_run", "error", 10), ledger.stamp("thread"));
    ledger.record(
      "other-thread",
      call("scient_compute_run", "ok", 10),
      ledger.stamp("other-thread"),
    );
    expect(ledger.take("thread", "run-1")).toMatchObject({ calls: 2, endedOnFailure: true });
    expect(ledger.take("thread", "run-1")).toBeUndefined();
    expect(ledger.take("other-thread", "run-2")).toMatchObject({ calls: 1 });
  });

  it("gives each call to the run working when it started", () => {
    const ledger = new ToolCallLedger();
    // A call that starts before its run is seen starting is that run's.
    ledger.record("thread", call("scient_compute_run", "ok"), ledger.stamp("thread"));
    ledger.begin("thread", "run-1");
    ledger.record("thread", call("scient_compute_run", "ok"), ledger.stamp("thread"));
    const late = ledger.stamp("thread");
    const later = ledger.stamp("thread");
    expect(ledger.take("thread", "run-1")).toMatchObject({ calls: 2 });
    // A call of run-1 that returns after run-1 ended counts in neither run.
    ledger.record("thread", call("scient_compute_run", "error"), late);
    // Nor does one that started in run-1 and only returned once run-2 was working.
    ledger.begin("thread", "run-2");
    ledger.record("thread", call("scient_compute_run", "cancelled"), later);
    ledger.record("thread", call("scient_sources_list", "ok"), ledger.stamp("thread"));
    // Another run's end leaves run-2's calls where they are.
    expect(ledger.take("thread", "run-1")).toBeUndefined();
    const turn = ledger.take("thread", "run-2");
    expect(turn === undefined ? undefined : toolTurnSummary(turn)).toMatchObject({
      calls: 1,
      failures: 0,
      tools: ["scient_sources_list"],
    });
  });

  it("counts every call of a long turn without keeping the calls", () => {
    const ledger = new ToolCallLedger();
    // One failure before ten thousand successes of another tool is still one failure.
    ledger.record("thread", call("scient_compute_run", "error"), ledger.stamp("thread"));
    for (let index = 0; index < 10_000; index += 1)
      ledger.record("thread", call("scient_thread_inspect", "ok"), ledger.stamp("thread"));
    const turn = ledger.take("thread", "run-1");
    expect(turn === undefined ? undefined : toolTurnSummary(turn)).toMatchObject({
      calls: 10_001,
      failures: 1,
      toolCount: 2,
    });
  });
});

describe("toolCallOutcome", () => {
  it("reads a cancelled call from its code", () => {
    expect(toolCallOutcome({ outcome: "ok" })).toBe("ok");
    expect(toolCallOutcome({ outcome: "error", errorCode: "cancelled" })).toBe("cancelled");
    expect(toolCallOutcome({ outcome: "error", errorCode: "invalid_params" })).toBe("error");
  });
});
