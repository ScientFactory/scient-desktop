import type { LatexVisualSourceBlock } from "./model";

export function protectedBlockLabel(block: LatexVisualSourceBlock): string {
  const { node, source } = block;
  const attrs = node.attrs;
  if (attrs?.kind === "title") return "Title block";
  if (attrs?.kind === "table" || /\\begin\{(?:table|tabular|longtable)\b/u.test(source))
    return "Table";
  if (
    attrs?.kind === "figure" ||
    attrs?.kind === "figureLayout" ||
    /\\begin\{figure\b/u.test(source)
  )
    return "Figure";
  if (attrs?.kind === "slide" || attrs?.environment === "frame" || /\\begin\{frame\b/u.test(source))
    return "Slide";
  if (attrs?.kind === "algorithm" || /\\begin\{algorithm/u.test(source)) return "Algorithm";
  if (
    node.type === "latexDisplayMath" ||
    /\\begin\{(?:equation|align|eqnarray|gather|multline|subequations)/u.test(source)
  )
    return "Equation";
  if (typeof attrs?.environment === "string" && attrs.environment)
    return `Source block (${attrs.environment})`;
  const env = /\\begin\{([A-Za-z][A-Za-z0-9*]*)\}/u.exec(source);
  if (env) return `Source block (${env[1]})`;
  return "LaTeX source block";
}
