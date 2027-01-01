import { fakeTimers } from "../../../test/render";
import { expect, it, vi } from "vite-plus/test";
import { scheduleMathFieldMount } from "./mathFieldMountQueue";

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

it("lets a direct click pass waiting previews, which still appear during continuous typing", () => {
  using _timers = fakeTimers();
  using _cleanup = { [Symbol.dispose]: clearTestState };
  vi.stubGlobal("scheduler", undefined);
  vi.stubGlobal("navigator", { scheduling: { isInputPending: () => true } });
  const composer = document.createElement("div");
  composer.dataset.composerRichText = "false";
  document.body.append(composer);
  const type = () => composer.dispatchEvent(new InputEvent("beforeinput", { bubbles: true }));
  const order: string[] = [];
  job(() => order.push("passive"), 2);
  const stale = job(() => order.push("cancelled"), 2);
  const clicked = job(() => order.push("clicked"));
  try {
    type();
    clicked.flush();
    stale.cancel();
    vi.advanceTimersByTime(50);
    expect(order).toEqual(["clicked"]);
    for (let i = 0; i < 10; i++) {
      type();
      vi.advanceTimersByTime(50);
    }
    expect(order).toEqual(["clicked", "passive"]);
  } finally {
    composer.remove();
  }
});
