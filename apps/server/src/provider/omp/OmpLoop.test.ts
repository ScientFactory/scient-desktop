import { describe, expect, it } from "vite-plus/test";

import { compileOmpCommandCatalog, ompCommandDecision } from "./OmpCommandPolicy.ts";
import {
  OMP_LOOP_NEEDS_PROMPT,
  OmpLoopTracker,
  isOmpLoopSwitchOutput,
  ompLoopNeedsPrompt,
  ompLoopNotice,
  ompLoopRuns,
} from "./OmpLoop.ts";

/** A `loop_updated` frame as the client hands it over: whole, under `raw`. */
const frame = (loop: unknown) => ({ type: "loop_updated", raw: { type: "loop_updated", loop } });
const counted = (state: string, remaining: number) => ({
  state,
  limit: { kind: "iterations", initial: 2, remaining },
});

describe("Scient Agent loop mode", () => {
  it("shows a running loop and marks each repeat of its prompt", () => {
    const loop = new OmpLoopTracker();
    // `/loop 2 <prompt>`: on, then the prompt reaches the agent.
    expect(loop.observe(frame(counted("waiting", 2)))).toEqual({});
    expect(loop.observe(frame(counted("running", 2)))).toEqual({ loop: { remaining: 2 } });
    expect(loop.observe(frame(counted("running", 1)))).toEqual({
      loop: { remaining: 1 },
      repeated: "Loop: sent the prompt again, 1 more to go.",
    });
    expect(loop.observe(frame(counted("running", 0)))).toEqual({
      loop: { remaining: 0 },
      repeated: "Loop: sent the prompt again, for the last time.",
    });
    expect(loop.observe(frame(null))).toEqual({ loop: null });
    expect(loop.shown).toBeNull();
    expect(loop.turnEnded()).toBeUndefined();
  });

  it("reports a time limit and a condition", () => {
    const loop = new OmpLoopTracker();
    expect(
      loop.observe(
        frame({
          state: "running",
          limit: { kind: "duration", durationMs: 600_000, deadlineMs: Date.UTC(2026, 11, 27, 9) },
          condition: { command: "bun test", until: true },
        }),
      ),
    ).toEqual({
      loop: { endsAt: "2026-12-27T09:00:00.000Z", condition: { command: "bun test", until: true } },
    });
    // A deadline no date can hold is left out.
    expect(
      new OmpLoopTracker().observe(
        frame({ state: "running", limit: { kind: "duration", deadlineMs: 1e300 } }),
      ),
    ).toEqual({ loop: {} });
    // A loop with no limit repeats without a count.
    expect(loop.observe(frame({ state: "running" }))).toEqual({
      loop: {},
      repeated: "Loop: sent the prompt again.",
    });
  });

  it("ends a loop the agent paused, since its next message would become the loop prompt", () => {
    const loop = new OmpLoopTracker();
    loop.observe(frame(counted("running", 2)));
    expect(loop.observe(frame(counted("paused", 2)))).toEqual({ loop: null, end: {} });
    expect(loop.shown).toBeNull();
  });

  it("ends a loop that a turn left waiting for its prompt", () => {
    const loop = new OmpLoopTracker();
    // A bare `/loop`: the agent turns the loop on and answers, and the turn ends.
    expect(loop.observe(frame({ state: "waiting" }))).toEqual({});
    expect(loop.turnEnded()).toEqual({ end: { notice: OMP_LOOP_NEEDS_PROMPT } });
    loop.observe(frame(null));
    expect(loop.turnEnded()).toBeUndefined();
  });

  it("knows a loop that is on without a prompt until the agent confirms it is off", () => {
    const loop = new OmpLoopTracker();
    expect(loop.armed).toBe(false);
    loop.observe(frame({ state: "waiting" }));
    expect(loop.armed).toBe(true);
    loop.observe(frame({ state: "running" }));
    expect(loop.armed).toBe(false);
    loop.observe(frame({ state: "paused" }));
    expect(loop.armed).toBe(true);
    loop.ended();
    expect(loop.armed).toBe(false);
    expect(loop.shown).toBeNull();
  });

  it("reads from the agent's state whether a loop is on without a prompt", () => {
    expect(ompLoopNeedsPrompt({ state: "waiting" })).toBe(true);
    expect(ompLoopNeedsPrompt({ state: "paused" })).toBe(true);
    // A state Scient does not know must not take a message either.
    expect(ompLoopNeedsPrompt({ state: "resting" })).toBe(true);
    expect(ompLoopNeedsPrompt({ state: "running" })).toBe(false);
    expect(ompLoopNeedsPrompt(null)).toBe(false);
    // An agent without loop mode reports no loop at all.
    expect(ompLoopNeedsPrompt(undefined)).toBe(false);
  });

  it("tells a running loop from one that is off, paused or waiting", () => {
    expect(ompLoopRuns(frame({ state: "running" }))).toBe(true);
    expect(ompLoopRuns(frame({ state: "paused" }))).toBe(false);
    expect(ompLoopRuns(frame({ state: "waiting" }))).toBe(false);
    expect(ompLoopRuns(frame(null))).toBe(false);
    expect(ompLoopRuns({ type: "agent_end" })).toBe(false);
  });

  it("ignores other frames and loop states it does not know", () => {
    const loop = new OmpLoopTracker();
    expect(loop.observe({ type: "goal_updated", goal: null })).toBeUndefined();
    expect(loop.observe(frame({ state: "resting" }))).toBeUndefined();
    expect(loop.shown).toBeNull();
  });

  it("gives the agent's closing words without its terminal mode", () => {
    expect(ompLoopNotice("Loop limit reached. Loop mode disabled.")).toBe(
      "Loop ended: it reached its limit.",
    );
    expect(ompLoopNotice("Loop prompt failed: no model. Loop mode disabled.")).toBe(
      "Loop prompt failed: no model. The loop ended.",
    );
    expect(ompLoopNotice("Loop mode disabled: the plan was not approved.")).toBe(
      "Loop ended: the plan was not approved.",
    );
    expect(ompLoopNotice("exit 0: tests pass")).toBe("exit 0: tests pass");
  });

  it("hides the agent's own on and off lines and keeps its other answers", () => {
    expect(isOmpLoopSwitchOutput("Loop mode enabled.")).toBe(true);
    expect(isOmpLoopSwitchOutput("Loop mode disabled.\n")).toBe(true);
    // The answer to `/loop off` when no loop runs.
    expect(isOmpLoopSwitchOutput("Loop mode is off.")).toBe(false);
    expect(isOmpLoopSwitchOutput("Loop count must be a positive integer.")).toBe(false);
  });

  it("runs /loop only for an agent that offers it, in Scient's words", () => {
    const offered = compileOmpCommandCatalog([
      { name: "help", source: "builtin" },
      { name: "loop", description: "Toggle loop mode.", source: "builtin" },
    ]);
    expect(offered.advertised).toContainEqual({
      name: "loop",
      description: "Repeat a prompt until a count, a time limit or a command stops it",
      input: { hint: "[count or time] [--until 'command'] prompt" },
    });
    expect(ompCommandDecision("/loop 3 run the tests", offered)).toBe("allowed");
    expect(ompCommandDecision("/loop off", offered)).toBe("allowed");
    // An older agent treats the text as a message, as before.
    const older = compileOmpCommandCatalog([{ name: "help", source: "builtin" }]);
    expect(ompCommandDecision("/loop 3 run the tests", older)).toBe("not-a-command");
  });
});
