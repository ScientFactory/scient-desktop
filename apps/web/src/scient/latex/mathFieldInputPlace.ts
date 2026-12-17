/**
 * Where one input in a MathLive field acts, as token counts of the field's spelling: the tokens
 * before its range and after it. The place is read from MathLive's structure (the branch the
 * caret is in and the offset in it) and the direction of the key, never from comparing text.
 */
import type { MathfieldElement } from "mathlive";

interface Atom {
  readonly type?: string;
  readonly parent?: Atom | null;
  readonly leftSibling?: Atom | null;
  readonly rightSibling?: Atom | null;
}

interface Model {
  readonly lastOffset: number;
  at(offset: number): Atom;
  offsetOf(atom: Atom): number;
}

/**
 * Whether the field's top is a multi-line display itself (multline, gather): spelled by offsets
 * it gives only its rows' atoms, so its whole spelling must be read from the top.
 */
export function mathFieldTopIsDisplay(math: MathfieldElement): boolean {
  const root = (math as unknown as { _mathfield?: { model?: { root?: Atom } } })._mathfield?.model
    ?.root;
  return Boolean(root && root.type !== "root");
}

/** Tokens before and after an input's range; null when its place cannot be proved. */
export interface MathInputPlace {
  readonly head: number;
  readonly rest: number;
}

const OPENERS = new Set(["{", "[", "&", "\\\\", "}"]);
const CLOSERS = new Set(["}", "]", "&", "\\\\", "\\end", "\\right"]);

/**
 * The place of the input `inputType` about to act at the field's selection. `spell` gives the
 * field's spelling of the atoms after one offset up to another, `keys` a spelling's tokens.
 */
export function mathInputPlace(
  math: MathfieldElement,
  inputType: string,
  spell: (from: number, to?: number) => string,
  keys: (spelling: string) => readonly string[],
): MathInputPlace | null {
  // A place MathLive's internals cannot give is not proved: the input falls back, never throws.
  try {
    return readPlace(math, inputType, spell, keys);
  } catch {
    return null;
  }
}

function readPlace(
  math: MathfieldElement,
  inputType: string,
  spell: (from: number, to?: number) => string,
  keys: (spelling: string) => readonly string[],
): MathInputPlace | null {
  const model = (math as unknown as { _mathfield?: { model?: Model } })._mathfield?.model;
  if (!model) return null;
  const isRoot = (atom: Atom | null | undefined) => !atom || atom.type === "root";
  // MathLive reads an atom's siblings through its parent and throws for an atom that has none
  // (the lines of a multi-line display hang from one): such an atom has no place to give.
  const before = (atom: Atom) =>
    atom.parent && atom.leftSibling ? model.offsetOf(atom.leftSibling) : -1;
  // The whole atom `atom` stands for in its own branch: [the offset before it, its offset].
  const around = (atom: Atom): [number, number] | null => {
    const from = before(atom);
    return from < 0 ? null : [from, model.offsetOf(atom)];
  };
  // Each branch of `parent`, whose atoms lie before `end`, as [its first atom's offset, its last
  // atom's offset], in order.
  const branches = (parent: Atom, start: number, end: number) => {
    const firsts: number[] = [];
    for (let offset = start; offset < end; offset++) {
      const atom = model.at(offset);
      if (atom.parent === parent && atom.type === "first") firsts.push(offset);
    }
    return firsts.map((first, index): [number, number] => [first, (firsts[index + 1] ?? end) - 1]);
  };
  // The tokens of the whole spelling before `offset`, built from whole atoms of each branch.
  const tokensBefore = (offset: number, depth = 0): readonly string[] | null => {
    const parent = model.at(offset).parent;
    if (isRoot(parent)) return keys(spell(0, offset));
    if (depth > 64) return null;
    // A multi-line display (multline, gather) is itself the field's top: its rows and cells are
    // the branches of the whole spelling.
    const top = !parent!.parent;
    const outer: [number, number] | null = top ? [-1, model.lastOffset + 1] : around(parent!);
    if (!outer) return null;
    const ranges = branches(parent!, outer[0] + 1, outer[1]);
    const index = ranges.findIndex(([from, to]) => from <= offset && offset <= to);
    if (index < 0) return null;
    const prefix = top ? [] : tokensBefore(outer[0], depth + 1);
    const whole = keys(top ? spell(0) : spell(outer[0], outer[1]));
    const starts = contentStarts(
      whole,
      ranges.map(([from, to]) => keys(spell(from, to))),
    );
    if (!prefix || !starts) return null;
    return [...prefix, ...whole.slice(0, starts[index]), ...keys(spell(ranges[index]![0], offset))];
  };
  const range = inputRange(model, math, inputType, around);
  if (!range) return null;
  const all = keys(spell(0));
  const [head, through] = range.map((offset) => tokensBefore(offset));
  // The places must be boundaries of the whole spelling, as the pieces spell it.
  const bounds = (tokens: readonly string[] | null | undefined) =>
    tokens !== null &&
    tokens !== undefined &&
    tokens.length <= all.length &&
    tokens.every((key, index) => key === all[index]);
  if (!bounds(head) || !bounds(through) || through!.length < head!.length) return null;
  return { head: head!.length, rest: all.length - through!.length };
}

