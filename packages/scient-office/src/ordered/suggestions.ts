import { commonPairs } from "../merge.ts";
import { attributeOf } from "../word/props.ts";
import { isText, type WordElement, type WordNode, type WordPackage } from "../word/tree.ts";
import type { Changed } from "./back.ts";
import { type Effect, refuse } from "./change.ts";
import { controlReview } from "./controlReview.ts";

/** What one person proposes in one spot: text that goes, text that comes, or one for the other. */
export interface Suggestion {
  readonly author: string;
  readonly goes: ReadonlyArray<WordElement>;
  readonly comes: ReadonlyArray<WordElement>;
  /** Someone else's, of which this one changes the text. Without that one it says nothing. */
  readonly on: Suggestion | null;
}
type Draft = { -readonly [K in keyof Suggestion]: Suggestion[K] } & {
  goes: WordElement[];
  comes: WordElement[];
};

/** Marks nobody sees as a letter. */
const UNSEEN = /^(?:commentR|bookmark|move\w+Range|customXml\w+Range|perm|proofErr|lastRendered)/u;
/** What makes text a field. One reads only what comes of it. */
const FIELD = /^(?:fldChar|instrText|delInstrText)$/u;
/** What only holds letters. Without any it is nothing, though it can stay behind between two words. */
const HOLDER = /^(?:r|t|delText|hyperlink|smartTag|sdt|sdtContent|customXml|moveFrom|moveTo)$/u;
const THING = "\ufffc";
/** Something in the text that is no letter, such as a picture or a tab. */
const isThing = (node: WordElement) => node.children.length === 0 && !HOLDER.test(node.localName);
const nameOf = (node: WordNode | undefined) =>
  node === undefined || isText(node) ? "" : node.localName;
const isGone = (node: WordNode) => nameOf(node) === "del";
const isNew = (node: WordNode) => nameOf(node) === "ins";
const authorOf = (node: WordElement) => attributeOf(node, "author") ?? "";

/** One letter of a paragraph, and the suggestions around it, the outermost first. */
interface Letter {
  readonly char: string;
  readonly around: ReadonlyArray<WordElement>;
}
function lettersOf(root: WordElement): Letter[] {
  const row: Letter[] = [];
  const go = (node: WordNode, around: ReadonlyArray<WordElement>) => {
    if (isText(node)) {
      for (let at = 0; at < node.value.length; at += 1) row.push({ char: node.value[at]!, around });
      return;
    }
    if (/Pr$/u.test(node.localName) || UNSEEN.test(node.localName)) return;
    if (FIELD.test(node.localName)) return;
    const isOne = isGone(node) || isNew(node);
    if (isThing(node) && !isOne) row.push({ char: THING, around });
    for (const child of node.children) go(child, isOne ? [...around, node] : around);
  };
  go(root, []);
  return row;
}
export const textOf = (nodes: ReadonlyArray<WordElement>) =>
  nodes
    .flatMap(lettersOf)
    .map(({ char }) => char)
    .join("");
const isWord = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}]/u.test(char);
/** Whether two letters beside each other are one word or number. */
const joins = (a: string | undefined, b: string | undefined) =>
  (isWord(a) || /^[-+.,\u2212]$/u.test(a ?? "")) && (isWord(b) || /^[.,%]$/u.test(b ?? ""));

/** Whether letters right after a suggestion are one word or number with either half of it. */
const meets = ({ goes, comes }: Suggestion, letters: string) =>
  [goes, comes].some((half) => joins(textOf(half).at(-1), letters[0]));

const inside = (node: WordNode, is: (node: WordNode) => boolean): WordElement[] =>
  isText(node)
    ? []
    : node.children.flatMap((child) => (is(child) ? [child as WordElement] : inside(child, is)));

/**
 * The suggestions in a paragraph. A replacement is text that goes with the new text right after
 * it, by the same author, or right before it in the same word or number; files say no more about
 * it than that.
 */
