import type { InkDocument } from "@scientfactory/scientex/display";
export interface InkSearchState {
  readonly query: string;
  readonly caseSensitive: boolean;
  readonly wholeWord: boolean;
  readonly activeIndex: number;
  readonly total: number;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

type Match = { block: number; field: number; from: number; to: number };

export function createSearch() {
  let searchQuery = "";
  let searchCaseSensitive = false;
  let searchWholeWord = false;

  let searchMatches: Match[] = [];
  const byBlock = new Map<number, Match[]>();
  let searchActiveIndex = 0;

  function matchesInBlock(i: number) {
    const active = searchMatches[searchActiveIndex];
    return byBlock.get(i)?.map((m) => ({ ...m, active: m === active })) ?? [];
  }

  function refresh(paper: InkDocument, preserveActive: boolean, changed?: number) {
    const oldTotal = searchMatches.length;
    const prev = preserveActive ? searchMatches[searchActiveIndex] : undefined;
    if (changed === undefined) byBlock.clear();
    else byBlock.delete(changed);
    const additions: Match[] = [];
    if (searchQuery) {
      const regex = new RegExp(escapeRegExp(searchQuery), searchCaseSensitive ? "gu" : "giu");
      const wordChar = /[\p{L}\p{N}_]/u;
      for (let i = changed ?? 0; i < (changed === undefined ? paper.length : changed + 1); i++) {
        const b = paper.block(i);
        for (let k = 0; k < b.fields.length; k++) {
          const text = b.fields[k]!.text;
          if (!text) continue;
          regex.lastIndex = 0;
          let m: RegExpExecArray | null;
          while ((m = regex.exec(text)) !== null) {
            if (!m[0].length) {
              regex.lastIndex++;
              continue;
            }
            const start = m.index;
            const end = start + m[0].length;
            if (
              searchWholeWord &&
              ((start > 0 && wordChar.test(text[start - 1]!)) ||
                (end < text.length && wordChar.test(text[end]!)))
            )
              continue;

            const match = { block: i, field: k, from: start, to: end };
            additions.push(match);
            const hits = byBlock.get(i);
            if (hits) hits.push(match);
            else byBlock.set(i, [match]);
          }
        }
      }
    }
    if (changed === undefined) searchMatches = additions;
    else {
      let start = 0,
        high = searchMatches.length;
      while (start < high) {
        const mid = (start + high) >>> 1;
        if (searchMatches[mid]!.block < changed) start = mid + 1;
        else high = mid;
      }
      let end = start;
      while (searchMatches[end]?.block === changed) end++;
      if (end !== start || additions.length)
        searchMatches = searchMatches.slice(0, start).concat(additions, searchMatches.slice(end));
    }
    if (!searchMatches.length) {
      searchActiveIndex = 0;
    } else if (prev && changed !== undefined && prev.block > changed) {
      // Earlier matches may have shifted the active match along the array.
      searchActiveIndex += searchMatches.length - oldTotal;
    } else if (prev && (changed === undefined || prev.block === changed)) {
      const idx = searchMatches.findIndex(
        (m) => m.block === prev.block && m.field === prev.field && m.from >= prev.from,
      );
      searchActiveIndex = idx >= 0 ? idx : Math.min(searchActiveIndex, searchMatches.length - 1);
    } else {
      searchActiveIndex = 0;
    }
  }
  function currentSearchState(): InkSearchState {
    return {
      query: searchQuery,
      caseSensitive: searchCaseSensitive,
      wholeWord: searchWholeWord,
      activeIndex: searchMatches.length ? searchActiveIndex : 0,
      total: searchMatches.length,
    };
  }

  return {
    refresh,
    matchesInBlock,
    currentSearchState,
    get query() {
      return searchQuery;
    },
    get total() {
      return searchMatches.length;
    },
    get active() {
      return searchMatches[searchActiveIndex];
    },
    replacements(paper: InkDocument, replacement: string, all: boolean) {
      const updates = [];
      const limit = all ? searchMatches.length : searchActiveIndex + 1;
      for (let j = all ? 0 : searchActiveIndex; j < limit;) {
        const { block, field, from } = searchMatches[j]!;
        const original = paper.block(block).fields[field]!.text;
        let cursor = 0;
        const parts = [];
        while (j < limit) {
          const hit = searchMatches[j]!;
          if (hit.block !== block || hit.field !== field) break;
          parts.push(original.slice(cursor, hit.from), replacement);
          cursor = hit.to;
          j++;
        }
        const text = parts.join("") + original.slice(cursor);
        if (text !== original)
          updates.push({ point: { block, field, caret: from + replacement.length }, text });
      }
      return updates;
    },
    configure(query: string, options?: { caseSensitive?: boolean; wholeWord?: boolean }) {
      searchQuery = query;
      searchCaseSensitive = Boolean(options?.caseSensitive);
      searchWholeWord = Boolean(options?.wholeWord);
    },
    navigate(direction: 1 | -1) {
      if (!searchMatches.length) return;
      searchActiveIndex =
        (searchActiveIndex + direction + searchMatches.length) % searchMatches.length;
    },
    clear() {
      byBlock.clear();
      searchQuery = "";
      searchMatches = [];
      searchActiveIndex = 0;
    },
  };
}
