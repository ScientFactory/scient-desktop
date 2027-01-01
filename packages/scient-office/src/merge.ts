import type {
  Outline,
  OutlineBlock,
  OutlineBox,
  OutlineComment,
  OutlineParagraph,
  OutlineRow,
  OutlineTable,
} from "./word/outline.ts";
import { valuesOf, wordsOf } from "./word/values.ts";

/** One change to a paragraph; places count the letters of its text. */
export type OfficeStep = (
  | {
      readonly op: "replace";
      readonly paragraph: string;
      readonly start: number;
      readonly end: number;
      readonly text: string;
    }
  | { readonly op: "delete"; readonly paragraph: string }
  | { readonly op: "style"; readonly paragraph: string; readonly style: string }
  | {
      readonly op: "insert";
      readonly paragraph: string;
      readonly at: "before" | "after";
      readonly text: ReadonlyArray<string>;
      readonly style?: string | undefined;
    }
) & {
  /** Makes it a suggestion of this person. */
  readonly suggestedBy?: string | undefined;
};

/** One place where the returned copy could not go in by itself. Mine stays in the document. */
export interface MergeConflict {
  readonly kind:
    | "same-words"
    | "they-deleted-i-changed"
    | "i-deleted-they-changed"
    /** Several equal paragraphs, and no telling which of them was changed. */
    | "not-certain"
    /** It belongs together with another change that could not go in. */
    | "moved"
    | "object-changed"
    | "citation-changed"
    | "structure-changed"
    | "table-changed"
    | "style-changed"
    | "format-changed"
    | "suggestion"
    | "comment"
    /** Another part of the file, such as its styles. */
    | "file-changed"
    | "refused";
  readonly story: string;
  readonly paraId?: string;
  readonly base: string;
  readonly mine: string;
  readonly theirs: string;
}

export interface MergeEdit {
  readonly step: OfficeStep;
  readonly story: string;
  readonly paraId: string;
  readonly base: string;
  readonly mine: string;
  readonly theirs: string;
}

export interface MergePlan {
  /** Edits that belong together: all of a group go in, or none. */
  readonly groups: ReadonlyArray<ReadonlyArray<MergeEdit>>;
  readonly conflicts: ReadonlyArray<MergeConflict>;
  /** Changes both sides already made alike. */
  readonly agreed: number;
}

export interface TextHunk {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}
/** A changed stretch, with all places the change may as well have been made at. */
interface Region extends TextHunk {
  /** Where the new words stand in the other text. */
  readonly from: number;
  readonly to: number;
}

const ATOM = "\uFFFC";
const MOST_PAIRS = 25_000_000;
/** Another program can write every place of a file anew. More than this are only counted. */
const MOST_PLACES = 20;

/** Pairs of equal items in order: the longest common subsequence, the first such one. */
export function commonPairs<T>(a: ReadonlyArray<T>, b: ReadonlyArray<T>): Array<[number, number]> {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  )
    tail += 1;
  const n = a.length - head - tail;
  const m = b.length - head - tail;
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < head; i += 1) pairs.push([i, i]);
  if (n > 0 && m > 0 && n * m <= MOST_PAIRS) {
    const width = m + 1;
    const length = new Uint32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i -= 1)
      for (let j = m - 1; j >= 0; j -= 1)
        length[i * width + j] =
          a[head + i] === b[head + j]
            ? length[(i + 1) * width + j + 1]! + 1
            : Math.max(length[(i + 1) * width + j]!, length[i * width + j + 1]!);
    for (let i = 0, j = 0; i < n && j < m;) {
      if (a[head + i] === b[head + j]) pairs.push([head + i++, head + j++]);
      else if (length[(i + 1) * width + j]! >= length[i * width + j + 1]!) i += 1;
      else j += 1;
    }
  }
  for (let i = tail; i > 0; i -= 1) pairs.push([a.length - i, b.length - i]);
  return pairs;
}

/** What turns one list of words into the other, apart from the words in `pairs`. */
function gapsOf(
  a: ReadonlyArray<string>,
  b: ReadonlyArray<string>,
  pairs: ReadonlyArray<readonly [number, number]>,
): Region[] {
  const regions: Region[] = [];
  let [at, from, i, j] = [0, 0, 0, 0];
  for (const [x, y] of [...pairs, [a.length, b.length] as const]) {
    const gone = a.slice(i, x).join("");
    const come = b.slice(j, y).join("");
    if (gone !== "" || come !== "")
      regions.push({
        start: at,
        end: at + gone.length,
        text: come,
        from,
        to: from + come.length,
      });
    at += gone.length + (a[x]?.length ?? 0);
    from += come.length + (b[y]?.length ?? 0);
    i = x + 1;
    j = y + 1;
  }
  return regions;
}
/** Changes one space apart read as one change. */
const joined = (regions: ReadonlyArray<Region>, text: string, other: string) =>
  regions.reduce<Region[]>((done, region) => {
    const last = done.at(-1);
    const between = last === undefined ? "" : text.slice(last.end, region.start);
    if (last !== undefined && between !== "" && between.trim() === "")
      done[done.length - 1] = {
        ...last,
        end: region.end,
        to: region.to,
        text: other.slice(last.from, region.to),
      };
    else done.push(region);
    return done;
  }, []);

/** What turns `from` into `to`, by whole words and numbers, as ranges of `from`. */
export function textHunks(from: string, to: string): TextHunk[] {
  const [a, b] = [wordsOf(from), wordsOf(to)];
  return joined(gapsOf(a, b, commonPairs(a, b)), from, to).map(({ start, end, text }) => {
    // The spaces beside a word that goes stay the ones they were: someone may write there.
    const old = from.slice(start, end);
    const most = Math.min(old.length, text.length);
    let [head, tail] = [0, 0];
    while (head < most && old[head] === text[head] && /\s/u.test(old[head]!)) head += 1;
    while (
      tail < most - head &&
      old.at(-1 - tail) === text.at(-1 - tail) &&
      /\s/u.test(old.at(-1 - tail)!)
    )
      tail += 1;
    return { start: start + head, end: end - tail, text: text.slice(head, text.length - tail) };
  });
}
/** The same by whole values, each as wide as the places it may as well have been made at. */
function regionsOf(from: string, to: string): Region[] {
  if (from === to) return [];
  const [a, b] = [valuesOf(from), valuesOf(to)];
  const last = commonPairs(a.toReversed(), b.toReversed()).map(
    ([i, j]) => `${a.length - 1 - i},${b.length - 1 - j}`,
  );
  const sure = new Set(last);
  const pairs = commonPairs(a, b).filter(([i, j]) => sure.has(`${i},${j}`));
  return joined(gapsOf(a, b, pairs), from, to);
}
const touches = (a: TextHunk, b: TextHunk) => a.start <= b.end && b.start <= a.end;

