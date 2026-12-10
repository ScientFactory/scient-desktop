// A Hebrew interface sentence that receives an English title shows the title in its own order:
// brackets, the question mark and numbers stay where the title puts them.
import { expect, it } from "vite-plus/test";

import hebrew from "../../i18n/translations/he.json";

// "Your unsaved edit in “{title}” was discarded.", as GT stores it: text and `["title"]`.
const SENTENCE = (hebrew as Record<string, unknown>)["93da381284a75ab3"] as ReadonlyArray<
  string | readonly [string]
>;

const TITLES = ["What is RTL?", "(draft) Plan v2", "Plan v2 (draft)", "2024 → 2025 budget"];

/** Horizontal centre of the character at `index` in a text node. */
function characterCentre(text: Text, index: number) {
  const range = document.createRange();
  range.setStart(text, index);
  range.setEnd(text, index + 1);
  const rect = range.getBoundingClientRect();
  return rect.left + rect.width / 2;
}

it.each(TITLES)("keeps %s in its own order inside a Hebrew sentence", (title) => {
  const line = document.createElement("p");
  line.dir = "rtl";
  line.style.cssText = "font: 16px sans-serif; white-space: nowrap; width: max-content";
  line.textContent = SENTENCE.map((part) => (typeof part === "string" ? part : title)).join("");
  document.body.append(line);
  using _line = { [Symbol.dispose]: () => line.remove() };
  const text = line.firstChild as Text;
  const start = line.textContent.indexOf(title);
  expect(characterCentre(text, start)).toBeLessThan(
    characterCentre(text, start + title.length - 1),
  );
});
