import type { JSONContent } from "@tiptap/core";
import { applyDocumentSourcePatches } from "@scientfactory/scient-document";
import { expect } from "vite-plus/test";
import { invertLatexSourcePatches } from "./latexSourceEditPlan";
import {
  applyLatexVisualDocumentChange,
  projectLatexVisualDocument,
  type LatexVisualDocument,
} from "./latexVisualDocument";

export const article = (body: string, preamble = "") =>
  `\\documentclass{article}\n${preamble}\\begin{document}\n${body}\n\\end{document}\n`;
export const crlf = (source: string) => source.replace(/\r?\n/gu, "\r\n");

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

/** The change's patches rebuild its source from `before`, and their inverse restores `before`. */
export function expectReversible(
  before: string,
  change: { source: string; edit: { patches: Parameters<typeof invertLatexSourcePatches>[1] } },
) {
  expect(applyDocumentSourcePatches(before, change.edit.patches)).toBe(change.source);
  const undone = invertLatexSourcePatches(before, change.edit.patches);
  expect(applyDocumentSourcePatches(change.source, undone)).toBe(before);
}

/** Opens a document that must draw without any block left as source. */
export function openWhole(...args: Parameters<typeof projectLatexVisualDocument>) {
  const projection = projectLatexVisualDocument(...args);
  expect(projection.rawBlocks).toBe(0);
  return projection;
}

/** Saves what a projection opened, untouched. */
export const resave = (source: string, projection: LatexVisualDocument) =>
  applyLatexVisualDocumentChange(source, projection, projection.content);

/** Saves a document made of `blocks`. */
export const saveBlocks = (
  source: string,
  projection: LatexVisualDocument,
  blocks: JSONContent[],
) => applyLatexVisualDocumentChange(source, projection, { type: "doc", content: blocks });

/** Saves the opened content as `rewrite` returns it edited. */
export function saveRewrite<Args extends unknown[]>(
  source: string,
  projection: LatexVisualDocument,
  rewrite: (content: JSONContent, ...args: Args) => JSONContent,
  ...args: Args
) {
  return applyLatexVisualDocumentChange(source, projection, rewrite(projection.content, ...args));
}

function checkedEdit(source: string, action: (content: JSONContent) => void, untouched: boolean) {
  const { projection, content } = project(source);
  if (untouched) {
    const unchanged = applyLatexVisualDocumentChange(source, projection, structuredClone(content));
    expect(unchanged?.source).toBe(source);
  }
  action(content);
  const change = applyLatexVisualDocumentChange(source, projection, content);
  if (change) expect(applyDocumentSourcePatches(source, change.edit.patches)).toBe(change.source);
  return change?.source ?? null;
}

/** The source after `action` edits a copy of the opened document, or null when refused. An
 * accepted change must be exactly its patches. */
export const edited = (source: string, action: (content: JSONContent) => void) =>
  checkedEdit(source, action, false);

/** As `edited`, after checking that saving the untouched copy writes the source back. */
export const edit = (source: string, action: (content: JSONContent) => void) =>
  checkedEdit(source, action, true);

/** Replace text inside the first text node that contains it. */
export const retype = (from: string, to: string) => (content: JSONContent) => {
  const node = walk(content).find((item) => item.type === "text" && item.text?.includes(from));
  if (!node) throw new Error(`no text ${from}`);
  node.text = node.text!.replace(from, to);
};

/** A copy of `content` with the first text containing `from` retyped. */
export function withText(content: JSONContent, from: string, to: string) {
  const next = structuredClone(content);
  retype(from, to)(next);
  return next;
}