// ── which paragraph is which ─────────────────────────────────────────────────────────────

const wordSets = new Map<string, ReadonlySet<string>>();
function wordSet(text: string): ReadonlySet<string> {
  let words = wordSets.get(text);
  if (words === undefined) {
    if (wordSets.size > 50_000) wordSets.clear();
    words = new Set(text.toLowerCase().match(/[\p{L}\p{N}]{2,}|\p{N}/gu) ?? []);
    wordSets.set(text, words);
  }
  return words;
}
const sharedWords = (a: ReadonlySet<string>, b: ReadonlySet<string>) => {
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  return shared;
};
function similarity(a: string, b: string): number {
  if (a === b) return 1;
  const [x, y] = [wordSet(a), wordSet(b)];
  return x.size === 0 || y.size === 0 ? 0 : (2 * sharedWords(x, y)) / (x.size + y.size);
}

type Item = OutlineBlock | OutlineRow;
const boxName = (item: Item) => (item.kind === "box" ? `box ${item.name}` : item.kind);
/** What an item said before anyone's suggestions. */
const before = (item: Item) => (item.kind === "paragraph" ? item.before : item.text);

/** How sure it is that one item became the other: 1 when it is the same, 0 when it is not. */
function likeness(a: Item, b: Item): number {
  if (boxName(a) !== boxName(b)) return 0;
  if (a.text === b.text) return 1;
  if (a.text === before(b) || before(a) === b.text) return 0.98;
  if (a.kind === "row" && b.kind === "row") {
    const cells = Math.max(a.cells.length, b.cells.length);
    const same = a.cells.filter(({ text }, i) => text !== "" && text === b.cells[i]?.text).length;
    const label = a.cells[0]?.text !== "" && a.cells[0]?.text === b.cells[0]?.text ? 0.2 : 0;
    const like = 0.45 * (same / cells) + 0.45 * similarity(a.text, b.text) + label;
    return like >= 0.25 ? Math.min(like, 0.95) : 0;
  }
  const like = Math.max(similarity(a.text, b.text), similarity(a.text, before(b)));
  // Tables are few, so one that changed much is still more likely that one than another.
  if (a.kind !== "paragraph") return Math.max(like * 0.95, 0.05);
  return like >= 0.4 ? like * 0.95 : 0;
}

interface Alignment {
  /** For each item of the one list its place in the other, or null when it is gone. */
  readonly to: ReadonlyArray<number | null>;
  /** Items that may as well be at another place, as one of several equal ones. */
  readonly unsure: ReadonlySet<number>;
}

function align(a: ReadonlyArray<Item>, b: ReadonlyArray<Item>): Alignment {
  const to: Array<number | null> = a.map(() => null);
  const unsure = new Set<number>();
  // What is there once on both sides is the same one.
  const once = (items: ReadonlyArray<Item>) => {
    const places = new Map<string, number | null>();
    items.forEach((item, i) => {
      if (item.text.trim() === "") return;
      const name = `${boxName(item)} ${item.text}`;
      places.set(name, places.has(name) ? null : i);
    });
    return places;
  };
  const [ones, others] = [once(a), once(b)];
  const both = [...ones].flatMap(([name, i]): Array<[number, number]> => {
    const j = others.get(name);
    return i === null || j == null ? [] : [[i, j]];
  });
  for (const [i, j] of [...longestRise(both), [a.length, b.length] as const]
    .reduce<Array<readonly [number, number, number, number]>>((gaps, [i, j]) => {
      const last = gaps.at(-1);
      gaps.push([last === undefined ? 0 : last[2] + 1, last === undefined ? 0 : last[3] + 1, i, j]);
      return gaps;
    }, [])
    .map(([i, j, x, y]) => {
      if (x < a.length) to[x] = y;
      return [
        [i, x],
        [j, y],
      ] as const;
    }))
    alignGap(a, b, i, j, to, unsure);
  return { to, unsure };
}
/** The most of these pairs that keep their order on both sides. */
function longestRise(pairs: ReadonlyArray<[number, number]>): Array<[number, number]> {
  const best: number[] = [];
  const previous: number[] = [];
  pairs.forEach(([, j], at) => {
    let [low, high] = [0, best.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (pairs[best[middle]!]![1] < j) low = middle + 1;
      else high = middle;
    }
    previous[at] = low === 0 ? -1 : best[low - 1]!;
    best[low] = at;
  });
  const rise: Array<[number, number]> = [];
  for (let at = best.at(-1) ?? -1; at >= 0; at = previous[at]!) rise.unshift(pairs[at]!);
  return rise;
}
type Range = readonly [from: number, to: number];
function alignGap(
  a: ReadonlyArray<Item>,
  b: ReadonlyArray<Item>,
  [i0, i1]: Range,
  [j0, j1]: Range,
  to: Array<number | null>,
  unsure: Set<number>,
) {
  const [n, m] = [i1 - i0, j1 - j0];
  if (n === 0 || m === 0) return;
  if (n * m > 250_000) {
    for (const [i, j] of commonPairs(
      a.slice(i0, i1).map(({ text }) => text),
      b.slice(j0, j1).map(({ text }) => text),
    ))
      to[i0 + i] = j0 + j;
    for (let i = i0; i < i1; i += 1) unsure.add(i);
    return;
  }
  const width = m + 1;
  const like = new Float64Array(n * m);
  // The best that can be had before a place, and after it.
  const head = new Float64Array((n + 1) * width);
  const rest = new Float64Array((n + 1) * width);
  for (let r = 0; r < n; r += 1)
    for (let c = 0; c < m; c += 1) {
      const s = (like[r * m + c] = likeness(a[i0 + r]!, b[j0 + c]!));
      head[(r + 1) * width + c + 1] = Math.max(
        head[r * width + c + 1]!,
        head[(r + 1) * width + c]!,
        s > 0 ? head[r * width + c]! + s : 0,
      );
    }
  for (let r = n - 1; r >= 0; r -= 1)
    for (let c = m - 1; c >= 0; c -= 1) {
      const s = like[r * m + c]!;
      rest[r * width + c] = Math.max(
        rest[(r + 1) * width + c]!,
        rest[r * width + c + 1]!,
        s > 0 ? rest[(r + 1) * width + c + 1]! + s : 0,
      );
    }
  const best = rest[0]!;
  const isBest = (value: number) => Math.abs(value - best) < 1e-9;
  let next = 0;
  for (let r = 0; r < n; r += 1) {
    let choices = 0;
    let goes = false;
    for (let c = 0; c <= m; c += 1) {
      goes ||= isBest(head[r * width + c]! + rest[(r + 1) * width + c]!);
      if (c === m) break;
      const s = like[r * m + c]!;
      if (s === 0 || !isBest(head[r * width + c]! + s + rest[(r + 1) * width + c + 1]!)) continue;
      choices += 1;
      if (to[i0 + r] === null && c >= next) {
        // The first of the equal ways, all the way through.
        const kept = Math.abs(rest[r * width + next]! - (s + rest[(r + 1) * width + c + 1]!));
        if (kept < 1e-9) {
          to[i0 + r] = j0 + c;
          next = c + 1;
        }
      }
    }
    if (choices > 1 || (choices === 1 && goes)) unsure.add(i0 + r);
  }
  // One paragraph where one was is that one, written anew.
  let [i, j] = [i0, j0];
  for (let x = i0; x <= i1; x += 1) {
    const y = x === i1 ? j1 : to[x]!;
    if (y === null) continue;
    if (x - i === 1 && y - j === 1 && a[i]!.kind === "paragraph" && b[j]!.kind === "paragraph")
      to[i] = j;
    [i, j] = [x + 1, y + 1];
  }
}

