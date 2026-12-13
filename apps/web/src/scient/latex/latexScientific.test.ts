import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";
import { scientificStatementsFixture as source } from "./scientificStatements.fixture";

function edit(change: (nodes: JSONContent[]) => void) {
  const projection = projectLatexVisualDocument(source);
  const nodes = structuredClone(projection.content.content!);
  change(nodes);
  return applyLatexVisualDocumentChange(source, projection, { type: "doc", content: nodes });
}
function find(
  node: JSONContent,
  predicate: (node: JSONContent) => boolean,
): JSONContent | undefined {
  if (predicate(node)) return node;
  for (const child of node.content ?? []) {
    const result = find(child, predicate);
    if (result) return result;
  }
  return undefined;
}
describe("scientific block prose and math", () => {
  it("does not write or normalize any source on projection", () => {
    const projection = projectLatexVisualDocument(source);
    expect(applyLatexVisualDocumentChange(source, projection, projection.content)?.source).toBe(
      source,
    );
  });
  it("patches one prose word and preserves all neighboring syntax", () => {
    const changed = edit((nodes) => {
      const text = find(nodes[1]!, (node) => node.text?.startsWith("Assume") === true)!;
      text.text = text.text!.replace("Assume", "Suppose");
    });
    expect(changed?.source).toBe(source.replace("Assume", "Suppose"));
  });
  it("edits nested display math and retains its wrapper and indentation", () => {
    const changed = edit((nodes) => {
      const math = find(nodes[1]!, (node) => node.type === "latexDisplayMath")!;
      math.attrs!.tex = math.attrs!.tex.replace("\\sup", "\\max");
    });
    expect(changed?.source).toBe(source.replace("\\sup", "\\max"));
  });
  it("retains accent commands when nearby prose changes", () => {
    const changed = edit((nodes) => {
      const text = find(nodes[2]!, (node) => node.text?.includes("Poincaré inequality") === true)!;
      text.text = text.text!.replace("Poincaré inequality", "Poincaré estimate");
    });
    expect(changed?.source).toBe(source.replace("Poincar\\'e inequality", "Poincar\\'e estimate"));
  });
  it("patches a reference without changing its surrounding paragraphs or math", () => {
    const changed = edit((nodes) => {
      find(nodes[1]!, (node) => node.attrs?.name === "eqref")!.attrs!.argument = "eq:new";
    });
    expect(changed?.source).toBe(source.replace("\\eqref{eq:bc}", "\\eqref{eq:new}"));
  });
  it("keeps exact source for unsupported body commands", () => {
    const raw = "\\begin{remark}\nText \\custom{must survive}.\n\\end{remark}";
    expect(projectLatexVisualDocument(raw).blocks[0]!.node).toMatchObject({
      type: "latexRawBlock",
      attrs: { raw },
    });
  });
  it("locks only the formula that uses unsupported math", () => {
    const raw = "\\begin{theorem}\nText $\\custom{u}$.\n\\end{theorem}";
    const node = projectLatexVisualDocument(raw).blocks[0]!.node;
    expect(node.type).toBe("latexScientific");
    expect(find(node, (child) => child.type === "latexInlineMath")?.attrs).toMatchObject({
      tex: "\\custom{u}",
      locked: true,
    });
  });
});
