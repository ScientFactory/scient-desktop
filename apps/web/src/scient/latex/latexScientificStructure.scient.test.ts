import { expect, it } from "vite-plus/test";
import { planManualImport } from "./latexManualImport";
import { planSectionSwap } from "./latexSectionSwap";
import { latexLabelInventory } from "./latexLabelAuthoring";
import { latexSwapPreservesOwners } from "./latexLabelOwners";

const book = (body: string) => "\\begin{document}\n" + body + "\n\\end{document}\n";
const entry = { citationKey: "atlas", sourceId: "a", label: "Test 2040", title: "A & B 20%" };
const a = "\\section{One}\\label{first}\n% keep\nA \\ref{second}\n";
const b = "\\section{Two}\\label{second}\nB \\ref{first}";
const swap = (text: string) => planSectionSwap(text, null, "root.tex", ["One", "Two"], 0);

it("appends explicit metadata as text without touching manual comments, labels or CRLF", () => {
  const source = book(
    "\\begin{thebibliography}{9}\n% keep\n\\bibitem[X]{x} Older.\n\\end{thebibliography}",
  ).replaceAll("\n", "\r\n");
  const patch = planManualImport(source, [entry])!.patches[0]!;
  expect(source.slice(0, patch.start) + patch.replacement + source.slice(patch.end)).toBe(
    source.replace(
      "\\end{thebibliography}",
      "\\bibitem{atlas} Test 2040. A \\& B 20\\%\r\n\\end{thebibliography}",
    ),
  );
  expect(planManualImport(source, [{ ...entry, citationKey: "x" }])).toBeNull();
});
it("never mixes providers or guesses bibliography boundaries", () => {
  for (const body of [
    "\\bibliography{external}",
    "\\printbibliography",
    "\\begin{thebibliography}{1}",
    "\\bibitem{a}",
    "\\begin{verbatim}\n\\end{document}\n\\end{verbatim}",
  ])
    expect(planManualImport(book(body), [entry]), body).toBeNull();
  for (const bad of [
    { ...entry, alias: true as const },
    { ...entry, title: "^^41" },
    { ...entry, citationKey: "a}" },
  ])
    expect(planManualImport(book("text"), [bad])).toBeNull();
  expect(planManualImport(book("text"), [entry, entry])).toBeNull();
});
it("transposes complete sections and original numbering owners only", () => {
  const before = book(a + b),
    after = book(b + "\n" + a.trimEnd());
  const plan = swap(before)!;
  let text = before;
  for (const p of [...plan.patches].reverse()) {
    expect(text.slice(p.start, p.end)).toBe(p.expected);
    text = text.slice(0, p.start) + p.replacement + text.slice(p.end);
  }
  expect(text).toBe(after);
  expect(
    latexSwapPreservesOwners(
      before,
      after + " ",
      before.indexOf(a),
      before.indexOf(b),
      before.indexOf("\\end"),
    ),
  ).toBe(false);
});
it("refuses stale titles, ambiguous owners, nested sections and counter scopes", () => {
  for (const body of [
    a + b.replace("Two", "Other"),
    a + b.replace("label{second}", "label{first}"),
    a + b.replace("section", "section*"),
    a + "\\setcounter{section}{6}\n" + b,
    a + "\\begin{quote}\n" + b + "\n\\end{quote}",
    a + "\\input{other}\n" + b,
  ])
    expect(swap(book(body)), body).toBeNull();
  expect(latexLabelInventory(book(a + b + "\\ref{missing}")).unresolved).toContain("missing");
});
