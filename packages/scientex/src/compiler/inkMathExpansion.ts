import type { InkNode } from "../display";
import { withoutMathNames } from "../latexDocumentMacros";
import { latexDocumentOwnNames } from "../latexDocumentOwnCommands";
import { latexPreambleEnd } from "../latexSourceSyntax";
import type { LatexVisualSetup } from "./model";

// Keep source boundaries private to the compiler. A single run can be
// both a nested construct and the entire contents of an inline formula.
type SelectionScope = { from: number; to: number; matrix?: "cell" | "grid"; operatorEnd?: number };
export const selectionScopes = new WeakMap<InkNode, SelectionScope[]>();
export function scoped(node: InkNode, from: number, to: number, matrix?: SelectionScope["matrix"]) {
  const scopes = selectionScopes.get(node) ?? [];
  scopes.push({ from, to, ...(matrix ? { matrix } : {}) });
  selectionScopes.set(node, scopes);
  return node;
}

// A token consumed without braces must remain one argument after a visual edit.
export const bareArguments = new WeakSet<InkNode>();
/** Rows read from `\operatorname` or `\mathop`, and whether their limits stack in a display. */
export const operatorNames = new WeakMap<InkNode, { stacked: boolean }>();
/** Where the scripts that follow a node go, when its glyph alone does not say. */
export const limitPlacement = new WeakMap<InkNode, "auto" | "stacked" | "side">();

/**
 * The preamble's macros without the names the body can redefine. Visual reads formulas
 * apart from their place, so such a name has no single meaning to draw.
 */
export function withBodyMathNames(
  setup: LatexVisualSetup,
  body: string,
  setupSource = body,
): LatexVisualSetup {
  const known = bodySetups.get(setup);
  if (known?.body === body && known.setupSource === setupSource) return known.result;
  const names = new Set<string>();
  for (const source of new Set([body, setupSource])) {
    const end = latexPreambleEnd(source);
    // A file without its own preamble is all body, unless the setup was read from it.
    const text = end < source.length ? source.slice(end) : source === setupSource ? "" : source;
    for (const name of latexDocumentOwnNames(text)) names.add(name);
  }
  let result = setup;
  if (names.size) result = { ...setup, math: withoutMathNames(setup.math, names) };
  bodySetups.set(setup, { body, setupSource, result });
  return result;
}
const bodySetups = new WeakMap<
  LatexVisualSetup,
  { readonly body: string; readonly setupSource: string; readonly result: LatexVisualSetup }
>();

export interface MacroArgument {
  /** The argument in the source, without its braces. */
  readonly from: number;
  readonly to: number;
  /** One token taken without braces. */
  readonly bare: boolean;
}
/** An argument copied into the expansion, at [start, end). */
interface Segment extends MacroArgument {
  readonly start: number;
  readonly end: number;
}
export interface MathExpansion {
  readonly text: string;
  /** Arguments the definition uses once. A repeated one has no single place to edit. */
  readonly segments: readonly Segment[];
}

/**
 * Replace the parameters of a literal definition as TeX does: by tokens, without
 * adding braces, so that `#1^2` and `\sqrt#1` bind as they print.
 */
