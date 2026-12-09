import { expect, it, vi } from "vite-plus/test";
import { scheduleMathFieldMount } from "./mathFieldMountQueue";

const cancellations: Array<() => void> = [];
function job(callback: () => void, priority = 0) {
  const queued = scheduleMathFieldMount(callback, () => priority);
  cancellations.push(queued.cancel);
  return queued;
}
async function _cleanupFixture0(_fixture: _Fixture) {
  for (const cancel of cancellations.splice(0)) cancel();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
}

it("continues other previews after one scheduled view throws", async () => {
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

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

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    stack,
    cleanup,
    async [Symbol.asyncDispose]() {
      try {
        await cleanup.disposeAsync();
      } finally {
        await stack.disposeAsync();
      }
    },
  };
}
type _Fixture = ReturnType<typeof _createFixture>;
