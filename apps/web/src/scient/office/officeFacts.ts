import type { OfficeApp } from "@scientfactory/analytics/office";

import type { OfficeFacts } from "./officeFactsOf";

export type { OfficeFacts };

/** A larger file is only sized: a copy of it for the worker is not worth the memory. */
const MOST_BYTES = 20 * 1024 * 1024;
const GIVE_UP_MS = 15_000;
const known = new WeakMap<object, Promise<OfficeFacts | undefined>>();

/** What kind of file this is, read in a worker so that neither opening nor typing waits for it. */
export function readOfficeFacts(
  app: OfficeApp,
  bytes: ArrayBuffer | Uint8Array,
): Promise<OfficeFacts | undefined> {
  const before = known.get(bytes);
  if (before) return before;
  const facts = inWorker(app, bytes).catch(() => ({ sizeBytes: bytes.byteLength }));
  known.set(bytes, facts);
  return facts;
}

async function inWorker(app: OfficeApp, bytes: ArrayBuffer | Uint8Array): Promise<OfficeFacts> {
  if (bytes.byteLength > MOST_BYTES) return { sizeBytes: bytes.byteLength };
  const { promise, resolve, reject } = Promise.withResolvers<OfficeFacts>();
  const worker = new Worker(new URL("./officeFacts.worker.ts", import.meta.url), {
    type: "module",
  });
  const timer = setTimeout(() => reject(new Error("timeout")), GIVE_UP_MS);
  worker.addEventListener("message", ({ data }: MessageEvent<OfficeFacts>) => resolve(data));
  worker.addEventListener("error", (event) => {
    event.preventDefault();
    reject(new Error("failed"));
  });
  worker.postMessage({ app, bytes }, []);
  return promise.finally(() => {
    clearTimeout(timer);
    worker.terminate();
  });
}
