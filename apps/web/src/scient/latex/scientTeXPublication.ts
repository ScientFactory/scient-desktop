import type { VisualProject } from "./latexProjectContext";
import { publishProjectSpans } from "./latexProjectRanges";
import { SOURCE_LIMIT, type VisualProjectFile } from "./latexProjectVisual";
import type { LatexVisualEditRequest } from "./latexSourceEditPlan";
import { latexPreambleEnd } from "./latexSourceSyntax";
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

// Only leading literal text inside a unique contiguous file can use this path.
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
  // A rich paragraph may have a math or formatting suffix. Keep the entire
  // suffix byte-identical and prove the edit stays inside its literal prefix.
  const literal = /^[\p{L}\p{M}\p{N} .,!?'"():+-]+/u.exec(source.slice(from, to))?.[0];
  // Standalone prose only. Never extend a command name or alter a directive,
  // its arguments, a paragraph separator or the document opening.
  if (
    !patch ||
    !Number.isSafeInteger(from) ||
    !Number.isSafeInteger(to) ||
    patch.start < from ||
    patch.end > to ||
    from < span.from ||
    to > span.to ||
    patch.start - span.from !== expectedTarget.start ||
    patch.end - span.from !== expectedTarget.end ||
    from <= latexPreambleEnd(source) ||
    !/\r?\n\r?\n$/u.test(source.slice(Math.max(0, from - 4), from)) ||
    !/^\r?\n\r?\n/u.test(source.slice(to, to + 4)) ||
    !literal ||
    patch.end > from + literal.length ||
    (from + literal.length < to && !/[\\$]/u.test(source[from + literal.length]!))
  )
    return null;
  const next = source.slice(0, patch.start) + patch.replacement + source.slice(patch.end);
  const text = next.slice(from, to + next.length - source.length);
  if (
    !text ||
    (literal.length < to - from && !/^[\p{L}\p{N}]/u.test(text)) ||
    text.trim() !== text ||
    after.contents !==
      before.contents.slice(0, expectedTarget.start) +
        patch.replacement +
        before.contents.slice(expectedTarget.end)
  )
    return null;
  const delta = next.length - source.length;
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
