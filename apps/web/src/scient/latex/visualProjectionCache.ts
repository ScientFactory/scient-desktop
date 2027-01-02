import type { LatexVisualDocument } from "./latexVisualDocument";

/** A serialized size estimate, shared by the worker and the synchronous fallback.
 * Only setup contains Maps and Sets. Keep the large block tree on native JSON's fast path.
 */
export function estimateProjectionBytes({ setup, ...body }: LatexVisualDocument) {
  const definitions = JSON.stringify({ setup }, (_, value: unknown) =>
    value instanceof Map || value instanceof Set ? [...value] : value,
  );
  return 2 * (JSON.stringify(body).length + definitions.length);
}

/** Reopening can reuse parsing only for an exact source and setup pair. */
export function createVisualProjectionCache(maxEntries = 4, maxBytes = 8 * 1024 * 1024) {
  const entries: {
    source: string;
    setup: string;
    projection: LatexVisualDocument;
    bytes: number;
  }[] = [];
  let bytes = 0;
  return {
    get(source: string, setup: string): LatexVisualDocument | null {
      const index = entries.findIndex((entry) => entry.source === source && entry.setup === setup);
      if (index < 0) return null;
      const entry = entries.splice(index, 1)[0]!;
      entries.push(entry);
      return entry.projection;
    },
    put(source: string, setup: string, projection: LatexVisualDocument, projectionBytes?: number) {
      if (projection.source !== source) return;
      // The projection worker already counted this immutable snapshot. Keep
      // serialization off the opening path when its measurement is available.
      let measured = projectionBytes;
      if (measured === undefined) {
        try {
          measured = estimateProjectionBytes(projection);
        } catch {
          return;
        }
      }
      if (!Number.isFinite(measured) || measured < 0) return;
      const size = 2 * (source.length + setup.length) + measured;
      if (size > maxBytes) return;
      const index = entries.findIndex((entry) => entry.source === source && entry.setup === setup);
      if (index >= 0) bytes -= entries.splice(index, 1)[0]!.bytes;
      entries.push({ source, setup, projection, bytes: size });
      bytes += size;
      while (entries.length > maxEntries || bytes > maxBytes) bytes -= entries.shift()!.bytes;
    },
  };
}

// One 300-page projection (including the source and setup) weighs ~27 MiB.
export const visualProjectionCache = createVisualProjectionCache(4, 32 * 1024 * 1024);
