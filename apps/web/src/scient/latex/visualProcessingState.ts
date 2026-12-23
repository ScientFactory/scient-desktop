import { LRUCache } from "~/lib/lruCache";
import type { LatexVisualDocument } from "./latexVisualDocument";
import type { JSONContent } from "@tiptap/core";
import type { VisualChangeDelta, VisualChangeInput } from "./visualProcessingProtocol";

/** Send only changed immutable blocks once this worker owns the accepted base. */
export function visualChangeDelta(
  input: VisualChangeInput,
  base: number | undefined,
): VisualChangeDelta | null {
  const { source, projection, ...rest } = input;
  if (base === undefined || source !== projection.source) return null;
  const before = projection.content.content ?? [];
  const after = input.content.content ?? [];
  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix])
    prefix++;
  let suffix = 0;
  while (
    suffix < before.length - prefix &&
    suffix < after.length - prefix &&
    before[before.length - suffix - 1] === after[after.length - suffix - 1]
  )
    suffix++;
  // Independently parsed content has no reusable block identities yet.
  if (prefix + suffix === 0) return null;
  return {
    ...rest,
    kind: "change-delta",
    base,
    prefix,
    suffix,
    content: { ...input.content, content: after.slice(prefix, after.length - suffix) },
  };
}

/** Bounded worker-owned bases; eviction requests a full input, never guesses. */
export function createVisualProcessingState(maxEntries = 4, maxBytes = 8 * 1024 * 1024) {
  const bases = new LRUCache<LatexVisualDocument>(maxEntries, maxBytes);
  // Measure each immutable node once but charge every occurrence, exactly
  // as in the full projection JSON. Stop as soon as it cannot fit.
  const lengths = new WeakMap<JSONContent, number>();
  function measure({ content, blocks, ...rest }: LatexVisualDocument, limit: number) {
    const remaining = limit / 2 - rest.source.length;
    if (remaining < 0) return Infinity;
    let extra = 0;
    function placeholder(node: JSONContent) {
      if (extra <= remaining) {
        const size = lengths.get(node) ?? JSON.stringify(node).length;
        lengths.set(node, size);
        extra += size - 1; // One character for the 0 in the metadata.
      }
      return 0;
    }
    const metadata = {
      ...rest,
      content: { ...content, content: content.content?.map(placeholder) },
      blocks: blocks.map((block) => ({ ...block, node: placeholder(block.node) })),
    };
    if (extra > remaining) return Infinity;
    return 2 * (JSON.stringify(metadata).length + extra);
  }
  function sizeOf(projection: LatexVisualDocument, limit = Infinity) {
    try {
      return measure(projection, limit);
    } catch {
      // Structured cloning can deliver data that JSON cannot measure.
      // Skip both caches and still return the completed projection.
      return Infinity;
    }
  }
  return {
    sizeOf,
    has: (id: number) => bases.get(String(id)) !== null,
    retain(id: number, projection: LatexVisualDocument, bytes = sizeOf(projection, maxBytes)) {
      if (!Number.isFinite(bytes) || bytes < 0 || bytes > maxBytes || maxEntries <= 0) return false;
      // Job ids are unique for the worker's lifetime.
      bases.set(String(id), projection, bytes);
      return true;
    },
    expand(delta: VisualChangeDelta): VisualChangeInput | null {
      const { base, prefix, suffix, ...rest } = delta;
      const projection = bases.get(String(base));
      if (!projection) return null;
      const content = projection.content.content ?? [];
      if (
        !Number.isInteger(prefix) ||
        !Number.isInteger(suffix) ||
        prefix < 0 ||
        suffix < 0 ||
        prefix + suffix > content.length
      )
        return null;
      return {
        ...rest,
        kind: "change",
        source: projection.source,
        projection,
        content: {
          ...delta.content,
          content: [
            ...content.slice(0, prefix),
            ...(delta.content.content ?? []),
            ...content.slice(content.length - suffix),
          ],
        },
      };
    },
  };
}