export function suggestionsIn(paragraph: WordElement): Suggestion[] {
  const all: Draft[] = [];
  /** Those that stand together without a letter in between, in their order. */
  let chain: Draft[] = [];
  /** What the next piece stands against: the last one, and those inside that. */
  let ends: Draft[] = [];
  const last = (author: string) => chain.findLast((each) => each.author === author);
  const start = (author: string): Draft => {
    const made: Draft = { author, goes: [], comes: [], on: null };
    all.push(made);
    chain.push(made);
    return made;
  };
  const go = (node: WordNode) => {
    if (isText(node) || UNSEEN.test(node.localName) || /Pr$/u.test(node.localName)) {
      if (isText(node) && node.value !== "") chain = ends = [];
      return;
    }
    if (!isGone(node) && !isNew(node)) {
      if (isThing(node)) chain = ends = [];
      else node.children.forEach(go);
      return;
    }
    const author = authorOf(node);
    const letters = textOf([node]);
    const before = ends[0];
    // Someone else's piece can stand in the middle of it.
    const number = attributeOf(node, "id");
    const isPart = (each: Draft) =>
      [...each.goes, ...each.comes].some((piece) => attributeOf(piece, "id") === number);
    let mine =
      ends.find((each) => each.author === author) ??
      chain.findLast((each) => each.author === author && isPart(each));
    if (isGone(node)) {
      if (mine === undefined || (mine.comes.length > 0 && !meets(mine, letters)))
        mine = start(author);
      mine.goes.push(node);
      ends = [mine];
    } else {
      mine ??= start(author);
      mine.comes.push(node);
      ends = [mine];
      for (const cut of inside(node, isGone)) {
        const other = authorOf(cut);
        if (other === author) continue;
        const theirs = last(other) ?? start(other);
        theirs.goes.push(cut);
        theirs.on ??= mine;
        ends.push(theirs);
      }
    }
    if (before !== undefined && before !== mine && before.on !== mine && mine.on === null)
      if (meets(before, letters)) mine.on = before;
  };
  paragraph.children.forEach(go);
  return all;
}

type Verdict = "yes" | "no";
const nodesIn = (node: WordNode, found = new Map<string, WordNode>()) => {
  found.set(node.id, node);
  if (!isText(node)) for (const child of node.children) nodesIn(child, found);
  return found;
};
const partsOf = ({ goes, comes }: Suggestion) => [...goes, ...comes];

/** What makes a piece in a file the same one: its kind, number and author. */
const pieceOf = (node: WordElement) =>
  `${nameOf(node)} ${attributeOf(node, "id")} ${authorOf(node)}`;

/** What a yes or no names: the number and author of a piece. */
const numberOf = (node: WordElement) => `${attributeOf(node, "id")} ${authorOf(node)}`;
type Said = readonly [string, string];
/** Letters with what is suggested about them. */
const sayOf = (row: ReadonlyArray<Letter>) =>
  row.map(({ char, around }) => [char, ...around.map(pieceOf)].join(" ")).join("\n");
/** Where the word ends that goes on from here without a blank. */
function reach(row: ReadonlyArray<Letter>, from: number, step: 1 | -1): number {
  let at = from;
  while (row[at + step] !== undefined && !/[\s\ufffc]/u.test(row[at + step]!.char)) at += step;
  return at;
}
const WHOLE = /^(?:ins|del|moveFrom|moveTo|cellIns|cellDel|cellMerge)$/u;
/** The marks that say a row, a cell or the end of a paragraph is suggested. */
const marksIn = (node: WordElement): WordElement[] =>
  node.children.flatMap((child) =>
    isText(child) || !/^(?:[pr]|t[rc])Pr$/u.test(child.localName)
      ? []
      : [...child.children, ...marksIn(child)].filter(
          (each): each is WordElement => !isText(each) && WHOLE.test(each.localName),
        ),
  );
