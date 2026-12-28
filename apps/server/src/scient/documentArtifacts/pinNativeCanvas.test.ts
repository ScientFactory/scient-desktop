import * as NodeModule from "node:module";
import * as NodeWorkerThreads from "node:worker_threads";

import { expect, it } from "vite-plus/test";

import { pinNativeCanvas } from "./pinNativeCanvas.ts";

const canvas = NodeModule.createRequire(import.meta.url).resolve("@napi-rs/canvas/js-binding.js");

function canvasLoaded(): boolean {
  const report = process.report.getReport() as unknown as { sharedObjects: string[] };
  return report.sharedObjects.some((file) => /skia\.[^/\\]*\.node$/u.test(file));
}

// A crash depends on timing; whether the module outlives the worker does not.
it("keeps the native canvas loaded after the only worker using it ends", async () => {
  expect(pinNativeCanvas()).toBeUndefined();
  // Without the pin, only Windows unloads the module below; this line fails everywhere.
  expect(canvasLoaded()).toBe(true);
  const worker = new NodeWorkerThreads.Worker(
    "require(require('node:worker_threads').workerData)",
    { eval: true, workerData: canvas },
  );
  const code = await new Promise((resolve) => worker.once("exit", resolve));
  expect(code).toBe(0);
  expect(canvasLoaded()).toBe(true);
});