// ── the merge ────────────────────────────────────────────────────────────────────────────

/** One change of theirs: what it does if it can go in, and what is said if it cannot. */
interface Change {
  readonly edits: MergeEdit[];
  readonly reports: MergeConflict[];
  blocked: boolean;
  /** The words it takes away and the ones it brings, to find out what was moved. */
  readonly lost: string;
  readonly come: string;
  /** The table it is in. */
  readonly scope: object | null;
}
interface Blocks {
  readonly base: ReadonlyArray<OutlineBlock>;
  readonly mine: ReadonlyArray<OutlineBlock>;
  readonly theirs: ReadonlyArray<OutlineBlock>;
}
const same = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  a.length === b.length && a.every((each, i) => each === b[i]);
const textsOf = (items: ReadonlyArray<Item>) => items.map(({ text }) => text).join("\n");
const shown = (code: string) =>
  code
    .replace(/<\/>|<(?:fldChar|instrText)[^>]*>/gu, "")
    .replace(/[<>]/gu, " ")
    .replace(/"((?:[^"\\]|\\.)*)"/gu, (quoted) => JSON.parse(quoted) as string)
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 300);

/**
 * Three-way merge of a returned copy. Their changes become edits on mine. Where both changed the
 * same place, where it is not certain what they changed, and where this cannot bring it over, mine
 * stays and theirs is reported: nothing they changed is left out silently.
 */
export function planMerge(base: Outline, mine: Outline, theirs: Outline): MergePlan {
  return new Merge(base, mine, theirs).plan();
}

class Merge {
  readonly #base: Outline;
  readonly #mine: Outline;
  readonly #theirs: Outline;
  readonly #changes: Change[] = [];
  readonly #conflicts: MergeConflict[] = [];
  #agreed = 0;
  readonly #aligned = new Map<object, Map<object, Alignment>>();
  /** Styles their program saved under another name. */
  #renamed: ReadonlyMap<string, ReadonlySet<string>> = new Map();
  #styleOf = ({ style }: OutlineParagraph) => style;
  #story = "";
  #scope: object | null = null;

  constructor(base: Outline, mine: Outline, theirs: Outline) {
    this.#base = base;
    this.#mine = mine;
    this.#theirs = theirs;
  }

