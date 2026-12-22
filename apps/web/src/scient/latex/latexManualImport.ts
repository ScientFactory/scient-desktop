import {
  latexDocumentBoundary,
  latexSourceCommands,
  latexUncertainLiterals,
} from "./latexSourceSyntax";
import { manualBibliography } from "./latexBibliographyModel";
import { escapeText } from "./latexVisualDocument";
import type { LibraryCitationCandidate } from "../sources/libraryCitations";

/** Explicit copy only. Library metadata is text, never TeX or authority to update a .bib. */
export function planManualImport(source: string, entries: readonly LibraryCitationCandidate[]) {
  if (
    !entries.length ||
    /\\(?:bibliography|bibliographystyle|addbibresource|printbibliography|nocite|includeonly|biblatex)\b|\bbiblatex\b/u.test(
      source,
    )
  )
    return null;
  const manual = manualBibliography(source);
  if (
    latexSourceCommands(source).filter((token) => token.name === "bibitem").length !==
    manual.entries.length
  )
    return null;
  const keys = new Set(manual.entries.map((item) => item.key));
  if (manual.error || manual.containers.length > 1 || keys.size !== manual.entries.length)
    return null;
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  let replacement = "";
  for (const { citationKey, label, title, alias } of entries) {
    if (
      alias ||
      !title?.trim() ||
      !/^[A-Za-z0-9:._-]+$/u.test(citationKey) ||
      keys.has(citationKey) ||
      /[\u0000-\u001f\u007f]|\^\^/u.test(label + title)
    )
      return null;
    keys.add(citationKey);
    replacement += "\\bibitem{" + citationKey + "} " + escapeText(label + ". " + title) + eol;
  }
  const end = [...source.matchAll(/^\\end\{document\}[ \t]*\r?$/gmu)];
  if (end.length !== 1 || !/^\\begin\{document\}[ \t]*\r?$/mu.test(source)) return null;
  const bounds = latexDocumentBoundary(source);
  if (!bounds || bounds.bodyTo !== end[0]!.index || latexUncertainLiterals(source).length)
    return null;
  const container = manual.containers[0];
  if (container && (container.from < bounds.bodyFrom || container.to > bounds.bodyTo)) return null;
  const start = container?.insertAt ?? end[0]!.index;
  if (source[start - 1] !== "\n" || start > end[0]!.index) return null;
  if (!container)
    replacement =
      "\\begin{thebibliography}{99}" + eol + replacement + "\\end{thebibliography}" + eol;
  return { source, patches: [{ start, end: start, expected: "", replacement }] };
}
