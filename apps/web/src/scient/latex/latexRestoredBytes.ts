import {
  applyDocumentSourcePatches,
  type DocumentSourcePatch,
} from "@scientfactory/scient-document";
import { composeLatexSourcePatches } from "./latexSourceSyntax";
import {
  latexVisualNodeSignature,
  type LatexVisualDocument,
  type LatexVisualDocumentChange,
  type LatexVisualSourceBlock,
} from "./latexVisualDocument";

/** Blocks whose signature is all they show, so equal signatures mean equal content. */
const RESTORABLE = new Set(["paragraph", "heading", "blockquote"]);
const LIMIT = 64;

const signature = (block: LatexVisualSourceBlock) =>
  latexVisualNodeSignature(block.sourceNode ?? block.node);

/** The ranges of `source` after `patches` that the patches wrote, ends included. */
function writtenRanges(patches: readonly DocumentSourcePatch[]) {
  let shift = 0;
  return patches
    .toSorted((a, b) => a.start - b.start || a.end - b.end)
    .map((patch) => {
      const from = patch.start + shift;
      shift += patch.replacement.length - (patch.end - patch.start);
      return [from, from + patch.replacement.length] as const;
    });
}

/** For each block of `next`, its block in `point` when every block before or after it is equal. */
function aligned(point: LatexVisualDocument, next: LatexVisualDocument) {
  const a = point.blocks.map(signature);
  const b = next.blocks.map(signature);
  let prefix = 0;
  while (prefix < Math.min(a.length, b.length) && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < Math.min(a.length, b.length) - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  )
    suffix++;
  return b.map((_, index) =>
    index < prefix ? index : index >= b.length - suffix ? index - b.length + a.length : -1,
  );
}

/**
 * The bytes this editor's own recent writes had, so an edit undone by hand writes them back.
 * `change` from `base` is kept as planned, except that a paragraph, heading or quote it wrote
 * whose content equals one remembered, or a gap it wrote between two such neighbours, takes the
 * remembered bytes. The newest state holding that place decides. An outside change forgets.
 */
export function createLatexRestoredBytes() {
  let points: LatexVisualDocument[] = [];
  let produced: string | null = null;
  const restored = (
    base: LatexVisualDocument,
    change: LatexVisualDocumentChange | null,
    project: (source: string) => LatexVisualDocument,
  ): LatexVisualDocumentChange | null => {
    const last = points.at(-1);
    if (last?.source !== base.source) {
      points = base.source === produced ? [...points, base].slice(-LIMIT) : [base];
    }
    produced = change?.source ?? null;
    if (
      !change ||
      change.edit.source !== base.source ||
      change.edit.root?.patches.length ||
      change.edit.physical?.length
    )
      return change;
    const written = writtenRanges(change.edit.patches);
    const touched = (from: number, to: number) =>
      written.some(([start, end]) => start <= to && from <= end);
    const next = change.projection;
    const maps = points.toReversed().map((point) => ({ point, at: aligned(point, next) }));
    const restore: DocumentSourcePatch[] = [];
    const take = (
      from: number,
      to: number,
      bytes: (point: LatexVisualDocument, at: number[]) => string | null,
    ) => {
      if (!touched(from, to)) return;
      for (const { point, at } of maps) {
        const old = bytes(point, at);
        if (old === null) continue;
        if (old !== change.source.slice(from, to))
          restore.push({ start: from, end: to, replacement: old });
        return;
      }
    };
    next.blocks.forEach((block, index) => {
      if (index > 0) {
        const before = next.blocks[index - 1]!;
        take(before.to, block.from, (point, at) => {
          const left = at[index - 1]!;
          return left >= 0 && at[index] === left + 1
            ? point.source.slice(point.blocks[left]!.to, point.blocks[left + 1]!.from)
            : null;
        });
      }
      if (RESTORABLE.has(String((block.sourceNode ?? block.node).type)))
        take(block.from, block.to, (point, at) => {
          const old = point.blocks[at[index]!];
          return old ? point.source.slice(old.from, old.to) : null;
        });
    });
    if (!restore.length) return change;
    const source = applyDocumentSourcePatches(change.source, restore);
    produced = source;
    return {
      ...change,
      source,
      edit: {
        ...change.edit,
        patches:
          source === base.source
            ? []
            : composeLatexSourcePatches(base.source, [change.edit.patches, restore]),
      },
      projection: source === base.source ? base : project(source),
    };
  };
  return {
    /** `change`, planned from `base`, with what an edit undone by hand had written back. */
    restore: restored,
    /** `plan`, with what an edit undone by hand had written back. */
    around:
      <Rest extends unknown[]>(
        plan: (
          source: string,
          document: LatexVisualDocument,
          ...rest: Rest
        ) => LatexVisualDocumentChange | null,
        project: (source: string) => LatexVisualDocument,
      ) =>
      (source: string, document: LatexVisualDocument, ...rest: Rest) =>
        restored(document, plan(source, document, ...rest), project),
  };
}
