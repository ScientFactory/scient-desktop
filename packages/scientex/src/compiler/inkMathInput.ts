import { numericCellRefuses } from "../latexVisualDocument";
import type { EditContext, EditTarget } from "./inkEditContext";
import { emptyTableMath } from "./fields";
import { mathSymbol } from "./inkParse";

type Structure = (typeof mathTemplates)[number]["name"] | "^" | "_";
export const mathTemplates = [
  { name: "frac", glyph: "\u25a1/\u25a1" },
  { name: "sqrt", glyph: "\u221a\u25a1" },
  { name: "tfrac", glyph: "\u25a1/\u25a1" },
  { name: "dfrac", glyph: "\u25a1/\u25a1" },
  { name: "mathbb", glyph: "ℝ" },
  { name: "mathbf", glyph: "𝐀" },
  { name: "mathcal", glyph: "𝒜" },
  { name: "mathfrak", glyph: "𝔄" },
  { name: "mathit", glyph: "𝐴" },
  { name: "mathrm", glyph: "A" },
  { name: "mathsf", glyph: "𝖠" },
  { name: "mathtt", glyph: "𝙰" },
  { name: "text", glyph: "text" },
  { name: "mbox", glyph: "text" },
  { name: "operatorname", glyph: "op" },
  { name: "hat", glyph: "x̂" },
  { name: "widehat", glyph: "x̂" },
  { name: "tilde", glyph: "x̃" },
  { name: "widetilde", glyph: "x̃" },
  { name: "bar", glyph: "x̄" },
  { name: "vec", glyph: "x⃗" },
  { name: "dot", glyph: "ẋ" },
  { name: "ddot", glyph: "ẍ" },
] as const;

// A typed slash takes the preceding term, stopping at an operator or
// the opening delimiter of this argument. Never cross a cell boundary.
function termStart(text: string, end: number) {
  const closes: string[] = [];
  let start = end;
  while (start) {
    const ch = text[start - 1]!;
    if (ch === ")" || ch === "]") closes.push(ch === ")" ? "(" : "[");
    else if (ch === "(" || ch === "[") {
      if (closes.pop() !== ch) break;
    } else if (!closes.length && !/[\p{L}\p{M}\p{N}. ]/u.test(ch)) break;
    start--;
  }
  return closes.length ? end : start;
}

