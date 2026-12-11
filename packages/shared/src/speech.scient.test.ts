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

it("matches straight and curly apostrophes in dictionary spellings", () => {
  const spell = dictationSpelling([
    { term: "O'Reilly", language: "und", source: "user" },
    { term: "McDonald’s", variants: ["mac donald’s"], language: "und", source: "user" },
    { term: "King’s Cross", language: "und", source: "user" },
  ]);
  expect(spell("Read o’reilly at mac donald's near king's cross.")).toBe(
    "Read O'Reilly at McDonald’s near King’s Cross.",
  );
});
