/**
 * One description of every outer display environment Visual draws: what the math field wraps its
 * rows in, how its equation numbers are counted, and whether Visual edits its body or keeps it
 * locked. Parsing, the math field, numbering and references all read it from here.
 */
export interface LatexDisplayMathKind {
  /** The inner environment the math field draws the rows in, or null for a single formula. */
  readonly field: {
    readonly name: string;
    readonly opening: string;
    readonly closing: string;
  } | null;
  /** Whether the field's wrapper is itself an outer display, valid only at paragraph level. */
  readonly fieldIsOuter: boolean;
  /** `row` numbers each row; `display` numbers the whole display once, on its last row. */
  readonly unit: "row" | "display";
  readonly numbered: boolean;
  /** Fixed grids can only change cells within the original wrapper and column count. */
  readonly editable: true | "fixed-grid";
}

const field = (name: string, argument = "") => ({
  name,
  opening: `\\begin{${name}}${argument}`,
  closing: `\\end{${name}}`,
});

const KINDS: Readonly<Record<string, Omit<LatexDisplayMathKind, "numbered">>> = {
  equation: { field: null, fieldIsOuter: false, unit: "display", editable: true },
  align: { field: field("aligned"), fieldIsOuter: false, unit: "row", editable: true },
  flalign: { field: field("aligned"), fieldIsOuter: false, unit: "row", editable: true },
  gather: { field: field("gathered"), fieldIsOuter: false, unit: "row", editable: true },
  multline: { field: field("multline"), fieldIsOuter: true, unit: "display", editable: true },
  alignat: { field: field("aligned"), fieldIsOuter: false, unit: "row", editable: "fixed-grid" },
  eqnarray: {
    field: field("array", "{rcl}"),
    fieldIsOuter: false,
    unit: "row",
    editable: "fixed-grid",
  },
};

/** `displaymath` is the standard unnumbered display; it has no starred form. */
const DISPLAYMATH: LatexDisplayMathKind = {
  field: null,
  fieldIsOuter: false,
  unit: "display",
  numbered: false,
  editable: true,
};

export function latexDisplayMathKind(
  environment: string | null | undefined,
): LatexDisplayMathKind | null {
  if (!environment) return null;
  if (environment === "displaymath") return DISPLAYMATH;
  const starred = environment.endsWith("*");
  const base = starred ? environment.slice(0, -1) : environment;
  return Object.hasOwn(KINDS, base) ? { ...KINDS[base]!, numbered: !starred } : null;
}

export function isEditableLatexDisplayEnvironment(environment: string): boolean {
  return latexDisplayMathKind(environment)?.editable === true;
}

export function isFixedMathGrid(environment: string): boolean {
  return latexDisplayMathKind(environment)?.editable === "fixed-grid";
}

/** Outer displays, including `subequations`: never valid inside another formula. */
export function isOuterLatexDisplayEnvironment(environment: string): boolean {
  return environment === "subequations" || latexDisplayMathKind(environment) !== null;
}
