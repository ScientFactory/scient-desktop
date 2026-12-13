/**
 * The field publishes MathLive's spelling of the whole formula. Its spelling before and after an
 * edit differ only where the user typed; that difference is mapped onto the authored source token
 * by token so no other byte changes. Unprovable mappings are refused.
 */

import {
  latexKeptAll,
  latexKeptEnds,
  latexKeptPairs,
  latexKeptThrough,
  type LatexKeptRuns,
} from "./latexEditRanges";

interface MathToken {
  /** Comparison key: whitespace is not a token except inside text arguments. */
  readonly key: string;
  readonly from: number;
  readonly to: number;
  /** A brace TeX implies around a one-character script argument (`x^2` reads as `x^{2}`). */
  readonly virtual?: true;
}

const TEXT_COMMANDS = new Set([
  "text",
  "textrm",
  "textit",
  "textbf",
  "textsf",
  "texttt",
  "textup",
  "textnormal",
  "textsl",
  "textsc",
  "emph",
  "mbox",
  "intertext",
  "shortintertext",
]);

function mathTokens(source: string): { tokens: MathToken[]; comments: [number, number][] } {
  const tokens: MathToken[] = [];
  const comments: [number, number][] = [];
  // Brace depths at which a text argument began; whitespace counts inside them.
  const text: number[] = [];
  let depth = 0;
  let textNext = false;
  // After `^` or `_`, a single character is the argument as if it were braced.
  let script = false;
  const push = (token: MathToken) => {
    const braced = script && !["{", "}", " "].includes(token.key) && !token.key.startsWith("\\");
    if (braced) tokens.push({ key: "{", from: token.from, to: token.from, virtual: true });
    tokens.push(token);
    if (braced) tokens.push({ key: "}", from: token.to, to: token.to, virtual: true });
    script = token.key === "^" || token.key === "_";
  };
  for (let at = 0; at < source.length;) {
    const char = source[at]!;
    if (char === "%") {
      const end = source.indexOf("\n", at);
      const to = end < 0 ? source.length : end;
      comments.push([at, to]);
      at = to;
      continue;
    }
    if (/\s/u.test(char)) {
      let to = at + 1;
      while (to < source.length && /\s/u.test(source[to]!)) to++;
      if (text.length) push({ key: " ", from: at, to });
      at = to;
      continue;
    }
    if (char === "\\") {
      const word = /^\\[A-Za-z]+/u.exec(source.slice(at, at + 64));
      const to = word ? at + word[0].length : Math.min(source.length, at + 2);
      const key = source.slice(at, to);
      push({ key, from: at, to });
      textNext = word !== null && TEXT_COMMANDS.has(key.slice(1));
      at = to;
      continue;
    }
    const code = source.codePointAt(at)!;
    const to = at + (code > 0xffff ? 2 : 1);
    if (char === "{") {
      depth++;
      if (textNext) text.push(depth);
    } else if (char === "}") {
      if (text.at(-1) === depth) text.pop();
      depth--;
    }
    textNext = false;
    push({ key: source.slice(at, to), from: at, to });
    at = to;
  }
  return { tokens, comments };
}

/** Matches `before[i]` to `after[j]` along a longest common subsequence of keys. */
function alignTokens(before: readonly MathToken[], after: readonly MathToken[]): number[] | null {
  const matched = Array.from<number>({ length: before.length }).fill(-1);
  let head = 0;
  while (head < before.length && head < after.length && before[head]!.key === after[head]!.key) {
    matched[head] = head;
    head++;
  }
  let tail = 0;
  while (
    tail < before.length - head &&
    tail < after.length - head &&
    before[before.length - 1 - tail]!.key === after[after.length - 1 - tail]!.key
  ) {
    matched[before.length - 1 - tail] = after.length - 1 - tail;
    tail++;
  }
  const rows = before.length - head - tail;
  const columns = after.length - head - tail;
  if (rows === 0 || columns === 0) return matched;
  // Normalization differences are local; a very different spelling is not worth proving.
  if (rows * columns > 250_000) return null;
  const lengths = Array.from({ length: rows + 1 }, () => new Uint16Array(columns + 1));
  for (let i = rows - 1; i >= 0; i--)
    for (let j = columns - 1; j >= 0; j--)
      lengths[i]![j] =
        before[head + i]!.key === after[head + j]!.key
          ? lengths[i + 1]![j + 1]! + 1
          : Math.max(lengths[i + 1]![j]!, lengths[i]![j + 1]!);
  for (let i = 0, j = 0; i < rows && j < columns;) {
    if (before[head + i]!.key === after[head + j]!.key) {
      matched[head + i] = head + j;
      i++;
      j++;
    } else if (lengths[i + 1]![j]! >= lengths[i]![j + 1]!) i++;
    else j++;
  }
  return matched;
}

function balanced(tokens: readonly MathToken[]): boolean {
  let depth = 0;
  for (const token of tokens) {
    if (token.key === "{") depth++;
    else if (token.key === "}" && --depth < 0) return false;
  }
  return depth === 0;
}

