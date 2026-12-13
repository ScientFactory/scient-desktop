import { latexOwnedSourcePatch, type LatexOwnedSourcePatch } from "./latexSourceEditPlan";

/**
 * A replacement that keeps the original bytes whole between new text, such as a paragraph
 * put inside `\begin{RTL}…\end{RTL}`, is two insertions at the original's edges rather
 * than one patch over the original. Null when the original is not kept whole exactly once.
 */
export function latexWrappingPatches(
  source: string,
  from: number,
  to: number,
  replacement: string,
): LatexOwnedSourcePatch[] | null {
  const original = source.slice(from, to);
  if (!original.trim()) return null;
  const at = replacement.indexOf(original);
  if (at <= 0 || at !== replacement.lastIndexOf(original)) return null;
  const end = at + original.length;
  if (end >= replacement.length) return null;
  const opening = latexOwnedSourcePatch(source, from, from, replacement.slice(0, at), "after");
  const closing = latexOwnedSourcePatch(source, to, to, replacement.slice(end), "before");
  return opening && closing ? [opening, closing] : null;
}
