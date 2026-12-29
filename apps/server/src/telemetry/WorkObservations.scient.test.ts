import { describe, expect, it } from "@effect/vitest";
import { normalizeInheritedEvent } from "@scientfactory/analytics";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { createWorkObserver } from "./WorkObservations.ts";

function fixture() {
  const tracker = createWorkObserver();
  const at = (delta: number) => DateTime.makeUnsafe(1799000000000 + delta);
  function emit(type: string, payload: Record<string, unknown>, time = 0, driver = "codex") {
    // Exercise only the read model. In particular no provider text or mutable stores are needed.
    return tracker.event({
      type,
      payload,
      driver,
      occurredAt: at(time),
    } as unknown as OrchestrationV2DomainEvent);
  }
  const run = {
    id: "private-run",
    userMessageId: "private-message",
    threadId: "private-thread",
    startedAt: at(100),
    requestedAt: at(0),
    completedAt: null,
    status: "running",
  };
  const message = {
    role: "user",
    id: run.userMessageId,
    runId: run.id,
    createdBy: "user",
    creationSource: "web",
    text: "private text",
  };
  const finish = (status = "completed") =>
    emit("run.updated", { ...run, status, completedAt: at(6000) }, 6000);
  return { tracker, emit, run, message, finish };
}
describe("work observations", () => {
  it("separates answer time from observed direct-child closure and failed children", () => {
    const { run, emit, message, finish } = fixture();
    emit("run.created", run);
    emit("message.updated", message);
    emit("message.updated", { role: "assistant", text: "private", runId: run.id }, 500);
    const child = { origin: "app_owned", id: "private-child", runId: run.id, status: "running" };
    emit("subagent.updated", child, 1000);
    emit("subagent.updated", { ...child, id: "native", origin: "provider_native" }, 2000);
    const answer = finish();
    expect(answer[0]?.properties).toMatchObject({
      workOrigin: "direct",
      signal: "terminal",
      children: 1,
      pending: 1,
      unsuccessful: 0,
      queueMs: 100,
      firstProgressMs: 400,
      longestGapMs: 5500,
    });
    expect(finish()).toEqual([]);
    const close = () => emit("subagent.updated", { ...child, status: "failed" }, 8000);
    const drained = close();
    expect(drained[0]?.properties).toMatchObject({
      runRef: answer[0]?.properties.runRef,
      signal: "drained",
      pending: 0,
      unsuccessful: 1,
      elapsedMs: 2000,
    });
    expect(close()).toEqual([]);
    expect(JSON.stringify([answer, drained])).not.toContain("private");
  });
  it("never guesses at a missing admission or a first progress time", () => {
    const { tracker, run, emit, message, finish } = fixture();
    expect(finish()).toEqual([]);
    emit("message.updated", { ...message, notification: { source: { kind: "monitor" } } });
    emit("run.created", run);
    const result = finish("interrupted")[0]?.properties;
    expect(result).toMatchObject({ workOrigin: "monitor", result: "interrupted" });
    expect(result).not.toHaveProperty("firstProgressMs");
    tracker.clear();
    emit("run.created", run);
    tracker.clear();
    expect(finish()).toEqual([]);
  });
  it("correlates explicit message reassignment without calling a queue cancellation abandonment", () => {
    const { message, run, emit } = fixture();
    const queued = { ...run, status: "queued", startedAt: null };
    emit("run.created", queued);
    emit("message.updated", message);
    const result = emit("run.updated", { ...queued, status: "cancelled" }, 300)[0]?.properties;
    expect(result).toMatchObject({ queued: true, started: false });
    const redirect = () => emit("message.updated", { ...message, runId: "new" }, 400);
    expect(redirect()[0]?.properties).toMatchObject({
      signal: "redirect",
      runRef: result?.runRef,
      elapsedMs: 100,
    });
    expect(redirect()).toEqual([]);
  });
  it("records only observed simultaneous threads and a prior provider on the same thread", () => {
    const { run, emit, finish } = fixture();
    emit("run.created", run, 0, "claudeAgent");
    emit("run.created", { ...run, id: "parallel", threadId: "another-thread" });
    finish();
    const next = { ...run, id: "next" };
    emit("run.created", next);
    expect(emit("run.updated", { ...next, status: "completed" }, 300)[0]?.properties).toMatchObject(
      { overlap: 1, previousProvider: "claudeAgent" },
    );
  });
  it("attributes a new direct request to a preceding interruption only", () => {
    for (const result of ["interrupted", "cancelled", "completed"]) {
      const { run, emit, message, finish } = fixture();
      emit("run.created", run);
      emit("message.updated", message);
      finish(result);
      const next = {
        ...run,
        id: "next",
        userMessageId: "next-message",
        requestedAt: DateTime.makeUnsafe(1799000010000),
        startedAt: DateTime.makeUnsafe(1799000010100),
      };
      emit("run.created", next, 10000);
      emit("message.updated", { ...message, id: next.userMessageId, runId: next.id }, 10000);
      const out = emit("run.updated", { ...next, status: "completed" }, 12000);
      expect(out[0]?.properties.afterInterruption).toBe(
        result === "interrupted" ? true : undefined,
      );
    }
  });
  it("closes the wire event even to otherwise safe-looking extra data", () => {
    const p = normalizeInheritedEvent(
      "work.observed",
      {
        signal: "terminal",
        privateField: "private",
        result: "private",
        workOrigin: "private",
        runRef: "private",
        parentRef: "private",
        pending: -1,
        elapsedMs: 12.2,
        children: 1,
      },
      { appVersion: "1.0.0", buildChannel: "stable" },
    )?.properties;
    expect(p).toMatchObject({ signal: "terminal", children: 1 });
    expect(JSON.stringify(p)).not.toContain("private");
    expect(p).not.toHaveProperty("pending");
    expect(p).not.toHaveProperty("elapsedMs");
  });
});
