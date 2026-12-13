import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { FetchHttpClient } from "effect/http";

import { downloadText } from "./fullFileText";

const download = (bytes: Uint8Array) =>
  downloadText("http://localhost/assets/large.txt").pipe(
    Stream.runLast,
    Effect.map(Option.getOrThrow),
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.Fetch, () =>
      Promise.resolve(new Response(new Blob([bytes.slice()]))),
    ),
  );

// 1 MiB of ASCII, a line break, then the last line in Windows-1252.
const largeFile = (...last: Array<number>) => {
  const bytes = new Uint8Array(1024 * 1024 + 1 + last.length).fill(0x61);
  bytes[1024 * 1024] = 0x0a;
  bytes.set(last, 1024 * 1024 + 1);
  return bytes;
};
const ascii = (text: string) => Array.from(new TextEncoder().encode(text));

describe("downloadText (Scient)", () => {
  // regression: a late Latin-1 "é" became "�", or with a letter after it a Chinese character.
  it.effect("reads a large file that turns out to be Latin-1 as Western text", () =>
    Effect.gen(function* () {
      for (const [bytes, line] of [
        [[...ascii("Caf"), 0xe9, 0x0a], "Café\n"],
        [[...ascii("Caf"), 0xe9, ...ascii("teria"), 0x0a], "Caféteria\n"],
      ] as const) {
        const file = yield* download(largeFile(...bytes));
        expect(file.text.endsWith(`a\n${line}`), line).toBe(true);
      }
    }),
  );

  it.effect("stops a large file no reading is certain of", () =>
    Effect.gen(function* () {
      // Two high bytes in a row, neither a Chinese or Korean character nor Western prose.
      const error = yield* Effect.flip(download(largeFile(...ascii("Caf"), 0xe9, 0x80, 0x0a)));
      expect(error).toBeInstanceOf(Error);
    }),
  );
});
