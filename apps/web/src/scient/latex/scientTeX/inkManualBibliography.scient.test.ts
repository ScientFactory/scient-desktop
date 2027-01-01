import { createScientexSession } from "@scientfactory/scientex";
import { expect, it } from "vite-plus/test";

function article(entries: string) {
  return [
    "\\documentclass{article}",
    "\\begin{document}",
    "See \\cite{one,two}.",
    "",
    "\\begin{thebibliography}{99}",
    entries,
    "\\end{thebibliography}",
    "\\end{document}",
  ].join("\n");
}

it("keeps manual labels, citations and editable entry positions in sync", () => {
  const source = article(
    "\\bibitem[Smith(2025)]{one} Smith.\\newblock Title.\n% \\bibitem{ignored}\nJournal.\n\\bibitem{two} Other.",
  );
  const session = createScientexSession(source);
  const p = session.paper;
  expect(p.block(1).listMarkers?.labels).toEqual(["[Smith(2025)]", "[1]"]);
  expect(JSON.stringify(p.block(0).tree)).toContain("[Smith(2025), 1]");
  const field = p.block(1).fields.findIndex((f) => f.text.includes("Journal."));
  expect(field).toBeGreaterThanOrEqual(0);
  const text = p.block(1).fields[field]!.text.replace("Journal.", "Science.");
  expect(p.replace(p.revision, { block: 1, field, caret: text.length }, text)).toBe(true);
  const changed = source.replace("Journal.", "Science.");
  expect(session.source()).toBe(changed);
  expect(p.block(1)).toEqual(createScientexSession(changed).paper.block(1));
  expect(p.history(false)).toBe(true);
  expect(session.source()).toBe(source);
});

it("never assigns a numeric citation to an unreadable custom label", () => {
  const source = article("\\bibitem[\\unknown{X}]{one} First.\n\\bibitem{two} Second.");
  const doc = createScientexSession(source);
  expect(doc.paper.block(1).protectedBlock).toBeDefined();
  expect(JSON.stringify(doc.paper.block(0).tree)).not.toContain("[1, 2]");
  expect(doc.source()).toBe(source);
});

it("reads accented author names with the same text tokens as the source reader", () => {
  const source = article(String.raw`\bibitem{one} {\AA}berg, {\O}ksendal and \k{a}.\newblock Title.
\bibitem{two} Second.`);
  const session = createScientexSession(source);
  const view = session.paper.block(1);
  expect(view.list).toBe("ordered");
  const tree = JSON.stringify(view.tree);
  for (const letter of ["Å", "Ø", "ą"]) expect(tree).toContain(letter);
  expect(session.source()).toBe(source);
});

it.each([
  ["", ["[Smith et\u00a0al., 2025]", "[Doe, 2020]"]],
  ["[numbers]", ["[1]", "[2]"]],
])("interprets pasted natbib metadata in %s mode", (options, markers) => {
  const source = article(
    "\\bibitem[Smith et~al.(2025)Smith, Jones, and Li]{one} First.\n\\bibitem[Doe(2020)]{two} Second.",
  ).replace("\\begin{document}", "\\usepackage" + options + "{natbib}\n\\begin{document}");
  const session = createScientexSession(source);
  expect(session.paper.block(1).listMarkers?.labels).toEqual(markers);
  expect(JSON.stringify(session.paper.block(0).tree)).toContain(
    markers.join(", ").replace("], [", ", "),
  );
  expect(session.source()).toBe(source);
});
