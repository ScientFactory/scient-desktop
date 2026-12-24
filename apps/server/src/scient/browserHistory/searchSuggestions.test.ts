import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";

import { searchSuggestions } from "./searchSuggestions.ts";

const answering = (body: string, status = 200) => {
  const requested: Array<string> = [];
  const layer = Layer.succeed(HttpClient.HttpClient)(
    HttpClient.make((request) => {
      requested.push(request.url);
      return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(body, { status })));
    }),
  );
  return { layer, requested };
};

describe("searchSuggestions", () => {
  it.effect("returns what the engine suggests", () => {
    const { layer, requested } = answering(
      JSON.stringify(["crispr", ["crispr cas9", "crispr therapeutics"]]),
    );
    return Effect.gen(function* () {
      expect(yield* searchSuggestions({ engine: "google", query: "crispr" })).toEqual({
        searches: ["crispr cas9", "crispr therapeutics"],
      });
      expect(requested[0]).toContain("suggestqueries.google.com");
    }).pipe(Effect.provide(layer));
  });

  it.effect("encodes what's typed, whatever the language", () => {
    const { layer, requested } = answering(JSON.stringify(["מחקר", ["מחקר איכותני"]]));
    return Effect.gen(function* () {
      const { searches } = yield* searchSuggestions({ engine: "bing", query: "מחקר & more" });
      expect(searches).toEqual(["מחקר איכותני"]);
      expect(requested[0]).toContain(encodeURIComponent("מחקר & more"));
    }).pipe(Effect.provide(layer));
  });

  it.effect.each(["brave", "ecosia", "custom"] as const)("asks nothing of %s", (engine) => {
    const { layer, requested } = answering("[]");
    return Effect.gen(function* () {
      expect(yield* searchSuggestions({ engine, query: "a" })).toEqual({ searches: [] });
      expect(requested).toEqual([]);
    }).pipe(Effect.provide(layer));
  });

  it.effect.each([
    ["an error", "[]", 500],
    ["an unexpected shape", '{"a":1}', 200],
  ])("gives no suggestions for %s", ([, body, status]) => {
    const { layer } = answering(body as string, status as number);
    return Effect.gen(function* () {
      expect(yield* searchSuggestions({ engine: "google", query: "a" })).toEqual({ searches: [] });
    }).pipe(Effect.provide(layer));
  });
});
