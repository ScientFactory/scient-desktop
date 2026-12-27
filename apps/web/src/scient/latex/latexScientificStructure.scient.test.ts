import { expect, it } from "vite-plus/test";
import { planManualImport } from "./latexManualImport";
import { latexLabelInventory } from "./latexLabelAuthoring";

const book = (body: string) => "\\begin{document}\n" + body + "\n\\end{document}\n";
const entry = { citationKey: "atlas", sourceId: "a", label: "Test 2040", title: "A & B 20%" };
const a = "\\section{One}\\label{first}\n% keep\nA \\ref{second}\n";
const b = "\\section{Two}\\label{second}\nB \\ref{first}";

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
it("lists a reference whose label is missing", () => {
  expect(latexLabelInventory(book(a + b + "\\ref{missing}")).unresolved).toContain("missing");
});
