/**
 * The field publishes MathLive's spelling of the whole formula. Its spelling before and after an
 * edit differ only where the user typed; that difference is mapped onto the authored source token
 * by token so no other byte changes. Unprovable mappings are refused.
 */

interface MathToken {
  /** Comparison key: whitespace is not a token except inside text arguments. */
  readonly key: string;
  readonly from: number;
  readonly to: number;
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
      if (text.length) tokens.push({ key: " ", from: at, to });
      at = to;
      continue;
    }
    if (char === "\\") {
      const word = /^\\[A-Za-z]+/u.exec(source.slice(at, at + 64));
      const to = word ? at + word[0].length : Math.min(source.length, at + 2);
      const key = source.slice(at, to);
      tokens.push({ key, from: at, to });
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
    tokens.push({ key: source.slice(at, to), from: at, to });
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

/**
 * Apply the field's edit (`baseline` → `next`, both in the field's spelling) to `authored`,
 * changing only the authored bytes of the edited tokens. Null: the edit cannot be mapped.
 */
export function narrowMathFieldEdit(
  authored: string,
  baseline: string,
  next: string,
): string | null {
  if (baseline === next) return authored;
  const original = mathTokens(authored);
  const before = mathTokens(baseline).tokens;
  const after = mathTokens(next).tokens;
  const a = original.tokens;
  let prefix = 0;
  while (
    prefix < before.length &&
    prefix < after.length &&
    before[prefix]!.key === after[prefix]!.key
  )
    prefix++;
  let suffix = 0;
  while (
    suffix < before.length - prefix &&
    suffix < after.length - prefix &&
    before[before.length - 1 - suffix]!.key === after[after.length - 1 - suffix]!.key
  )
    suffix++;
  // Only insignificant spacing changed.
  if (prefix === before.length && prefix === after.length) return authored;
  const toAuthored = alignTokens(before, a);
  if (!toAuthored) return null;
  const end = before.length - suffix;
  const left = prefix === 0 ? -1 : toAuthored[prefix - 1]!;
  const right = end === before.length ? a.length : toAuthored[end]!;
  if ((prefix > 0 && left < 0) || right < 0 || right <= left) return null;
  let first = left + 1;
  let last = right;
  const inserted = after.slice(prefix, after.length - suffix);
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
  const from =
    first < last ? a[first]!.from : left >= 0 ? a[left]!.to : (a[right]?.from ?? authored.length);
  const to = first < last ? a[last - 1]!.to : from;
  // A comment between edited tokens would be lost with them.
  if (original.comments.some(([start, stop]) => start < to && stop > from)) return null;
  let value = inserted.length ? next.slice(inserted[0]!.from, inserted.at(-1)!.to) : "";
  // Keep control words from running into the letters beside them.
  const previous = a.filter((token) => token.to <= from).at(-1);
  if (previous && previous.to === from && /^\\[A-Za-z]+$/u.test(previous.key)) {
    if (letter.test(value || authored.slice(to))) value = ` ${value}`;
  }
  if (/\\[A-Za-z]+$/u.test(value) && letter.test(authored.slice(to))) value = `${value} `;
  const result = authored.slice(0, from) + value + authored.slice(to);
  const expected = [
    ...a.filter((token) => token.to <= from),
    ...inserted,
    ...a.filter((token) => token.from >= to),
  ].map((token) => token.key);
  const actual = mathTokens(result).tokens.map((token) => token.key);
  return actual.length === expected.length && actual.every((key, index) => key === expected[index])
    ? result
    : null;
}