const saidBy = new WeakMap<WordNode, ReadonlyArray<Said>>();
function saidIn(node: WordNode): ReadonlyArray<Said> {
  if (isText(node)) return [];
  const known = saidBy.get(node);
  if (known !== undefined) return known;
  const said: Said[] = node.children.flatMap((child) => [...saidIn(child)]);
  if (node.localName === "tr" || node.localName === "tc")
    for (const mark of marksIn(node)) said.push([numberOf(mark), sayOf(lettersOf(node))]);
  node.children.forEach((child, at) => {
    if (nameOf(child) !== "p") return;
    // Without the end of a paragraph its last word stands against the first of the next one.
    for (const mark of marksIn(child as WordElement)) {
      const next = node.children[at + 1];
      const [own, after] = [child, next].map((each) =>
        nameOf(each) === "p" ? lettersOf(each as WordElement) : [],
      );
      const words = [
        own!.slice(reach(own!, own!.length, -1)),
        after!.slice(0, reach(after!, -1, 1) + 1),
      ];
      said.push([numberOf(mark), words.map(sayOf).join(" / ")]);
    }
  });
  if (node.localName === "p") {
    const rootOf = (each: Suggestion): Suggestion => (each.on === null ? each : rootOf(each.on));
    const groups = new Map<Suggestion, WordElement[]>();
    for (const each of suggestionsIn(node)) {
      const root = rootOf(each);
      groups.set(root, [...(groups.get(root) ?? []), ...partsOf(each)]);
    }
    const row = groups.size === 0 ? [] : lettersOf(node);
    for (const parts of groups.values()) {
      const own = new Set(parts);
      const at = row.flatMap(({ around }, i) => (around.some((each) => own.has(each)) ? [i] : []));
      const [first, last] = [at[0], at.at(-1)];
      const letters =
        first === undefined ? [] : row.slice(reach(row, first, -1), reach(row, last!, 1) + 1);
      const says = [...new Set(parts.map(pieceOf)), sayOf(letters)].join("\n");
      for (const part of parts) said.push([numberOf(part), says]);
    }
  }
  saidBy.set(node, said);
  return said;
}
/**
 * What a reader sees of each suggestion, by its number and author: all that one yes or no decides,
 * and the word or number around that.
 */
export function saysOf({ parts }: WordPackage): ReadonlyMap<string, string> {
  const all = new Map<string, Set<string>>();
  for (const { root } of parts.values())
    for (const [name, says] of saidIn(root as unknown as WordNode))
      all.set(name, (all.get(name) ?? new Set()).add(says));
  // Files can use one number several times.
  return new Map([...all].map(([name, says]) => [name, [...says].toSorted().join("\n\n")]));
}

/** How someone edits: the text itself, by suggesting, or by saying yes or no to suggestions. */
export type Mode = "direct" | "suggest" | "decide";

/** All paragraphs of an edit in one row, with a letter of its own between two. */
function rowOf(paragraphs: ReadonlyArray<WordElement | undefined>): Letter[] {
  return paragraphs.flatMap((each) =>
    each === undefined ? [] : [...lettersOf(each), { char: "\n", around: [] }],
  );
}
/** A word, or a number with its sign and decimals. */
export const WORDS =
  /(?:(?<![\p{L}\p{N}])[-\u2212+](?=\d))?[\p{L}\p{M}\p{N}]+(?:[.,](?=\d)[\p{L}\p{M}\p{N}]+)*/gu;
/** The words in some letters, each as the places of its first and last letter. */
const wordsIn = (row: ReadonlyArray<Letter>, isRead: (letter: Letter) => boolean) => {
  const at = row.flatMap((letter, i) => (isRead(letter) ? [i] : []));
  const text = at.map((i) => row[i]!.char).join("");
  return [...text.matchAll(WORDS)].map(({ 0: { length }, index }) =>
    at.slice(index, index + length),
  );
};

/** More letters than this are only compared in order. */
const MOST_LETTERS = 1_000_000;
/** More pieces than this do not change places in one edit. */
const MOST_PIECES = 20;
/**
 * Which letter is which before and after. In a drag two pieces of text change places, and both
 * are what they were, so the longest piece they have in common goes first, wherever it stands.
 */
function samePlaces(a: ReadonlyArray<string>, b: ReadonlyArray<string>): Array<[number, number]> {
  let [head, tail] = [0, 0];
  const least = Math.min(a.length, b.length);
  while (head < least && a[head] === b[head]) head += 1;
  while (tail < least - head && a.at(-1 - tail) === b.at(-1 - tail)) tail += 1;
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < head; i += 1) pairs.push([i, i]);
  for (let i = tail; i > 0; i -= 1) pairs.push([a.length - i, b.length - i]);
  let old = [...a.keys()].slice(head, a.length - tail);
  let now = [...b.keys()].slice(head, b.length - tail);
  const isSmall = old.length * now.length <= MOST_LETTERS;
  for (let piece = 0; isSmall && piece < MOST_PIECES; piece += 1) {
    const [most, i, j] = longestIn(a, b, old, now);
    if (most < 2) break;
    for (let n = most - 1; n >= 0; n -= 1) pairs.push([i - n, j - n]);
    old = old.filter((at) => at <= i - most || at > i);
    now = now.filter((at) => at <= j - most || at > j);
  }
  const rest = commonPairs(
    old.map((i) => a[i]),
    now.map((j) => b[j]),
  );
  return [...pairs, ...rest.map(([i, j]): [number, number] => [old[i]!, now[j]!])];
}
/** The longest piece that is in both, of these letters: how long, and where it ends in each. */
function longestIn(
  a: ReadonlyArray<string>,
  b: ReadonlyArray<string>,
  old: ReadonlyArray<number>,
  now: ReadonlyArray<number>,
): [number, number, number] {
  let best: [number, number, number] = [0, 0, 0];
  let row = new Map<number, number>();
  let last = -1;
  for (const i of old) {
    const next = new Map<number, number>();
    for (const j of now) {
      if (a[i] !== b[j]) continue;
      const length = i - 1 === last ? (row.get(j - 1) ?? 0) + 1 : 1;
      next.set(j, length);
      if (length > best[0]) best = [length, i, j];
    }
    [row, last] = [next, i];
  }
  return best;
}

