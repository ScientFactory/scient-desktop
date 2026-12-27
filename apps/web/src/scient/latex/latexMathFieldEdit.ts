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
import { unpadMathProse } from "./latexMathNumbering";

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

/** The index of each brace's partner, or -1. */
function bracePartners(tokens: readonly MathToken[]): number[] {
  const partners = Array.from<number>({ length: tokens.length }).fill(-1);
  const open: number[] = [];
  for (const [index, { key }] of tokens.entries()) {
    if (key === "{") open.push(index);
    const from = key === "}" ? open.pop() : undefined;
    if (from === undefined) continue;
    partners[from] = index;
    partners[index] = from;
  }
  return partners;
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

// MathLive changes both argument delimiters when a compact fraction grows
// (\tfrac12 → \tfrac{1}{23}) or shrinks. Matching the surviving digits would
// turn one balanced edit into several unbalanced brace insertions.
function fractionArguments(tokens: readonly MathToken[], start: number) {
  if (/^\d$/u.test(tokens[start]?.key ?? "") && /^\d$/u.test(tokens[start + 1]?.key ?? ""))
    return { compact: true, end: start + 2 };
  let end = start;
  for (let arg = 0; arg < 2; arg++) {
    if (tokens[end]?.key !== "{") return null;
    let depth = 0;
    do {
      const key = tokens[end++]?.key;
      if (!key) return null;
      if (key === "{") depth++;
      if (key === "}") depth--;
    } while (depth);
  }
  return { compact: false, end };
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
  allowCompactFraction = false,
): string | null {
  if (baseline === next) return authored;
  if (authored.includes("\\text{") && baseline.includes("&") && baseline.includes("\\\\")) {
    const grid = unpadMathProse(authored, baseline, next);
    if (grid) {
      baseline = grid.baseline;
      next = grid.next;
      kept = null;
    }
  }
  // In an alignment MathLive can compact every braced digit pair, including
  // those in untouched cells. Require the entire expanded grid to agree with
  // the original before comparing edits in those coordinates.
  if (
    authored.includes("&") &&
    !authored.includes("%") &&
    (/\\[dt]?frac\d\d/u.test(baseline) || /\\[dt]?frac\d\d/u.test(next))
  ) {
    // Consume row separators first so the second slash of a row break
    // followed by literal letters can never become a fraction command.
    const expand = (value: string) =>
      value.replace(/\\\\|(\\[dt]?frac)(\d)(\d)/gu, (match, cmd, n, d) =>
        cmd ? cmd + "{" + n + "}{" + d + "}" : match,
      );
    const explicit = expand(baseline);
    if (
      JSON.stringify(latexMathTokenKeys(explicit)) === JSON.stringify(latexMathTokenKeys(authored))
    ) {
      baseline = explicit;
      next = expand(next);
      kept = null;
    }
  }
  // MathLive may expand a compact inner fraction on the first digit
  // and compact it again on deletion. Only rebase a whole numeric fraction
  // with the same brace structure and the exact pre-edit spelling.
  if (!kept && authored.startsWith("\\frac{") && authored.includes("\\frac", 1)) {
    const expand = (s: string) => s.replace(/\\frac(\d)(\d)/gu, "\\frac{$1}{$2}");
    const previous = expand(baseline);
    const updated = expand(next);
    if (previous !== baseline || updated !== next) {
      const argument = String.raw`(?:\d+|\\frac\{\d+\}\{\d+\})`;
      const numeric = new RegExp(String.raw`^\\frac\{${argument}\}\{${argument}\}$`, "u");
      if (numeric.test(authored) && numeric.test(updated)) {
        if (
          previous !== authored ||
          authored.replace(/\d+/gu, "#") !== updated.replace(/\d+/gu, "#")
        )
          return null;
        baseline = previous;
        next = updated;
      }
    }
  }
  // MathLive abbreviates a lone fraction with two single digits as \frac12.
  // Both directions are unambiguous when the entire physical source is the
  // exact expanded form. Never apply this shortcut to surrounding TeX or
  // an authored compact spelling. Keep the original token checks below.
  if (!allowCompactFraction && /^\\frac\{\d+\}\{\d+\}$/u.test(authored)) {
    const expand = (value: string) => value.replace(/^\\frac(\d)(\d)$/u, "\\frac{$1}{$2}");
    const expanded = expand(next);
    if (
      expand(baseline) === authored &&
      /^\\frac\{\d+\}\{\d+\}$/u.test(expanded) &&
      (baseline !== authored || next !== expanded)
    ) {
      baseline = authored;
      next = expanded;
      kept = null;
    }
  }
  // MathLive can serialize a nested fraction as \frac32 until one argument grows.
  // Use explicit braces only if the complete token stream then matches the author.
  if (allowCompactFraction && !kept && !baseline.includes("%") && !baseline.includes("\\\\")) {
    const explicit = baseline.replace(/\\frac([0-9])([0-9])/gu, "\\frac{$1}{$2}");
    if (
      explicit !== baseline &&
      JSON.stringify(latexMathTokenKeys(explicit)) === JSON.stringify(latexMathTokenKeys(authored))
    ) {
      baseline = explicit;
    }
  }
  // Replacing a selection can also compact the *new* spelling. Normalize
  // only a complete pair of literal digit arguments with an exact old token
  // match. Runs from the compact spelling don't index the expanded braces.
  if (allowCompactFraction && /^\\frac\d\d$/u.test(next) && !authored.includes("%")) {
    const previous = baseline.replace(/^\\frac(\d)(\d)$/u, "\\frac{$1}{$2}");
    if (
      /^\\frac\{\d+\}\{\d+\}$/u.test(previous) &&
      JSON.stringify(latexMathTokenKeys(previous)) === JSON.stringify(latexMathTokenKeys(authored))
    ) {
      baseline = previous;
      next = next.replace(/^\\frac(\d)(\d)$/u, "\\frac{$1}{$2}");
      kept = null;
    }
  }
  const original = mathTokens(authored);
  const before = mathTokens(baseline).tokens;
  const after = mathTokens(next).tokens;
  const toAuthored = alignTokens(before, original.tokens);
  if (!toAuthored) return null;
  let reverse: number[] | null | undefined;
  const groupFractions = (matches: number[]) => {
    for (let i = 0; i < matches.length; i++) {
      const j = matches[i]!;
      if (j < 0 || !/^\\[dt]?frac$/u.test(before[i]!.key)) continue;
      if ((before[i + 1]?.key === "{") === (after[j + 1]?.key === "{")) continue;
      const old = fractionArguments(before, i + 1);
      const current = fractionArguments(after, j + 1);
      if (!old || !current || old.compact === current.compact) continue;
      // Only widen the edit when both boundaries agree and the exact old
      // fraction is still present at an unambiguous location in the source.
      if ((matches[old.end] ?? after.length) !== current.end) return null;
      if (reverse === undefined) reverse = alignTokensFromEnd(before, original.tokens);
      const start = toAuthored[i]!;
      if (start < 0 || reverse?.[i] !== start) return null;
      // Include the right anchor. An omitted source token just beyond
      // the denominator must never be absorbed into this replacement.
      for (let k = i + 1; k <= old.end; k++) {
        const expected = start + k - i;
        if (
          (toAuthored[k] ?? original.tokens.length) !== expected ||
          (reverse[k] ?? original.tokens.length) !== expected
        )
          return null;
      }
      const from = original.tokens[start]!.from;
      const to = original.tokens[start + old.end - i - 1]!.to;
      if (authored.slice(from, to) !== baseline.slice(before[i]!.from, before[old.end - 1]!.to))
        return null;
      matches.fill(-1, i + 1, old.end);
      i = old.end - 1;
    }
    return matches;
  };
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
    const grouped = matched && groupFractions(matched);
    const runs = grouped && changedRuns(grouped, after.length);
    return runs ? mappedRuns(authored, original, toAuthored, before, after, next, runs) : null;
  });
  if (first !== null && others.every((other) => other === first)) return first;
  return regroupMathFieldEdit(authored, baseline, next);
}

