import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";

const document = (body: string, preamble = "\\usepackage{minted,listings,fancyvrb}") =>
  `\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\nAfter text.\n\\end{document}\n`;
const crlf = (source: string) => source.replace(/\n/gu, "\r\n");

function walk(node: JSONContent): JSONContent[] {
  return [node, ...(node.content ?? []).flatMap(walk)];
}
function project(source: string) {
  const projection = projectLatexVisualDocument(source);
  return { projection, content: structuredClone(projection.content) };
}
/** The first top-level node, which every case places before the trailing paragraph. */
function first(source: string) {
  return project(source).content.content![0]!;
}
function save(source: string, change: (content: JSONContent) => void) {
  const { projection, content } = project(source);
  change(content);
  return applyLatexVisualDocumentChange(source, projection, content)?.source ?? null;
}
const codeBlock = (content: JSONContent) => content.content![0]!;
const editNeighbour = (content: JSONContent) => {
  const after = walk(content).find((node) => node.text?.includes("After text."))!;
  after.text = after.text!.replace("After", "Later");
};
const noRaw = (source: string) =>
  expect(walk(project(source).content).some((node) => node.type === "latexRawBlock")).toBe(false);

/** Shared fidelity cases: no-change save, a one-byte body edit and a neighbouring edit. */
function fidelity(source: string, from: string, to: string) {
  noRaw(source);
  expect(save(source, () => {})).toBe(source);
  expect(
    save(source, (content) => {
      const block = codeBlock(content);
      block.attrs!.body = String(block.attrs!.body).replace(from, to);
    }),
  ).toBe(source.replace(from, to));
  expect(save(source, editNeighbour)).toBe(source.replace("After text.", "Later text."));
}

const hostile = "x = 1 % not a comment\n\\section{no} {} $y$ & #z\n  \\end{verbatim}x\n\tprint(1)";

describe("minted", () => {
  it("opens as an editable code block whose options and language survive body edits", () => {
    const source = document(
      `\\begin{minted}[linenos, frame=lines, fontsize=\\small]{python}\n${hostile}\n\\end{minted}`,
    );
    const node = first(source);
    expect(node.attrs).toMatchObject({
      kind: "simple",
      environment: "minted",
      editable: true,
      body: hostile,
    });
    expect(node.attrs!.sourceMeta.listingPresentation).toMatchObject({
      language: "python",
      numbers: "left",
      frame: "lines",
      basic: { size: "small" },
    });
    fidelity(source, "print(1)", "print(2)");
  });

  it("keeps CRLF, tabs and an option bracket on the next line", () => {
    const source = crlf(document("\\begin{minted}\n[autogobble]{c++}\n\tint x;\n\\end{minted}"));
    expect(first(source).attrs!.body).toBe("\tint x;");
    fidelity(source, "int x;", "int y;");
    expect(
      save(source, (content) => {
        codeBlock(content).attrs!.body = "\tint x;\n\tint y;";
      }),
    ).toBe(source.replace("\tint x;", "\tint x;\r\n\tint y;"));
  });

  it("refuses a body line that would close the environment", () => {
    const source = document("\\begin{minted}{python}\nx\n\\end{minted}");
    expect(
      save(source, (content) => {
        codeBlock(content).attrs!.body = "x\n\\end{minted}\ny";
      }),
    ).toBeNull();
  });

  it("shows a listing float caption and patches only edited caption, label or body bytes", () => {
    const source = document(
      "\\begin{listing}[H]\n\\begin{minted}{python}\nprint(1)\n\\end{minted}\n\\caption{Hello world}\n\\label{lst:hello}\n\\end{listing}",
    );
    const node = first(source);
    expect(node.attrs).toMatchObject({
      environment: "minted",
      caption: "Hello world",
      label: "lst:hello",
      sourceMeta: { float: true, listingPresentation: { captionPosition: "b" } },
    });
    fidelity(source, "print(1)", "print(2)");
    expect(
      save(source, (content) => {
        codeBlock(content).attrs!.caption = "Hello planet";
      }),
    ).toBe(source.replace("world", "planet"));
    expect(
      save(source, (content) => {
        codeBlock(content).attrs!.label = "lst:greeting";
      }),
    ).toBe(source.replace("lst:hello", "lst:greeting"));
    expect(
      save(source, (content) => {
        codeBlock(content).attrs!.caption = null;
      }),
    ).toBeNull();
  });

  it("keeps a caption the text mapper cannot edit visible and locked", () => {
    const source = document(
      "\\begin{listing}\n\\caption{Cost $O(n)$}\n\\begin{minted}{python}\nprint(1)\n\\end{minted}\n\\end{listing}",
    );
    expect(first(source).attrs).toMatchObject({
      caption: "Cost $O(n)$",
      sourceMeta: { captionLocked: true, listingPresentation: { captionPosition: "t" } },
    });
    fidelity(source, "print(1)", "print(2)");
    expect(
      save(source, (content) => {
        codeBlock(content).attrs!.caption = "Cost";
      }),
    ).toBeNull();
  });

  it("renders an included minted file as a locked file reference", () => {
    const source = document("\\inputminted[linenos]{python}{code/solver.py}");
    const node = first(source);
    expect(node.attrs).toMatchObject({
      kind: "simple",
      environment: "inputminted",
      editable: true,
      sourceMeta: { literal: true, file: { path: "code/solver.py", language: "python" } },
    });
    expect(save(source, () => {})).toBe(source);
    expect(save(source, editNeighbour)).toBe(source.replace("After text.", "Later text."));
  });
});
