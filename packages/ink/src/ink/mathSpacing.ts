import type { InkNode } from "@scientfactory/scientex/display";

type Row = Extract<InkNode, { kind: "row" }>;
type MathClass = NonNullable<Row["mathClass"]>;
/** TeX's display, text and script styles. Only the last drops the space of most operators. */
type MathStyle = "display" | "text" | "script";

/** The space TeX puts beside an atom, in em. */
export interface AtomSpace {
  before: number;
  after: number;
  /** A sign without a left or right operand. */
  unary?: true;
}
/** The space of each atom, by its position in the text of its node. Absent means none. */
export type FormulaSpacing = Map<InkNode, Map<number, AtomSpace>>;

const relation =
  /^[=<>:\u2190-\u21ff\u2208-\u220d\u221d\u2223-\u2226\u2236-\u223d\u2241-\u228b\u228f-\u2292\u22a2\u22a3\u22a5-\u22b8\u22c8\u22cd\u22d0\u22d1\u22d4-\u22ed\u27c2\u27f5-\u27ff\u2a7d-\u2ae0]/u;
const binary =
  /^[+\-*\u00b1\u00b7\u00d7\u00f7\u2020\u2021\u2022\u2212-\u2219\u2227-\u222a\u2240\u228c-\u228e\u2293-\u22a1\u22c4-\u22c7\u22c9-\u22cc\u22ce\u22cf\u22d2\u22d3\u25ef\u2a3f]/u;
const operator = /^(?:[\u220f-\u2211\u222b-\u2233\u22c0-\u22c3\u2a00-\u2a06]|\p{L}{2})/u;