// MathLive braces a script the author wrote as `^\text{op}`.
const bareScripts = (value: string) =>
  value.replace(/([\^_])\{(\\(?:text|math)[a-z]*\{[^{}]*\})\}/gu, "$1$2");

/**
 * An edit that opens or closes a group around tokens it keeps (`a` → `\frac{a}{2}`), or stands
 * beside an argument MathLive braces differently. Only the inserted and deleted tokens are
 * written, and only where the field spelled the source token by token before the edit.
 */
function regroupMathFieldEdit(authored: string, baseline: string, next: string): string | null {
  const original = mathTokens(authored);
  if (original.comments.length) return null;
  const keys = JSON.stringify(latexMathTokenKeys(authored));
  const spell = [(value: string) => value, bareScripts].find(
    (respell) => JSON.stringify(latexMathTokenKeys(respell(baseline))) === keys,
  );
  if (!spell) return null;
  const before = original.tokens;
  const spelled = spell(next);
  const after = mathTokens(spelled).tokens;
  const old = bracePartners(before);
  const current = bracePartners(after);
  const [first, last] = [alignTokens, alignTokensFromEnd].map((align) => {
    const matched = align(before, after);
    if (!matched) return null;
    // A brace matches only together with the other end of its group.
    for (const [open, close] of old.entries()) {
      if (close < open) continue;
      if (matched[open]! >= 0) matched[close] = current[matched[open]!]!;
      else if (matched[close]! >= 0) matched[open] = current[matched[close]!]!;
    }
    const runs = changedRuns(matched, after.length);
    const same = before.map((_, index) => index);
    return runs && mappedRuns(authored, original, same, before, after, spelled, runs, true);
  });
  return first === last ? (first ?? null) : null;
}

