import { expect, it } from "vite-plus/test";
import { scientificParts } from "./latexScientificParts";

const inside = (env: string) => "\\begin{" + env + "}\nx\n\\end{" + env + "}";
const captions = "\\begin{figure}\\subcaption{A}\\caption[short]{Full {B}}\\end{figure}";

it.each<[string, string, string, string[]]>([
  ["align*", "alignment", inside("align*"), [inside("align*")]],
  ["pmatrix", "matrix", inside("pmatrix"), [inside("pmatrix")]],
  ["cases", "cases", inside("cases"), [inside("cases")]],
  ["tabular", "table", inside("tabular"), [inside("tabular")]],
  ["thm", "statement", inside("thm"), [inside("thm")]],
  ["proof", "proof", inside("proof"), [inside("proof")]],
  ["figure", "figure", inside("figure"), [inside("figure")]],
  ["tikzpicture", "drawing", inside("tikzpicture"), [inside("tikzpicture")]],
  ["verbatim", "verbatim", inside("verbatim"), [inside("verbatim")]],
  ["a nested caption", "caption", captions, ["A", "Full {B}"]],
])("keeps %s in its own source range as %s", (_name, role, body, expected) => {
  const source = "lead\n" + body + "\ntail";
  const read = (text: string) =>
    scientificParts(text)
      .filter((part) => part.role === role)
      .map((part) => text.slice(part.from, part.to));
  expect(read(source)).toEqual(expected);
  // A mismatched end gives no range to trust.
  expect(scientificParts(source.replace(/\\end\{[^}]+\}/u, "\\end{other}"))).toEqual([]);
});
