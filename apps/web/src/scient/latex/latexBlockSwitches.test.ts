import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";
import { latexBlockSwitchEnd } from "./latexBlockSwitches";

const document = (body: string) =>
  `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;

const walk = (node: JSONContent): JSONContent[] => [node, ...(node.content ?? []).flatMap(walk)];

function editText(content: JSONContent, from: string, to: string): JSONContent {
  const next = structuredClone(content);
  const target = walk(next).find((node) => node.type === "text" && node.text?.includes(from));
  if (!target) throw new Error(`no text ${from}`);
  target.text = target.text!.replace(from, to);
  return next;
}

function expectNarrow(source: string, from: string, to: string) {
  const projection = projectLatexVisualDocument(source);
  const changed = applyLatexVisualDocumentChange(
    source,
    projection,
    editText(projection.content, from, to),
  );
  expect(changed?.source).toBe(source.replace(from, to));
}

describe("block-level switches", () => {
  it("reads a run of switches with their arguments and nothing after them", () => {
    expect(latexBlockSwitchEnd("\\footnotesize\\raggedright\nText")).toBe(25);
    const spacing = "\\vspace*{-1ex} % tight\n\\setlength\\parindent{0pt}";
    expect(latexBlockSwitchEnd(`${spacing}\nText`)).toBe(spacing.length);
    expect(latexBlockSwitchEnd("\\vskip 2pt plus 1fil\nText")).toBe(20);
    expect(latexBlockSwitchEnd("\\color[rgb]{1,0,0}Text")).toBe(18);
    // Neutral commands alone, unknown commands and broken arguments are not switches.
    expect(latexBlockSwitchEnd("\\noindent Text")).toBeNull();
    expect(latexBlockSwitchEnd("\\mymacro Text")).toBeNull();
    expect(latexBlockSwitchEnd("\\vspace{1ex")).toBeNull();
    expect(latexBlockSwitchEnd("\\smallskip\n\n\\bigskip")).toBe(10);
    // Following groups are not bound greedily.
    expect(latexBlockSwitchEnd("\\centering{Title}")).toBe(10);
  });

  it("shows a declaration running to the end of the document at its size", () => {
    const source = document("\\footnotesize\nSmall words here.\n\nMore words.");
    const projection = projectLatexVisualDocument(source);
    expect(projection.rawBlocks).toBe(0);
    expect(projection.content.content![0]!.attrs?.layout).toMatchObject({ size: "footnotesize" });
    const same = applyLatexVisualDocumentChange(
      source,
      projection,
      structuredClone(projection.content),
    );
    expect(same?.source).toBe(source);
    expectNarrow(source, "Small words", "Tiny words");
    expectNarrow(source, "More words", "Most words");
  });

  it("keeps a switch apart when what follows makes the rest of the document source", () => {
    const source = document("\\footnotesize\nSmall words.\n\n\\newcommand{\\x}{y}\nMore words.");
    const projection = projectLatexVisualDocument(source);
    const kinds = projection.content.content!.map((node) => node.attrs?.kind ?? node.type);
    expect(kinds).toEqual(["switch", "paragraph", "latexRawBlock"]);
    expect(projection.content.content![0]!.attrs?.raw).toBe("\\footnotesize");
    expectNarrow(source, "Small words", "Tiny words");
  });

  it("keeps switches standing alone between paragraphs", () => {
    const source = document(
      "First.\n\n\\vspace{2ex}\\centering\n\nSecond.\r\n\r\n\\newpage\n\nThird.",
    );
    const projection = projectLatexVisualDocument(source);
    expect(projection.rawBlocks).toBe(0);
    expectNarrow(source, "Second", "Next");
    expectNarrow(source, "Third", "Last");
  });

  it("opens switches inside an environment body and keeps them in place", () => {
    const source = document(
      "\\begin{notebox}\n\\small\\raggedright\nInside words.\n\n\\medskip\nLater words.\n\\end{notebox}",
    );
    const projection = projectLatexVisualDocument(source);
    expect(projection.rawBlocks).toBe(0);
    expectNarrow(source, "Inside words", "Inner words");
    expectNarrow(source, "Later words", "Last words");
  });

  it("shows a size only where its scope is certain", () => {
    const layout = (body: string) =>
      walk(projectLatexVisualDocument(document(body)).content).find(
        (node) => node.attrs?.layout?.kind === "environment",
      )?.attrs?.layout;
    expect(
      layout("\\begin{notebox}\n\\footnotesize\nWords.\n\n\\medskip\nMore.\n\\end{notebox}"),
    ).toEqual({
      kind: "environment",
      size: "footnotesize",
    });
    // A later size change, or a switch that does not open the body, leaves normal size.
    expect(
      layout("\\begin{notebox}\n\\small\nWords.\n\n\\normalsize\nMore.\n\\end{notebox}"),
    ).toEqual({ kind: "environment" });
    expect(layout("\\begin{notebox}\nWords.\n\n\\small\nMore.\n\\end{notebox}")).toEqual({
      kind: "environment",
    });
    // A switch whose scope ends at an unknown point shows the text at normal size.
    const cut = projectLatexVisualDocument(
      document("\\footnotesize\nWords.\n\n\\newcommand{\\x}{y}\nMore."),
    ).content.content!;
    expect(cut[1]).toMatchObject({ type: "paragraph" });
    expect(walk(cut[1]!).some((node) => node.attrs?.layout?.size)).toBe(false);
  });

  it("refuses an edit that deletes a switch or reorders switches", () => {
    const source = document(
      "\\begin{notebox}\nFirst.\n\n\\setlength{\\parindent}{0pt}\n\nSecond.\n\n\\pagestyle{empty}\n\nThird.\n\\end{notebox}",
    );
    const projection = projectLatexVisualDocument(source);
    const container = projection.content.content![0]!;
    const body = container.content!;
    expect(body.map((node) => node.attrs?.kind ?? node.type)).toEqual([
      "paragraph",
      "switch",
      "paragraph",
      "switch",
      "paragraph",
    ]);
    const change = (content: JSONContent[]) =>
      applyLatexVisualDocumentChange(source, projection, {
        type: "doc",
        content: [{ ...container, content }],
      });
    expect(change(body.filter((node) => node.attrs?.kind !== "switch"))).toBeNull();
    expect(change([body[0]!, body[3]!, body[2]!, body[1]!, body[4]!])).toBeNull();
    // Moving the user's own paragraph is an ordinary edit; the switches keep their bytes.
    expect(change([body[0]!, body[1]!, body[3]!, body[2]!, body[4]!])).not.toBeNull();
  });

  it("leaves page breaks and front matter to their own pieces", () => {
    const source = document("Text.\n\n\\newpage\n\nAfter.");
    const kinds = projectLatexVisualDocument(source).content.content!.map(
      (node) => node.attrs?.kind ?? node.type,
    );
    expect(kinds).toEqual(["paragraph", "pagebreak", "paragraph"]);
  });
});
