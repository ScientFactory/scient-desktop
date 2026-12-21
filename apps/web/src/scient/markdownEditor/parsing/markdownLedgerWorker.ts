import {
  adoptMarkdownSourceLedgerSnapshot,
  markdownSourceLedgerSteps,
  type MarkdownSourceLedger,
} from "@scientfactory/scient-markdown/ledger";

import type {
  MarkdownLedgerWorkerReply,
  MarkdownLedgerWorkerRequest,
} from "./markdownLedgerProtocol";

/** The parser refused the text (a block range it cannot own). Parsing again gives the same. */
// oxlint-disable-next-line effecttsgo/extends-native-error -- plain promise API; callers branch on instanceof.
export class MarkdownLedgerRefusedError extends Error {
  override readonly name = "MarkdownLedgerRefusedError";
}

/** The caller no longer wants this parse. */
// oxlint-disable-next-line effecttsgo/extends-native-error -- plain promise API; callers branch on instanceof.
export class MarkdownLedgerCancelledError extends Error {
  override readonly name = "MarkdownLedgerCancelledError";
}

/** A worker that has not answered in this long is treated as broken, not as slow. */
const WORKER_STALL_MS = 60_000;
/** Main-thread fallback: work per slice before yielding to input and rendering. */
const SLICE_MS = 8;
/** Characters of one main-thread piece, so one piece stays well inside a slice. */
const FALLBACK_CHUNK_LENGTH = 2 * 1024;

interface QueuedParse {
  readonly id: number;
  readonly source: string;
  readonly signal: AbortSignal | undefined;
  readonly resolve: (ledger: MarkdownSourceLedger) => void;
  readonly reject: (error: unknown) => void;
  settled: boolean;
  onAbort: (() => void) | null;
}

export interface MarkdownLedgerParser {
  /**
   * Parse a whole document without blocking input: in the shared worker when one is available,
   * otherwise in short main-thread slices. Rejects with `MarkdownLedgerRefusedError` when the
   * parser refuses the text and `MarkdownLedgerCancelledError` when `signal` aborts.
   */
  parse(source: string, signal?: AbortSignal): Promise<MarkdownSourceLedger>;
  /** Whether parses still go to a worker (false after a worker failure, or with no Worker). */
  readonly usesWorker: boolean;
  dispose(): void;
}

