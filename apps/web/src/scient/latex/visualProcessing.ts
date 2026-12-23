import type {
  VisualProcessingInput,
  VisualProcessingOutput,
  VisualProcessingReply,
} from "./visualProcessingProtocol";
import type { LatexVisualDocument } from "./latexVisualDocument";
import { visualChangeDelta } from "./visualProcessingState";

type Job = {
  id: number;
  input: VisualProcessingInput;
  complete: ((output: VisualProcessingOutput | null) => void) | undefined;
  delta: boolean;
};
const pending = new Map<number, Job>();
let worker: Worker | undefined;
let ready = false;
let sequence = 0;
let active: Job | undefined;
let timeout: ReturnType<typeof setTimeout> | undefined;
let idle: ReturnType<typeof setTimeout> | undefined;
let bases = new WeakMap<LatexVisualDocument, number>();

function deliver(job: Job | undefined, output: VisualProcessingOutput | null) {
  try {
    job?.complete?.(output);
  } catch (error) {
    globalThis.reportError?.(error);
  }
}

function stop() {
  clearTimeout(timeout);
  clearTimeout(idle);
  worker?.terminate();
  worker = undefined;
  ready = false;
  bases = new WeakMap();
}

function finish(output: VisualProcessingOutput | null) {
  clearTimeout(timeout);
  const job = active;
  active = undefined;
  try {
    deliver(job, output);
  } finally {
    pump();
  }
}

function send(owner: Worker, job: Job, retry = false) {
  clearTimeout(timeout);
  // Only a full open may take a manuscript-sized budget. Keep interactive
  // changes bounded, and keep cancellation immediate when switching files.
  const budget =
    job.input.kind === "project"
      ? Math.min(
          30_000,
          3_000 + Math.ceil(Math.max(job.input.source.length, job.input.setupSource.length) / 100),
        )
      : 3_000;
  timeout = setTimeout(() => {
    stop();
    finish(null);
  }, budget);
  try {
    const { input } = job;
    const delta =
      !retry && input.kind === "change"
        ? visualChangeDelta(input, bases.get(input.projection))
        : null;
    job.delta = delta !== null;
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Dedicated Worker.postMessage accepts transfers, not a window target origin.
    owner.postMessage({ id: job.id, input: delta ?? input });
  } catch {
    finish(null);
  }
}

function receive(owner: Worker, { id, output, needsFull, retained }: VisualProcessingReply) {
  if (!active || active.id !== id) return;
  if (needsFull && active.delta) return send(owner, active, true);
  const { input } = active;
  if (output?.kind === "accepted" || output?.kind === "change") {
    if (input.kind !== "change" || input.snapshotId !== output.snapshotId) return finish(null);
    if (output.kind === "accepted") {
      const { content } = input;
      const blocks = output.blocks.map((block, i) => ({
        ...block,
        node: block.node ?? content.content![i]!,
      }));
      output = {
        kind: "change",
        snapshotId: output.snapshotId,
        notices: output.notices,
        change: { ...output.edit, projection: { ...output.metadata, content, blocks } },
      };
    }
  }
  if (retained) {
    if (output?.kind === "project") bases.set(output.projection, id);
    if (output?.kind === "change" && output.change) bases.set(output.change.projection, id);
  }
  finish(output);
}

export function warmVisualProcessing() {
  if (!worker && typeof Worker !== "undefined") pump(true);
}

function pump(warm = false) {
  if (active) return;
  clearTimeout(idle);
  if (!warm && !pending.size) {
    idle = setTimeout(stop, 30_000);
    return;
  }
  if (!worker) {
    const unavailable = () => {
      stop();
      const jobs = [...pending.values()];
      pending.clear();
      for (const job of jobs) deliver(job, null);
    };
    try {
      worker = new Worker(new URL("./visualProcessing.worker.ts", import.meta.url), {
        type: "module",
      });
      const owner = worker;
      worker.addEventListener(
        "message",
        (event: MessageEvent<VisualProcessingReply & { ready?: boolean }>) => {
          if (worker !== owner) return;
          if (event.data.ready) {
            clearTimeout(timeout);
            ready = true;
            pump();
          } else receive(owner, event.data);
        },
      );
      const failed = (event: Event) => {
        event.preventDefault();
        if (worker !== owner) return;
        if (active) {
          stop();
          finish(null);
        } else unavailable();
      };
      worker.addEventListener("error", failed);
      worker.addEventListener("messageerror", failed);
      timeout = setTimeout(unavailable, import.meta.env.DEV ? 60_000 : 15_000);
    } catch {
      unavailable();
    }
    return;
  }
  if (!ready) return;
  const priority = (job: Job) =>
    job.input.kind === "change" ? 0 : job.input.kind === "project" ? 1 : 2;
  active = [...pending.values()].reduce((first, job) =>
    priority(job) < priority(first) ? job : first,
  );
  pending.delete(active.id);
  send(worker, active);
}

/** Shared serial processing. Cancellation and deadlines never publish a source edit. */
export function processVisualDocument(
  input: VisualProcessingInput,
  complete: (output: VisualProcessingOutput | null) => void,
  options: { readonly keepWorkerOnCancel?: boolean } = {},
) {
  const job: Job = { id: ++sequence, input, complete, delta: false };
  pending.set(job.id, job);
  pump();
  return () => {
    job.complete = undefined;
    pending.delete(job.id);
    if (active === job && !options.keepWorkerOnCancel) {
      // Superseded work cannot publish an edit. Release its CPU and deadline
      // rather than holding the next document behind an abandoned parse.
      stop();
      finish(null);
    }
  };
}

/** Closing a caller releases both its request and its awaiting continuation. */
export function processVisualDocumentAsync(input: VisualProcessingInput, signal: AbortSignal) {
  return new Promise<VisualProcessingOutput | null>((resolve) => {
    if (signal.aborted) {
      resolve(null);
      return;
    }
    let cancel = () => {};
    const abort = () => {
      cancel();
      signal.removeEventListener("abort", abort);
      resolve(null);
    };
    signal.addEventListener("abort", abort, { once: true });
    cancel = processVisualDocument(input, (output) => {
      signal.removeEventListener("abort", abort);
      resolve(output);
    });
  });
}
