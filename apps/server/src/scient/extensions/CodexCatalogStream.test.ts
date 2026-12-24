import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it } from "@effect/vitest";
import { omitPluginKeywords } from "./CodexCatalogStream.ts";

/** What the client reads when stdout arrives in chunks of `size` bytes. */
const read = (text: string, size: number) => {
  const bytes = new TextEncoder().encode(text);
  const chunks: Uint8Array[] = [];
  for (let at = 0; at < bytes.length; at += size) chunks.push(bytes.subarray(at, at + size));
  return omitPluginKeywords(Stream.fromIterable(chunks)).pipe(Stream.decodeText(), Stream.mkString);
};

const catalog =
  String.raw`{"id":1,"result":[{"name":"a","keywords":["x]","\"],\"b","é\\"],"ok":true},` +
  String.raw`{"keywords":["first","[x"],"name":"b"},{"name":"c, \"keywords\":[1]","keywords":["y"]}]}` +
  '\n{"id":2,"result":{"keywords":"kept"}}\n';
const emptied =
  String.raw`{"id":1,"result":[{"name":"a","keywords":[],"ok":true},` +
  String.raw`{"keywords":[],"name":"b"},{"name":"c, \"keywords\":[1]","keywords":[]}]}` +
  '\n{"id":2,"result":{"keywords":"kept"}}\n';

it.effect("empties keywords and changes nothing else, wherever the chunks are cut", () =>
  Effect.gen(function* () {
    for (let size = 1; size <= catalog.length + 4; size++)
      expect(yield* read(catalog, size)).toBe(emptied);
  }),
);

it.effect("keeps an ending that only looks like the key's start", () =>
  Effect.gen(function* () {
    expect(yield* read('{"a":1,"key', 3)).toBe('{"a":1,"key');
  }),
);

it.effect("ends a broken line's array with the line, so the next reply survives", () =>
  Effect.gen(function* () {
    const reply = '{"id":1,"result":{}}\n';
    for (const broken of ['warning,"keywords":[', 'warning,"keywords":["a\\'])
      for (let size = 1; size <= broken.length + reply.length + 1; size++)
        expect(yield* read(`${broken}\n${reply}`, size)).toBe(`warning,"keywords":[\n${reply}`);
  }),
);
