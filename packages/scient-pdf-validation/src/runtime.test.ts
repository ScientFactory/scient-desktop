// @effect-diagnostics nodeBuiltinImport:off -- Real Node workers and finite lifecycle deadlines.
import type * as NodeWorkerThreads from "node:worker_threads";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createPdfValidationRuntime } from "./runtime.ts";

interface WorkerRecord {
  readonly worker: NodeWorkerThreads.Worker;
  readonly exit: Promise<number>;
}

const observed = vi.hoisted(() => {
  const records: WorkerRecord[] = [];
  const created: Array<(record: WorkerRecord) => void> = [];
  return { records, created };
});

// Only observe construction and the native exit event. All workers, messages,
// termination and exit codes remain the real Node implementation.
vi.mock("node:worker_threads", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:worker_threads")>();
  return {
    ...actual,
    Worker: class extends actual.Worker {
      constructor(...args: ConstructorParameters<typeof actual.Worker>) {
        super(...args);
        const outcome = Promise.withResolvers<number>();
        const record: WorkerRecord = {
          worker: this,
          exit: outcome.promise,
        };
        this.once("exit", (code) => {
          outcome.resolve(code);
        });
        observed.records.push(record);
        for (const notify of observed.created.splice(0)) notify(record);
      }
    },
  };
});

function workerUrl(source: string): URL {
  return new URL(`data:text/javascript,${encodeURIComponent(source)}`);
}

// These replies exercise the private worker protocol, not PDF parsing. The
// finite open handle makes reply delivery distinct from physical thread exit.
const replyWorker = workerUrl(`
  import { parentPort, workerData } from "node:worker_threads";
  const original = workerData.bytes[0];
  workerData.bytes[0] = 77;
  parentPort.postMessage({ _tag: "Success", result: {
    accepted: true, classification: "valid", pageCount: original,
    profile: workerData.profile, warnings: ["blank-pages-allowed"]
  } });
  const handle = setInterval(() => {}, 1000);
  setTimeout(() => { clearInterval(handle); parentPort.close(); }, 2000);
`);

function nextWorker(): Promise<WorkerRecord> {
  return new Promise((resolve) => observed.created.push(resolve));
}

beforeEach(() => {
  observed.records.length = 0;
  observed.created.length = 0;
});

afterEach(async () => {
  await Promise.all(observed.records.map((record) => record.worker.terminate()));
  await Promise.all(observed.records.map((record) => record.exit));
});

describe("PDF validation runtime physical worker lifecycle", () => {
  it("transfers an owned copy and preserves the actual input profile", async () => {
    const runtime = createPdfValidationRuntime({ workerUrl: replyWorker });
    try {
      const bytes = new Uint8Array([1]);
      const created = nextWorker();
      const result = runtime.validate(bytes, "existing-load");
      await created;
      bytes[0] = 3;
      expect(await result).toMatchObject({
        accepted: true,
        pageCount: 1,
        profile: "existing-load",
      });
      expect(bytes.byteLength).toBe(1);
      expect(bytes[0]).toBe(3);
    } finally {
      await runtime.close();
    }
  });
});
