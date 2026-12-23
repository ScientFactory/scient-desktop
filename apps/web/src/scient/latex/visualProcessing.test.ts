import { beforeEach, afterEach, describe, expect, it, vi } from "vite-plus/test";
import { processVisualDocument, warmVisualProcessing } from "./visualProcessing";
import {
  visualChangeReply,
  type VisualChangeInput,
  type VisualProcessingReply,
  type VisualProcessingRequest,
} from "./visualProcessingProtocol";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";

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

function edit(
  projection = projectLatexVisualDocument("First.\n\nLast."),
  text = "Changed.",
): VisualChangeInput {
  return {
    kind: "change",
    source: projection.source,
    snapshotId: text,
    setupSource: projection.source,
    projection,
    rootSource: null,
    allowRootUpdates: false,
    content: {
      ...projection.content,
      content: [
        projection.content.content![0]!,
        { type: "paragraph", content: [{ type: "text", text }] },
      ],
    },
  };
}

describe("visual processing ownership and scheduling", () => {
  it("warms one idle worker without posting a document and retires it", async () => {
    warmVisualProcessing();
    warmVisualProcessing();
    expect(workers).toHaveLength(1);
    const worker = workers[0]!;
    worker.emit({ ready: true });
    expect(worker.requests).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(worker.terminated).toBe(true);
  });

  it("uses the warming worker only for the latest uncancelled request", async () => {
    warmVisualProcessing();
    const worker = workers[0]!;
    const input = { kind: "project", source: "paper", setupSource: "paper" } as const;
    const deliver = vi.fn();
    const cancel = processVisualDocument(input, deliver);
    cancel();
    processVisualDocument({ ...input, source: "replacement" }, deliver);
    worker.emit({ ready: true });
    expect(workers).toHaveLength(1);
    expect(worker.requests.map((request) => request.input)).toEqual([
      { ...input, source: "replacement" },
    ]);
    expect(deliver).not.toHaveBeenCalled();
  });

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

  it("restores accepted input identities, mappings and the base for the next edit", () => {
    const input = edit();
    const complete = vi.fn();
    processVisualDocument(input, complete);
    const worker = workers[0]!;
    worker.emit({ ready: true });
    const change = applyLatexVisualDocumentChange(input.source, input.projection, input.content)!;
    const output = visualChangeReply(input, change, ["notice"]);
    expect(output).toMatchObject({ kind: "accepted", blocks: [{ node: null }, { node: null }] });
    worker.emit({ id: worker.requests[0]!.id, output, retained: true });
    expect(complete).toHaveBeenCalledExactlyOnceWith({
      kind: "change",
      snapshotId: input.snapshotId,
      change,
      notices: ["notice"],
    });
    const accepted = complete.mock.calls[0]![0].change.projection;
    expect(accepted.content).toBe(input.content);
    expect(accepted.blocks[0].node).toBe(input.content.content![0]);
    processVisualDocument(edit(accepted, "Again."), () => {});
    expect(worker.requests[1]!.input).toMatchObject({ kind: "change-delta", prefix: 1, suffix: 0 });
  });

  it("keeps distinct mapping nodes and returns full content when the writer replaces it", () => {
    const input = edit();
    const change = applyLatexVisualDocumentChange(input.source, input.projection, input.content)!;
    const distinct = {
      ...change,
      projection: { ...change.projection, blocks: structuredClone(change.projection.blocks) },
    };
    expect(visualChangeReply(input, distinct, [])).toMatchObject({
      kind: "accepted",
      blocks: distinct.projection.blocks,
    });
    const replaced = structuredClone(change);
    expect(visualChangeReply(input, replaced, [])).toEqual({
      kind: "change",
      snapshotId: input.snapshotId,
      notices: [],
      change: replaced,
    });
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

  it.each([true, false])(
    "sends full input on eviction or skipped retention (retained=%s)",
    (retained) => {
      const { source, projection } = edit();
      const opened = vi.fn();
      processVisualDocument({ kind: "project", source, setupSource: source }, opened);
      const worker = workers[0]!;
      worker.emit({ ready: true });
      worker.emit({
        id: worker.requests[0]!.id,
        output: { kind: "project", projection },
        retained,
      });
      const complete = vi.fn();
      const input = edit(opened.mock.calls[0]![0].projection);
      processVisualDocument(input, complete);
      const request = worker.requests[1]!;
      if (retained) {
        expect(request.input.kind).toBe("change-delta");
        worker.emit({ id: request.id, output: null, needsFull: true });
      }
      expect(worker.requests.at(-1)!.input).toBe(input);
      expect(complete).not.toHaveBeenCalled();
      worker.emit({ id: request.id, output: null });
      expect(complete).toHaveBeenCalledExactlyOnceWith(null);
    },
  );

  it.each([true, false])(
    "rejects an obsolete snapshot when native bytes match again (compact=%s)",
    (compact) => {
      const input = edit();
      const complete = vi.fn();
      processVisualDocument(input, complete);
      const worker = workers[0]!;
      worker.emit({ ready: true });
      const change = applyLatexVisualDocumentChange(input.source, input.projection, input.content)!;
      worker.emit({
        id: worker.requests[0]!.id,
        output: visualChangeReply(
          { ...input, snapshotId: "A-before-B" },
          compact ? change : structuredClone(change),
          [],
        ),
      });
      expect(complete).toHaveBeenCalledExactlyOnceWith(null);
    },
  );
});