  plan(): MergePlan {
    this.#findRenamed();
    for (const story of new Set([...this.#base.stories.keys(), ...this.#theirs.stories.keys()])) {
      this.#story = story;
      const b = this.#base.stories.get(story);
      const m = this.#mine.stories.get(story);
      const t = this.#theirs.stories.get(story);
      if (b !== undefined && m !== undefined && t !== undefined) this.#box(b, m, t);
      // Without a word in it, it is the same as not being there.
      else if ((b?.text ?? "") !== (t?.text ?? "") && (m?.text ?? "") !== (t?.text ?? ""))
        this.#report("structure-changed", b, m, t);
    }
    this.#story = "";
    this.#comments();
    this.#files();
    this.#link();
    return {
      groups: this.#groups(),
      conflicts: this.#counted(),
      agreed: this.#agreed,
    };
  }

  #align(a: ReadonlyArray<Item>, b: ReadonlyArray<Item>): Alignment {
    const known = this.#aligned.get(a) ?? new Map<object, Alignment>();
    this.#aligned.set(a, known);
    let found = known.get(b);
    if (found === undefined) known.set(b, (found = align(a, b)));
    return found;
  }

  // ── what is said ───────────────────────────────────────────────────────────────────────

  #conflict(
    kind: MergeConflict["kind"],
    base: string,
    mine: string,
    theirs: string,
    paraId?: string,
  ): MergeConflict {
    return {
      kind,
      story: this.#story,
      ...(paraId === undefined ? {} : { paraId }),
      base,
      mine,
      theirs,
    };
  }
  #report(
    kind: MergeConflict["kind"],
    b: { readonly text: string } | undefined,
    m: { readonly text: string } | undefined,
    t: { readonly text: string } | undefined,
  ) {
    const [base, my, their] = [b, m, t].map((each) => each?.text ?? "") as [string, string, string];
    const paraId = m !== undefined && "id" in m ? (m.id as string) : undefined;
    this.#change({
      reports: [this.#conflict(kind, base, my, their, paraId)],
      blocked: true,
      lost: base,
      come: their,
    });
  }
  #change(change: Partial<Change>) {
    this.#changes.push({
      edits: [],
      reports: [],
      blocked: false,
      lost: "",
      come: "",
      scope: this.#scope,
      ...change,
    });
  }
  /** Said beside whatever else happens to the place. */
  #say(kind: MergeConflict["kind"], base: string, mine: string, theirs: string, paraId?: string) {
    this.#conflicts.push(this.#conflict(kind, base, mine, theirs, paraId));
  }
  /** Reports, but not hundreds that only say that another program wrote the file. */
  #counted(): MergeConflict[] {
    this.#story = "";
    const seen = new Map<string, number>();
    const kept = this.#conflicts.filter(({ kind }) => {
      const count = (seen.get(kind) ?? 0) + 1;
      seen.set(kind, count);
      return !/^(?:format|object)-changed$/u.test(kind) || count <= MOST_PLACES;
    });
    const more = [...seen].flatMap(([kind, count]) =>
      /^(?:format|object)-changed$/u.test(kind) && count > MOST_PLACES
        ? [this.#conflict(kind as MergeConflict["kind"], "", "", `${count - MOST_PLACES} more`)]
        : [],
    );
    return [...kept, ...more];
  }

  // ── styles ─────────────────────────────────────────────────────────────────────────────

  /**
   * Another program may save every paragraph of one style under another style. That is not a
   * change to each of them, so it is reported once and mine keeps its styles.
   */
  #findRenamed() {
    const became = new Map<string, Map<string, number>>();
    const walk = (b: ReadonlyArray<OutlineBlock>, t: ReadonlyArray<OutlineBlock>) =>
      this.#align(b, t).to.forEach((place, index) => {
        if (place === null) return;
        const [was, now] = [b[index]!, t[place]!];
        if (was.kind === "paragraph" && now.kind === "paragraph") {
          const names = became.get(was.style) ?? new Map<string, number>();
          names.set(now.style, (names.get(now.style) ?? 0) + 1);
          became.set(was.style, names);
        } else if (was.kind === "box" && now.kind === "box") walk(was.blocks, now.blocks);
        else if (was.kind === "table" && now.kind === "table")
          this.#align(was.rows, now.rows).to.forEach((other, i) => {
            if (other === null) return;
            const [row, their] = [was.rows[i]!, now.rows[other]!];
            if (row.cells.length === their.cells.length)
              row.cells.forEach((cell, c) => walk(cell.blocks, their.cells[c]!.blocks));
          });
      });
    for (const [story, b] of this.#base.stories) {
      const t = this.#theirs.stories.get(story);
      if (t !== undefined) walk(b.blocks, t.blocks);
    }
    const renamed = new Map<string, Set<string>>();
    const oldName = new Map<string, string>();
    for (const [style, names] of became)
      for (const [name, count] of names) {
        const isNew = !this.#base.styles.has(`paragraph ${name}`);
        if (name === style || count === 1 || (names.size > 1 && !isNew)) continue;
        renamed.set(style, (renamed.get(style) ?? new Set()).add(name));
        if (!became.has(name)) oldName.set(name, style);
        this.#say("style-changed", style, style, name);
      }
    this.#renamed = renamed;
    this.#styleOf = ({ style }) => oldName.get(style) ?? style;
  }

  // ── paragraphs, tables and boxes in a row ──────────────────────────────────────────────

  #box(b: OutlineBox, m: OutlineBox, t: OutlineBox) {
    if (t.settings !== b.settings && t.settings !== m.settings)
      this.#say("format-changed", b.text.slice(0, 200), shown(m.settings), shown(t.settings));
    if (!same(b.others, t.others) && !same(m.others, t.others))
      this.#say(
        "object-changed",
        ...([b, m, t].map((x) => x.others.map(shown).join(" ")) as [string, string, string]),
      );
    this.#blocks({ base: b.blocks, mine: m.blocks, theirs: t.blocks });
  }

  /**
   * Places of the base where one of two equal paragraphs was changed on one side, and the other
   * side changed something there too. Which one it was cannot be told.
   */
  #doubtful(base: Blocks["base"], mine: Blocks["mine"], ours: Alignment, their: Alignment) {
    const doubtful = new Set<number>();
    const untouched = (
      at: Alignment,
      others: ReadonlyArray<OutlineBlock>,
      from: number,
      to: number,
    ) => {
      for (let i = from; i <= to; i += 1) {
        const place = at.to[i];
        if (place == null || at.unsure.has(i) || others[place]!.text !== base[i]!.text)
          return false;
      }
      const [first, last] = [at.to[from]!, at.to[to]!];
      if (last - first !== to - from) return false;
      const [above, below] = [
        from === 0 ? -1 : at.to[from - 1],
        to + 1 === base.length ? others.length : at.to[to + 1],
      ];
      return (above == null || above === first - 1) && (below == null || below === last + 1);
    };
    const look = (side: Alignment, other: Alignment, others: ReadonlyArray<OutlineBlock>) => {
      for (let from = 0; from < base.length; from += 1) {
        if (!side.unsure.has(from)) continue;
        let to = from;
        for (let i = from; i < base.length && (side.unsure.has(i) || side.to[i] === null); i += 1)
          if (side.unsure.has(i)) to = i;
        if (!untouched(other, others, from, to))
          for (let i = from; i <= to; i += 1) doubtful.add(i);
        from = to;
      }
    };
    look(their, ours, mine);
    return { doubtful, look };
  }

  #blocks({ base, mine, theirs }: Blocks) {
    const ours = this.#align(base, mine);
    const their = this.#align(base, theirs);
    const { doubtful, look } = this.#doubtful(base, mine, ours, their);
    look(ours, their, theirs);
    if (
      same(
        mine.map(({ text }) => text),
        theirs.map(({ text }) => text),
      )
    )
      doubtful.clear();
    const inBase = new Map(their.to.flatMap((t, b) => (t === null ? [] : [[t, b] as const])));
    const ofMine = new Set(ours.to.filter((place) => place !== null));
    const myOf = (b: number) => (ours.to[b] == null ? undefined : mine[ours.to[b]!]);

    // Each stretch between two of their paragraphs that were there before.
    let previous = -1;
    let fresh: OutlineBlock[] = [];
    for (let t = 0; t <= theirs.length; t += 1) {
      const known = t === theirs.length ? base.length : inBase.get(t);
      if (known === undefined) {
        fresh.push(theirs[t]!);
        continue;
      }
      const gone: number[] = [];
      for (let b = previous + 1; b < known; b += 1) gone.push(b);
      if (fresh.length > 0 || gone.length > 0)
        this.#stretch({ base, mine, gone, fresh, doubtful, myOf, ofMine, ours, previous, known });
      if (t < theirs.length) this.#pair(base[known]!, myOf(known), theirs[t]!, doubtful.has(known));
      previous = known;
      fresh = [];
    }
  }

  #stretch(at: {
    readonly base: Blocks["base"];
    readonly mine: Blocks["mine"];
    readonly gone: ReadonlyArray<number>;
    readonly fresh: ReadonlyArray<OutlineBlock>;
    readonly doubtful: ReadonlySet<number>;
    readonly myOf: (b: number) => OutlineBlock | undefined;
    readonly ofMine: ReadonlySet<number>;
    readonly ours: Alignment;
    readonly previous: number;
    readonly known: number;
  }) {
    const { base, mine, gone, fresh, doubtful, myOf, ofMine, ours, previous, known } = at;
    let low = -1;
    for (let b = previous; b >= 0 && low < 0; b -= 1) low = ours.to[b] ?? -1;
    let high = mine.length;
    for (let b = known; b < base.length && high === mine.length; b += 1)
      high = ours.to[b] ?? mine.length;
    // What I added here too.
    const own: number[] = [];
    for (let m = low + 1; m < high; m += 1) if (!ofMine.has(m)) own.push(m);
    const alike = commonPairs(
      own.map((m) => `${boxName(mine[m]!)} ${mine[m]!.text}`),
      fresh.map((block) => `${boxName(block)} ${block.text}`),
    );
    this.#agreed += alike.length;
    const known2 = new Map(alike.map(([m, t]) => [t, own[m]!]));
    const news = fresh.flatMap((block, i) => (known2.has(i) ? [] : [{ block, i }]));

    const states = gone.map((b) => {
      const my = myOf(b);
      if (doubtful.has(b)) return "not-certain" as const;
      if (my === undefined) return "gone" as const;
      if (my.kind !== "paragraph") return "structure-changed" as const;
      return my.text === base[b]!.text ? ("same" as const) : ("they-deleted-i-changed" as const);
    });
    const goneText = textsOf(gone.map((b) => base[b]!));
    const myText = () =>
      textsOf([
        ...gone.flatMap((b) => myOf(b) ?? []),
        ...own.filter((m) => !alike.some(([i]) => own[i] === m)).map((m) => mine[m]!),
      ]);

    if (news.length === 0) {
      gone.forEach((b, i) => {
        const [state, was, my] = [states[i]!, base[b]!, myOf(b)];
        if (state === "gone") this.#agreed += 1;
        else if (state !== "same") this.#report(state, was, my, undefined);
        else this.#change({ edits: [this.#deletion(my as OutlineParagraph)], lost: was.text });
      });
      return;
    }
    const around = [previous, known].filter((b) => b >= 0 && b < base.length);
    const reason =
      states.find((state) => state !== "same" && state !== "gone") ??
      (news.some(({ block }) => block.kind !== "paragraph")
        ? "structure-changed"
        : news.some(({ block }) => (block as OutlineParagraph).objects.length > 0)
          ? "object-changed"
          : states.includes("gone")
            ? own.length > 0
              ? "same-words"
              : "i-deleted-they-changed"
            : around.some((b) => doubtful.has(b))
              ? "not-certain"
              : around.length > 0 && around.every((b) => myOf(b) === undefined)
                ? "i-deleted-they-changed"
                : null);
    const newText = textsOf(news.map(({ block }) => block));
    const edits: MergeEdit[] = [];
    if (reason === null) {
      for (const { block, i } of news) {
        const paragraph = block as OutlineParagraph;
        // After what I added here, unless one that is in both comes next.
        const next = alike.find(([, t]) => t > i);
        const place = (next === undefined ? high : own[next[0]]!) - 1;
        const [above, below] = [mine[place], mine[place + 1]];
        const [anchor, where] =
          above?.kind === "paragraph"
            ? [above, "after" as const]
            : below?.kind === "paragraph"
              ? [below, "before" as const]
              : [null, null];
        const suggestedBy = paragraph.by.length === 0 ? null : paragraph.by[0]!;
        const oneHand = paragraph.by.every((each) => each === suggestedBy);
        if (anchor === null || !oneHand || paragraph.struck.length > 0) {
          this.#report(
            anchor === null ? "structure-changed" : "suggestion",
            { text: goneText },
            undefined,
            {
              text: newText,
            },
          );
          return;
        }
        this.#sayFormat(paragraph, anchor.id);
        const style = this.#styleOf(paragraph);
        const last = edits.at(-1);
        const step = last?.step.op === "insert" ? last.step : undefined;
        if (
          step?.paragraph === anchor.id &&
          step.at === where &&
          step.style === style &&
          (step.suggestedBy ?? null) === suggestedBy
        )
          edits[edits.length - 1] = {
            ...last!,
            theirs: `${last!.theirs}\n${paragraph.text}`,
            step: { ...step, text: [...step.text, paragraph.text] },
          };
        else
          edits.push({
            story: this.#story,
            paraId: anchor.id,
            base: "",
            mine: "",
            theirs: paragraph.text,
            step: {
              op: "insert",
              paragraph: anchor.id,
              at: where,
              text: [paragraph.text],
              style,
              ...(suggestedBy === null ? {} : { suggestedBy }),
            },
          });
      }
      edits.push(...gone.map((b) => this.#deletion(myOf(b) as OutlineParagraph)));
      this.#change({ edits, lost: goneText, come: newText });
    } else {
      const my = gone.map(myOf).find((block) => block?.kind === "paragraph");
      const { id } = (my ?? {}) as Partial<OutlineParagraph>;
      this.#change({
        reports: [this.#conflict(reason, goneText, myText(), newText, id)],
        blocked: true,
        lost: goneText,
        come: newText,
      });
    }
  }
  #deletion = ({ id, text }: OutlineParagraph): MergeEdit => ({
    story: this.#story,
    paraId: id,
    base: text,
    mine: text,
    theirs: "",
    step: { op: "delete", paragraph: id },
  });

  // ── one that both have ─────────────────────────────────────────────────────────────────

  #pair(b: OutlineBlock, m: OutlineBlock | undefined, t: OutlineBlock, doubtful: boolean) {
    if (doubtful) {
      if (t.text !== b.text && t.text !== m?.text) this.#report("not-certain", b, m, t);
      return;
    }
    if (m === undefined) {
      if (t.text !== b.text) this.#report("i-deleted-they-changed", b, m, t);
    } else if (b.kind === "paragraph" && m.kind === "paragraph" && t.kind === "paragraph")
      this.#paragraph(b, m, t);
    else if (b.kind === "box" && m.kind === "box" && t.kind === "box") this.#box(b, m, t);
    else if (b.kind === "table" && m.kind === "table" && t.kind === "table") this.#table(b, m, t);
    else this.#report("structure-changed", b, m, t);
  }

  #table(b: OutlineTable, m: OutlineTable, t: OutlineTable) {
    const outer = this.#scope;
    this.#scope = b;
    const their = this.#align(b.rows, t.rows);
    const ours = this.#align(b.rows, m.rows);
    if (this.#shifted(b, t, their) || this.#shifted(b, m, ours)) {
      if (b.text !== t.text && m.text !== t.text) this.#report("table-changed", b, m, t);
      this.#scope = outer;
      return;
    }
    if (t.settings !== b.settings && t.settings !== m.settings)
      this.#say("format-changed", b.text.slice(0, 200), shown(m.settings), shown(t.settings));
    const mineNew = m.rows.filter((_, i) => !ours.to.includes(i)).map(({ text }) => text);
    const equal = m.text === t.text;
    t.rows.forEach((row, i) => {
      if (their.to.includes(i) || equal) return;
      const at = mineNew.indexOf(row.text);
      if (at < 0) this.#report("table-changed", undefined, undefined, row);
      else {
        mineNew.splice(at, 1);
        this.#agreed += 1;
      }
    });
    b.rows.forEach((row, i) => {
      const [mi, ti] = [ours.to[i]!, their.to[i]!];
      const [my, other] = [
        mi === null ? undefined : m.rows[mi],
        ti === null ? undefined : t.rows[ti],
      ];
      if (my?.text === other?.text && other === undefined) return void (this.#agreed += 1);
      if (other === undefined || my === undefined) {
        if (other?.text !== row.text) this.#report("table-changed", row, my, other);
        return;
      }
      const unsure = their.unsure.has(i) || ours.unsure.has(i);
      // Of two equal rows, one was changed by them and one by me.
      if (unsure && other.text !== my.text && other.text !== row.text && my.text !== row.text)
        return this.#report("not-certain", row, my, other);
      const cells = row.cells.length;
      if (my.cells.length !== cells || other.cells.length !== cells) {
        // Which of its cells is which cannot be told once some were joined or split.
        if (other.text !== row.text && other.text !== my.text)
          this.#report("table-changed", row, my, other);
        return;
      }
      if (other.settings !== row.settings && other.settings !== my.settings)
        this.#say("format-changed", row.text, shown(my.settings), shown(other.settings));
      row.cells.forEach((cell, c) => this.#box(cell, my.cells[c]!, other.cells[c]!));
    });
    this.#scope = outer;
  }
  /** Whether columns came, went or changed places, so that a cell is no longer the same cell. */
  #shifted(b: OutlineTable, other: OutlineTable, { to }: Alignment): boolean {
    const pairs = b.rows.flatMap((row, i) =>
      to[i] == null ? [] : [[row.cells, other.rows[to[i]!]!.cells] as const],
    );
    if (pairs.filter(([x, y]) => x.length !== y.length).length * 2 > pairs.length) return true;
    const width = Math.max(0, ...pairs.map(([x]) => x.length));
    const equal = (c: number, d: number) =>
      pairs.filter(([x, y]) => (x[c]?.text ?? "") !== "" && x[c]!.text === y[d]?.text).length;
    for (let c = 0; c < width; c += 1) {
      const own = equal(c, c);
      for (let d = 0; d < width; d += 1) if (d !== c && equal(c, d) > own) return true;
    }
    return false;
  }

  // ── words ──────────────────────────────────────────────────────────────────────────────

  #paragraph(b: OutlineParagraph, m: OutlineParagraph, t: OutlineParagraph) {
    const style = this.#styleOf(t);
    if (style !== b.style && style !== m.style && !this.#renamed.get(b.style)?.has(t.style)) {
      if (m.style !== b.style) this.#say("style-changed", b.style, m.style, style, m.id);
      else
        this.#change({
          edits: [
            {
              story: this.#story,
              paraId: m.id,
              base: b.style,
              mine: m.style,
              theirs: style,
              step: { op: "style", paragraph: m.id, style },
            },
          ],
        });
    }
    if (t.settings !== b.settings && t.settings !== m.settings)
      this.#say("format-changed", b.text, shown(m.settings), shown(t.settings), m.id);

    const regions = regionsOf(b.text, t.text);
    const objects = !same(b.objects, t.objects) && !same(m.objects, t.objects);
    if (objects) {
      const changed = [
        ...b.objects.filter((each) => !t.objects.includes(each)),
        ...t.objects.filter((each) => !b.objects.includes(each)),
      ];
      const isCitation = changed.some((each) => /<(?:instrText|fldSimple)/u.test(each));
      const codes = ({ objects, text }: OutlineParagraph) =>
        objects
          .map(shown)
          .filter((each) => each !== "")
          .join(" ") || text;
      this.#say(
        isCitation ? "citation-changed" : "object-changed",
        codes(b),
        codes(m),
        codes(t),
        m.id,
      );
    }
    const mine = regionsOf(b.text, m.text);
    this.#regions(b, m, t, regions, mine, objects);
    this.#looks(b, m, t, regions);
    // Suggestions that change no words of the text as it reads, such as one they accepted.
    const marks = (of: OutlineParagraph, inside: ReadonlyArray<readonly [number, number]>) => {
      const isIn = (at: number) => inside.some(([from, to]) => from <= at && at <= to);
      return [
        ...of.by.flatMap((by, i) => (by === null || isIn(i) ? [] : [`${by} + ${of.text[i]}`])),
        ...of.struck.flatMap(({ at, text, by }) => (isIn(at) ? [] : [`${by} - ${text}`])),
      ];
    };
    const theirMarks = marks(
      t,
      regions.map(({ from, to }) => [from, to] as const),
    );
    if (
      !same(
        theirMarks,
        marks(
          b,
          regions.map(({ start, end }) => [start, end] as const),
        ),
      ) &&
      !(m.text === t.text && same(marks(m, []), marks(t, [])))
    )
      this.#say("suggestion", b.text, m.text, this.#marked(t), m.id);
  }
  /** Their text, with who suggested what. */
  #marked = ({ text, by, struck }: OutlineParagraph) =>
    [
      ...new Set([...by, ...struck.map((each) => each.by)].filter((each) => each !== null)),
      struck.map((each) => each.text).join(" "),
      text,
    ].join(" · ");

  #regions(
    b: OutlineParagraph,
    m: OutlineParagraph,
    t: OutlineParagraph,
    regions: ReadonlyArray<Region>,
    mine: ReadonlyArray<Region>,
    objects: boolean,
  ) {
    const wanted: Array<{ region: Region; by: string | null }> = [];
    for (const region of regions) {
      const was = b.text.slice(region.start, region.end);
      const report = (kind: MergeConflict["kind"]) => {
        const my = mine.filter((own) => touches(own, region)).map(({ text }) => text);
        this.#change({
          reports: [
            this.#conflict(kind, was, my.length > 0 ? my.join(" … ") : was, region.text, m.id),
          ],
          blocked: true,
          lost: was,
          come: region.text,
        });
      };
      if (
        mine.some(
          (own) => own.start === region.start && own.end === region.end && own.text === region.text,
        )
      ) {
        this.#agreed += 1;
        continue;
      }
      if (mine.some((own) => touches(own, region))) {
        report("same-words");
        continue;
      }
      // What a citation shows belongs to the citation.
      const shows =
        b.within.has(region.start) && (region.end > region.start || b.within.has(region.start - 1));
      const isObject = was.includes(ATOM) || region.text.includes(ATOM);
      if (isObject || shows || [...was].some((_, i) => b.within.has(region.start + i))) {
        if (!objects) report(isObject ? "object-changed" : "citation-changed");
        else this.#change({ blocked: true, lost: was, come: region.text });
        continue;
      }
      const by = this.#suggested(t, region, was);
      if (by === undefined) report("suggestion");
      else wanted.push({ region, by });
    }
    if (wanted.length === 0) return;
    // As my text would read: a value of theirs that runs into my words is another value.
    const all = [...mine, ...wanted.map(({ region }) => region)].toSorted(
      (x, y) => x.start - y.start,
    );
    let text = "";
    let at = 0;
    const places = new Map<Region, readonly [number, number]>();
    for (const region of all) {
      text += b.text.slice(at, region.start);
      places.set(region, [text.length, text.length + region.text.length]);
      text += region.text;
      at = region.end;
    }
    text += b.text.slice(at);
    const edges = (of: string) => {
      const found = new Set([0]);
      let end = 0;
      for (const value of valuesOf(of)) found.add((end += value.length));
      return found;
    };
    const [mineEdges, theirEdges] = [edges(text), edges(t.text)];
    for (const { region, by } of wanted) {
      const was = b.text.slice(region.start, region.end);
      const [from, to] = places.get(region)!;
      const parted =
        (theirEdges.has(region.from) && !mineEdges.has(from)) ||
        (theirEdges.has(region.to) && !mineEdges.has(to));
      if (parted) {
        this.#change({
          reports: [this.#conflict("same-words", was, m.text, region.text, m.id)],
          blocked: true,
          lost: was,
          come: region.text,
        });
        continue;
      }
      const shift = mine
        .filter((own) => own.end <= region.start)
        .reduce((sum, own) => sum + own.text.length - (own.end - own.start), 0);
      this.#change({
        lost: was,
        come: region.text,
        edits: textHunks(was, region.text).map((hunk) => ({
          story: this.#story,
          paraId: m.id,
          base: was,
          mine: was,
          theirs: region.text,
          step: {
            op: "replace",
            paragraph: m.id,
            start: region.start + shift + hunk.start,
            end: region.start + shift + hunk.end,
            text: hunk.text,
            ...(by === null ? {} : { suggestedBy: by }),
          },
        })),
      });
    }
  }
  /** Who suggested a change, null if it was simply made, and undefined if it is some of each. */
  #suggested(t: OutlineParagraph, { from, to }: Region, was: string): string | null | undefined {
    const hands = new Set<string | null>();
    let old = "";
    const struck = t.struck.filter(({ at }) => from <= at && at <= to);
    let next = 0;
    for (let i = from; i <= to; i += 1) {
      for (; struck[next]?.at === i; next += 1) {
        old += struck[next]!.text;
        hands.add(struck[next]!.by);
      }
      if (i === to) break;
      const by = t.by[i]!;
      if (by === null) old += t.text[i];
      else hands.add(by);
    }
    if (hands.size === 0) return null;
    return hands.size === 1 && old === was ? [...hands][0]! : undefined;
  }

  // ── what only looks different ──────────────────────────────────────────────────────────

  #looks(
    b: OutlineParagraph,
    m: OutlineParagraph,
    t: OutlineParagraph,
    regions: ReadonlyArray<Region>,
  ) {
    if (m.text === t.text && same(m.looks, t.looks)) return;
    const found: string[] = [];
    let run = "";
    const flush = () => {
      if (run !== "") found.push(run);
      run = "";
    };
    let [i, j] = [0, 0];
    for (const { start, end, from, to } of [
      ...regions,
      { start: b.text.length, end: b.text.length, from: t.text.length, to: t.text.length },
    ]) {
      for (; i < start; i += 1, j += 1)
        if (b.looks[i] !== t.looks[j]) run += t.text[j];
        else flush();
      flush();
      // New words take the look of what they replace, or of what they follow.
      const usual = b.looks[start === end ? Math.max(0, start - 1) : start] ?? "";
      for (; j < to; j += 1)
        if (t.looks[j] !== usual && t.text[j] !== ATOM) run += t.text[j];
        else flush();
      flush();
      [i, j] = [end, Math.max(to, from)];
    }
    if (found.length > 0) this.#say("format-changed", b.text, m.text, found.join(" … "), m.id);
  }
  /** A new paragraph comes with its words and style only. */
  #sayFormat({ settings, looks, text }: OutlineParagraph, paraId: string) {
    if (settings !== "" || looks.some((look) => look !== ""))
      this.#say("format-changed", "", "", text, paraId);
  }

  // ── the rest of the file ───────────────────────────────────────────────────────────────

  #comments() {
    const line = ({ author, text }: OutlineComment) => `${author}: ${text}`;
    const all = (c: OutlineComment) => `${line(c)}\n${c.quote}\n${c.state}`;
    const [b, m, t] = [this.#base, this.#mine, this.#theirs].map(({ comments }) => comments) as [
      ReadonlyArray<OutlineComment>,
      ReadonlyArray<OutlineComment>,
      ReadonlyArray<OutlineComment>,
    ];
    const left = b.slice();
    for (const comment of t) {
      const at =
        [all, line].map((by) => left.findIndex((c) => by(c) === by(comment))).find((i) => i >= 0) ??
        -1;
      const was = at < 0 ? undefined : left.splice(at, 1)[0]!;
      if (was !== undefined && all(was) === all(comment)) continue;
      if (m.some((own) => all(own) === all(comment))) this.#agreed += 1;
      else {
        const state = comment.state === (was?.state ?? "") ? "" : ` (${comment.state || "open"})`;
        this.#say("comment", was?.quote ?? "", comment.quote, line(comment) + state);
      }
    }
    for (const gone of left)
      if (m.some((own) => line(own) === line(gone)))
        this.#say("comment", line(gone), line(gone), "");
      else this.#agreed += 1;
  }
  #files() {
    const [b, m, t] = [this.#base, this.#mine, this.#theirs];
    for (const name of new Set([...b.parts.keys(), ...t.parts.keys()])) {
      const [was, own, now] = [b, m, t].map(({ parts }) => parts.get(name) ?? "") as [
        string,
        string,
        string,
      ];
      if (was === now || own === now) continue;
      let at = 0;
      while (was[at] === now[at]) at += 1;
      const near = (text: string) => shownPlace(text, at);
      this.#say("file-changed", `${name} ${near(was)}`, near(own), near(now));
    }
    const restyled = [...t.styles].flatMap(([name, look]) => {
      const was = b.styles.get(name);
      return was === undefined || was === look || m.styles.get(name) === look ? [] : [name];
    });
    if (restyled.length > 0) this.#say("file-changed", "styles", "", restyled.join(", "));
    const isNew = [...t.pictures].filter((each) => !b.pictures.has(each) && !m.pictures.has(each));
    const isGone = [...b.pictures].filter((each) => !t.pictures.has(each) && m.pictures.has(each));
    const told = this.#conflicts.some(({ kind }) => kind === "object-changed");
    if (!told && isNew.length + isGone.length > 0)
      this.#say("file-changed", `${isGone.length} pictures`, "", `${isNew.length} new pictures`);
  }

  // ── what belongs together ──────────────────────────────────────────────────────────────

  #together: number[] = [];
  #rootOf(i: number): number {
    const up = this.#together[i]!;
    return up === i ? i : (this.#together[i] = this.#rootOf(up));
  }
  /**
   * Words taken away in one place and put in at another were moved, split off or joined on. If one
   * half cannot go in, neither can the other, or the words would be there twice or not at all.
   */
  #link() {
    const changes = this.#changes;
    this.#together = changes.map((_, i) => i);
    const tidy = (text: string) => text.replace(/\s+/gu, " ").trim();
    const byText = new Map<string, number[]>();
    const byWord = new Map<string, number[]>();
    changes.forEach(({ come }, i) => {
      const text = tidy(come);
      if (text === "") return;
      byText.set(text, [...(byText.get(text) ?? []), i]);
      for (const word of wordSet(come)) byWord.set(word, [...(byWord.get(word) ?? []), i]);
    });
    changes.forEach(({ lost, scope }, i) => {
      const text = tidy(lost);
      if (text === "") return;
      const join = (j: number) => {
        if (i !== j) this.#together[this.#rootOf(i)] = this.#rootOf(j);
      };
      // One short word or number says little, unless it is in the same table.
      for (const j of byText.get(text) ?? [])
        if (text.includes(" ") || (scope !== null && scope === changes[j]!.scope)) join(j);
      const words = wordSet(lost);
      const counts = new Map<number, number>();
      for (const word of words)
        for (const j of byWord.get(word) ?? []) counts.set(j, (counts.get(j) ?? 0) + 1);
      for (const [j, shared] of counts)
        if (shared >= 3 && shared / Math.min(words.size, wordSet(changes[j]!.come).size) >= 0.6)
          join(j);
    });
    const blocked = new Set(changes.flatMap((c, i) => (c.blocked ? [this.#rootOf(i)] : [])));
    changes.forEach((change, i) => {
      if (change.blocked) this.#conflicts.push(...change.reports);
      else if (blocked.has(this.#rootOf(i))) {
        change.blocked = true;
        this.#conflicts.push(
          ...change.edits.map(({ story, paraId, base, mine, theirs }) => ({
            kind: "moved" as const,
            story,
            paraId,
            base,
            mine,
            theirs,
          })),
        );
      }
    });
  }
  #groups(): MergeEdit[][] {
    const groups = new Map<number, MergeEdit[]>();
    this.#changes.forEach(({ blocked, edits }, i) => {
      if (blocked || edits.length === 0) return;
      const root = this.#rootOf(i);
      groups.set(root, [...(groups.get(root) ?? []), ...edits]);
    });
    return [...groups.values()];
  }
}
const shownPlace = (text: string, at: number) =>
  text.slice(Math.max(0, text.lastIndexOf("<", at)), at + 80).slice(0, 200);