function symbolClass(text: string): MathClass {
  if (/^[([{\u2308\u230a\u27e6\u27e8]|\($/u.test(text)) return "opening";
  if (/^[)\]}!?\u2309\u230b\u27e7\u27e9]/u.test(text)) return "closing";
  if (/^[,;]/u.test(text)) return "punctuation";
  if (/^[\u2026\u22ef\u22f1]/u.test(text)) return "inner";
  if (operator.test(text)) return "operator";
  return relation.test(text) ? "relation" : binary.test(text) ? "binary" : "ordinary";
}

/** The TeXbook, page 170, as tex.web writes it. 1, 3 and 4 do not apply in a script. */
const order: Record<MathClass, number> = {
  ordinary: 0,
  operator: 1,
  binary: 2,
  relation: 3,
  opening: 4,
  closing: 5,
  punctuation: 6,
  inner: 7,
};
const table = [
  "02340001",
  "22*40001",
  "33**3**3",
  "44*04004",
  "00*00000",
  "02340001",
  "11*11111",
  "12341011",
];
const widths: Readonly<Record<string, number>> = { 1: 3 / 18, 2: 3 / 18, 3: 4 / 18, 4: 5 / 18 };
function glue(left: MathClass, right: MathClass, style: MathStyle) {
  const entry = table[order[left]]![order[right]]!;
  return style === "script" && entry !== "2" ? 0 : (widths[entry] ?? 0);
}

interface Atom {
  readonly gaps: Map<number, AtomSpace>;
  readonly at: number;
  readonly style: MathStyle;
  kind: MathClass;
}

/** Most atoms have no gap. Only allocate entries that change the drawing. */
function gap({ gaps, at }: Atom): AtomSpace {
  let value = gaps.get(at);
  if (!value) {
    value = { before: 0, after: 0 };
    gaps.set(at, value);
  }
  return value;
}

/** A group that TeX reads as part of the surrounding list. */
function transparent(node: Row) {
  return !(
    node.presentation ||
    node.mathClass ||
    node.mathGroup ||
    node.stretchFences ||
    node.raise ||
    node.lap ||
    node.formula
  );
}

/**
 * TeX's space between the atoms of a formula and of every list inside it. It depends only on
 * the classes of neighbours, so the two renderers and all ways to write a formula share it.
 */
export function spaceFormula(root: InkNode, rootStyle: MathStyle, spacing: FormulaSpacing) {
  /** Space one list. An aligned cell continues the expression before its alignment point. */
  function list(nodes: readonly InkNode[], style: MathStyle, continued = false) {
    const atoms: Atom[] = [];
    for (const node of nodes) read(node, style, atoms);
    // The only atom of a group can lend it its class.
    const own = atoms.length === 1 ? atoms[0]!.kind : undefined;
    // A sign is binary only between two operands.
    for (const [i, atom] of atoms.entries()) {
      if (atom.kind !== "binary") continue;
      const left = atoms[i - 1]?.kind ?? (continued ? "ordinary" : undefined);
      const right = atoms[i + 1]?.kind;
      if (
        left &&
        !/^(?:binary|operator|relation|opening|punctuation)$/u.test(left) &&
        right &&
        !/^(?:relation|closing|punctuation)$/u.test(right)
      )
        continue;
      atom.kind = "ordinary";
      gap(atom).unary = true;
    }
    let left: Atom | undefined;
    for (const atom of atoms) {
      const kind = left?.kind ?? (continued ? "ordinary" : undefined);
      const width = kind ? glue(kind, atom.kind, atom.style) : 0;
      // The space belongs to the operator, and not to the letter beside it.
      if (width) {
        if (left && !/^(?:ordinary|opening|closing)$/u.test(left.kind)) gap(left).after = width;
        else gap(atom).before = width;
      }
      left = atom;
    }
    return own;
  }

  function read(node: InkNode, style: MathStyle, atoms: Atom[]) {
    const own = new Map<number, AtomSpace>();
    spacing.set(node, own);
    const script = style === "script" ? style : undefined;
    const add = (kind: MathClass, at = 0) => {
      atoms.push({ kind, style, gaps: own, at });
    };
    switch (node.kind) {
      case "run":
        if (node.upright || !node.math) {
          if (node.text) add("ordinary");
        } else if (!node.text) {
          if (!node.cellBoundary && !node.exit) add("ordinary");
        } else
          // Ordinary letters and digits have no intervening glue, and the
          // following operator owns any space after them.
          for (const { 0: token, index } of node.text.matchAll(/[\p{L}\p{N}]+|\S/gu))
            add(token.length > 1 ? "ordinary" : symbolClass(token), index);
        return;
      case "symbol":
        if (node.space || !node.text.trim()) return;
        if (node.chip || node.reference || node.prose) add("ordinary");
        else if (node.uprightOperator) add("operator");
        // The definition of this prefix also supplies the delimiters after it.
        else if (node.operatorPrefix) add("opening");
        // A colon is typed for a relation. Its command is for punctuation.
        else add(node.text === ":" ? "punctuation" : symbolClass(node.text));
        return;
      case "frac": {
        const inner =
          script ??
          (node.displayStyle || (style === "display" && !node.compact) ? "text" : "script");
        list([node.top], inner);
        list([node.bottom], inner);
        return add("ordinary");
      }
      case "root":
        list([node.body], style);
        if (node.index) list([node.index], "script");
        return add("ordinary");
      case "script": {
        const kind = list([node.base], style);
        for (const part of [node.sub, node.sup]) if (part) list([part], "script");
        return add(kind ?? "ordinary");
      }
      case "grid": {
        const aligned = node.env === "aligned";
        for (const cells of node.rows)
          for (const [column, cell] of cells.entries())
            list([cell], script ?? (aligned ? "display" : "text"), aligned && column % 2 === 1);
        return add(
          /^(?:round|square|brace|bar|doubleBar|cases)$/u.test(node.env) ? "inner" : "ordinary",
        );
      }
      case "row": {
        const { presentation, mathClass } = node;
        const named = node.mathStyle === "scriptscript" ? "script" : node.mathStyle;
        const inner =
          named ??
          (presentation === "math" || node.formula
            ? "text"
            : presentation === "display"
              ? "display"
              : style);
        if (transparent(node)) {
          for (const item of node.items) read(item, inner, atoms);
          return;
        }
        if (node.annotation) list([node.annotation], "script");
        if (node.stretchFences) {
          for (const fence of [node.items[0], node.items.at(-1)]) if (fence) list([fence], inner);
          list(node.items.slice(1, -1), inner);
          return add("inner");
        }
        const only = list(node.items, inner);
        if (mathClass) return add(mathClass);
        if (presentation === "underbrace" || presentation === "overbrace") return add("operator");
        // A label or a bold symbol leaves one operator what it is. Any other group is ordinary.
        const keeps =
          presentation === "overset" ||
          presentation === "underset" ||
          (presentation === "vector" && node.mathGroup !== "bold") ||
          presentation === "alphabet";
        return add(keeps && (only === "relation" || only === "binary") ? only : "ordinary");
      }
      case "block":
    }
  }
  list([root], rootStyle);
}