/**
 * The suggestions someone takes by editing the text itself. Those they write or delete in, or
 * cut in two. An edit to the same word or number can also take an insertion or replacement,
 * so that rejecting it later cannot put the old number together with the new digits.
 */
function touched(
  before: ReadonlyArray<Letter>,
  after: ReadonlyArray<Letter>,
  had: ReadonlyArray<Suggestion>,
  has: ReadonlyArray<Suggestion>,
  isInside: (id: string) => boolean,
): (node: WordElement) => boolean {
  // Word can reuse a number for unrelated suggestions in the same paragraph. For those
  // pieces use the editor's node identity, keeping the number fallback for moved text.
  const owners = new Map<string, Suggestion>();
  const shared = new Set<string>();
  for (const each of had) {
    for (const node of partsOf(each)) {
      const key = pieceOf(node);
      if (owners.has(key) && owners.get(key) !== each) shared.add(key);
      owners.set(key, each);
    }
  }
  const site = (node: WordElement) => {
    const key = pieceOf(node);
    return shared.has(key) ? JSON.stringify([key, node.id]) : key;
  };
  /** By piece. The engine names pieces anew, but a piece of a suggestion keeps its number. */
  const byPiece = new Map<string, Suggestion>();
  for (const each of [...had, ...has])
    for (const node of partsOf(each)) if (!byPiece.has(site(node))) byPiece.set(site(node), each);
  const count = (row: ReadonlyArray<Letter>, key: string) =>
    row.filter(({ around }) => around.some((node) => site(node) === key)).length;
  /** Pieces the engine gave another number, by that one, with the old one. */
  const names = new Map<string, string>();
  for (const each of has)
    for (const node of partsOf(each)) {
      const [name, text] = [site(node), textOf([node])];
      if (byPiece.get(name) !== each) continue;
      const olds = had.flatMap((one) => partsOf(one).map((part) => ({ one, part })));
      const from = olds.find(({ part }) => {
        const key = site(part);
        const [now, whole] = [count(after, key), textOf([part])];
        if (nameOf(part) !== nameOf(node) || authorOf(part) !== authorOf(node)) return false;
        // All of it went elsewhere, or it was dragged out of a piece that stays.
        if (now === 0) return whole === text && ![...names.values()].includes(key);
        return whole.includes(text) && now < count(before, key);
      });
      if (from === undefined) continue;
      byPiece.set(name, from.one);
      if (count(after, site(from.part)) === 0) names.set(name, site(from.part));
    }
  const of = (letter: Letter | undefined) =>
    (letter?.around ?? []).map((node) => byPiece.get(site(node))!);
  const nameNowOf = (node: WordElement) => names.get(site(node)) ?? site(node);
  const keyOf = ({ char, around }: Letter) => [char, ...around.map(nameNowOf)].join(" ");
  const pairs = samePlaces(before.map(keyOf), after.map(keyOf));
  const [from, to] = [new Map(pairs.map(([i, j]) => [j, i])), new Map(pairs)];
  const taken = new Set<Suggestion>();
  const take = (all: ReadonlyArray<Suggestion>) => {
    for (const each of all) for (let at: typeof each | null = each; at; at = at.on) taken.add(at);
  };
  take(had.filter(({ goes }) => goes.some(({ id }) => isInside(id))));
  const isOld = (each: Suggestion) => had.includes(each);
  before.forEach((letter, i) => {
    if (!to.has(i)) take(of(letter));
  });
  const now = after.map(of);
  now.forEach((all, j) => {
    if (!from.has(j)) take(all.filter(isOld));
  });
  /** In how many places it stands: more than before when it is cut in two. */
  const places = (row: ReadonlyArray<ReadonlyArray<Suggestion>>, each: Suggestion) =>
    row.filter((all, at) => all.includes(each) && !row[at - 1]?.includes(each)).length;
  take(had.filter((each) => places(now, each) > Math.max(1, places(before.map(of), each))));
  // Typing beside a standalone deletion leaves it open, even within the same word.
  const takeWord = (all: ReadonlyArray<Suggestion>) =>
    take(all.filter((each) => each.comes.length > 0));
  const known = new Set<string>();
  const say = (word: ReadonlyArray<number>, name: (at: number) => string) => word.map(name).join();
  const nameNow = (j: number) => `${from.get(j) ?? `new ${j}`}`;
  for (const word of wordsIn(before, ({ around }) => !around.some(isNew)))
    known.add(say(word, String));
  for (const word of wordsIn(after, ({ around }) => !around.some(isGone)))
    known.add(say(word, nameNow));
  const at = new Map(after.map((letter, j) => [letter, j]));
  for (let more = true; more;) {
    more = false;
    const isRead = (letter: Letter) => {
      const isOpen = !now[at.get(letter)!]!.some((each) => taken.has(each));
      return !letter.around.some(isOpen ? isNew : isGone);
    };
    for (const word of wordsIn(after, isRead)) {
      if (known.has(say(word, nameNow))) continue;
      const size = taken.size;
      const [first, last] = [word[0]!, word.at(-1)!];
      takeWord(now.slice(first, last + 1).flat());
      // Its own letters say nothing about it, so it is what stands next to it without a blank.
      const isOn = (at: number) =>
        now[at]?.length === 0
          ? !/\s/u.test(after[at]!.char)
          : now[at]?.every((each) => taken.has(each));
      let [left, right] = [first - 1, last + 1];
      while (isOn(left)) left -= 1;
      while (isOn(right)) right += 1;
      if (taken.size === size) takeWord([...(now[left] ?? []), ...(now[right] ?? [])]);
      more ||= taken.size > size;
    }
  }
  return (node) => {
    const each = byPiece.get(site(node));
    return each !== undefined && taken.has(each);
  };
}

