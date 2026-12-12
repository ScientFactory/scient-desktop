// Hebrew wording rules the catalog keeps. Plural "settled" is not written with the prefix כ־ before
// the verb ("סומנו כטופלו"), which is not grammatical; those phrases use the verb itself ("טופלו 3
// שיחות") or "ככאלה שטופלו". A prefix letter takes a maqaf before a variable. Two times is פעמיים.
import { expect, it } from "vite-plus/test";

import web from "./translations/he.json";

it("writes no plural 'settled' after the prefix כ־", () => {
  const found = Object.entries(web)
    .filter(([, value]) => /כטופלו|כטופלות/.test(JSON.stringify(value)))
    .map(([id]) => id);
  expect(found).toEqual([]);
});

/** Every text node of a catalog entry, with the plural branch (`two`, `other`…) it sits in. */
function textsByBranch(value: unknown, branch = ""): Array<[string, string]> {
  if (typeof value === "string") return [[branch, value]];
  if (Array.isArray(value)) return value.flatMap((node) => textsByBranch(node, branch));
  if (value && typeof value === "object") {
    return Object.entries(value).flatMap(([key, inner]) => textsByBranch(inner, key));
  }
  return [];
}

it("glues no prefix letter to a variable without a maqaf (ב־{name}, not ב{name})", () => {
  const found = Object.entries(web)
    .filter(([, value]) =>
      textsByBranch(value).some(([, text]) => /(?:^|[\s(״])[בלמהוכש]⁨/u.test(text)),
    )
    .map(([id]) => id);
  expect(found).toEqual([]);
});

it("says פעמיים, not a number of פעמים, in the dual branch", () => {
  const found = Object.entries(web)
    .filter(([, value]) =>
      textsByBranch(value).some(([branch, text]) => branch === "two" && /⁩ פעמים/u.test(text)),
    )
    .map(([id]) => id);
  expect(found).toEqual([]);
});
