import { compileScientex, createScientexSession } from "@scientfactory/scientex";
import { parseInline } from "@scientfactory/scientex/compiler/inline";
import { expect, it } from "vite-plus/test";

// Each macro prints its argument four times, so reading every copy of seven calls inside one
// another takes 4^7 readings. Real documents nest deeper and used to run out of memory.
const names = [..."abcdefg"].map((letter) => `\\four${letter}`);
const nested = names.map((name) => `${name}{`).join("") + "x" + "}".repeat(names.length);
const doc = (after: string) =>
  `\\documentclass{article}\n${names
    .map((name) => `\\newcommand{${name}}[1]{#1#1#1#1}`)
    .join("\n")}\n\\begin{document}\nBefore ${nested} ${after}.\n\\end{document}\n`;

it("reads macro calls nested in each other's arguments without repeating the work", () => {
  const { setup } = compileScientex(doc("after"));
  let reads = 0;
  const counted = {
    ...setup!,
    get math() {
      reads++;
      return setup!.math;
    },
  };
  expect(parseInline(`${names[0]}{x} ${nested}`, counted)).toMatchObject([
    { attrs: { name: "proseMacro", raw: `${names[0]}{x}`, linkText: "xxxx" } },
    { text: " " },
    { attrs: { name: "source", raw: nested } },
  ]);
  expect(reads).toBeLessThan(1_000);
});

it("keeps nested macro calls as written while the text around them is edited", () => {
  const source = doc("after");
  const session = createScientexSession(source);
  const { paper } = session;
  const field = paper.block(0).fields.findIndex((item) => item.text === " after.");
  expect(field).toBeGreaterThanOrEqual(0);
  expect(paper.replace(paper.revision, { block: 0, field, caret: 7 }, " later.")).toBe(true);
  expect(session.source()).toBe(doc("later"));
  expect(paper.history(false)).toBe(true);
  expect(session.source()).toBe(source);
});
