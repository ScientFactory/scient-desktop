import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { MathPreviewRequest } from "./mathReadingPreviewProtocol";

// These tests exercise worker ownership and cancellation, not formula layout.
vi.mock("mathlive", () => ({
  validateLatex: () => [],
  MathfieldElement: class {
    macros = {};
  },
}));

it("warms one idle seed without posting work or recreating it for input", async () => {
  const callbacks: IdleRequestCallback[] = [];
  vi.stubGlobal("requestIdleCallback", (run: IdleRequestCallback) => callbacks.push(run));
  const connected = vi.spyOn(document.body, "append");
  const { warmMathReadingPreview, mathReadingPreview } = await import("./mathReadingPreview");
  warmMathReadingPreview();
  warmMathReadingPreview();
  expect(callbacks).toHaveLength(1);
  const worker = PreviewWorker.instances[0]!;
  callbacks[0]!({ didTimeout: false, timeRemaining: () => 30 });
  expect(connected).toHaveBeenCalledTimes(1);
  expect(worker.messages).toHaveLength(0);
  const cancel = mathReadingPreview("x", false, {}, undefined, () => {});
  expect(connected).toHaveBeenCalledTimes(1);
  cancel();
});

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

it("bounds a large conversion window and restores only subscribed work after cancellation", async () => {
  const { mathReadingPreview } = await import("./mathReadingPreview");
  const callbacks = Array.from({ length: 16 }, () => vi.fn());
  const macros = {};
  const cancel = callbacks.map((callback, i) =>
    mathReadingPreview(String(i), false, macros, undefined, callback, () => (i === 15 ? 2 : 0)),
  );
  const first = PreviewWorker.instances[0]!;
  first.receive({ ready: true });
  expect(first.messages).toHaveLength(8);
  expect(first.messages[0]!.source).toBe("15");
  cancel[15]!();
  expect(first.terminated).toBe(true);
  const next = PreviewWorker.instances[1]!;
  next.receive({ ready: true });
  const queued = next.messages[1]!;
  cancel[Number(queued.source)]!();
  const replacement = vi.fn();
  mathReadingPreview(queued.source, false, macros, undefined, replacement);
  for (const message of next.messages) {
    next.receive({ id: message.id, markup: message === queued ? "obsolete" : message.source });
  }
  expect(replacement).toHaveBeenCalledExactlyOnceWith(queued.source);
  callbacks.forEach((callback, i) => {
    if (i === 15 || String(i) === queued.source) expect(callback).not.toHaveBeenCalled();
    else expect(callback).toHaveBeenCalledExactlyOnceWith(String(i));
  });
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

it("bounds lookahead and gives each formula its own deadline after the previous reply", async () => {
  const { mathReadingPreview } = await import("./mathReadingPreview");
  const replies = Array.from({ length: 12 }, () => vi.fn());
  replies.forEach((reply, i) =>
    mathReadingPreview(String(i), false, {}, undefined, reply, () => (i === 11 ? 2 : 0)),
  );
  const worker = PreviewWorker.instances[0]!;
  worker.receive({ ready: true });
  expect(worker.messages).toHaveLength(8);
  expect(worker.messages[0]!.source).toBe("11");
  vi.advanceTimersByTime(2900);
  worker.receive({ id: worker.messages[0]!.id, markup: "eleven" });
  expect(replies[11]).toHaveBeenCalledExactlyOnceWith("eleven");
  expect(worker.messages).toHaveLength(9);
  vi.advanceTimersByTime(2900);
  expect(worker.terminated).toBe(false);
  vi.advanceTimersByTime(100);
  expect(worker.terminated).toBe(true);
  expect(replies[0]).toHaveBeenCalledExactlyOnceWith(null, false, true);
  const replacement = PreviewWorker.instances[1]!;
  replacement.receive({ ready: true });
  expect(replacement.messages[0]!.context).toBeDefined();
  for (let i = 1; i <= 10; i++) {
    const next = replacement.messages[i - 1]!;
    expect(next.source).toBe(String(i));
    worker.receive({ id: next.id, markup: "late" });
    replacement.receive({ id: next.id, markup: String(i) });
    expect(replies[i]).toHaveBeenCalledExactlyOnceWith(String(i));
  }
});

it("keeps the worker and the remaining queue when a later sent formula is cancelled", async () => {
  const { mathReadingPreview } = await import("./mathReadingPreview");
  const received: string[] = [];
  const send = (name: string) =>
    mathReadingPreview(name, false, {}, undefined, (value) => received.push(value!));
  send("a");
  const worker = PreviewWorker.instances[0]!;
  worker.receive({ ready: true });
  const cancel = send("b");
  send("c");
  cancel();
  expect(worker.terminated).toBe(false);
  send("d");
  expect(worker.messages.map((request) => request.source)).toEqual(["a", "b", "c", "d"]);
  for (const { id, source } of worker.messages) worker.receive({ id, markup: source });
  expect(received).toEqual(["a", "c", "d"]);
});

it("ranks a stable long queue once and delivers all windows FIFO", async () => {
  const visibility = await import("./mathReadingPriority");
  const reads = vi.spyOn(visibility, "mathReadingPriority");
  const { mathReadingPreview } = await import("./mathReadingPreview");
  const count = 709;
  const done: number[] = [];
  for (let i = 0; i < count; i++)
    mathReadingPreview(String(i), false, {}, undefined, () => done.push(i), {} as Element);
  reads.mockClear();
  const worker = PreviewWorker.instances[0]!;
  worker.receive({ ready: true });
  for (let i = 0; i < count; i++) {
    const message = worker.messages[i]!;
    expect(message.source).toBe(String(i));
    worker.receive({ id: message.id, markup: null });
  }
  expect(done).toEqual(Array.from({ length: count }, (_, i) => i));
  expect(reads).toHaveBeenCalledTimes(count);
  reads.mockRestore();
});

it("reprioritizes on scroll, shared subscriber cancellation and new visibility", async () => {
  let show!: (target: Element) => void;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: { target: Element; isIntersecting: boolean }[]) => void) {
        show = (target) => callback([{ target, isIntersecting: true }]);
      }
      observe() {}
      unobserve() {}
    },
  );
  const { observeMathReadingPriority } = await import("./mathReadingPriority");
  const { mathReadingPreview } = await import("./mathReadingPreview");
  const elements = Array.from({ length: 48 }, () => ({}) as Element);
  const release = elements.map((element) => observeMathReadingPriority(element));
  const done = vi.fn();
  const macros = {};
  const cancel = elements.map((element, i) =>
    mathReadingPreview(String(i), false, macros, undefined, done, element),
  );
  const worker = PreviewWorker.instances[0]!;
  const drain = () => {
    for (const message of worker.messages.slice(-8))
      worker.receive({ id: message.id, markup: message.source });
  };
  worker.receive({ ready: true });
  show(elements[47]!);
  drain();
  expect(worker.messages[8]!.source).toBe("47");
  expect(worker.messages[9]!.source).toBe("8");
  const extra = vi.fn();
  const unsubscribe = mathReadingPreview("46", false, macros, undefined, extra, elements[47]!);
  cancel[15]!();
  drain();
  expect(worker.messages[16]!.source).toBe("46");
  expect(worker.messages[17]!.source).toBe("16");
  unsubscribe();
  const drop = mathReadingPreview("45", false, macros, undefined, extra, elements[47]!);
  drop();
  drain();
  expect(worker.messages[24]!.source).toBe("23");
  for (const message of worker.messages.slice(24, 32))
    worker.receive({ id: message.id, markup: message.source });
  for (let i = 32; i < worker.messages.length; i++) {
    const message = worker.messages[i]!;
    worker.receive({ id: message.id, markup: message.source });
  }
  expect(done).toHaveBeenCalledTimes(47);
  expect(extra).not.toHaveBeenCalled();
  for (const stop of release) stop();
});
