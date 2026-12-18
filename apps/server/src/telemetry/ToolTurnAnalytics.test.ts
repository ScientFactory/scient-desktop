import { describe, expect, it } from "@effect/vitest";
import { ToolCallLedger, toolCallOutcome, toolTurnSummary } from "./ToolTurnAnalytics.ts";

const call = (tool: string, outcome: "ok" | "error" | "cancelled", durationMs = 100, at = 0) => ({
  at,
  tool,
  outcome,
  durationMs,
});

describe("toolTurnSummary", () => {
  it("gives every tool its calls, so a failure has a denominator", () => {
    // A theme change that failed once and worked on the retry is one failure in two calls.
    const summary = toolTurnSummary([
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
    const summary = toolTurnSummary([
      call("scient_background_wait", "ok"),
      call("scient_transcription_start", "error"),
      call("scient_background_wait", "ok"),
    ]);
    expect(summary).toMatchObject({ failures: 1, recoveredFailures: 0, endedOnFailure: false });
    expect(
      toolTurnSummary([call("preview_like", "ok"), call("request_secret", "error")]),
    ).toMatchObject({ endedOnFailure: true });
  });

  it("keeps cancellations apart from failures", () => {
    expect(
      toolTurnSummary([call("request_secret", "cancelled"), call("request_secret", "ok")]),
    ).toMatchObject({ failures: 0, cancelled: 1, toolCancelled: [1] });
  });

  it("sums tools past the wire's list limit instead of dropping them", () => {
    const entries = Array.from({ length: 40 }, (_, index) =>
      call(`tool_${index}`, index % 2 === 0 ? "ok" : "error"),
    );
    const summary = toolTurnSummary(entries);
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
  it("hands a turn only the calls made before it ended", () => {
    const ledger = new ToolCallLedger();
    ledger.record("thread", call("scient_compute_run", "ok", 10, 1_000));
    ledger.record("thread", call("scient_compute_run", "error", 10, 2_000));
    ledger.record("other-thread", call("scient_compute_run", "ok", 10, 1_500));
    expect(ledger.take("thread", 1_500)).toHaveLength(1);
    expect(ledger.take("thread", 3_000)).toMatchObject([{ outcome: "error" }]);
    expect(ledger.take("thread", 3_000)).toEqual([]);
    expect(ledger.take("other-thread", 3_000)).toHaveLength(1);
  });
});

describe("toolCallOutcome", () => {
  it("reads a cancelled call from its code", () => {
    expect(toolCallOutcome({ outcome: "ok" })).toBe("ok");
    expect(toolCallOutcome({ outcome: "error", errorCode: "cancelled" })).toBe("cancelled");
    expect(toolCallOutcome({ outcome: "error", errorCode: "invalid_params" })).toBe("error");
  });
});
