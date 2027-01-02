import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";

import { makeClientTurnRecorder } from "./ClientTurnAnalytics.ts";
import { userMessageLanguage } from "./UserMessageLanguage.ts";

it("identifies prose without treating pasted code or links as the message language", () => {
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

it("returns only bounded language categories", () => {
  const source = "Please analyze these results and explain the differences between the groups.";
  const properties = userMessageLanguage(source);
  expect(properties).toStrictEqual({
    messageLanguage: "en",
    messageLanguages: ["en"],
    messageLanguageVersion: 1,
  });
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

it.effect(
  "acknowledges a turn while its analytics are blocked and reports only derived fields",
  () =>
    Effect.gen(function* () {
      const recorded = yield* Deferred.make<readonly [string, Readonly<Record<string, unknown>>]>();
      const recordTurn = yield* makeClientTurnRecorder(
        {
          status: Effect.succeed({ effectiveTier: "minimal", configuredTier: "minimal" }),
          record: (event, fields) =>
            Deferred.succeed(recorded, [event, fields ?? {}] as const).pipe(
              Effect.andThen(Effect.never),
            ),
        },
        { surface: "desktop" },
      );
      const text = "Please compare the results and explain the difference between these groups.";
      yield* recordTurn(text);
      const [event, fields] = yield* Deferred.await(recorded);
      expect(event).toBe("client.turn.requested");
      expect(fields).toMatchObject({
        surface: "desktop",
        messageLanguage: "en",
        messageChars: text.length,
      });
      expect(JSON.stringify(fields)).not.toContain(text);
    }),
);
