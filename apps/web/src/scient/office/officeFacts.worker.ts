import type { OfficeApp } from "@scientfactory/analytics/office";

import { officeFactsOf } from "./officeFactsOf";

self.addEventListener(
  "message",
  ({ data }: MessageEvent<{ app: OfficeApp; bytes: ArrayBuffer | Uint8Array }>) => {
    const bytes = data.bytes instanceof Uint8Array ? data.bytes : new Uint8Array(data.bytes);
    self.postMessage(officeFactsOf(data.app, bytes), { transfer: [] });
  },
);
