import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import {
  applyLatexVisualDocumentChange,
  latexInlineFieldContent,
  patchLatexInlineSource,
  projectLatexVisualDocument,
} from "./latexVisualDocument";

// A `thebibliography` list draws as its numbered list; typing in an entry's text changes
// only those bytes, keeping its \bibitem label, key, spacing and the comments around it.

const document = (body: string) =>
  `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;
const crlf = (source: string) => source.replace(/\r?\n/gu, "\r\n");

const blocks = (source: string) => projectLatexVisualDocument(source).content.content!;
const list = (source: string) => blocks(source).find((node) => node.attrs?.kind === "bibliography");
const entries = (source: string) =>
  list(source)?.attrs?.sourceMeta.entries as { key: string; editable: boolean }[];

function edit(source: string, action: (doc: JSONContent) => void) {
  const projection = projectLatexVisualDocument(source);
  const doc = JSON.parse(JSON.stringify(projection.content)) as JSONContent;
  expect(applyLatexVisualDocumentChange(source, projection, structuredClone(doc))?.source).toBe(
    source,
  );
  action(doc);
  const change = applyLatexVisualDocumentChange(source, projection, doc);
  if (change) expect(applyDocumentSourcePatches(source, change.edit.patches)).toBe(change.source);
  return change?.source ?? null;
}

/** Types into entry `index`'s field the way the field sends it: a patch of its source. */
const typeInEntry = (index: number, find: string, replace: string) => (doc: JSONContent) => {
  const block = doc.content!.find((node) => node.attrs?.kind === "bibliography")!;
  const items = block.attrs!.items as { label: string; body: string }[];
  const content = latexInlineFieldContent(items[index]!.body);
  expect(content, "the entry reads as its text").not.toBeNull();
  const value = patchLatexInlineSource(items[index]!.body, {
    type: "paragraph",
    content: content!.map((node) =>
      node.text?.includes(find) ? { ...node, text: node.text.replace(find, replace) } : node,
    ),
  });
  block.attrs!.items = items.map((item, at) => (at === index ? { ...item, body: value! } : item));
};

function bothEndings(body: string, run: (body: string) => void) {
  run(body);
  run(crlf(body));
}

const elsevier = String.raw`\begin{thebibliography}{00}

%% For numbered reference style
%% \bibitem{label}
%% Text of bibliographic item

\bibitem{lamport94}
  Leslie Lamport,
  \textit{A document preparation system},
  Addison Wesley, Massachusetts,
  2nd edition,
  1994.

\bibitem[Knuth(1984)]{knuth84}   Donald Knuth, The TeXbook.
\end{thebibliography}`;

describe("thebibliography", () => {
  it("draws a list with comments in it, every entry editable", () => {
    bothEndings(elsevier, (body) => {
      const block = list(document(body));
      expect(block?.attrs?.editable).toBe(true);
      expect(block?.attrs?.items.map((item: { label: string }) => item.label)).toEqual([
        "lamport94",
        "knuth84",
      ]);
      expect(entries(document(body)).map((entry) => entry.editable)).toEqual([true, true]);
      expect(blocks(document(body)).some((node) => node.type === "latexRaw")).toBe(false);
    });
  });

  it("writes typing in an entry's text and nothing else", () => {
    bothEndings(elsevier, (body) => {
      const source = document(body);
      expect(edit(source, typeInEntry(0, "Addison Wesley", "Addison-Wesley"))).toBe(
        document(body.replace("Addison Wesley", "Addison-Wesley")),
      );
      expect(edit(source, typeInEntry(1, "TeXbook.", "TeXbook!"))).toBe(
        document(body.replace("TeXbook.", "TeXbook!")),
      );
    });
  });

  it("keeps an entry with a comment in its text locked and the others editable", () => {
    bothEndings(
      "\\begin{thebibliography}{9}\n\\bibitem{a} A. Author,% the first\n  Title.\n\\bibitem{b} B. Author, Other.\n%\\bibitem{c} Gone.\n\\end{thebibliography}",
      (body) => {
        const source = document(body);
        expect(entries(source).map((entry) => [entry.key, entry.editable])).toEqual([
          ["a", false],
          ["b", true],
        ]);
        expect(
          edit(source, (doc) => {
            const block = doc.content!.find((node) => node.attrs?.kind === "bibliography")!;
            block.attrs!.items[0].body = "A. Author, Title.";
          }),
        ).toBeNull();
        expect(edit(source, typeInEntry(1, "Other.", "Others."))).toBe(
          document(body.replace("Other.", "Others.")),
        );
      },
    );
  });

  it("keeps the last entry's ending when another entry changes", () => {
    const source = document(
      "\\begin{thebibliography}{9}\n\\bibitem{a} One.\n\\bibitem{b} Two.\\end{thebibliography}",
    );
    expect(edit(source, typeInEntry(0, "One.", "One!"))).toBe(source.replace("One.", "One!"));
  });

  it("keeps entries on one line as written when one of them changes", () => {
    for (const gap of ["", " ", "   "])
      for (const second of ["\\bibitem{b}", "\\bibitem[X]{b}"])
        bothEndings(
          `\\begin{thebibliography}{9}\n\\bibitem{a} One.${gap}${second} Two.\n\\end{thebibliography}`,
          (list) => {
            const source = document(list);
            expect(edit(source, typeInEntry(1, "Two.", "Two.X")), list).toBe(
              source.replace("Two.", "Two.X"),
            );
            expect(edit(source, typeInEntry(0, "One.", "One.X")), list).toBe(
              source.replace("One.", "One.X"),
            );
          },
        );
  });

  it("puts a new entry on a line of its own and leaves the others as written", () => {
    const source = document(
      "\\begin{thebibliography}{9}\n\\bibitem{a} One. \\bibitem{b} Two.\\end{thebibliography}",
    );
    expect(
      edit(source, (doc) => {
        const block = doc.content!.find((node) => node.attrs?.kind === "bibliography")!;
        block.attrs!.items = [...(block.attrs!.items as object[]), { label: "c", body: "" }];
      }),
    ).toBe(source.replace("Two.", "Two.\n\\bibitem{c} \n"));
  });

  it("locks an entry whose text the field cannot hold", () => {
    const source = document(
      "\\begin{thebibliography}{9}\n\\bibitem{a} \\begin{minipage}{2cm}Boxed\\end{minipage}\n\\bibitem{b} Plain.\n\\bibitem{c} \\textit{\\LaTeX: a system}.\n\\end{thebibliography}",
    );
    expect(entries(source).map((entry) => entry.editable)).toEqual([false, true, false]);
    expect(edit(source, typeInEntry(1, "Plain.", "Plainer."))).toBe(
      source.replace("Plain.", "Plainer."),
    );
  });
});
