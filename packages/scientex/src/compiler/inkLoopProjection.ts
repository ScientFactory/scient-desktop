import { expandIsolatedLoop } from "../latexDocumentLoops";
import { latexDocumentPrograms } from "../latexDocumentPrograms";
import { compileScientex } from "../latexVisualDocument";
import { macroOrigins, projectBlockMacros } from "./inkBlockMacros";
import type { LatexVisualDocument, LatexVisualSourceBlock } from "./model";

// A paragraph can start before a loop or continue beyond it. Those bytes
// contribute to the physical prefix sums, but never to the editable template.
export const loopOffsets = new WeakMap<LatexVisualSourceBlock, number>();

// Keep the compiler's single-loop projection for paragraphs that straddle
// the invocation. In a mixed document only replace whole, disjoint blocks.
// The compiler document and all unprojected source offsets remain physical.
function projectPrograms(doc: LatexVisualDocument, preamble: string) {
  const blocks = projectBlockMacros(doc, preamble);
  const { source, setup } = doc;
  const programs = latexDocumentPrograms(source);
  if (!programs.length) return blocks;
  const result: LatexVisualSourceBlock[] = [];
  let changed = false;
  let cursor = 0,
    budget = 250000,
    attempts = 32;
  for (const program of programs) {
    const { from, to } = program;
    while (cursor < blocks.length && blocks[cursor]!.to <= from) result.push(blocks[cursor++]!);
    const first = blocks[cursor];
    if (!first || first.from !== from) continue;
    let last = cursor;
    while (last + 1 < blocks.length && blocks[last + 1]!.from < to) last++;
    if (blocks[last]!.to !== to) continue;
    changed = true;
    const invocation = source.slice(from, to);
    const gap = source.slice(to, blocks[last + 1]?.from ?? to);
    // A lone invocation has already gone through full-document compilation.
    // Never retry a rejected projection with less context.
    const expansion =
      setup && programs.length > 1 && program.counter && budget > 0 && attempts-- > 0
        ? expandIsolatedLoop(source, program, setup.math.macros)
        : null;
    let virtual: LatexVisualDocument | undefined;
    if (setup && expansion && expansion.expanded.length <= budget) {
      budget -= expansion.expanded.length;
      const candidate = compileScientex(expansion.expanded, 0, setup);
      if (
        !candidate.generated &&
        candidate.blocks.length &&
        candidate.blocks.every((b) => b.editable)
      )
        virtual = candidate;
    }
    // Unsupported or stateful programs use the same checked source drawer
    // and undo path as generated rows. Never edit the program's body as prose.
    const rows = virtual?.blocks ?? [
      {
        id: first.id,
        from,
        to,
        source: invocation,
        editable: false,
        node: { type: "latexRawBlock", attrs: { raw: invocation, lockedSource: invocation } },
      },
    ];
    for (const [i, block] of rows.entries()) {
      const next = rows[i + 1];
      const mapped = {
        ...block,
        id: i ? first.id + ":row:" + i : first.id,
        from,
        to: next ? from : to,
      };
      loopOffsets.set(mapped, 0);
      macroOrigins.set(mapped, {
        call: program,
        bindings: [],
        source: next ? "" : invocation,
        invocation,
        gap: virtual && next ? virtual.source.slice(block.to, next.from) : gap,
      });
      result.push(mapped);
    }
    cursor = last + 1;
  }
  if (!changed) return blocks;
  while (cursor < blocks.length) result.push(blocks[cursor++]!);
  return result;
}

export function projectInkBlocks(doc: LatexVisualDocument, preamble: string) {
  if (!doc.generated) return projectPrograms(doc, preamble);
  const { virtual, expansion } = doc.generated;
  const end = expansion.from + expansion.expanded.length;
  const first = virtual.blocks.findIndex((b) => b.to > expansion.from && b.from < end);
  const last = virtual.blocks.findLastIndex((b) => b.to > expansion.from && b.from < end);
  // The compiler only creates a generated document for a nonempty group.
  if (first < 0) return doc.blocks;

  // Display exactly the compiled virtual runs. Every generated row shares a
  // single invocation and opens the existing source drawer for that loop.
  // Only the last row consumes the group's physical source and separator.
  const from = Math.min(expansion.from, virtual.blocks[first]!.from);
  const to = expansion.to + Math.max(0, virtual.blocks[last]!.to - end);
  return virtual.blocks.map((block, i) => {
    if (i < first || i > last) return doc.blocks[i]!;
    const mapped = { ...block, from, to: i === last ? to : from };
    loopOffsets.set(mapped, expansion.from - from);
    macroOrigins.set(mapped, {
      call: expansion,
      bindings: [],
      source: doc.source.slice(from, mapped.to),
      invocation: expansion.raw,
      gap: virtual.source.slice(block.to, virtual.blocks[i + 1]?.from ?? block.to),
    });
    return mapped;
  });
}
