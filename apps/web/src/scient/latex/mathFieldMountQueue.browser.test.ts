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
