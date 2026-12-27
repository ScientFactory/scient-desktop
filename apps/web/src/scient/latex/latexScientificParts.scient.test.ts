import { expect, it } from "vite-plus/test";
import { scientificParts } from "./latexScientificParts";

it.each([
  ["align*", "alignment"],
  ["pmatrix", "matrix"],
  ["cases", "cases"],
  ["tabular", "table"],
  ["thm", "statement"],
  ["proof", "proof"],
  ["figure", "figure"],
  ["tikzpicture", "drawing"],
  ["verbatim", "verbatim"],
] as const)("keeps %s in its own source range", (env, role) => {
  const body = "\\begin{" + env + "}\nx\n\\end{" + env + "}";
  const source = "lead\n" + body + "\ntail";
  const part = scientificParts(source).find((p) => p.role === role)!;
  expect(source.slice(part.from, part.to)).toBe(body);
});
it("keeps nested captions and refuses mismatched environments", () => {
  const source = "\\begin{figure}\\subcaption{A}\\caption[short]{Full {B}}\\end{figure}";
  expect(
    scientificParts(source)
      .filter((p) => p.role === "caption")
      .map((p) => source.slice(p.from, p.to)),
  ).toEqual(["A", "Full {B}"]);
  expect(scientificParts(source.replace("end{figure}", "end{table}"))).toEqual([]);
});
