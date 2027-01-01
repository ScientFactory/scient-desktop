import { beforeEach, afterEach, describe, expect, it, vi } from "vite-plus/test";
import { processVisualDocument } from "./scientTeX/visualProcessing";
import type {
  VisualProcessingReply,
  VisualProcessingRequest,
} from "./scientTeX/visualProcessingProtocol";
import { projectLatexVisualDocument } from "./latexVisualDocument";

const workers: ProcessingWorker[] = [];
class ProcessingWorker extends EventTarget {
  constructor() {
    super();
    workers.push(this);
  }
  readonly requests: VisualProcessingRequest[] = [];
  terminated = false;
  postMessage(request: VisualProcessingRequest) {
    this.requests.push(request);
  }
  terminate() {
    this.terminated = true;
  }
  emit(data: VisualProcessingReply | { ready: true }) {
    this.dispatchEvent(new MessageEvent("message", { data: structuredClone(data) }));
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("Worker", ProcessingWorker);
});
afterEach(async () => {
  try {
    await vi.runAllTimersAsync();
  } finally {
    workers.length = 0;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

describe("visual processing ownership and scheduling", () => {
  it("retires an unreadable reply and lets Retry start a fresh worker", async () => {
    const input = { kind: "project", source: "paper", setupSource: "paper" } as const;
    const deliver = vi.fn();
    processVisualDocument(input, deliver);
    const first = workers[0]!;
    first.emit({ ready: true });
    first.dispatchEvent(new MessageEvent("messageerror"));
    expect(first.terminated).toBe(true);
    expect(deliver).toHaveBeenCalledExactlyOnceWith(null);
    processVisualDocument(input, deliver);
    const retry = workers[1]!;
    retry.emit({ ready: true });
    first.emit({ id: retry.requests[0]!.id, output: null });
    expect(deliver).toHaveBeenCalledTimes(1);
    retry.emit({ id: retry.requests[0]!.id, output: null });
    expect(deliver).toHaveBeenCalledTimes(2);
  });

  it("keeps a long projection past the edit deadline but cancels it on navigation", async () => {
    const source = "a".repeat(1_464_501);
    const deliver = vi.fn();
    const cancel = processVisualDocument({ kind: "project", source, setupSource: source }, deliver);
    const worker = workers[0]!;
    worker.emit({ ready: true });
    await vi.advanceTimersByTimeAsync(5000);
    expect(worker.terminated).toBe(false);
    cancel();
    expect(worker.terminated).toBe(true);
    worker.emit({ id: worker.requests[0]!.id, output: null });
    expect(deliver).not.toHaveBeenCalled();
  });

  it("releases canceled active work and rejects replies from its old worker", () => {
    const stale = vi.fn();
    const current = vi.fn();
    const cancel = processVisualDocument(
      { kind: "project", source: "Old", setupSource: "Old" },
      stale,
    );
    const old = workers[0]!;
    old.emit({ ready: true });
    processVisualDocument({ kind: "project", source: "New", setupSource: "New" }, current);
    cancel();
    expect(old.terminated).toBe(true);
    const next = workers[1]!;
    next.emit({ ready: true });
    old.emit({
      id: old.requests[0]!.id,
      output: { kind: "project", projection: projectLatexVisualDocument("Old") },
    });
    expect(stale).not.toHaveBeenCalled();
    expect(current).not.toHaveBeenCalled();
    next.emit({
      id: next.requests[0]!.id,
      output: { kind: "project", projection: projectLatexVisualDocument("New") },
    });
    expect(current).toHaveBeenCalledOnce();
  });
});
