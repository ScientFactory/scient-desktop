import type { EditorView } from "@tiptap/pm/view";
import { trackOpeningLines, type OpeningLines } from "./latexNaturalMeasurement";
import { scientTeXDigest } from "./scientTeX";
import { readVisualCache, saveVisualCache } from "./visualCacheStorage";

const database = "scient-visual-line-hints";
const maxBytes = 256 * 1024;

export function decodeOpeningLines(bytes: Uint8Array): Map<number, number[]> {
  if (bytes.length > maxBytes) return new Map();
  try {
    const rows: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!Array.isArray(rows) || rows.length > 2048) return new Map();
    const result = new Map<number, number[]>();
    for (const row of rows) {
      if (!Array.isArray(row) || row.length !== 2) return new Map();
      const [key, offsets] = row;
      if (
        !Number.isInteger(key) ||
        (key | 0) !== key ||
        !Array.isArray(offsets) ||
        offsets.length < 2 ||
        offsets.length > 128 ||
        offsets[0] !== 0 ||
        offsets.some((n, i) => !Number.isSafeInteger(n) || (i && n <= offsets[i - 1]))
      )
        return new Map();
      result.set(key, offsets);
    }
    return result;
  } catch {
    return new Map();
  }
}

// Only for a verified, saved opening. The live range checks in naturalTextLines
// remain mandatory even for an exact digest. No page, pixel or edit authority
// is restored. A slow read can miss this opening without holding it up.
export function beginOpeningLines(view: EditorView, scope: string, source: string) {
  const lines: OpeningLines = { previous: new Map(), measured: new Map(), reused: 0 };
  const detach = trackOpeningLines(view, lines);
  let active = true;
  const identity = scientTeXDigest(source)
    .then((hash) => scientTeXDigest(JSON.stringify(["lines/1", scope, hash])))
    .catch(() => null);
  void identity
    .then(async (id) => {
      if (!id || !active) return;
      // Measurement may take seconds on a busy renderer. Discard replies on
      // session end instead of timing out while a valid opening is still active.
      const bytes = await readVisualCache(database, id, maxBytes, Infinity);
      if (!active) return;
      if (!bytes) {
        performance.mark("scienttex:lines-miss");
        return;
      }
      lines.previous = decodeOpeningLines(bytes);
      performance.mark(lines.previous.size ? "scienttex:lines-loaded" : "scienttex:lines-invalid", {
        detail: lines.previous.size,
      });
    })
    .catch(() => {
      if (active) performance.mark("scienttex:lines-unavailable");
    });
  return {
    stop() {
      if (!active) return;
      active = false;
      detach();
      lines.previous.clear();
      if (lines.reused) performance.mark("scienttex:lines-reused", { detail: lines.reused });
    },
    async save() {
      if (!lines.measured.size) return;
      try {
        const id = await identity;
        if (!id) return;
        const bytes = new TextEncoder().encode(JSON.stringify([...lines.measured]));
        if (bytes.length > maxBytes) return;
        await saveVisualCache(database, id, bytes);
        performance.mark("scienttex:lines-saved", { detail: lines.measured.size });
      } catch {
        // Private browsing, quota and storage errors only make the next open colder.
      }
    },
  };
}
