import type { JSONContent } from "./nodes";
import {
  applyDocumentSourcePatches,
  type DocumentSourcePatch,
} from "@scientfactory/scient-document/patches";
import { declaredLatexCompiler, latexCompilerDeclaration } from "./latexCompiler";
import { latexDocumentLanguage } from "./latexLanguage";
import { latexPackageInventory } from "./latexPackages";
import { latexSourceArgument, latexSourceCommands } from "./latexSourceSyntax";

export function latexParagraphDirectionSupported(source: string): boolean {
  const packages = latexPackageInventory(source).loaded;
  return latexDocumentLanguage(source).bidi || packages.has("luabidi") || packages.has("babelbidi");
}

/** Only an explicit new direction, rather than ordinary typing, requests setup. */
export function introducesLatexParagraphDirection(
  previous: readonly JSONContent[],
  next: readonly JSONContent[],
): boolean {
  const count = (nodes: readonly JSONContent[]) => {
    const counts = new Map<string, number>();
    const visit = (node: JSONContent) => {
      if (node.attrs?.layout?.kind === "direction") {
        const key = String(node.attrs.layout.direction);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      node.content?.forEach(visit);
    };
    nodes.forEach(visit);
    return counts;
  };
  const before = count(previous);
  return [...count(next)].some(([direction, total]) => total > (before.get(direction) ?? 0));
}

/**
 * Direction uses the matching Unicode engine without changing language or fonts. Setup is
 * two insertions: the package before `\begin{document}` and, only where no engine is
 * named, an engine line at the top. A named engine is the author's: pdfLaTeX, which cannot
 * set bidi, and any engine Scient does not recognise refuse the change instead.
 */
export function prepareLatexParagraphDirectionSetup(source: string): {
  source: string;
  patches: readonly DocumentSourcePatch[];
} | null {
  if (latexParagraphDirectionSupported(source)) return { source, patches: [] };
  const boundary = latexSourceCommands(source).find(
    (command) =>
      command.depth === 0 &&
      command.name === "begin" &&
      latexSourceArgument(source, command.to)?.value === "document",
  );
  const declared = latexCompilerDeclaration(source);
  const compiler = declaredLatexCompiler(source);
  if (!boundary || (declared !== null && (compiler === null || compiler === "pdflatex")))
    return null;
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const patches: DocumentSourcePatch[] = [];
  if (declared === null) {
    const top = source.startsWith("\uFEFF") ? 1 : 0;
    patches.push({
      start: top,
      end: top,
      expected: "",
      replacement: `% !TEX program = xelatex${eol}`,
    });
  }
  // bidi patches packages already loaded, so it goes after the existing preamble.
  const at = boundary.from;
  patches.push({
    start: at,
    end: at,
    expected: "",
    replacement:
      (at === 0 || source[at - 1] === "\n" ? "" : eol) +
      (compiler === "lualatex" ? "\\usepackage{luabidi}" : "\\usepackage{bidi}") +
      eol,
  });
  return { source: applyDocumentSourcePatches(source, patches), patches };
}
