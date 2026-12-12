import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { MathPreviewRequest } from "./mathReadingPreviewProtocol";

// These tests exercise worker ownership and cancellation, not formula layout.
vi.mock("mathlive", () => ({
  validateLatex: () => [],
  MathfieldElement: class {
    macros = {};
  },
}));

class PreviewWorker extends EventTarget {
  static instances: PreviewWorker[] = [];
  messages: MathPreviewRequest[] = [];
  terminated = false;
  constructor() {
    super();
    PreviewWorker.instances.push(this);
  }
  postMessage(message: MathPreviewRequest) {
    this.messages.push(message);
  }
  terminate() {
    this.terminated = true;
  }
  receive(data: unknown) {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  PreviewWorker.instances = [];
  vi.stubGlobal("Worker", PreviewWorker);
  vi.stubGlobal("document", {
    createElement: () => ({ append() {}, remove() {}, style: {} }),
    body: { append() {} },
  });
});

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("distinguishes a worker failure from unsupported input and permits a fresh conversion", async () => {
  const { mathReadingPreview } = await import("./mathReadingPreview");
  const failed = vi.fn();
  const recovered = vi.fn();
  const macros = {};
  mathReadingPreview("n", false, macros, undefined, failed);
  const first = PreviewWorker.instances[0]!;
  first.dispatchEvent(new Event("error", { cancelable: true }));
  expect(failed).toHaveBeenCalledExactlyOnceWith(null, false, true);
  expect(first.terminated).toBe(true);
  mathReadingPreview("n", false, macros, undefined, recovered);
  const second = PreviewWorker.instances[1]!;
  second.receive({ ready: true });
  second.receive({ id: second.messages[0]!.id, markup: "rendered n" });
  expect(recovered).toHaveBeenCalledExactlyOnceWith("rendered n");
});

it("resumes queued formulas immediately when the active formula loses its last subscriber", async () => {
  const { mathReadingPreview } = await import("./mathReadingPreview");
  const obsolete = vi.fn();
  const current = vi.fn();
  const cancelFirst = mathReadingPreview("first", false, {}, undefined, obsolete);
  const first = PreviewWorker.instances[0]!;
  first.receive({ ready: true });
  const firstRequest = first.messages[0]!;
  const cancelSecond = mathReadingPreview("second", false, {}, undefined, current);

  // The first worker may be stuck in synchronous macro expansion. Cancellation
  // must release the remaining formulas without waiting for its timeout.
  cancelFirst();
  expect(first.terminated).toBe(true);
  expect(PreviewWorker.instances).toHaveLength(2);
  const replacement = PreviewWorker.instances[1]!;
  replacement.receive({ ready: true });
  const secondRequest = replacement.messages[0]!;
  expect(secondRequest.source).toBe("second");
  first.receive({ id: firstRequest.id, markup: "obsolete result" });
  expect(current).not.toHaveBeenCalled();
  replacement.receive({ id: secondRequest.id, markup: "current result" });
  expect(current).toHaveBeenCalledExactlyOnceWith("current result");
  expect(obsolete).not.toHaveBeenCalled();
  cancelSecond();
});

it("does not remove a newer retry when a failed conversion's remaining view is canceled", async () => {
  const { mathReadingPreview } = await import("./mathReadingPreview");
  const firstRetry = vi.fn();
  const secondRetry = vi.fn();
  const canceled = vi.fn();
  const macros = {};
  let cancelOther = () => {};
  let cancelFirstRetry = () => {};
  let cancelSecondRetry = () => {};
  const cancelInitial = mathReadingPreview("retry", false, macros, undefined, (markup) => {
    if (markup !== null) return;
    cancelFirstRetry = mathReadingPreview("retry", false, macros, undefined, firstRetry);
    cancelOther();
    cancelSecondRetry = mathReadingPreview("retry", false, macros, undefined, secondRetry);
  });
  const worker = PreviewWorker.instances[0]!;
  worker.receive({ ready: true });
  cancelOther = mathReadingPreview("retry", false, macros, undefined, canceled);
  worker.receive({ id: worker.messages[0]!.id, markup: null });
  worker.receive({ id: worker.messages[1]!.id, markup: "retry result" });
  expect(firstRetry).toHaveBeenCalledExactlyOnceWith("retry result");
  expect(secondRetry).toHaveBeenCalledExactlyOnceWith("retry result");
  expect(canceled).not.toHaveBeenCalled();
  expect(worker.messages).toHaveLength(2);
  cancelInitial();
  cancelFirstRetry();
  cancelSecondRetry();
});