/** What was decided about each suggestion, when a command said yes or no to at least half of it. */
function decided(had: ReadonlyArray<Suggestion>, nodes: ReadonlyMap<string, WordNode>) {
  const verdicts = new Map<Suggestion, Verdict>();
  for (const each of had) {
    const said = new Set<Verdict>();
    for (const node of partsOf(each)) {
      if (nodes.has(node.id)) continue;
      const stays = node.children.some(({ id }) => nodes.has(id));
      said.add(stays === isNew(node) ? "yes" : "no");
    }
    if (said.size === 1) verdicts.set(each, [...said][0]!);
  }
  // Without the one it is about, a proposal says nothing; with it goes what it is about.
  for (let changed = true; changed;) {
    changed = false;
    for (const each of had) {
      if (each.on === null) continue;
      const [own, base] = [verdicts.get(each), verdicts.get(each.on)];
      if (base === "no" && own !== "no") verdicts.set(each, "no");
      else if (own === "yes" && base !== "yes") verdicts.set(each.on, "yes");
      else continue;
      changed = true;
    }
  }
  return verdicts;
}

/**
 * What has to follow from an edit in paragraphs with suggestions. A replacement is one thing: a
 * command decides all of it, and whoever edits the text itself in it takes it first, the whole of
 * it. Suggesting decides nothing, but cannot part its two halves either.
 */
