import { latexOwnedSourcePatch, type LatexSourceEdit } from "./latexSourceEditPlan";

/** Text menu environments that format whole paragraphs: alignment and Long quotation. */
export type LatexTextBlockEnvironment = "flushleft" | "flushright" | "quotation";

const WRAPPED = /^\\begin\{(flushleft|flushright|quotation)\}/u;

export function isLatexTextBlockEnvironment(value: unknown): value is LatexTextBlockEnvironment {
  return value === "flushleft" || value === "flushright" || value === "quotation";
}

/** The environment a block's source consists of, when it is exactly one of these. */
export function latexTextBlockEnvironment(blockSource: string): LatexTextBlockEnvironment | null {
  const opening = WRAPPED.exec(blockSource);
  const environment = opening?.[1] as LatexTextBlockEnvironment | undefined;
  return environment && blockSource.endsWith(`\\end{${environment}}`) ? environment : null;
}

/**
 * Wraps the source of whole blocks in `target`, renames their wrapper, or removes it when
 * `target` is null. Only the wrapper lines change: the text between keeps its bytes.
 */
export function latexTextBlockEnvironmentEdit(
  source: string,
  from: number,
  to: number,
  target: LatexTextBlockEnvironment | null,
): LatexSourceEdit | null {
  const block = source.slice(from, to);
  const current = latexTextBlockEnvironment(block);
  if (current === target) return null;
  if (current === null) {
    if (target === null) return null;
    const eol = source.includes("\r\n") ? "\r\n" : "\n";
    const open = latexOwnedSourcePatch(source, from, from, `\\begin{${target}}${eol}`, "after");
    const close = latexOwnedSourcePatch(source, to, to, `${eol}\\end{${target}}`, "before");
    return open && close ? { source, patches: [open, close] } : null;
  }
  const opening = `\\begin{${current}}`;
  const closing = `\\end{${current}}`;
  if (target !== null) {
    const name = from + "\\begin{".length;
    const endName = to - closing.length + "\\end{".length;
    const open = latexOwnedSourcePatch(source, name, name + current.length, target);
    const close = latexOwnedSourcePatch(source, endName, endName + current.length, target);
    return open && close ? { source, patches: [open, close] } : null;
  }
  // One line break on each side belongs to the wrapper; anything further is the text's own.
  const after = /^\r?\n/u.exec(block.slice(opening.length))?.[0].length ?? 0;
  const inner = block.slice(opening.length + after, block.length - closing.length);
  const before = /\r?\n$/u.exec(inner)?.[0].length ?? 0;
  const open = latexOwnedSourcePatch(source, from, from + opening.length + after, "");
  const close = latexOwnedSourcePatch(source, to - closing.length - before, to, "");
  return open && close ? { source, patches: [open, close] } : null;
}
