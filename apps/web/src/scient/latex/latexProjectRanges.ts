import { liveEnabled } from "./scientTeXSchedule";
import type { SourceSpan, VisualProjectDocument, VisualProjectFile } from "./latexProjectVisual";
import type { LatexEditorSourceSnapshot } from "./latexSourceEditPlan";

export interface VisualProjectSource {
  readonly document: VisualProjectDocument;
  readonly files: ReadonlyMap<string, VisualProjectFile>;
  readonly editorSnapshot: LatexEditorSourceSnapshot;
}

/** Zero-based UTF-16 code units in the original strings, [from, to). No newline conversion. */
interface Range {
  readonly from: number;
  readonly to: number;
}

interface PhysicalRange extends Range {
  readonly path: string;
  readonly revision: string;
  readonly owner: VisualProjectFile["owner"];
  /** Only meaningful within the supplied editor snapshot. */
  readonly occurrence?: number;
}

// Only the assembler publishes ordered spans. No owners, bytes, edit permissions
// or previous revisions are indexed. The physical index is lazy.
interface Bucket {
  spans: SourceSpan[];
  ordered: boolean;
}
interface Usage {
  repeated: ReadonlySet<string>;
  reads: number;
  files?: Map<string, Bucket>;
}
const usage = new WeakMap<SourceSpan[], Usage>();

export function publishProjectSpans(spans: SourceSpan[]) {
  if (spans.length < 64 || !liveEnabled()) return;
  // The assembler appends in source order. Protect those coordinates even before
  // the first binary search. Do not pay to group all files on ordinary edits.
  const first = new Map<string, number>();
  const repeated = new Set<string>();
  for (const span of spans) {
    Object.freeze(span);
    // Includes split their parent into several spans of the same occurrence.
    if (span.path === null) continue;
    const prior = first.get(span.path);
    if (prior === undefined) first.set(span.path, span.occurrence);
    else if (prior !== span.occurrence) repeated.add(span.path);
  }
  Object.freeze(spans);
  usage.set(spans, { reads: 0, repeated });
}

function indexFor(spans: SourceSpan[], state: Usage) {
  if (state.files) return state.files;
  if (++state.reads < 9) return;
  const files = new Map<string, Bucket>();
  for (const span of spans) {
    if (span.path === null) continue;
    let bucket = files.get(span.path);
    if (!bucket) {
      bucket = { spans: [], ordered: true };
      files.set(span.path, bucket);
    }
    const prev = bucket.spans.at(-1);
    if (
      prev &&
      (prev.occurrence !== span.occurrence ||
        prev.sourceFrom + (prev.to - prev.from) > span.sourceFrom)
    )
      bucket.ordered = false;
    bucket.spans.push(span);
  }
  for (const bucket of files.values()) Object.freeze(bucket.spans);
  state.files = files;
  return files;
}

// The assembler already visits every appearance. Only skip expansion if it
// proved this file was visited at most once in this immutable assembly.
export function repeatedProjectSpans(
  document: VisualProjectDocument,
  path: string,
): readonly SourceSpan[] {
  const state = document.spans.length >= 64 ? usage.get(document.spans) : undefined;
  if (state && !state.repeated.has(path)) return [];
  return state?.files?.get(path)?.spans ?? document.spans.filter((s) => s.path === path);
}

// Include equality for seams, including multiple empty appearances at one offset.
function lowerBound(spans: SourceSpan[], offset: number, physical: boolean) {
  let lo = 0,
    hi = spans.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const span = spans[mid]!;
    const end = physical ? span.sourceFrom + (span.to - span.from) : span.to;
    if (end < offset) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function insertionSpan(
  document: VisualProjectDocument,
  offset: number,
  affinity: "before" | "after" | undefined,
) {
  const spans = document.spans;
  const ordered = spans.length >= 64 && usage.has(spans);
  let found: SourceSpan | undefined;
  for (let i = ordered ? lowerBound(spans, offset, false) : 0; i < spans.length; i++) {
    const span = spans[i]!;
    if (ordered && span.from > offset) break;
    const interior = span.from < offset && offset < span.to;
    if (
      !interior &&
      !(affinity === "before" ? span.to === offset : affinity === "after" && span.from === offset)
    )
      continue;
    if (span.path === null && !interior) continue;
    if (found || span.path === null) return;
    found = span;
  }
  return found;
}

/** Return the first covering span only when both sets of offsets advance together. */
function coveringSpan(document: VisualProjectDocument, range: Range, path?: string) {
  const { from, to } = range;
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || from >= to)
    return undefined;
  let first: SourceSpan | undefined;
  let previous: SourceSpan | undefined;
  let covered = from;
  const state = document.spans.length >= 64 ? usage.get(document.spans) : undefined;
  const index = state && path !== undefined ? indexFor(document.spans, state) : undefined;
  const bucket = path !== undefined ? index?.get(path) : undefined;
  if (index && path !== undefined && !bucket) return;
  const spans = bucket?.spans ?? document.spans;
  const ordered = bucket ? bucket.ordered : path === undefined && !!state;
  for (let i = ordered ? lowerBound(spans, from, path !== undefined) : 0; i < spans.length; i++) {
    const span = spans[i]!;
    if (path !== undefined && span.path !== path) continue;
    const start = path === undefined ? span.from : span.sourceFrom;
    const end = start + (span.to - span.from);
    if (ordered && start >= to) break;
    if (end <= from || start >= to) continue;
    if (start > covered) return undefined;
    if (
      previous &&
      (span.path !== previous.path ||
        span.occurrence !== previous.occurrence ||
        span.from !== previous.to ||
        span.sourceFrom !== previous.sourceFrom + (previous.to - previous.from))
    )
      return undefined;
    first ??= span;
    previous = span;
    covered = end;
    // Keep looking after reaching 'to'. Another include may cover the same physical range.
  }
  return covered >= to ? first : undefined;
}

