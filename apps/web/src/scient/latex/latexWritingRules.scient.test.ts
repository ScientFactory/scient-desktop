import { Schema } from "@tiptap/pm/model";
import { expect, it } from "vite-plus/test";
import { latexContentDeclarations } from "./latexContentLayouts";
import { validWritingValue, writingMatches } from "./latexWritingRules";

const schema = new Schema({
  nodes: {
    doc: { content: "paragraph+" },
    paragraph: { content: "inline*" },
    text: { group: "inline" },
    latexInlineMath: {
      inline: true,
      group: "inline",
      attrs: { tex: {}, locked: { default: null } },
    },
  },
  marks: { bold: {}, italic: {}, code: {} },
});
const doc = schema.node("doc", null, [
  schema.node("paragraph", null, [
    schema.text("Teh teh anotherteh מיספר in order to "),
    schema.text("teh", [schema.mark("code")]),
    schema.text("bold bold", [schema.mark("bold")]),
    schema.node("latexInlineMath", { tex: "x+1" }),
    schema.node("latexInlineMath", { tex: "x+1", locked: true }),
  ]),
]);

it("locates individual prose occurrences by language and skips inline code", () => {
  expect(writingMatches(doc, "en", "").map((m) => [m.from, m.suggestion])).toEqual([
    [1, "The"],
    [5, "the"],
  ]);
  expect(writingMatches(doc, "he", "").map((m) => m.suggestion)).toEqual(["מספר"]);
  expect(writingMatches(doc, "academic", "").map((m) => m.suggestion)).toEqual(["to"]);
  expect(writingMatches(doc, "bold", "bold")).toHaveLength(2);
  expect(writingMatches(doc, "italic", "bold")).toHaveLength(0);
});

it("requires a whole unlocked inline formula and disallows markup in substitutions", () => {
  expect(writingMatches(doc, "math", "x")).toHaveLength(0);
  expect(writingMatches(doc, "math", "x+1")).toHaveLength(1);
  expect(validWritingValue("math", "X_t")).toBe(true);
  for (const text of ["", " ", "a\nb", "\\tag{b}", "$x$", "%x", "x&y", "a__1"]) {
    expect(validWritingValue("math", text)).toBe(false);
    expect(validWritingValue("bold", text)).toBe(false);
  }
});

it("reads scoped family declarations without swallowing unknown content", () => {
  const source = "\\sffamily\\bfseries\\color{lake}\\unknown{Kept}";
  const result = latexContentDeclarations(source);
  expect(result.style).toMatchObject({ weight: 700, color: "lake" });
  expect(result.style.fontFamily).toContain("sans-serif");
  expect(source.slice(result.from)).toBe("\\unknown{Kept}");
});
