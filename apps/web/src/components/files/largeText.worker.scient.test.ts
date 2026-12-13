import { afterEach, expect, it, vi } from "vite-plus/test";

import type { TextPreviewResult } from "./largeTextProtocol";

afterEach(() => vi.unstubAllGlobals());

// The first page once the whole file is read, or the error code that stopped it.
async function firstPage(bytes: Uint8Array): Promise<string[][] | string> {
  const worker = new EventTarget();
  const done = Promise.withResolvers<string[][] | string>();
  let complete = false;
  vi.stubGlobal(
    "self",
    Object.assign(worker, {
      postMessage: (result: TextPreviewResult) => {
        if (result.type === "error") done.resolve(result.code ?? result.message);
        if (result.type === "meta") complete = result.complete;
        if (result.type === "page" && complete) done.resolve(result.rows);
      },
    }),
  );
  vi.stubGlobal("fetch", async () => new Response(new Blob([bytes.slice()])));
  vi.resetModules();
  await import("./largeText.worker");
  worker.dispatchEvent(
    new MessageEvent("message", { data: { type: "open", src: "/large.txt", delimiter: null } }),
  );
  return done.promise;
}

const ascii = (text: string) => Array.from(new TextEncoder().encode(text));
const file = (...last: Array<number>) => Uint8Array.from([...ascii("first line\n"), ...last, 0x0a]);

// regression: the worker read "Caf\xE9teria" with a Chinese character for "\xE9t".
it("reads text that turns out to be Latin-1 as Western text", async () => {
  expect(await firstPage(file(...ascii("Caf"), 0xe9, ...ascii("teria")))).toEqual([
    ["first line"],
    ["Caféteria"],
  ]);
});

it("stops text no reading is certain of", async () => {
  expect(await firstPage(file(...ascii("Caf"), 0xe9, 0x80))).toBe("text-not-utf8");
});