/** A Unicode letter continues a control word under XeTeX and LuaTeX. */
const letter = /^[\p{L}\p{M}]/u;

/** The runs of `before` replaced by runs of `after` between the matched tokens. */
function changedRuns(matched: readonly number[], after: number) {
  const runs: { from: number; to: number; insertFrom: number; insertTo: number }[] = [];
  let from = 0,
    insertFrom = 0;
  for (let index = 0; index <= matched.length; index++) {
    const match = index === matched.length ? after : matched[index]!;
    if (match < 0) continue;
    if (match < insertFrom) return null;
    if (index > from || match > insertFrom)
      runs.push({ from, to: index, insertFrom, insertTo: match });
    from = index + 1;
    insertFrom = match + 1;
  }
  return runs;
}

/** Matches of `before` in `after` taken from the end, as `alignTokens` takes them from the start. */
function alignTokensFromEnd(before: readonly MathToken[], after: readonly MathToken[]) {
  const reversed = alignTokens([...before].reverse(), [...after].reverse());
  return reversed?.map((_, index) => {
    const match = reversed[before.length - 1 - index]!;
    return match < 0 ? -1 : after.length - 1 - match;
  });
}

/**
 * Apply the field's edit (`baseline` → `next`, in its spelling) to `authored`, changing only the
 * authored bytes of each edited run. `kept`, the tokens the inputs left alone, places each edit;
 * without it a place that changes the source (`x+x  + y` → `x+y`) is refused (null).
 */
export function narrowMathFieldEdit(
  authored: string,
  baseline: string,
  next: string,
  kept: LatexKeptRuns | null = null,
): string | null {
  if (baseline === next) return authored;
  const original = mathTokens(authored);
  const before = mathTokens(baseline).tokens;
  const after = mathTokens(next).tokens;
  const toAuthored = alignTokens(before, original.tokens);
  if (!toAuthored) return null;
  const pairs =
    kept &&
    latexKeptPairs(
      kept,
      before.map((token) => token.key),
      after.map((token) => token.key),
    );
  const placed = pairs && Array.from<number>({ length: before.length }).fill(-1);
  for (const [old, position] of pairs ?? []) placed![old] = position;
  const [first = null, ...others] = (
    placed ? [placed] : [alignTokens(before, after), alignTokensFromEnd(before, after)]
  ).map((matched) => {
    const runs = matched && changedRuns(matched, after.length);
    return runs ? mappedRuns(authored, original, toAuthored, before, after, next, runs) : null;
  });
  return others.every((other) => other === first) ? first : null;
}

/** The spelling around one input, read just before it: all of it, before and after its range. */
export interface MathFieldInput {
  readonly spelling: string;
  readonly head: string;
  readonly rest: string;
}

/**
 * The runs of tokens one input kept: those of `head` and of `rest`, when both spellings start
 * with `head` and end with `rest` on token boundaries. Null otherwise.
 */
function inputKept(input: MathFieldInput, after: string): LatexKeptRuns | null {
  const sides = [input.spelling, after].map((spelling) => {
    const { tokens } = mathTokens(spelling);
    if (!spelling.startsWith(input.head) || !spelling.endsWith(input.rest)) return null;
    const end = spelling.length - input.rest.length;
    if (end < input.head.length) return null;
    // An implied brace at a boundary belongs to the argument beside it, which may change.
    const head = tokens.filter(
      (token) =>
        token.to <= input.head.length &&
        !(token.virtual && token.key === "{" && token.from === input.head.length),
    );
    const rest = tokens.filter(
      (token) => token.from >= end && !(token.virtual && token.key === "}" && token.from === end),
    );
    return tokens.slice(0, head.length).every((token, index) => token === head[index]) &&
      tokens.slice(tokens.length - rest.length).every((token, index) => token === rest[index])
      ? { keys: tokens.map((token) => token.key), head: head.length, rest: rest.length }
      : null;
  });
  const [old, next] = sides;
  if (!old || !next || old.head !== next.head || old.rest !== next.rest) return null;
  if (old.head + old.rest > Math.min(old.keys.length, next.keys.length)) return null;
  const same = (from: number, to: number, at: number) =>
    old.keys.slice(from, to).every((key, index) => key === next.keys[at + index]);
  if (
    !same(0, old.head, 0) ||
    !same(old.keys.length - old.rest, old.keys.length, next.keys.length - old.rest)
  )
    return null;
  return latexKeptEnds(old.head, old.rest, old.keys.length, next.keys.length);
}

/** What the field's inputs since its acknowledged `spelling` kept of its tokens. */
export interface MathFieldKept {
  readonly spelling: string;
  readonly kept: LatexKeptRuns | null;
}

/** No inputs yet since `spelling` was acknowledged. */
export const mathFieldKeptFrom = (spelling: string): MathFieldKept => ({
  spelling,
  kept: latexKeptAll(mathTokens(spelling).tokens.length),
});

