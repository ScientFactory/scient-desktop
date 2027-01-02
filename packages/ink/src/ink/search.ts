import type { InkDocument } from "@scientfactory/scientex/display";
import { GENERATED_SPACE, searchTexts } from "./searchText";

export interface InkSearchState {
  readonly query: string;
  readonly caseSensitive: boolean;
  readonly wholeWord: boolean;
  readonly activeIndex: number;
  readonly total: number;
}

// Around a space the page added, the source may hold its own: `one \\ two`.
// Typed spaces otherwise stay literal, so a double space can be found.
function searchPattern(query: string, caseSensitive: boolean, wholeWord: boolean) {
  const typed = `[^\\S${GENERATED_SPACE}]`;
  const literal = query
    .split(/(\s+)/u)
    .map((part) =>
      /^\s/u.test(part)
        ? `(?:${typed}*${GENERATED_SPACE}\\s*|${typed}{${part.length}})`
        : part.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"),
    )
    .join("");
  const word = "[\\p{L}\\p{M}\\p{N}_]";
  return new RegExp(
    wholeWord ? `(?<!${word})${literal}(?!${word})` : literal,
    caseSensitive ? "gu" : "giu",
  );
}

type Part = { field: number; from: number; to: number };
/** The first matched field, then any others the match continues into. */
type Match = Part & {
  block: number;
  rest: readonly Part[];
  /** Every matched character belongs to the one field, so it can be replaced there. */
  replaceable: boolean;
};

export function createSearch() {
  let searchQuery = "";
  let searchCaseSensitive = false;
  let searchWholeWord = false;

  let searchMatches: Match[] = [];
  const byBlock = new Map<number, Match[]>();
  let searchActiveIndex = 0;

  function matchesInBlock(i: number) {
    const active = searchMatches[searchActiveIndex];
    return (
      byBlock
        .get(i)
        ?.flatMap((m) =>
          [m, ...m.rest].map(({ field, from, to }) => ({ field, from, to, active: m === active })),
        ) ?? []
    );
  }

  function refresh(paper: InkDocument, preserveActive: boolean, changed?: number) {
    const oldTotal = searchMatches.length;
    const prev = preserveActive ? searchMatches[searchActiveIndex] : undefined;
    if (changed === undefined) byBlock.clear();
    else byBlock.delete(changed);
    const additions: Match[] = [];
    if (searchQuery) {
      const pattern = searchPattern(searchQuery, searchCaseSensitive, searchWholeWord);
      for (let i = changed ?? 0; i < (changed === undefined ? paper.length : changed + 1); i++) {
        const found: Match[] = [];
        for (const { text, fields } of searchTexts(paper.block(i))) {
          let next = 0;
          for (const { 0: value, index: from } of text.matchAll(pattern)) {
            const to = from + value.length;
            while (next < fields.length && fields[next]!.end <= from) next++;
            const parts: Part[] = [];
            for (let j = next; j < fields.length && fields[j]!.at < to; j++) {
              const { field, at, end } = fields[j]!;
              parts.push({ field, from: Math.max(from, at) - at, to: Math.min(to, end) - at });
            }
            // A generated character alone has no field to show or edit.
            const [first, ...rest] = parts;
            if (first)
              found.push({
                block: i,
                ...first,
                rest,
                replaceable: first.to - first.from === value.length,
              });
          }
        }
        if (!found.length) continue;
        found.sort((a, b) => a.field - b.field || a.from - b.from);
        byBlock.set(i, found);
        for (const match of found) additions.push(match);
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
    if (!prev || !searchMatches.length) {
      searchActiveIndex = 0;
    } else if (changed !== undefined && prev.block > changed) {
      // Earlier matches may have shifted the active match along the array.
      searchActiveIndex += searchMatches.length - oldTotal;
    } else if (changed === undefined || prev.block === changed) {
      const idx = searchMatches.findIndex(
        (m) => m.block === prev.block && m.field === prev.field && m.from >= prev.from,
      );
      searchActiveIndex = idx >= 0 ? idx : Math.min(searchActiveIndex, searchMatches.length - 1);
    } // An edit after the active block leaves its position unchanged.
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
    /** A match stays as it is when replacing it would cross or drop markup. */
    replacements(paper: InkDocument, replacement: string, all: boolean) {
      const updates = [];
      const active = searchMatches[searchActiveIndex];
      const hits = (all ? searchMatches : active ? [active] : []).filter((m) => m.replaceable);
      for (let j = 0; j < hits.length;) {
        const { block, field, from } = hits[j]!;
        const original = paper.block(block).fields[field]!.text;
        let cursor = 0;
        const parts = [];
        for (; hits[j]?.block === block && hits[j]!.field === field; j++) {
          parts.push(original.slice(cursor, hits[j]!.from), replacement);
          cursor = hits[j]!.to;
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