export function following(
  changed: ReadonlyArray<Changed>,
  mode: Mode,
  parentOf: (id: string) => string,
  /** Whether the person saw this piece as it is. */
  isSeen: (name: string) => boolean = () => true,
  isInside: (id: string) => boolean = () => false,
): Effect[] {
  const had = changed.flatMap(({ was }) => (was === undefined ? [] : suggestionsIn(was)));
  if (had.length === 0) return [];
  const all = changed.flatMap(({ now }) => now ?? []);
  const nodes = new Map(all.flatMap((each) => [...nodesIn(each)]));
  const [before, after] = [changed.map(({ was }) => was), changed.map(({ now }) => now)].map(rowOf);
  /** By piece as it is now. */
  const verdicts = new Map<string, Verdict>();
  if (mode === "decide")
    for (const [each, verdict] of decided(had, nodes)) {
      if (!partsOf(each).map(numberOf).every(isSeen)) refuse("it is not what they saw");
      for (const { id } of partsOf(each)) verdicts.set(id, verdict);
    }
  else {
    const pieces = [...nodes.values()].filter(
      (node): node is WordElement => !isText(node) && (isGone(node) || isNew(node)),
    );
    const isIn = (each: Suggestion) => {
      const [ids, keys] = [new Set(partsOf(each).map(({ id }) => id)), partsOf(each).map(pieceOf)];
      return (node: WordElement) => ids.has(node.id) || keys.includes(pieceOf(node));
    };
    const has = all.flatMap(suggestionsIn);
    if (mode === "direct")
      for (const { id } of pieces.filter(touched(before!, after!, had, has, isInside)))
        verdicts.set(id, "yes");
    else {
      for (const each of had) {
        if (each.goes.length === 0 || each.comes.length === 0) continue;
        const now = has.filter((one) => partsOf(one).some(isIn(each)));
        if (now.length > 1 && now.every(({ goes, comes }) => goes.length * comes.length === 0))
          refuse("the two halves of a replacement stay together");
      }
    }
  }

  const made: Effect[] = [];
  /** Letters that stay after all are ordinary ones again. */
  const turn = (node: WordNode) => {
    if (isText(node)) return;
    const { id: logicalId, kind, namespaceUri, prefix, localName } = node;
    const back = { delText: "t", delInstrText: "instrText" }[localName];
    if (back !== undefined) {
      const qname = { namespaceUri, localName: back, ...(prefix === undefined ? {} : { prefix }) };
      const descriptor = { logicalId, kind: back === "t" ? "text" : kind, qname };
      made.push({ kind: "putNode", descriptor, turn: true } as Effect);
    }
    node.children.forEach(turn);
  };
  /** Carries it out from the inside. Returns what is in the node then. */
  const settle = (node: WordElement): string[] => {
    const children = node.children.map(({ id }) => id);
    for (const child of node.children) {
      if (isText(child)) continue;
      const verdict = verdicts.get(child.id);
      const goes = verdict !== undefined && (verdict === "yes") !== isNew(child);
      const put = goes ? [] : settle(child);
      if (verdict === undefined) continue;
      const at = children.indexOf(child.id);
      const place = { parent: parentOf(child.id), after: children[at - 1] ?? null };
      made.push({ kind: "splice", ...place, gone: [child.id], put });
      children.splice(at, 1, ...put);
      if (isGone(child) && !goes) child.children.forEach(turn);
    }
    return children;
  };
  if (verdicts.size > 0) {
    all.forEach(settle);
    if (mode === "decide") made.push(...controlReview(changed, verdicts, nodes, parentOf));
  }
  return made;
}