export function insertMathStructure(
  edit: EditContext,
  target: EditTarget,
  kind: Structure,
  shortcut = false,
) {
  const { i, k, current, field, p, end, before } = target;
  const offset = current.ranges[k]!;
  const script = kind === "^" || kind === "_";
  if (current.textArgumentRanges?.has(offset)) return false;
  const grouped = current.singleTokenRanges?.has(offset);
  let start = p.caret;
  if (shortcut && start === end && !script) start = termStart(field.text, end);
  let from = offset + start;
  const to = offset + end;
  // A completed symbol leaves its separator in the following editable run.
  // Take that symbol as well when it is the numerator, never a user macro.
  if (shortcut && !script && !grouped && !start && !field.text.slice(0, end).trim()) {
    const symbol = /\\([a-zA-Z]+)$/u.exec(current.source.slice(0, offset));
    if (
      symbol &&
      /^\p{L}$/u.test(mathSymbol(symbol[1]!) ?? "") &&
      !Object.hasOwn(edit.context.setup?.math.macros ?? {}, symbol[1]!)
    )
      from = symbol.index;
  }
  // A committed symbol may be followed by a separator that isn't a base.
  // Replace just that space when attaching a script to the symbol.
  const onSymbol =
    script &&
    shortcut &&
    !grouped &&
    start === end &&
    !field.text.slice(0, start).trim() &&
    /\\[a-zA-Z]+$/u.test(current.source.slice(0, offset));
  if (onSymbol) from = offset;
  const expression = onSymbol ? "" : current.source.slice(from, to);
  const fraction = kind === "frac" || kind === "tfrac" || kind === "dfrac";
  const base = expression
    ? "{" + expression + "}"
    : onSymbol || start || current.source[from - 1] === "}"
      ? ""
      : "{}";
  const prefix = script ? base + kind + "{" : "\\" + kind + "{";
  const body = script ? prefix + "}" : prefix + expression + "}" + (fraction ? "{}" : "");
  const wrap = !field.math;
  const left = grouped ? "{" + field.text.slice(0, start) : wrap ? "$" : "";
  const right = grouped ? field.text.slice(end) + "}" : wrap ? "$" : "";
  const patch = {
    from: grouped ? offset : from,
    to: grouped ? offset + field.text.length : to,
    text: left + body + right,
  };
  const value = current.source.slice(0, patch.from) + patch.text + current.source.slice(patch.to);
  const cell = current.owners[k];
  if (
    cell &&
    (patch.from < cell.loc.from ||
      patch.to > cell.loc.to ||
      numericCellRefuses(
        current.block.node.attrs?.sourceMeta?.columnKinds ?? undefined,
        cell.column,
        current.source,
        cell.loc,
        value.slice(cell.loc.from, cell.loc.to + value.length - current.source.length),
      ))
  )
    return false;
  const next = edit.compile(current, value);
  if (!next) return false;
  const focus =
    patch.from +
    left.length +
    prefix.length +
    (fraction && expression.trim() ? expression.length + 2 : 0);
  const index = next.ranges.indexOf(focus);
  const dest = next.view.fields[index];
  if (!dest?.math || dest.cell?.row !== field.cell?.row || dest.cell?.column !== field.cell?.column)
    return false;
  return edit.commit(
    { at: i, before, after: { items: [next], point: { block: i, field: index, caret: 0 } } },
    patch,
  );
}

// Unwrap a recognized operator at its outside or inside edge. Keeping
// the argument braces preserves grouping, scripts and nested commands.
export function eraseOperatorPrefix(edit: EditContext, target: EditTarget, backward: boolean) {
  const { current, k, p, field } = target;
  if (!field.math || p.caret !== (backward ? 0 : field.text.length)) return false;
  const at = current.ranges[k]! + p.caret;
  for (const { from, operatorEnd, first } of current.scopes) {
    if (operatorEnd === undefined) continue;
    if (backward ? k !== first || at !== operatorEnd + 1 : at !== from) continue;
    if (
      current.source[operatorEnd] !== "{" ||
      !/^\\[A-Za-z]+\s*$/u.test(current.source.slice(from, operatorEnd))
    )
      continue;
    return removeMathRange(edit, target, from, operatorEnd);
  }
  return false;
}

// Command glyphs do not own textarea characters. A table cell may contain
// only commands, with no literal field on the far side of the one being
// deleted. Re-anchor inside this cell even when a whole run disappears.
export function eraseCellSymbol(edit: EditContext, target: EditTarget, backward: boolean) {
  const { current, k, field, p } = target;
  const owner = current.owners[k];
  const offset = current.ranges[k]!;
  if (!field.math || !owner || current.textArgumentRanges?.has(offset)) return false;
  const { loc } = owner;
  const src = current.source;
  let from = offset + p.caret;
  let to = from;
  const prefix = src.slice(loc.from, from);
  const suffix = src.slice(from, loc.to);
  const match = backward ? /\\([A-Za-z]+) *$/u.exec(prefix) : /^ *\\([A-Za-z]+) */u.exec(suffix);
  const name = match?.[1];
  if (
    !match ||
    !name ||
    !mathSymbol(name) ||
    Object.hasOwn(edit.context.setup?.math.macros ?? {}, name)
  )
    return false;
  if (backward) {
    from -= match[0].length;
    to += /^ */u.exec(suffix)![0].length;
  } else to += match[0].length;
  // Do not detach a script, erase a macro argument or cross a cell.
  const left = src.slice(loc.from, from);
  const right = src.slice(to, loc.to);
  const previousCommand = /\\([A-Za-z]+) *$/u.exec(left)?.[1];
  if (
    previousCommand &&
    (!mathSymbol(previousCommand) ||
      Object.hasOwn(edit.context.setup?.math.macros ?? {}, previousCommand))
  )
    return false;
  if (/[\\_^] *$/u.test(left) || /^[_^]/u.test(right)) return false;
  return removeMathRange(edit, target, from, to);
}

