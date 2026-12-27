const SCIENT_MARKDOWN_DOCUMENT_EXTENSION = /\.(?:md|markdown)$/iu;

/** Plain Markdown formats covered by the rich editor's fidelity contract. */
export function isScientMarkdownDocumentPath(path: string): boolean {
  return SCIENT_MARKDOWN_DOCUMENT_EXTENSION.test(path);
}

/** `/`-separated, no leading `./`; null if empty, absolute, or with an empty, `.` or `..` part. */
export function canonicalRelativePath(path: string): string | null {
  const normalized = path.replaceAll("\\", "/").replace(/^\.\//u, "");
  const parts = normalized.split("/");
  return parts.some((part) => part === "" || part === "." || part === "..") ? null : normalized;
}

/** Adds the default extension without relabeling an explicitly supported path. */
export function ensureScientMarkdownDocumentPath(path: string): string {
  return isScientMarkdownDocumentPath(path) ? path : `${path}.md`;
}