/** A proposal about someone else's proposal, which has to be a comment on that instead. */
export interface Overlap {
  readonly on: Suggestion;
  readonly own: Suggestion;
  /** What that one says now, and what it would say. */
  readonly was: string;
  readonly now: string;
  /** Whether that is all the edit did in the paragraph. */
  readonly isAll: boolean;
}
/** What came to stand against another's suggestion, though both were there already. */
export function meetIn(before: WordElement, after: WordElement): boolean {
  const pairs = (paragraph: WordElement) =>
    suggestionsIn(paragraph).flatMap((each) => (each.on === null ? [] : [[each, each.on]]));
  const keys = (each: Suggestion) => partsOf(each).map(numberOf);
  const had = new Set(suggestionsIn(before).flatMap(keys));
  const met = new Set(pairs(before).map((pair) => pair.map((each) => keys(each)[0]).join()));
  return pairs(after).some(
    (pair) =>
      pair.every((each) => keys(each).some((key) => had.has(key))) &&
      !met.has(pair.map((each) => keys(each)[0]).join()),
  );
}
/** The one of somebody else that a suggestion stands in the middle of, without a word in common. */
function aroundOf(paragraph: WordElement, own: Suggestion, all: ReadonlyArray<Suggestion>) {
  const row = lettersOf(paragraph);
  const placesOf = (each: Suggestion) => {
    const parts = new Set(partsOf(each));
    return row.flatMap(({ around }, at) => (around.some((node) => parts.has(node)) ? [at] : []));
  };
  const places = placesOf(own);
  return all.find((each) => {
    if (each.author === own.author) return false;
    const its = placesOf(each);
    return places.some((at) => at > its[0]! && at < its.at(-1)!);
  });
}
/** The first of those that came with an edit. What a file already had may stay. */
export function overlapIn(before: WordElement | null, after: WordElement): Overlap | null {
  const had = before === null ? new Map<string, WordNode>() : nodesIn(before);
  const order = [...nodesIn(after).keys()];
  const isOld = ({ goes, comes }: Suggestion) => [...goes, ...comes].some(({ id }) => had.has(id));
  const all = suggestionsIn(after);
  for (const each of all) {
    const about = each.on ?? (isOld(each) ? null : aroundOf(after, each, all.filter(isOld)));
    if (!about || isOld(each) === isOld(about)) continue;
    const [on, own] = isOld(each) ? [each, about] : [about, each];
    const say = (nodes: ReadonlyArray<WordElement>) =>
      nodes
        .toSorted((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
        .flatMap(staying)
        .join("");
    const nodes = [...on.goes, ...on.comes];
    const isOn = (one: Suggestion) =>
      partsOf(one).some(({ id }) => nodes.some((node) => node.id === id));
    // What it said before the edit, which can have taken letters out of it.
    const old = (before && suggestionsIn(before).find(isOn)) ?? on;
    return {
      on,
      own,
      was: old.comes.length > 0 ? textOf(old.comes) : textOf(old.goes),
      now: say([...on.comes, ...own.comes]),
      isAll:
        before === null ||
        besides(before, old.comes) === besides(after, [...on.comes, ...own.comes]),
    };
  }
  return null;
}
/** What a paragraph says without these pieces. */
function besides(paragraph: WordElement, pieces: ReadonlyArray<WordElement>): string {
  const ids = new Set(pieces.map(({ id }) => id));
  const say = (node: WordNode): string[] => {
    if (ids.has(node.id)) return [];
    if (isText(node)) return [node.value];
    return isGone(node) || /Pr$/u.test(node.localName) ? [] : node.children.flatMap(say);
  };
  return say(paragraph).join("");
}
/** The letters in here that nobody suggests to take away. */
const staying = (node: WordNode): string[] =>
  isText(node)
    ? [node.value]
    : isGone(node) || /Pr$/u.test(node.localName)
      ? []
      : node.children.flatMap(staying);

const REVISION = /^(?:ins|del|moveFrom|moveTo|cellIns|cellDel)$/u;
const nested = new WeakMap<object, number>();
/**
 * How often one person's suggestion stands in or around another's, in one part. New text in a row
 * or cell that someone else suggests is no matter: it goes or stays with that.
 */
function nestedIn(root: WordNode): number {
  const known = nested.get(root);
  if (known !== undefined) return known;
  let count = 0;
  const go = (node: WordNode, around: ReadonlySet<string>, rows: ReadonlySet<string>) => {
    if (isText(node)) return;
    let [inside, whole] = [around, rows];
    if (REVISION.test(node.localName)) {
      const author = authorOf(node);
      const others = isNew(node) ? inside : new Set([...inside, ...whole]);
      if ([...others].some((other) => other !== author)) count += 1;
      inside = new Set([...inside, author]);
    }
    // A row or cell says in its settings that it is suggested as a whole.
    for (const settings of node.children)
      if (!isText(settings) && /^t[rc]Pr$/u.test(settings.localName))
        for (const each of settings.children)
          if (!isText(each) && REVISION.test(each.localName))
            whole = new Set([...whole, authorOf(each)]);
    for (const child of node.children)
      if (isText(child) || !/Pr$/u.test(child.localName)) go(child, inside, whole);
  };
  go(root, new Set(), new Set());
  nested.set(root, count);
  return count;
}
/** Whether an edit put a suggestion in or around one of somebody else, whatever holds them. */
export function isAboutOther(before: WordPackage, after: WordPackage): boolean {
  const count = ({ parts }: WordPackage) =>
    [...parts.values()].reduce((sum, { root }) => sum + nestedIn(root as unknown as WordNode), 0);
  return count(after) > count(before);
}
