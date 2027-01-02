import { msg } from "gt-react";
/** Presentation groups share the catalog used for insertion and package discovery. */
/** `label` is a `msg()` string: resolve it with `useMessages()` where it is shown. */
export const MATH_PALETTE_GROUPS = [
  { id: "common", label: msg({ context: "math symbol category" })`Common`, categories: [] },
  {
    id: "structures",
    label: msg({ context: "math symbol category" })`Structures`,
    categories: ["structures", "frac-square", "sqrt-square"],
  },
  {
    id: "annotations",
    label: msg({ context: "math symbol category" })`Labels`,
    categories: ["annotations"],
  },
  {
    id: "greek",
    label: msg({ context: "math symbol category" })`Greek`,
    categories: ["latex_greek"],
  },
  {
    id: "operators",
    label: msg({ context: "math symbol category" })`Operators`,
    categories: ["latex_bop", "latex_ams_ops"],
  },
  { id: "sets", label: msg({ context: "math symbol category" })`Sets`, categories: [] },
  {
    id: "relations",
    label: msg({ context: "math symbol category" })`Relations`,
    categories: ["latex_brel", "latex_ams_rel", "latex_ams_nrel"],
  },
  {
    id: "arrows",
    label: msg({ context: "math symbol category" })`Arrows`,
    categories: ["latex_arrow", "latex_ams_arrows"],
  },
  {
    id: "large",
    label: msg({ context: "math symbol category" })`Calculus`,
    categories: ["latex_varsz"],
  },
  {
    id: "accents",
    label: msg({ context: "math symbol category" })`Accents`,
    categories: ["latex_deco"],
  },
  {
    id: "brackets",
    label: msg({ context: "math symbol category" })`Brackets`,
    categories: ["latex_delim"],
  },
  {
    id: "functions",
    label: msg({ context: "math symbol category" })`Functions`,
    categories: ["functions"],
  },
  {
    id: "alphabets",
    label: msg({ context: "math symbol category" })`Alphabets`,
    categories: ["font"],
  },
  {
    id: "spacing",
    label: msg({ context: "math symbol category" })`Spacing`,
    categories: ["space"],
  },
  {
    id: "other",
    label: msg({ context: "math symbol category" })`More`,
    categories: ["latex_dots", "style", "latex_misc", "latex_ams_misc"],
  },
] as const;
export type MathSymbolIllustration =
  | { kind: "spacing"; width: number; negative: boolean }
  | { kind: "phantom"; axis: "both" | "horizontal" | "vertical" }
  | { kind: "smash"; side: "both" | "top" | "bottom" }
  | { kind: "overlap"; align: "left" | "center" | "right" };

export interface MathSymbolOutline {
  viewBox: string;
  body: string;
}

export interface PaletteSymbol {
  id: string;
  label: string;
  glyph: string | undefined;
  preview: () => {
    markup: string;
    illustration: MathSymbolIllustration | null;
    outline: MathSymbolOutline | null;
  };
}
export interface PaletteView {
  hasMacros: boolean;
  has: (id: string) => boolean;
  find: (query: string) => PaletteSymbol[];
  group: (category: string) => PaletteSymbol[];
  saved: (ids: readonly string[]) => PaletteSymbol[];
}
