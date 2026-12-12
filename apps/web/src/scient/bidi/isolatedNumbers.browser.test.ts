import { expect, it } from "vite-plus/test";

import hebrew from "../../i18n/translations/he.json";

// GT stores plain messages as text interleaved with single-name argument tuples.
function sentence(id: string, values: Record<string, string>) {
  const entry = (hebrew as Record<string, unknown>)[id] as
    | string
    | ReadonlyArray<string | readonly [string]>;
  if (typeof entry === "string") return entry;
  return entry.map((part) => (typeof part === "string" ? part : values[part[0]])).join("");
}

function expectLeftOf(value: string, left: number, right: number) {
  const line = document.createElement("p");
  line.dir = "rtl";
  line.style.cssText = "font: 16px sans-serif; white-space: nowrap; width: max-content";
  line.textContent = value;
  document.body.append(line);
  using _line = { [Symbol.dispose]: () => line.remove() };
  const text = line.firstChild as Text;
  const centre = (index: number) => {
    const range = document.createRange();
    range.setStart(text, index);
    range.setEnd(text, index + 1);
    const rect = range.getBoundingClientRect();
    return rect.left + rect.width / 2;
  };
  expect(centre(left)).toBeLessThan(centre(right));
}

it.each([
  ["#", "8d8ea0e6429a03f8", { number: "128" }, "#", "1"],
  ["$", "6bbf019322d4310a", {}, "$", "0"],
  ["%", "2aed9f73e41e16ca", { percent: "50" }, "5", "%"],
  ["+", "bf958fcb92f93b93", { count: "100" }, "1", "+"],
  ["/", "b7d926d5c759ab58", { done: "3", total: "10" }, "3", "/"],
] as const)("keeps %s on its side of the number in Hebrew", (_sign, id, values, left, right) => {
  const value = sentence(id, values);
  expectLeftOf(value, value.indexOf(left), value.indexOf(right));
  if (right === "/") expectLeftOf(value, value.indexOf("/"), value.indexOf("1"));
});

// "Your unsaved edit in “{title}” was discarded."
it.each(["What is RTL?", "(draft) Plan v2", "Plan v2 (draft)", "2024 → 2025 budget"])(
  "keeps %s in its own order inside a Hebrew sentence",
  (title) => {
    const value = sentence("93da381284a75ab3", { title });
    const start = value.indexOf(title);
    expectLeftOf(value, start, start + title.length - 1);
  },
);
