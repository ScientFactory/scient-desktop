export const MATH_BRACKETS = [
  { value: "round", left: "(", right: ")" },
  { value: "square", left: "[", right: "]" },
  { value: "brace", left: "{", right: "}" },
  { value: "angle", left: "⟨", right: "⟩" },
  { value: "bar", left: "|", right: "|" },
  { value: "double-bar", left: "‖", right: "‖" },
  { value: "floor", left: "⌊", right: "⌋" },
  { value: "ceiling", left: "⌈", right: "⌉" },
  { value: "none", left: "None", right: "None" },
] as const;

export type MathBracket = (typeof MATH_BRACKETS)[number]["value"];
export const MATH_BRACKET_SIZES = ["auto", "normal", "big", "Big", "bigg", "Bigg"] as const;
export type MathBracketSize = (typeof MATH_BRACKET_SIZES)[number];

export interface BracketChoice {
  left: MathBracket;
  right: MathBracket;
  size: MathBracketSize;
}
