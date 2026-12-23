import { afterLatexInputQuiet, latexInputQuietDelay } from "./latexInputPriority";
import { COMPOSER_PROGRESS_MS, COMPOSER_QUIET_MS } from "./scientTeXSchedule";
import { mathReadingPriority, mathReadingPriorityRevision } from "./mathReadingPriority";

type Mount = () => void;
type Priority = Element | (() => number) | undefined;
const pending = new Map<Mount, Priority>();
const visible = new Set<Mount>();
const unmeasured = new Set<Mount>();
const distant = new Set<Mount>();
let rankedAt = -1;
let dynamic = 0;

function enqueue(job: Mount, source: Priority) {
  const level = typeof source === "function" ? source() : source ? mathReadingPriority(source) : 0;
  const queue = level >= 2 ? visible : level > 0 ? unmeasured : distant;
  queue.add(job);
  return queue;
}

// Keep FIFO order across time slices. New worker replies append directly
// until visibility changes. Only arbitrary callbacks need a fresh read per slice.
function rankPending() {
  const revision = mathReadingPriorityRevision();
  if (!dynamic && rankedAt === revision) return;
  rankedAt = revision;
  visible.clear();
  unmeasured.clear();
  distant.clear();
  for (const [job, source] of pending) enqueue(job, source);
}

let cancelBatch: (() => void) | undefined;
let waitingForQuiet = false;
let lastProgress = 0;
let adjacentInputAt = -Infinity;

// isInputPending() stops reporting a keystroke as soon as it is dispatched.
// The composer still needs its paint, even if a worker just produced previews.
export function noteAdjacentInput() {
  adjacentInputAt = performance.now();
}

function composerInput(event: Event) {
  if (event.target instanceof Element && event.target.closest("[data-composer-rich-text]"))
    noteAdjacentInput();
}

type PreviewTaskScheduler = {
  postTask(
    callback: () => void,
    options: { priority: "user-visible"; signal: AbortSignal },
  ): Promise<unknown>;
};

function queuePreviewBatch(callback: () => void, delay: number) {
  let active = true;
  const run = () => {
    if (!active) return;
    active = false;
    // Timer retries after input have no task promise to report a rejection.
    // Keep both paths observable without stranding the remaining previews.
    try {
      callback();
    } catch (error) {
      reportError(error);
    }
  };
  const scheduler = (globalThis as typeof globalThis & { scheduler?: PreviewTaskScheduler })
    .scheduler;
  if (!delay && scheduler?.postTask) {
    const controller = new AbortController();
    void scheduler
      .postTask(run, { priority: "user-visible", signal: controller.signal })
      .catch((error) => {
        if (!controller.signal.aborted) reportError(error);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }
  const timer = setTimeout(run, delay);
  return () => {
    active = false;
    clearTimeout(timer);
  };
}

function scheduleBatch(delay = 0) {
  if (cancelBatch || pending.size === 0) return;
  // Preview work must progress even when an occluded window receives sparse
  // animation frames. Normal-priority tasks avoid starvation behind page reflow;
  // the input checks and four-millisecond budget still yield to editing and paint.
  cancelBatch = queuePreviewBatch(() => {
    cancelBatch = undefined;
    const start = performance.now();
    // Protect adjacent typing after dispatch. During long bursts allow one
    // short batch per 250ms. Explicit flushes bypass this queue.
    const typing = start - adjacentInputAt < COMPOSER_QUIET_MS;
    const resumeAt = Math.min(
      adjacentInputAt + COMPOSER_QUIET_MS,
      lastProgress + COMPOSER_PROGRESS_MS,
    );
    if (start < resumeAt) {
      // Sleep until useful work is possible, then recheck for newer input.
      scheduleBatch(Math.ceil(resumeAt - start));
      return;
    }
    let waitingForInput = false;
    try {
      rankPending();
      while (pending.size > 0) {
        const scheduling = (
          navigator as Navigator & { scheduling?: { isInputPending: () => boolean } }
        ).scheduling;
        if (
          scheduling?.isInputPending() &&
          (!typing || performance.now() - lastProgress < COMPOSER_PROGRESS_MS)
        ) {
          waitingForInput = true;
          break;
        }
        if (!visible.size && latexInputQuietDelay() > 0) {
          waitingForQuiet = true;
          cancelBatch = afterLatexInputQuiet(() => {
            waitingForQuiet = false;
            cancelBatch = undefined;
            scheduleBatch();
          });
          break;
        }
        const queue = visible.size ? visible : unmeasured.size ? unmeasured : distant;
        const mount = queue.values().next().value!;
        mount();
        lastProgress = performance.now();
        if (lastProgress - start >= (typing ? 1 : 4)) break;
      }
    } finally {
      scheduleBatch(waitingForInput ? 16 : 0);
    }
  }, delay);
}

/** Yield between math render jobs; input and explicit editing take priority. */
export function scheduleMathFieldMount(mount: Mount, priority?: Priority) {
  const remove = () => {
    if (!pending.delete(run)) return false;
    if (typeof priority === "function") dynamic--;
    visible.delete(run);
    unmeasured.delete(run);
    distant.delete(run);
    if (!pending.size) {
      document.removeEventListener("beforeinput", composerInput, true);
      document.removeEventListener("keydown", composerInput, true);
      waitingForQuiet = false;
      cancelBatch?.();
      cancelBatch = undefined;
    }
    return true;
  };
  const run = () => {
    if (remove()) mount();
  };
  if (!pending.size) {
    document.addEventListener("beforeinput", composerInput, true);
    document.addEventListener("keydown", composerInput, true);
    lastProgress = performance.now();
    rankedAt = mathReadingPriorityRevision();
  }
  if (typeof priority === "function") dynamic++;
  pending.set(run, priority);
  const queue = enqueue(run, priority);
  // A posted batch already picks the most visible jobs when it runs. Only
  // interrupt a wait that specifically excluded low-priority work.
  if (waitingForQuiet && queue === visible) {
    waitingForQuiet = false;
    cancelBatch?.();
    cancelBatch = undefined;
  }
  scheduleBatch();
  return {
    flush: run,
    cancel: () => {
      remove();
    },
  };
}
