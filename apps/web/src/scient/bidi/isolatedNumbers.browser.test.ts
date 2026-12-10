// How the browser lays out a number the translation tool isolates in a right-to-left sentence
// (`scripts/lib/i18n-isolate.ts`): a bound sign and joined numbers stay in order only when they
// share the number's isolate.
import { expect, it } from "vite-plus/test";

const FSI = "⁨";
const PDI = "⁩";

/** Horizontal centre of the first `character` in a right-to-left line holding `sentence`. */
function layout(sentence: string) {
  const line = document.createElement("p");
  line.dir = "rtl";
  line.style.cssText = "font: 16px sans-serif; white-space: nowrap; width: max-content";
  line.textContent = sentence;
  document.body.append(line);
  const text = line.firstChild as Text;
  const centre = (character: string) => {
    const range = document.createRange();
    const index = sentence.indexOf(character);
    range.setStart(text, index);
    range.setEnd(text, index + 1);
    const rect = range.getBoundingClientRect();
    return rect.left + rect.width / 2;
  };
  return { centre, [Symbol.dispose]: () => line.remove() };
}

it.each([
  ["#", `קישרתי pull request ${FSI}#128${PDI}`, "#", "1"],
  ["$", `עלות ${FSI}$5${PDI} בחודש`, "$", "5"],
  ["%", `מוריד (${FSI}50%${PDI}).`, "5", "%"],
  ["+", `${FSI}100+${PDI} תוצאות`, "1", "+"],
  ["/", `משימות ${FSI}3/10${PDI}`, "3", "/"],
])("keeps %s on its side of the number inside the isolate", (_sign, sentence, left, right) => {
  using line = layout(sentence);
  expect(line.centre(left)).toBeLessThan(line.centre(right));
});

it.each([
  ["#", `קישרתי pull request #${FSI}128${PDI}`, "1", "#"],
  ["%", `מוריד (${FSI}50${PDI}%).`, "%", "5"],
  ["/", `משימות ${FSI}3${PDI}/${FSI}10${PDI}`, "1", "3"],
])("moves %s to the wrong side when it stays outside", (_sign, sentence, left, right) => {
  using line = layout(sentence);
  expect(line.centre(left)).toBeLessThan(line.centre(right));
});