/** `state` after an input read as `input` that gave `after`; unknown once an input is. */
export function mathFieldKeptAfter(
  state: MathFieldKept,
  input: MathFieldInput,
  after: string,
): MathFieldKept {
  const step = state.kept && input.spelling === state.spelling ? inputKept(input, after) : null;
  return { spelling: after, kept: step && latexKeptThrough(state.kept!, step) };
}

/**
 * `kept` for the body between `opening` and `closing` of `before` and `after`, which the field
 * wraps around an environment's body; null when they do not.
 */
export function mathFieldKeptInside(
  kept: LatexKeptRuns,
  opening: string,
  closing: string,
  before: string,
  after: string,
): LatexKeptRuns | null {
  const head = mathTokens(opening).tokens.length;
  const tail = mathTokens(closing).tokens.length;
  const lengths = [before, after].map((spelling) =>
    spelling.startsWith(opening) && spelling.endsWith(closing)
      ? mathTokens(spelling).tokens.length - head - tail
      : -1,
  );
  if (lengths.some((length) => length < 0)) return null;
  return latexKeptThrough(latexKeptThrough([[0, head, lengths[0]!]], kept), [
    [head, 0, lengths[1]!],
  ]);
}

function mappedRuns(
  authored: string,
  original: ReturnType<typeof mathTokens>,
  toAuthored: readonly number[],
  before: readonly MathToken[],
  after: readonly MathToken[],
  next: string,
  runs: NonNullable<ReturnType<typeof changedRuns>>,
): string | null {
  const a = original.tokens;
  const patches: { from: number; to: number; value: string; first: number; last: number }[] = [];
  for (const run of runs) {
    const left = run.from === 0 ? -1 : toAuthored[run.from - 1]!;
    const right = run.to === before.length ? a.length : toAuthored[run.to]!;
    if ((run.from > 0 && left < 0) || right < 0 || right <= left) return null;
    let first = left + 1;
    let last = right;
    const inserted = after.slice(run.insertFrom, run.insertTo);
    // Keep the author's braces around an edited argument (`x^{2}` → `x^{3}`).
    while (
      last - first >= 2 &&
      a[first]!.key === "{" &&
      a[last - 1]!.key === "}" &&
      balanced(a.slice(first + 1, last - 1)) &&
      inserted[0]?.key !== "{"
    ) {
      first++;
      last--;
    }
    const replaced = a.slice(first, last);
    if (!balanced(replaced) || !balanced(inserted)) return null;
    let from =
      first < last ? a[first]!.from : left >= 0 ? a[left]!.to : (a[right]?.from ?? authored.length);
    let to = first < last ? a[last - 1]!.to : from;
    let value = inserted.length ? next.slice(inserted[0]!.from, inserted.at(-1)!.to) : "";
    // Anything but one token in place of an unbraced script argument needs its brace written.
    const script = a[first - 1]?.virtual && a[first - 1]!.key === "{" ? first : first - 1;
    if (
      a[script - 1]?.virtual &&
      a[script - 1]!.key === "{" &&
      last <= script + 1 &&
      inserted.length !== last - first
    ) {
      const token = a[script]!;
      value = `{${authored.slice(token.from, from)}${value}${authored.slice(to, token.to)}}`;
      from = token.from;
      to = token.to;
    }
    // A deleted token takes the spaces after it, as it took them in the drawing.
    else if (!inserted.length && first < last && a[last]?.key !== " ")
      to += /^[\t ]*/u.exec(authored.slice(to))![0].length;
    // A comment between edited tokens would be lost with them.
    if (original.comments.some(([start, stop]) => start < to && stop > from)) return null;
    // Keep control words from running into the letters beside them.
    const previous = a.filter((token) => token.to <= from).at(-1);
    if (previous && previous.to === from && /^\\[A-Za-z]+$/u.test(previous.key)) {
      if (letter.test(value || authored.slice(to))) value = ` ${value}`;
    }
    if (/\\[A-Za-z]+$/u.test(value) && letter.test(authored.slice(to))) value = `${value} `;
    const last_ = patches.at(-1);
    if (last_ && (from < last_.to || first < last_.last)) return null;
    patches.push({ from, to, value, first, last });
  }
  let result = authored;
  for (const patch of [...patches].reverse())
    result = result.slice(0, patch.from) + patch.value + result.slice(patch.to);
  const expected: string[] = [];
  let cursor = 0;
  for (const [index, patch] of patches.entries()) {
    expected.push(...a.slice(cursor, patch.first).map((token) => token.key));
    const run = runs[index]!;
    expected.push(...after.slice(run.insertFrom, run.insertTo).map((token) => token.key));
    cursor = patch.last;
  }
  expected.push(...a.slice(cursor).map((token) => token.key));
  const actual = mathTokens(result).tokens.map((token) => token.key);
  return actual.length === expected.length && actual.every((key, index) => key === expected[index])
    ? result
    : null;
}
