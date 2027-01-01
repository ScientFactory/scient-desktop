export type LatexTableAction =
  | { kind: "background" | "foreground"; scope: "cell" | "row" | "column" | "table"; color: string }
  | { kind: "stripes"; first: string; second: string; startRow: number }
  | { kind: "rule-color"; color: string }
  | {
      kind: "column";
      alignment: "left" | "center" | "right";
      width: string;
      wrapping: "natural" | "fixed" | "flexible";
    }
  | { kind: "rule"; edge: "above" | "below"; enabled: boolean }
  | { kind: "merge" | "split" }
  | { kind: "caption-position"; position: "above" | "below" }
  | { kind: "placement"; value: string }
  | { kind: "multipage" }
  | {
      kind: "row" | "column-structure";
      operation: "insert-before" | "insert-after" | "delete" | "previous" | "next";
    }
  | { kind: "repeat-header"; rows: number }
  | { kind: "continuation"; text: string };

export interface Artwork {
  frame: boolean;
  width: string | null;
  height: string | null;
  vertical: "center" | "bottom";
  angle: number;
}

type ListingStyle = {
  size: string;
  color: string;
  bold: boolean | null;
  italic: boolean | null;
  family: string;
};
export interface ListingPresentation {
  basic: ListingStyle;
  keyword: ListingStyle;
  comment: ListingStyle;
  string: ListingStyle;
  number: ListingStyle;
  language: string;
  numbers: string;
  frame: string;
  captionPosition: string;
  firstNumber: number;
  step: number;
  tabSize: number;
  numberSep: string | undefined;
  breakLines: boolean;
  showStringSpaces: boolean;
  numberBlankLines: boolean;
}