/**
 * One input, read just before it: the whole spelling, and how many of its tokens stand before
 * the input's range and after it (see `mathInputPlace`).
 */
export interface MathFieldInput {
  readonly spelling: string;
  readonly head: number;
  readonly rest: number;
}

/** The token keys of a field spelling, as the edit mapping reads them. */
export const latexMathTokenKeys = (spelling: string): string[] =>
  mathTokens(spelling).tokens.map((token) => token.key);

/**
 * The runs of tokens one input kept: its `head` and `rest` tokens, when the spelling after it
 * starts and ends with the same ones. Null otherwise.
 */
function inputKept(input: MathFieldInput, after: string): LatexKeptRuns | null {
  const old = mathTokens(input.spelling).tokens;
  const next = mathTokens(after).tokens;
  const { head, rest } = input;
  if (head < 0 || rest < 0 || head + rest > Math.min(old.length, next.length)) return null;
  const same = (from: number, to: number, at: number) =>
    old.slice(from, to).every((token, index) => token.key === next[at + index]!.key);
  if (!same(0, head, 0) || !same(old.length - rest, old.length, next.length - rest)) return null;
  return latexKeptEnds(head, rest, old.length, next.length);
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
  input: MathFieldInput | null,
  after: string,
): MathFieldKept {
  const step =
    state.kept && input && input.spelling === state.spelling ? inputKept(input, after) : null;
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
  regroup = false,
): string | null {
  const a = original.tokens;
  // The edits that open and close a group balance only together.
  const removed: MathToken[] = [];
  const added: MathToken[] = [];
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
    if (!balanced(replaced) || !balanced(inserted)) {
      if (!regroup) return null;
      // Half a group in place of an unbraced script argument needs that argument's braces.
      const group = a.findLastIndex((token, index) => index < last && token.virtual);
      if (a[group]?.key === "{" && group <= first) {
        const token = a[group + 1]!;
        const source = `${authored.slice(0, token.from)}{${authored.slice(token.from, token.to)}}${authored.slice(token.to)}`;
        return mappedRuns(source, mathTokens(source), toAuthored, before, after, next, runs, true);
      }
      removed.push(...replaced);
      added.push(...inserted);
      if (balanced(removed) && balanced(added)) removed.length = added.length = 0;
    }
    // An opening half stands at what it encloses, after the space before it.
    const beside = left < 0 || inserted.at(-1)?.key === "{" ? a[right]?.from : a[left]!.to;
    let from = first < last ? a[first]!.from : (beside ?? authored.length);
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
    // A deleted token takes the spaces after it, as it took them in the drawing; at the end
    // of the formula, the spaces before it too, which nothing would follow.
    else if (!inserted.length && first < last && a[last]?.key !== " ") {
      to += /^[\t ]*/u.exec(authored.slice(to))![0].length;
      const gap = authored.slice(a[first - 1]?.to ?? 0, from);
      if (last === a.length && to === authored.length && /^\s*$/u.test(gap)) from -= gap.length;
    }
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
  if (removed.length || added.length) return null;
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