export function expandMathMacro(
  definition: string,
  source: string,
  args: readonly MacroArgument[],
  limit: number,
): MathExpansion | undefined {
  const uses = new Map<number, number>();
  // In a nested definition ##1 belongs to the inner macro. Only an actual
  // argument of this call counts as a use or owns an editable segment.
  const parameters = [...definition.matchAll(/\\[\s\S]|#([#1-9])/gu)].filter((m) => m[1]);
  for (const use of parameters) {
    if (use[1] === "#") continue;
    const index = Number(use[1]);
    uses.set(index, (uses.get(index) ?? 0) + 1);
  }
  // Refuse a large copy before making it. Each parameter can add a separator on both sides.
  let length = definition.length;
  for (const [index, count] of uses) {
    const arg = args[index - 1];
    if (!arg) return;
    length += count * (arg.to - arg.from + 2);
  }
  if (length > limit) return;
  const segments: Segment[] = [];
  let text = "";
  let cursor = 0;
  // Tokens stay apart where the copied characters would join a control word.
  const append = (part: string) => {
    if (/^[A-Za-z]/u.test(part) && /(?:^|[^\\])(?:\\\\)*\\[A-Za-z]+$/u.test(text)) text += " ";
    text += part;
  };
  for (const use of parameters) {
    append(definition.slice(cursor, use.index));
    cursor = use.index + use[0].length;
    if (use[1] === "#") {
      text += "#";
      continue;
    }
    const index = Number(use[1]);
    const arg = args[index - 1]!;
    const value = source.slice(arg.from, arg.to);
    append(value);
    if (uses.get(index) === 1)
      segments.push({ ...arg, start: text.length - value.length, end: text.length });
  }
  append(definition.slice(cursor));
  return { text, segments };
}

const everyStyle = ["display", "text", "script", "scriptscript"];
/** These boxes are set in the text size, so inside them the style has to stay named. */
const textSized = /\\(?:raise|lower|raisebox|[rl]lap|clap|hbox\s*(?:to|spread))(?![A-Za-z])/u;

/**
 * Replace a `\mathchoice` whose four branches are one expression, each branch only naming
 * its own style, with that expression. It prints in the style already in force. Other
 * choices stay unread: this reader does not follow the style through every construction.
 */
export function withoutMathChoice(definition: string): string {
  const choice = /\\mathchoice(?![A-Za-z@])/u.exec(definition);
  if (!choice) return definition;
  let end = choice.index + choice[0].length;
  const branches = new Set<string>();
  for (const style of everyStyle) {
    while (/\s/u.test(definition[end] ?? "")) end++;
    const from = end;
    if (definition[end] !== "{") return definition;
    for (let depth = 0; end < definition.length; end++) {
      if (definition[end] === "\\") end++;
      else if (definition[end] === "{") depth++;
      else if (definition[end] === "}" && --depth === 0) break;
    }
    if (end >= definition.length) return definition;
    const own = new RegExp("(^|\\$)\\s*\\\\" + style + "style(?![A-Za-z])\\s*", "gu");
    branches.add(
      definition
        .slice(from + 1, end++)
        .replace(own, "$1")
        .trim(),
    );
  }
  const [branch] = branches;
  if (branches.size !== 1 || !branch || textSized.test(branch)) return definition;
  if (/\\[a-z]+style(?![A-Za-z])/u.test(branch)) return definition;
  return definition.slice(0, choice.index) + "{" + branch + "}" + definition.slice(end);
}

export function expansionRange({ segments }: MathExpansion, from: number, to: number) {
  const owner = segments.find(
    ({ start, end, bare }) =>
      start <= from && to <= end && (!bare || (from === start && to === end && from < to)),
  );
  return owner && { from: owner.from + from - owner.start, to: owner.from + to - owner.start };
}

/** How scripts on a node are placed, when its definition or a modifier decides that. */
export function scriptPlacement(node: InkNode): "auto" | "stacked" | "side" | undefined {
  const own = limitPlacement.get(node);
  if (own) return own;
  if (operatorNames.get(node)?.stacked) return "auto";
  // `\displaystyle\sum` sets its limits in display style wherever it is used.
  if (node.kind !== "row" || node.mathStyle !== "display" || node.items.length !== 1) return;
  const item = node.items[0]!;
  const placement = scriptPlacement(item);
  return placement === "auto" || (item.kind === "symbol" && largeOperators.test(item.text))
    ? "stacked"
    : placement;
}
const largeOperators =
  /^(?:[\u2210\u220f\u2211\u22c0-\u22c3\u2a00-\u2a06]|lim(?: ?inf| ?sup)?|max|min|sup|inf|det|gcd|Pr)$/u;

/** The word an operator prints, when it is only upright letters and spaces, or one \mathbb letter. */
function operatorText(node: InkNode, upright: boolean): string | undefined {
  if (node.kind === "row" && node.presentation === "blackboard") {
    const [letter] = node.items;
    return node.items.length === 1 && letter?.kind === "run" && /^[A-Z]$/u.test(letter.text)
      ? "CHNPQRZ".includes(letter.text)
        ? "\u2102\u210d\u2115\u2119\u211a\u211d\u2124"["CHNPQRZ".indexOf(letter.text)]
        : String.fromCodePoint(0x1d538 + letter.text.charCodeAt(0) - 65)
      : undefined;
  }
  if (node.kind === "symbol") {
    if (node.space) return node.space.width > 0 ? "\u2009" : "";
    return !node.chip && (upright || node.text.length > 1) ? node.text : undefined;
  }
  if (node.kind === "run")
    return node.upright || !node.text.trim()
      ? node.text
      : upright
        ? node.text.replace(/\s+/gu, "")
        : undefined;
  if (node.kind !== "row" || node.presentation || node.mathStyle || node.stretchFences) return;
  if (node.raise || node.lap) return;
  if (node.mathGroup && node.mathGroup !== "roman") return;
  const parts = node.items.map((item) => operatorText(item, upright || node.mathGroup === "roman"));
  return parts.every((part) => part !== undefined) ? parts.join("") : undefined;
}

/**
 * Give an expansion the positions of its call. Characters of an argument keep their
 * own place and stay editable. Everything the definition supplies belongs to the call.
 */
export function projectMathExpansion(
  root: InkNode,
  expansion: MathExpansion,
  call: { readonly from: number; readonly to: number },
): InkNode {
  const glyph = (text: string, literal = false): InkNode => ({
    kind: "symbol",
    text,
    ...call,
    ...(literal ? { uprightOperator: true as const } : {}),
  });

  // A generated run has no field. Draw the atoms the run would have been drawn as.
  function generated(text: string, upright: boolean): InkNode[] {
    const atoms: InkNode[] = [];
    for (const [token] of text.matchAll(/\d+(?:\.\d+)?|\s+|./gu)) {
      if (/^\s/u.test(token)) {
        if (upright) atoms.push(glyph("\u00a0"));
      } else if (token === "-") {
        // A literal hyphen in an operator prints as one. Math means a minus sign.
        atoms.push(upright ? glyph("\u2010", true) : glyph("\u2212"));
      } else if (/^\p{L}$/u.test(token) || /^[=+<>()[\]|/,;:]$/u.test(token))
        atoms.push(glyph(token));
      else atoms.push(glyph(token === "'" && !upright ? "\u2032" : token, true));
    }
    return upright && atoms.length ? [{ kind: "row", mathGroup: "roman", items: atoms }] : atoms;
  }

  function pieces(node: Extract<InkNode, { kind: "run" }>): InkNode[] {
    const whole = expansionRange(expansion, node.from, node.to);
    if (whole) {
      const run: InkNode = { ...node, ...whole };
      if (
        bareArguments.has(node) ||
        expansion.segments.some((s) => s.bare && s.from === whole.from && s.to === whole.to)
      )
        bareArguments.add(run);
      return [run];
    }
    if (!node.text) return [];
    const parts: InkNode[] = [];
    let at = node.from;
    const fixed = (to: number) => {
      if (at < to)
        parts.push(
          ...generated(node.text.slice(at - node.from, to - node.from), !!node.upright).map(
            (part) =>
              part.kind === "symbol" && node.delimiterSize
                ? { ...part, delimiterSize: node.delimiterSize }
                : part,
          ),
        );
      at = to;
    };
    for (const segment of expansion.segments) {
      const from = Math.max(at, segment.start);
      const to = Math.min(node.to, segment.end);
      if (from >= to) continue;
      const range = expansionRange(expansion, from, to);
      if (!range) continue;
      fixed(from);
      const run: InkNode = {
        ...node,
        ...range,
        text: node.text.slice(from - node.from, to - node.from),
      };
      if (segment.bare) bareArguments.add(run);
      parts.push(run);
      at = to;
    }
    fixed(node.to);
    return parts;
  }

  function single(node: InkNode): InkNode {
    const parts = visit(node);
    return parts.length === 1
      ? parts[0]!
      : parts.length
        ? { kind: "row", items: parts }
        : glyph("");
  }

  function visit(node: InkNode): InkNode[] {
    if (node.kind === "run") return pieces(node);
    const result = convert(node);
    const placement = scriptPlacement(node);
    if (placement) limitPlacement.set(result, placement);
    for (const { from, to, matrix, operatorEnd } of selectionScopes.get(node) ?? []) {
      const range = expansionRange(expansion, from, to);
      if (!range) continue;
      scoped(result, range.from, range.to, matrix);
      if (operatorEnd !== undefined)
        selectionScopes.get(result)!.at(-1)!.operatorEnd = range.from + operatorEnd - from;
    }
    return [result];
  }

  function convert(node: Exclude<InkNode, { kind: "run" }>): InkNode {
    switch (node.kind) {
      case "symbol": {
        const own = expansionRange(expansion, node.from, node.to);
        const item = { ...node, ...(own ?? call) };
        // Only an argument can hold the operator prefix that Backspace unwraps.
        if (!own) delete item.operatorPrefix;
        return item;
      }
      case "row": {
        const operator = operatorNames.get(node);
        const name = operator && !hasArgument(node) ? operatorText(node, false)?.trim() : undefined;
        if (name) {
          return glyph(name);
        }
        const items = node.items.flatMap(visit);
        const only = items.length === 1 ? items[0] : undefined;
        // Caret stops around a generated structure are gone, and their row with them.
        if (only && Object.keys(node).length === 2) return only;
        return {
          ...node,
          items: items.length ? items : [glyph("")],
          ...(node.annotation ? { annotation: single(node.annotation) } : {}),
        };
      }
      case "grid":
        return { ...node, rows: node.rows.map((cells) => cells.map(single)) };
      case "frac":
        return { ...node, top: single(node.top), bottom: single(node.bottom) };
      case "root":
        return {
          ...node,
          body: single(node.body),
          ...(node.index ? { index: single(node.index) } : {}),
        };
      case "script": {
        return {
          ...node,
          base: single(node.base),
          ...(node.sup ? { sup: single(node.sup) } : {}),
          ...(node.sub ? { sub: single(node.sub) } : {}),
        };
      }
      case "block":
        return node;
    }
  }

  function hasArgument(node: InkNode): boolean {
    if (node.kind === "row") return node.items.some(hasArgument);
    return (
      (node.kind === "run" || node.kind === "symbol") &&
      !!expansionRange(expansion, node.from, node.to)
    );
  }

  return single(root);
}