/** A synthetic span still has a null path. Empty insertions use the planner's affinity rules. */
export function assembledRangeSpan(document: VisualProjectDocument, from: number, to: number) {
  return to <= document.source.length ? coveringSpan(document, { from, to }) : undefined;
}

/** A selection already identifies one appearance. Other copies elsewhere are allowed here.
 * Its owner still has to validate the draft and any proposed edit against the live session. */
export function projectSelectionRange(
  { document, files, editorSnapshot }: VisualProjectSource,
  snapshotId: string,
  assembled: Range,
) {
  if (snapshotId !== editorSnapshot.id || document.source !== editorSnapshot.source) return null;
  const span = assembledRangeSpan(document, assembled.from, assembled.to);
  if (!span?.path) return null;
  const physical = bindProjectSpan(document, files, span, assembled);
  return physical && { snapshotId, assembled, physical };
}

/** The caller proves continuous coverage or selects an insertion side first. */
export function bindProjectSpan(
  document: VisualProjectDocument,
  files: VisualProjectSource["files"],
  span: SourceSpan,
  assembled: Range,
) {
  if (!span.path) return null;
  const file = files.get(span.path);
  if (!file || file.truncated) return null;
  const from = span.sourceFrom + assembled.from - span.from;
  const to = from + (assembled.to - assembled.from);
  if (
    !Number.isSafeInteger(from) ||
    !Number.isSafeInteger(to) ||
    from > to ||
    from < 0 ||
    to > file.contents.length ||
    // An insertion's empty slice cannot establish that its surroundings still match.
    (from === to &&
      file.contents !== document.source &&
      file.contents.slice(span.sourceFrom, span.sourceFrom + span.to - span.from) !==
        document.source.slice(span.from, span.to)) ||
    file.contents.slice(from, to) !== document.source.slice(assembled.from, assembled.to)
  )
    return null;
  return {
    path: span.path,
    revision: file.revision,
    owner: file.owner,
    occurrence: span.occurrence,
    from,
    to,
  };
}

/** Navigation evidence only. Require a unique inverse even if the caller names an occurrence. */
export function mapVisualProjectRange(
  project: VisualProjectSource,
  request: { readonly snapshotId: string } & ({ assembled: Range } | { physical: PhysicalRange }),
) {
  const { document, files } = project;
  if (document.errors.length || document.missing.length) return null;
  let assembled: Range;
  if ("physical" in request) {
    const { physical } = request;
    const span = coveringSpan(document, physical, physical.path);
    if (!span) return null;
    const delta = span.from - span.sourceFrom;
    assembled = { from: physical.from + delta, to: physical.to + delta };
  } else {
    assembled = request.assembled;
  }
  const mapped = projectSelectionRange(project, request.snapshotId, assembled);
  if (!mapped) return null;
  const actual = mapped.physical;
  const documentId = actual.owner?.documentId;
  if (
    documentId !== undefined &&
    document.paths.some(
      (path) => path !== actual.path && files.get(path)?.owner?.documentId === documentId,
    )
  )
    return null;
  if ("physical" in request) {
    const { physical } = request;
    if (
      actual.path !== physical.path ||
      actual.from !== physical.from ||
      actual.to !== physical.to ||
      actual.revision !== physical.revision ||
      actual.owner?.documentId !== physical.owner?.documentId ||
      actual.owner?.editVersion !== physical.owner?.editVersion ||
      (physical.occurrence !== undefined && physical.occurrence !== actual.occurrence)
    )
      return null;
  } else {
    const inverse = coveringSpan(document, actual, actual.path);
    if (
      !inverse ||
      inverse.occurrence !== actual.occurrence ||
      inverse.from + actual.from - inverse.sourceFrom !== assembled.from
    )
      return null;
  }
  return mapped;
}
