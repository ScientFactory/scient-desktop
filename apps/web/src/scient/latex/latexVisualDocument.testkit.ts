import type { JSONContent } from "@tiptap/core";
import { applyLatexVisualDocumentChange, projectLatexVisualDocument } from "./latexVisualDocument";

export function walk(node: JSONContent): JSONContent[] {
  return [node, ...(node.content ?? []).flatMap(walk)];
}

export function project(source: string) {
  const projection = projectLatexVisualDocument(source);
  return { projection, content: structuredClone(projection.content) };
}

export function save(source: string, change: (content: JSONContent) => void) {
  const { projection, content } = project(source);
  change(content);
  return applyLatexVisualDocumentChange(source, projection, content)?.source ?? null;
}

/** Replace text inside the first text node that contains it. */
export const retype = (from: string, to: string) => (content: JSONContent) => {
  const node = walk(content).find((item) => item.type === "text" && item.text?.includes(from));
  if (!node) throw new Error(`no text ${from}`);
  node.text = node.text!.replace(from, to);
};
