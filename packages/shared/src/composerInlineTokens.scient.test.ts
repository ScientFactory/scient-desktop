import { describe, expect, it } from "vite-plus/test";
import { collectComposerInlineTokens, SKILL_MENTION_PATTERN } from "./composerInlineTokens.ts";

describe("composer Scient selection metadata", () => {
  it("does not promote context labels to Skill selections or file mentions", () => {
    const text =
      "$requested Inspect ![figure $pdf-authoring @data.csv plot](t3-context://v1/image/ctx_image) and [Terminal $latex-authoring output](t3-context://v1/terminal/ctx_terminal) $last";
    expect(collectComposerInlineTokens(`${text}\n`).map((token) => token.source)).toEqual([
      "$requested",
      "$last",
    ]);
  });

  it("reads a skill named in any script after $, and leaves other scripts' amounts as text", () => {
    const names = (text: string) =>
      collectComposerInlineTokens(`${text}\n`).map((token) =>
        token.type === "skill" ? token.value : token.source,
      );
    expect(names("用 $数据 和 $实验-数据。还有（$résumé），**$анализ**")).toEqual([
      "数据",
      "实验-数据",
      "résumé",
      "анализ",
    ]);
    for (const text of ["共 $20元 吧", "共 ¥一百 吧", "共 €résumé 吧", "$२० only", "$2 + *$是 对"])
      expect(names(text), text).toEqual([]);
    expect("共 ¥一百 吧".replace(SKILL_MENTION_PATTERN, "$1$$$2")).toBe("共 ¥一百 吧");
  });
});
