import type { VisualProject } from "./latexProjectContext";
import { publishProjectSpans } from "./latexProjectRanges";
import { SOURCE_LIMIT, type VisualProjectFile } from "./latexProjectVisual";
import type { LatexVisualEditRequest } from "./latexSourceEditPlan";
import { latexLexicalFacts, latexPreambleEnd } from "./latexSourceSyntax";
import { validateDocumentSourcePatches } from "@scientfactory/scient-document";

function literalPatch(edit: LatexVisualEditRequest["edit"]) {
  const [p] = edit.patches;
  if (
    edit.physical ||
    edit.root ||
    edit.patches.length !== 1 ||
    !p ||
    p.expected === undefined ||
    p.expected === p.replacement ||
    p.replacement.length > 8192 ||
    /[^\p{L}\p{M}\p{N} .,!?'"():+-]/u.test(p.expected + p.replacement)
  )
    return null;
  try {
    validateDocumentSourcePatches(edit.source, edit.patches);
    return p;
  } catch {
    return null;
  }
}

const PLAIN = /^\s*[\p{L}\p{M}\p{N}.,!?'"():+-]/u;

/** The line after the last blank line before `at`, or the document's opening. */
function readingStart(source: string, at: number, opening: number, spanFrom: number) {
  const floor = Math.max(opening, spanFrom);
  let line = source.lastIndexOf("\n", at - 1) + 1;
  while (line > floor) {
    const previous = line === 1 ? 0 : source.lastIndexOf("\n", line - 2) + 1;
    if (previous < floor) break;
    if (/^[ \t]*\r?\n$/u.test(source.slice(previous, line))) return line;
    line = previous;
  }
  // An included file's first lines continue the text that includes it.
  return opening < spanFrom ? null : opening;
}

// Assembly reads command names and their arguments. A literal edit may
// move offsets only outside those ranges, with the same boundary before
// the next argument. The session independently verifies both text fields.
function movesOffsetsOnly(
  source: string,
  { start, end, replacement }: { start: number; end: number; replacement: string },
  from: number,
  to: number,
) {
  const before = source.slice(from, start);
  const { comments, literals, uncertain } = latexLexicalFacts(before);
  if (comments.length || literals.length || uncertain.length) return false;
  let braces = 0,
    brackets = 0,
    text = 0,
    word = false;
  for (const token of before.matchAll(/[{}$[\]]|\\(?:([A-Za-z@]+)|[^]?)/gu)) {
    const [mark, name] = token;
    // The change itself would name this command.
    if (mark === "\\") return false;
    if (mark === "[") brackets++;
    else if (mark === "]") brackets--;
    else {
      if (mark === "{") braces++;
      else if (mark === "}") braces--;
      text = token.index + mark.length;
      word = name !== undefined;
    }
    // What closes here was opened before this text: its extent is not known.
    if (braces < 0 || brackets < 0) return false;
  }
  if (braces || brackets || word) return false;
  const next = /[\\{}$%]/gu;
  next.lastIndex = end;
  const close = Math.min(next.exec(source)?.index ?? to, to);
  const lead = before.slice(text);
  const tail = source.slice(end, close);
  return (
    (/\S/u.test(lead) ||
      (PLAIN.test(lead + source.slice(start, end) + tail) &&
        PLAIN.test(lead + replacement + tail))) &&
    // `input@path` is looked for as text, without its backslash.
    !/@/u.test(lead + tail) &&
    // The one reader of plain text across a blank line: `\csname name\endcsname`.
    !source.startsWith("\\endcsname", close)
  );
}

// Only plain text inside a unique contiguous file can use this path.
// Keep physical coordinates separate from assembled offsets and include seams.
export function publishParagraph(
  project: VisualProject,
  request: LatexVisualEditRequest,
  before: VisualProjectFile | undefined,
  after: VisualProjectFile | undefined,
): VisualProject | null {
  const { document, context } = project;
  const { paragraph, expectedTarget, snapshot, edit } = request;
  const { source } = document;
  const [span, other] = document.spans.filter((item) => item.path === expectedTarget?.path);
  const root = document.paths[0] === expectedTarget?.path;
  if (
    !paragraph ||
    !expectedTarget ||
    !before ||
    !after ||
    before.truncated ||
    after.truncated ||
    before.owner?.documentId !== expectedTarget.documentId ||
    before.owner.editVersion !== expectedTarget.editVersion ||
    before.revision !== expectedTarget.revision ||
    after.owner?.documentId !== expectedTarget.documentId ||
    (root && snapshot.rootSource !== before.contents) ||
    snapshot.source !== source ||
    edit.source !== source ||
    snapshot.setupSource !== source ||
    context.setupSource !== source ||
    document.incomplete ||
    document.changesIncludes ||
    document.missing.length ||
    // An unresolved include can span a blank line. Its watched path must
    // be recomputed even if the edited line looks like ordinary prose.
    document.absent.length ||
    document.errors.length ||
    context.uncertain ||
    context.changesIncludes ||
    context.paths.length ||
    context.missing.length ||
    context.owned.length ||
    !span ||
    other ||
    (root && (document.spans.length !== 1 || span.from !== 0 || span.to !== source.length)) ||
    (!root &&
      (!document.paths.includes(expectedTarget.path) ||
        span.to - span.from !== before.contents.length)) ||
    span.occurrence !== expectedTarget.occurrence ||
    span.sourceFrom !== 0 ||
    !before.contents.startsWith(source.slice(span.from, span.to))
  )
    return null;

  const patch = literalPatch(edit);
  const { from, to } = paragraph;
  if (
    !patch ||
    !Number.isSafeInteger(from) ||
    !Number.isSafeInteger(to) ||
    patch.start < from ||
    patch.end > to ||
    from < span.from ||
    to > span.to ||
    patch.start - span.from !== expectedTarget.start ||
    patch.end - span.from !== expectedTarget.end
  )
    return null;
  const opening = latexPreambleEnd(source);
  if (from <= opening) return null;
  const reading = readingStart(source, patch.start, opening, span.from);
  if (reading === null || !movesOffsetsOnly(source, patch, reading, span.to)) return null;
  const next = source.slice(0, patch.start) + patch.replacement + source.slice(patch.end);
  const delta = next.length - source.length;
  const line = next.slice(
    next.lastIndexOf("\n", patch.start - 1) + 1,
    (source.indexOf("\n", patch.end) + 1 || source.length) + delta,
  );
  // Never make a paragraph break, nor accept a draft that differs elsewhere.
  if (
    !line.trim() ||
    after.contents !==
      before.contents.slice(0, expectedTarget.start) +
        patch.replacement +
        before.contents.slice(expectedTarget.end)
  )
    return null;
  if (!root && next.length + (snapshot.rootSource?.length ?? SOURCE_LIMIT) >= SOURCE_LIMIT)
    return null;
  const at = document.spans.indexOf(span);
  const spans = document.spans.map((item, index) => {
    if (index < at) return item;
    if (index === at) return { ...item, to: item.to + delta };
    return { ...item, from: item.from + delta, to: item.to + delta };
  });
  publishProjectSpans(spans);
  return {
    document: { ...document, source: next, spans },
    context: { ...context, setupSource: next },
  };
}
