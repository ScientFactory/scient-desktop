import {
  canonicalRelativePath,
  ensureScientMarkdownDocumentPath,
  isScientMarkdownDocumentPath,
} from "../markdownDocumentPaths";

export function normalizeMarkdownCreatePath(input: string): string | null {
  const path = canonicalRelativePath(input.trim());
  if (path === null || (/\.[^./]+$/u.test(path) && !isScientMarkdownDocumentPath(path))) {
    return null;
  }
  return ensureScientMarkdownDocumentPath(path);
}