/** The offsets an input may change: the selection, or the atom the key's direction reaches. */
function inputRange(
  model: Model,
  math: MathfieldElement,
  inputType: string,
  around: (atom: Atom) => [number, number] | null,
): [number, number] | null {
  const [start, end] = math.selection.ranges[0] ?? [math.position, math.position];
  if (start !== end) return [Math.min(start, end), Math.max(start, end)];
  const atom = model.at(end);
  // At an edge of an argument a deletion may undo the structure: the whole of it may change.
  const whole = (): [number, number] | null => (atom.parent ? around(atom.parent) : null);
  const edge = (step: "leftSibling" | "rightSibling") => {
    let last = atom;
    while (last[step]) last = last[step]!;
    return model.offsetOf(last);
  };
  // Backspace and Delete reach one atom; a word or a line runs to the argument's edge.
  if (inputType === "deleteContentBackward") return atom.type === "first" ? whole() : around(atom);
  if (inputType === "deleteContentForward")
    return atom.rightSibling ? around(atom.rightSibling) : whole();
  if (/^delete\w*Backward$/u.test(inputType))
    return atom.type === "first" ? whole() : [edge("leftSibling"), end];
  if (/^delete\w*Forward$/u.test(inputType))
    return atom.rightSibling ? [end, edge("rightSibling")] : whole();
  if (inputType.startsWith("insert") && !inputType.includes("Paragraph")) return [end, end];
  return null;
}

/**
 * Where each content starts in `whole`, an atom's tokens: in order, each between an opening and
 * a closing token. Placed from the first and from the last they must agree, else null.
 */
function contentStarts(
  whole: readonly string[],
  contents: readonly (readonly string[])[],
): number[] | null {
  const fits = (content: readonly string[], at: number) =>
    at >= 1 &&
    at + content.length < whole.length &&
    (OPENERS.has(whole[at - 1]!) || whole[at - 2] === "\\left") &&
    (CLOSERS.has(whole[at + content.length]!) || whole[at + content.length] === "\\right") &&
    content.every((key, index) => whole[at + index] === key);
  const forward: number[] = [];
  let at = 0;
  for (const content of contents) {
    while (at < whole.length && !fits(content, at)) at++;
    if (at >= whole.length) return null;
    forward.push(at);
    at += Math.max(content.length, 1);
  }
  const backward: number[] = [];
  let limit = whole.length;
  for (const content of [...contents].reverse()) {
    let from = limit - content.length;
    while (from >= 1 && !fits(content, from)) from--;
    if (from < 1) return null;
    backward.unshift(from);
    limit = from - 1;
  }
  return forward.every((start, index) => start === backward[index]) ? forward : null;
}
