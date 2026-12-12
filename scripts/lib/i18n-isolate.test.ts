import { icuToMessage } from "@generaltranslation/icu/convert";
import { describe, expect, it } from "vite-plus/test";

import { isolateMessageVariables } from "./i18n-isolate.ts";

const isolated = (name: string) => `⁨{${name}}⁩`;
/** Isolates an ICU message's tree; the expected value is the tree GT parses from the ICU given. */
const isolate = (icu: string) => isolateMessageVariables(icuToMessage(icu).tree);
const tree = (icu: string) => icuToMessage(icu).tree;

describe("isolateMessageVariables", () => {
  it("isolates a plain argument inside a Hebrew sentence", () => {
    expect(isolate("העריכה שלא נשמרה ב־״{title}״ נמחקה.")).toEqual(
      tree(`העריכה שלא נשמרה ב־״${isolated("title")}״ נמחקה.`),
    );
  });

  it("isolates an argument that opens or closes the message", () => {
    expect(isolate("{name} נמחק")).toEqual(tree(`${isolated("name")} נמחק`));
    expect(isolate("מחיקת {name}")).toEqual(tree(`מחיקת ${isolated("name")}`));
    expect(isolate("{a}{b}")).toEqual(tree(`${isolated("a")}${isolated("b")}`));
  });

  it("isolates arguments inside plural and select branches, not the branch text", () => {
    expect(
      isolate(
        "{count, plural, one {קובץ אחד ב־{folder}} other {# קבצים ב־{folder}}} {state, select, open {GitHub} other {}}",
      ),
    ).toEqual(
      tree(
        `{count, plural, one {קובץ אחד ב־${isolated("folder")}} other {# קבצים ב־${isolated("folder")}}} {state, select, open {GitHub} other {}}`,
      ),
    );
  });

  it("isolates arguments inside a tag", () => {
    expect(isolate("פתיחת <link>{name}</link> בהגדרות")).toEqual(
      tree(`פתיחת <link>${isolated("name")}</link> בהגדרות`),
    );
  });

  it("leaves an argument glued to a left-to-right run, or already isolated", () => {
    expect(isolate("כתובת: localhost:{port}")).toEqual(tree("כתובת: localhost:{port}"));
    expect(isolate("קובץ {name}.pdf")).toEqual(tree("קובץ {name}.pdf"));
    expect(isolate("קישור: ⁦{url}⁩")).toEqual(tree("קישור: ⁦{url}⁩"));
    expect(isolate("גרסה: ⁦{server} → {client}⁩")).toEqual(tree("גרסה: ⁦{server} → {client}⁩"));
  });

  it("isolates an argument next to Hebrew punctuation: a sentence's end, a prefix's hyphen", () => {
    expect(isolate("מוריד את {version}.")).toEqual(tree(`מוריד את ${isolated("version")}.`));
    expect(isolate("שגיאה ב-{names}: יש לנסות שוב")).toEqual(
      tree(`שגיאה ב-${isolated("names")}: יש לנסות שוב`),
    );
  });

  it("isolates arguments joined by a separator as one run, so they keep their order", () => {
    expect(isolate("משימות {done}/{total}")).toEqual(tree("משימות ⁨{done}/{total}⁩"));
    expect(isolate("ב־{platform}-{arch}.")).toEqual(tree("ב־⁨{platform}-{arch}⁩."));
    expect(isolate("{owner}/{repo}/{host} נמחק")).toEqual(tree("⁨{owner}/{repo}/{host}⁩ נמחק"));
  });

  it("takes a sign bound to the number into its isolate, so it stays on its side", () => {
    expect(isolate("קישרתי pull request #{number}")).toEqual(tree("קישרתי pull request ⁨#{number}⁩"));
    expect(isolate("מוריד ({percent}%).")).toEqual(tree("מוריד (⁨{percent}%⁩)."));
    expect(isolate("{results}+ תוצאות")).toEqual(tree("⁨{results}+⁩ תוצאות"));
    expect(isolate("עלות ${price} בחודש")).toEqual(tree("עלות ⁨${price}⁩ בחודש"));
    expect(isolate("+{percent}% מהמכסה")).toEqual(tree("⁨+{percent}%⁩ מהמכסה"));
    expect(isolate("שימוש של +{percent}%")).toEqual(tree("שימוש של ⁨+{percent}%⁩"));
    // A plus that joins a key to a word ("⌘+click") is not the number's.
    expect(isolate("{modifier}+לחיצה להוספה לתור")).toEqual(tree("⁨{modifier}⁩+לחיצה להוספה לתור"));
    // A sign between two arguments is the first one's trailing sign, never also the second's lead.
    expect(isolate("{a}+{b}")).toEqual(tree("⁨{a}+⁩⁨{b}⁩"));
  });

  it("leaves a message without arguments and the plural count marker as they are", () => {
    expect(isolate("שמירה")).toBe("שמירה");
    expect(isolate("{n, plural, one {# קובץ} other {# קבצים}}")).toEqual(
      tree("{n, plural, one {# קובץ} other {# קבצים}}"),
    );
  });

  it("is stable when run twice", () => {
    const once = isolate("מחיקת {title} ו־{done}/{total}");
    expect(isolateMessageVariables(once)).toEqual(once);
  });
});
