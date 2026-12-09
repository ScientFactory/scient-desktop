import { describe, expect, it, vi } from "vite-plus/test";
import { processVisualDocument } from "./visualProcessing";
import type { VisualProcessingReply, VisualProcessingRequest } from "./visualProcessingProtocol";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";

class ProcessingWorker extends EventTarget {
  readonly requests: VisualProcessingRequest[] = [];
  terminated = false;
  postMessage(request: VisualProcessingRequest) {
    this.requests.push(request);
  }
  terminate() {
    this.terminated = true;
  }
  emit(data: VisualProcessingReply | { ready: true }) {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
}

function workerFixture() {
  vi.useFakeTimers();
  const workers: ProcessingWorker[] = [];
  vi.stubGlobal(
    "Worker",
    class extends ProcessingWorker {
      constructor() {
        super();
        workers.push(this);
      }
    },
  );
  return {
    workers,
    async [Symbol.asyncDispose]() {
      try {
        await vi.runAllTimersAsync();
      } finally {
        vi.useRealTimers();
        vi.unstubAllGlobals();
      }
    },
  };
}

describe("visual processing ownership and scheduling", () => {
  it("retains the submitted block identities across a structured-clone reply", async () => {
    await using fixture = workerFixture();

    const source = "First.\n\nLast.";
    const projection = projectLatexVisualDocument(source);
    const content = {
      ...projection.content,
      content: [
        projection.content.content![0]!,
        { type: "paragraph", content: [{ type: "text", text: "Changed." }] },
      ],
    };
    processVisualDocument(
      {
        kind: "change",
        source,
        snapshotId: "first",
        setupSource: source,
        projection,
        content,
        rootSource: null,
        allowRootUpdates: false,
      },
      () => {},
    );
    const worker = fixture.workers[0]!;
    worker.emit({ ready: true });
    const change = applyLatexVisualDocumentChange(source, projection, content)!;
    expect(change.projection.content).toBe(content);
    const cloned = structuredClone(change);
    expect(cloned.projection.content.content![0]).not.toBe(content.content[0]);
    worker.emit({
      id: worker.requests[0]!.id,
      output: { kind: "change", snapshotId: "first", change: cloned, notices: [] },
      contentMatchesInput: true,
    });
    processVisualDocument(
      {
        kind: "change",
        source: cloned.source,
        snapshotId: "second",
        setupSource: cloned.source,
        projection: cloned.projection,
        content: {
          ...content,
          content: [
            content.content[0]!,
            { type: "paragraph", content: [{ type: "text", text: "Again." }] },
          ],
        },
        rootSource: null,
        allowRootUpdates: false,
      },
      () => {},
    );
    expect(worker.requests[1]!.input).toMatchObject({ kind: "change-delta", prefix: 1, suffix: 0 });
  });
  it("releases canceled active work and rejects replies from its old worker", async () => {
    await using fixture = workerFixture();

    const stale = vi.fn();
    const current = vi.fn();
    const cancel = processVisualDocument(
      { kind: "project", source: "Old", setupSource: "Old" },
      stale,
    );
    const old = fixture.workers[0]!;
    old.emit({ ready: true });
    processVisualDocument({ kind: "project", source: "New", setupSource: "New" }, current);
    cancel();
    expect(old.terminated).toBe(true);
    const next = fixture.workers[1]!;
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

  it("retries full input when the retained worker base was evicted", async () => {
    await using fixture = workerFixture();

    const source = "First.\n\nLast.";
    const projection = projectLatexVisualDocument(source);
    processVisualDocument({ kind: "project", source, setupSource: source }, () => {});
    const worker = fixture.workers[0]!;
    worker.emit({ ready: true });
    worker.emit({ id: worker.requests[0]!.id, output: { kind: "project", projection } });
    const complete = vi.fn();
    processVisualDocument(
      {
        kind: "change",
        source,
        snapshotId: "current",
        setupSource: source,
        projection,
        content: {
          ...projection.content,
          content: [projection.content.content![0]!, { type: "paragraph", content: [] }],
        },
        rootSource: null,
        allowRootUpdates: false,
      },
      complete,
    );
    const request = worker.requests[1]!;
    expect(request.input.kind).toBe("change-delta");
    worker.emit({ id: request.id, output: null, needsFull: true });
    expect(worker.requests[2]!.input.kind).toBe("change");
    expect(complete).not.toHaveBeenCalled();
    worker.emit({ id: request.id, output: null });
    expect(complete).toHaveBeenCalledExactlyOnceWith(null);
  });

  it("rejects an obsolete snapshot reply even when the native bytes match again", async () => {
    await using fixture = workerFixture();

    const source = "Before.";
    const projection = projectLatexVisualDocument(source);
    const content = {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Local." }] }],
    };
    const complete = vi.fn();
    processVisualDocument(
      {
        kind: "change",
        source,
        snapshotId: "A-after-B",
        setupSource: source,
        projection,
        content,
        rootSource: null,
        allowRootUpdates: false,
      },
      complete,
    );
    const worker = fixture.workers[0]!;
    worker.emit({ ready: true });
    worker.emit({
      id: worker.requests[0]!.id,
      output: {
        kind: "change",
        snapshotId: "A-before-B",
        change: applyLatexVisualDocumentChange(source, projection, content),
        notices: [],
      },
    });
    expect(complete).toHaveBeenCalledExactlyOnceWith(null);
  });
});
