import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeTimers from "node:timers";

import { assert, vi } from "vite-plus/test";

// Start the survival deadline only after the real child has installed its handlers.
// All shutdown, stream drainage, and output settlement timers run on the native clock.
export async function runReadySmoke(launch, options, source) {
  const marker = NodePath.join(options.cwd, "smoke-child-ready");
  const ready = Promise.withResolvers();
  const watcher = NodeFS.watch(options.cwd, () => {
    if (NodeFS.existsSync(marker)) ready.resolve(true);
  });
  const startupLimit = NodeTimers.setTimeout(() => ready.resolve(false), 5_000);
  const arm = vi
    .spyOn(globalThis, "setTimeout")
    .mockImplementationOnce((fire, delay) =>
      NodeTimers.setTimeout(() => void ready.promise.then(fire), delay),
    );
  try {
    const pending = launch({
      ...options,
      args: [
        "-e",
        `${source}\nrequire("node:fs").writeFileSync(${JSON.stringify(marker)}, "ready");`,
      ],
      survivalMs: 1,
    });
    arm.mockRestore();
    const childReady = await Promise.race([ready.promise, pending.then(() => false)]);
    const result = await pending;
    assert.isTrue(childReady, "smoke child failed to report readiness before shutdown");
    return result;
  } finally {
    arm.mockRestore();
    clearTimeout(startupLimit);
    watcher.close();
  }
}
