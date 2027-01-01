export const LATEX_LIST_LEVELS = ["i", "ii", "iii", "iv"] as const;

export const LATEX_COUNTER_STYLES = {
  arabic: "decimal",
  alph: "lower-alpha",
  Alph: "upper-alpha",
  roman: "lower-roman",
  Roman: "upper-roman",
} as const;

/** Alternating literal text and counter names, including any empty outer text. */
export const latexListLabelParts = (template: string) =>
  template.split(/\\(arabic|alph|Alph|roman|Roman)\*/u);
