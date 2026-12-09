import { expect, it } from "@effect/vitest";

import { userMessageLanguage } from "./UserMessageLanguage.ts";

it("identifies prose without treating pasted code or links as the message language", () => {
  expect(
    userMessageLanguage(
      "Please analyze these results and explain the differences between the groups.",
    ).messageLanguage,
  ).toBe("en");
  expect(
    userMessageLanguage("אני רוצה לבדוק את תוצאות המחקר ולהכין גרף של הנתונים").messageLanguage,
  ).toBe("he");
  expect(
    userMessageLanguage("Je voudrais comprendre les résultats de cette analyse.").messageLanguage,
  ).toBe("fr");
  expect(
    userMessageLanguage("مرحبا أريد تحليل هذه البيانات وإنشاء رسم بياني").messageLanguage,
  ).toBe("ar");
  expect(
    userMessageLanguage(
      "תוכל בבקשה לבדוק את התוצאות ולהסביר את המשמעות\n```python\nprint('Please analyze these results and explain the differences between groups.')\n```\nhttps://example.test/analyze/the/results",
    ).messageLanguage,
  ).toBe("he");
  expect(
    userMessageLanguage(
      "```python\nprint('Please analyze these results and explain the differences between groups.')\n```",
    ).messageLanguage,
  ).toBe("unknown");
  expect(userMessageLanguage("ok").messageLanguage).toBe("unknown");
});

it("counts substantial mixed prose while leaving incidental foreign identifiers in the primary language", () => {
  expect(
    userMessageLanguage(
      "אני רוצה לבדוק את תוצאות המחקר ולהכין גרף של הנתונים. Please explain the differences between these groups and summarize the results.",
    ),
  ).toMatchObject({
    messageLanguage: "mixed",
    messageLanguages: ["en", "he"],
  });
  expect(
    userMessageLanguage("אני רוצה לבדוק את תוצאות המחקר ולהכין גרף של הנתונים עם Python"),
  ).toMatchObject({
    messageLanguage: "he",
    messageLanguages: ["he"],
  });
});

it("returns only bounded language categories", () => {
  const source = "Please analyze these results and explain the differences between the groups.";
  const properties = userMessageLanguage(source);
  expect(Object.keys(properties).sort()).toEqual([
    "messageLanguage",
    "messageLanguageVersion",
    "messageLanguages",
  ]);
  expect(JSON.stringify(properties)).not.toContain(source);
  expect(userMessageLanguage(undefined)).toEqual({
    messageLanguage: "unknown",
    messageLanguages: [],
    messageLanguageVersion: 1,
  });
});

it("keeps accepted submissions usable when deeply nested Markdown exceeds the parser stack", () => {
  expect(userMessageLanguage("> ".repeat(8000) + "Please summarize this passage.")).toEqual({
    messageLanguage: "unknown",
    messageLanguages: [],
    messageLanguageVersion: 1,
  });
});
