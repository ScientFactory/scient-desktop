import { expect, it } from "vite-plus/test";

import { dictationSpelling } from "./speech.ts";

it("replaces exact server spellings independently of any recognition hints", () => {
  const spell = dictationSpelling([
    { term: "C#", variants: ["C sharp"], language: "und", source: "user" },
    { term: "שלום", variants: ["שלם"], language: "he", source: "user" },
    { term: "東京", variants: ["とうきょう"], language: "ja", source: "user" },
  ]);
  expect(spell("C sharp, c# and C. שלם: ושלם. 新とうきょう駅")).toBe(
    "C#, C# and C. שלום: ושלם. 新東京駅",
  );
});