function yieldToBrowser(): Promise<void> {
  const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (typeof scheduler?.yield === "function") return scheduler.yield();
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function cancelled(): MarkdownLedgerCancelledError {
  return new MarkdownLedgerCancelledError("Markdown parse cancelled.");
}

/** The same parse as the worker's, in slices on this thread. */
export async function parseMarkdownLedgerInSlices(
  source: string,
  signal?: AbortSignal,
): Promise<MarkdownSourceLedger> {
  const steps = markdownSourceLedgerSteps(source, FALLBACK_CHUNK_LENGTH);
  let sliceStart = performance.now();
  for (;;) {
    if (signal?.aborted) throw cancelled();
    let step: IteratorResult<undefined, MarkdownSourceLedger>;
    try {
      step = steps.next();
    } catch (error) {
      throw new MarkdownLedgerRefusedError(error instanceof Error ? error.message : String(error));
    }
    if (step.done) return step.value;
    if (performance.now() - sliceStart >= SLICE_MS) {
      await yieldToBrowser();
      sliceStart = performance.now();
    }
  }
}

export function createMarkdownLedgerParser(
  createWorker: (() => Worker) | null = defaultWorkerFactory,
): MarkdownLedgerParser {
  let worker: Worker | null = null;
  let workerListeners: AbortController | null = null;
  let broken = createWorker === null;
  const disposal = new AbortController();
  let nextId = 1;
  const queue: QueuedParse[] = [];
  /** What the worker is parsing; `request` is null once its caller has gone. */
  let inFlight: { readonly id: number; request: QueuedParse | null } | null = null;
  let stallTimer: ReturnType<typeof setTimeout> | null = null;

  /** True the first time only: a request settles once and stops listening to its signal. */
  const finish = (request: QueuedParse): boolean => {
    if (request.settled) return false;
    request.settled = true;
    if (request.onAbort) request.signal?.removeEventListener("abort", request.onAbort);
    request.onAbort = null;
    return true;
  };

  const fallBack = (request: QueuedParse) => {
    if (request.settled) return;
    const signal = request.signal
      ? AbortSignal.any([request.signal, disposal.signal])
      : disposal.signal;
    parseMarkdownLedgerInSlices(request.source, signal).then(
      (ledger) => {
        if (finish(request)) request.resolve(ledger);
      },
      (error: unknown) => {
        if (finish(request)) request.reject(error);
      },
    );
  };

  /** Stop the current worker and every listener and timer tied to it. Returns its live request. */
  const retireWorker = (): QueuedParse | null => {
    if (stallTimer !== null) clearTimeout(stallTimer);
    stallTimer = null;
    workerListeners?.abort();
    workerListeners = null;
    worker?.terminate();
    worker = null;
    const request = inFlight?.request ?? null;
    inFlight = null;
    return request;
  };

  const markBroken = () => {
    // One failure retires the worker for this page: no respawn loop on a crashing input.
    broken = true;
    const running = retireWorker();
    for (const request of [...(running ? [running] : []), ...queue.splice(0)]) fallBack(request);
  };

  const onReply = (owner: Worker, reply: MarkdownLedgerWorkerReply) => {
    if (owner !== worker || inFlight === null || reply.id !== inFlight.id) return;
    const request = inFlight.request;
    inFlight = null;
    if (stallTimer !== null) clearTimeout(stallTimer);
    stallTimer = null;
    if (request !== null && !request.settled) {
      if ("refused" in reply) {
        if (finish(request)) request.reject(new MarkdownLedgerRefusedError(reply.refused));
      } else {
        let ledger: MarkdownSourceLedger | null = null;
        try {
          ledger = adoptMarkdownSourceLedgerSnapshot({ source: request.source, raw: reply.raw });
        } catch {
          // A reply that does not match its source is a worker fault, not a parser verdict.
          fallBack(request);
        }
        if (ledger !== null && finish(request)) request.resolve(ledger);
      }
    }
    pump();
  };

  const ensureWorker = (): Worker | null => {
    if (broken || !createWorker) return null;
    if (worker) return worker;
    let created: Worker;
    try {
      created = createWorker();
    } catch {
      broken = true;
      return null;
    }
    worker = created;
    workerListeners = new AbortController();
    const { signal } = workerListeners;
    created.addEventListener(
      "message",
      (event: MessageEvent<MarkdownLedgerWorkerReply>) => onReply(created, event.data),
      { signal },
    );
    created.addEventListener(
      "error",
      (event) => {
        event.preventDefault();
        if (created === worker) markBroken();
      },
      { signal },
    );
    created.addEventListener(
      "messageerror",
      () => {
        if (created === worker) markBroken();
      },
      { signal },
    );
    return created;
  };

  const onStall = (owner: Worker) => {
    if (owner !== worker) return;
    if (inFlight?.request === null) {
      // Only a cancelled parse is stuck: drop that worker, keep using workers.
      retireWorker();
      pump();
    } else markBroken();
  };

  const pump = () => {
    if (disposal.signal.aborted) return;
    if (inFlight !== null) {
      // A worker cannot stop a parse it started. Nobody waits for a cancelled one, so new work
      // replaces the worker rather than queueing behind it.
      if (inFlight.request !== null || queue.length === 0) return;
      retireWorker();
    }
    for (let request = queue.shift(); request !== undefined; request = queue.shift()) {
      const target = ensureWorker();
      if (!target) {
        fallBack(request);
        continue;
      }
      inFlight = { id: request.id, request };
      const message: MarkdownLedgerWorkerRequest = { id: request.id, source: request.source };
      try {
        target.postMessage(message, []);
      } catch {
        markBroken();
        return;
      }
      stallTimer = setTimeout(() => onStall(target), WORKER_STALL_MS);
      return;
    }
  };

  const cancel = (request: QueuedParse) => {
    if (!finish(request)) return;
    request.reject(cancelled());
    const queued = queue.indexOf(request);
    if (queued >= 0) queue.splice(queued, 1);
    if (inFlight?.request === request) {
      inFlight.request = null;
      pump();
    }
  };

  return {
    get usesWorker() {
      return !broken;
    },
    parse(source, signal) {
      if (disposal.signal.aborted || signal?.aborted) return Promise.reject(cancelled());
      return new Promise<MarkdownSourceLedger>((resolve, reject) => {
        const request: QueuedParse = {
          id: nextId++,
          source,
          signal,
          resolve,
          reject,
          settled: false,
          onAbort: null,
        };
        if (signal) {
          request.onAbort = () => cancel(request);
          signal.addEventListener("abort", request.onAbort, { once: true });
        }
        queue.push(request);
        pump();
      });
    },
    dispose() {
      if (disposal.signal.aborted) return;
      broken = true;
      // Stops main-thread fallbacks too; each rejects as cancelled.
      disposal.abort();
      const running = retireWorker();
      for (const request of [...(running ? [running] : []), ...queue.splice(0)]) {
        if (finish(request)) request.reject(cancelled());
      }
    },
  };
}

function defaultWorkerFactory(): Worker {
  if (typeof Worker === "undefined") throw new Error("Workers are not available.");
  return new Worker(new URL("./markdownLedger.worker.ts", import.meta.url), {
    type: "module",
    name: "scient-markdown-ledger",
  });
}

let sharedParser: MarkdownLedgerParser | null = null;

/** One worker for every Markdown document of the page. */
export function sharedMarkdownLedgerParser(): MarkdownLedgerParser {
  sharedParser ??= createMarkdownLedgerParser();
  return sharedParser;
}
