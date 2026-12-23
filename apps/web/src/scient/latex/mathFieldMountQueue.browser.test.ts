import { fakeTimers } from "../../../test/render";
import { expect, it, vi } from "vite-plus/test";
import { observeMathReadingPriority } from "./mathReadingPriority";
import { noteAdjacentInput, scheduleMathFieldMount } from "./mathFieldMountQueue";

const cancellations: Array<() => void> = [];
function job(callback: () => void, priority = 0) {
  const queued = scheduleMathFieldMount(callback, () => priority);
  cancellations.push(queued.cancel);
  return queued;
}
function clearTestState() {
  for (const cancel of cancellations.splice(0)) cancel();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
}

it("continues other previews after one scheduled view throws", async () => {
  using _cleanup = { [Symbol.dispose]: clearTestState };
  const report = vi.spyOn(window, "reportError").mockImplementation(() => {});
  const failure = new Error("Synthetic preview failure");
  const completed: string[] = [];
  job(() => {
    throw failure;
  }, 2);
  job(() => completed.push("remaining"));
  await expect.poll(() => completed).toEqual(["remaining"]);
  await expect.poll(() => report.mock.calls.length).toBe(1);
  expect(report).toHaveBeenCalledWith(failure);
});

it("yields passive previews after composer input without delaying a direct click", () => {
  using _timers = fakeTimers();
  using _cleanup = { [Symbol.dispose]: clearTestState };
  const order: string[] = [];
  vi.stubGlobal("scheduler", undefined);
  job(() => order.push("passive"), 2);
  const composer = document.createElement("div");
  composer.dataset.composerRichText = "false";
  document.body.append(composer);
  try {
    composer.dispatchEvent(new InputEvent("beforeinput", { bubbles: true }));
  } finally {
    composer.remove();
  }
  job(() => order.push("clicked")).flush();
  expect(order).toEqual(["clicked"]);
  vi.advanceTimersByTime(149);
  expect(order).toEqual(["clicked"]);
  vi.advanceTimersByTime(1);
  expect(order).toEqual(["clicked", "passive"]);
});

it("admits a preview even during continuous adjacent input", () => {
  using _timers = fakeTimers();
  vi.stubGlobal("scheduler", undefined);
  using _cleanup = { [Symbol.dispose]: clearTestState };
  vi.stubGlobal("navigator", { scheduling: { isInputPending: () => true } });
  noteAdjacentInput();
  const mount = vi.fn();
  job(mount, 2);
  for (let i = 0; i < 4; i++) {
    vi.advanceTimersByTime(50);
    noteAdjacentInput();
  }
  vi.advanceTimersByTime(49);
  expect(mount).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(mount).toHaveBeenCalledTimes(1);
});
it("keeps FIFO ties, cancellation and newly visible work within a burst", async () => {
  using _cleanup = { [Symbol.dispose]: clearTestState };
  const order: string[] = [];
  const stale = job(() => order.push("cancelled"), 1);
  job(() => order.push("far"));
  job(() => {
    order.push("first");
    stale.cancel();
    job(() => order.push("new visible"), 2);
  }, 2);
  job(() => order.push("next"), 2);
  job(() => order.push("near"), 1);
  await expect.poll(() => order).toEqual(["first", "next", "new visible", "near", "far"]);
});

it("reorders queued hosts on observation changes and removes explicitly flushed work", async () => {
  using _cleanup = { [Symbol.dispose]: clearTestState };
  vi.stubGlobal("IntersectionObserver", undefined);
  const order: string[] = [];
  const hosts = ["far", "near", "clicked"].map(() => document.createElement("span"));
  const jobs = hosts.map((host, index) =>
    scheduleMathFieldMount(() => order.push(String(index)), host),
  );
  cancellations.push(...jobs.map((job) => job.cancel));
  cancellations.push(observeMathReadingPriority(hosts[1]!));
  jobs[2]!.flush();
  await expect.poll(() => order).toEqual(["2", "1", "0"]);
});
