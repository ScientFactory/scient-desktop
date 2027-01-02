import type { InkDocument } from "@scientfactory/scientex/display";
export interface InkOutlineEntry {
  readonly block: number;
  readonly level: number;
  readonly number: string;
  readonly label: string;
}

export function countWords(text: string): number {
  const matches = text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu);
  return matches ? matches.length : 0;
}

function blockWordCount(paper: InkDocument, i: number): number {
  const b = paper.block(i);
  let total = 0;
  for (const f of b.fields) total += countWords(f.text);
  // An editable title is both the fields above and the first printed line.
  const lines = b.fields.length ? b.title?.slice(1) : b.title;
  for (const line of lines ?? []) total += countWords(line);
  return total;
}

export function documentStats(paper: InkDocument) {
  const blockWords: number[] = new Array<number>(paper.length);
  let totalWords = 0;
  let outlineCache: InkOutlineEntry[] = [];

  function updateHeading(i: number, position = outlineCache.length) {
    const b = paper.block(i);
    if (b.heading) {
      const text = b.fields
        .map((f) => f.text)
        .join("")
        .trim();
      outlineCache[position] = {
        block: i,
        level: b.heading.level,
        number: b.heading.number,
        label: [b.heading.number, text].filter(Boolean).join(" ") || text,
      };
    }
  }
  function rebuildOutlineCache() {
    outlineCache = [];
    for (let i = 0; i < paper.length; i++) updateHeading(i);
  }
  blockWords.length = paper.length;
  for (let i = 0; i < paper.length; i++) {
    const words = blockWordCount(paper, i);
    blockWords[i] = words;
    totalWords += words;
    updateHeading(i);
  }
  return {
    get totalWords() {
      return totalWords;
    },
    get outline() {
      return outlineCache;
    },
    update(i: number) {
      const oldWords = blockWords[i] ?? 0;
      const nextWords = blockWordCount(paper, i);
      blockWords[i] = nextWords;
      totalWords += nextWords - oldWords;
      const b = paper.block(i);
      let low = 0,
        high = outlineCache.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (outlineCache[mid]!.block < i) low = mid + 1;
        else high = mid;
      }
      const kept = outlineCache[low]?.block === i;
      if (b.heading && kept) {
        outlineCache = outlineCache.slice();
        updateHeading(i, low);
      } else if (b.heading || kept) rebuildOutlineCache();
    },
    splice(changedAt: number, oldCount: number, changedCount: number) {
      const delta = changedCount - oldCount;
      const oldEnd = changedAt + oldCount;
      const addedWords: number[] = new Array<number>(changedCount);
      let wordsDelta = 0;
      for (let k = 0; k < oldCount; k++) wordsDelta -= blockWords[changedAt + k] ?? 0;
      let headingTouched = outlineCache.some(
        (entry) => entry.block >= changedAt && entry.block < oldEnd,
      );
      for (let k = 0; k < changedCount; k++) {
        const w = blockWordCount(paper, changedAt + k);
        addedWords[k] = w;
        wordsDelta += w;
        if (!headingTouched && paper.block(changedAt + k).heading) headingTouched = true;
      }
      blockWords.splice(changedAt, oldCount, ...addedWords);
      totalWords += wordsDelta;
      if (headingTouched) {
        rebuildOutlineCache();
      } else if (delta !== 0) {
        outlineCache = outlineCache.map((entry) =>
          entry.block >= oldEnd ? { ...entry, block: entry.block + delta } : entry,
        );
      }
    },
  };
}