// Delete an empty structure only when the parser has given us its
// complete source extent. Never consume the neighboring atom, argument
// or alignment separator just because its field is also empty.
export function eraseEmptyMath(edit: EditContext, target: EditTarget, backward: boolean) {
  const { current, k, field, p } = target;
  if (!field.math || field.text || p.caret) return false;
  const at = current.ranges[k]!;
  const src = current.source;
  for (const scope of current.scopes) {
    const { from, to, first, last } = scope;
    const inside = k >= first && k <= last;
    const after = backward && k === last + 1 && at === to;
    if (!inside && !after) continue;
    const body = src.slice(from, to);
    if (inside && (body === "${}$" || body === "\\({}\\)" || (field.cell && emptyTableMath(body))))
      return removeMathRange(edit, target, from, to);
    if (inside && at >= from + 2 && at < to && /^[_^]\{\}$/u.test(src.slice(at - 2, at + 1)))
      return removeMathRange(edit, target, at - 2, at + 1);
    const name = /^\\([a-zA-Z]+)\{\}(?:\{\})?$/u.exec(body)?.[1];
    if (
      !name ||
      Object.hasOwn(edit.context.setup?.math.macros ?? {}, name) ||
      !mathTemplates.some((template) => template.name === name)
    )
      continue;
    const fraction = name === "frac" || name === "dfrac" || name === "tfrac";
    if (fraction !== body.endsWith("{}{}")) continue;
    if (src[to] === "_" || src[to] === "^") return false;
    return removeMathRange(edit, target, from, to);
  }
  return false;
}

function removeMathRange(edit: EditContext, target: EditTarget, from: number, to: number) {
  const { current, k, i, before } = target;
  const owner = current.owners[k];
  const src = current.source;
  const left = src.slice(0, from);
  const right = src.slice(to);
  const emptyInline =
    (left.endsWith("$") && right.startsWith("$")) ||
    (left.endsWith("\\(") && right.startsWith("\\)"));
  // Keep empty inline math writable. Never merge a control word with
  // letters on its right when removing an intervening structure.
  const text = emptyInline
    ? "{}"
    : /\\[A-Za-z]+$/u.test(left) && /^[A-Za-z]/u.test(right)
      ? " "
      : "";
  if (owner) {
    const { loc, column } = owner;
    if (
      from < loc.from ||
      to > loc.to ||
      numericCellRefuses(
        current.block.node.attrs?.sourceMeta?.columnKinds ?? undefined,
        column,
        src,
        loc,
        src.slice(loc.from, from) + text + src.slice(to, loc.to),
      )
    )
      return false;
  }
  const value = left + text + right;
  const next = edit.compile(current, value, !value && current.block.node.type === "paragraph");
  if (!next || (owner && !next.view.table)) return false;
  const at = from + (text ? 1 : 0);
  let best = -1,
    distance = Infinity,
    caret = 0;
  for (const [j, f] of next.view.fields.entries()) {
    if (f.cell?.row !== owner?.row || f.cell?.column !== owner?.column) continue;
    const delta = at - next.ranges[j]!;
    const local = Math.max(0, Math.min(delta, f.text.length));
    if (Math.abs(delta - local) < distance) {
      distance = Math.abs(delta - local);
      best = j;
      caret = local;
    }
  }
  if (best < 0) return false;
  return edit.commit(
    { at: i, before, after: { items: [next], point: { block: i, field: best, caret } } },
    { from, to, text },
  );
}
