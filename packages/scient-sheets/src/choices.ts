import type { NumberFormat } from "./formats.ts";
import type { DateOrder, Decimal, Region } from "./region.ts";

export type CellValue =
  | { readonly kind: "empty" }
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "number"; readonly value: number }
  | { readonly kind: "bool"; readonly value: boolean }
  | { readonly kind: "error"; readonly value: string }
  /** Without its leading `=`. */
  | { readonly kind: "formula"; readonly formula: string };

export type ReadAs =
  | "empty"
  | "text"
  | "number"
  | "date"
  | "time"
  | "logical"
  | "error"
  | "formula";

/** One way to read what was typed. */
export interface ReadingChoice {
  readonly as: ReadAs;
  /** Tells two readings of the same kind apart: the order of a date, the decimal sign, what a percent counts. */
  readonly way?: DateOrder | Decimal | "points" | "fractions";
  readonly value: CellValue;
  /** The format the cell takes; undefined keeps the one it has. */
  readonly format?: NumberFormat;
  /** Text Excel would turn into something else if it were entered again, so the file must say it is text. */
  readonly protect?: boolean;
  /** The number does not hold all that was typed: 00123 becomes 123. */
  readonly loses?: boolean;
  /** What to call this reading on screen: "4 Mar 2026", "1.234", "00123". */
  readonly label: string;
}

export interface Reading extends ReadingChoice {
  /** Other ways the same characters can be read. Empty when there is only one sensible way. */
  readonly others: readonly ReadingChoice[];
}

/** What is known about the cell and its column before reading. */
export interface ReadingContext {
  readonly region: Region;
  readonly date1904?: boolean;
  /** The cell's own format, or the one its column gives it. */
  readonly format?: NumberFormat;
  /** Whole numbers in this column are identifiers, so they stay text. */
  readonly identifiers?: boolean;
  /** How this column writes its dates and decimals, when that is known. `mixed` means it writes both ways. */
  readonly dateOrder?: DateOrder | "mixed";
  readonly decimal?: Decimal | "mixed";
  /** The format dates in this column already have. */
  readonly dateFormat?: NumberFormat;
  /** This column holds times, so 1:10 is one. */
  readonly times?: boolean;
  /** Whether numbers in a percent column are percents (12 is 12%) or fractions (0.12 is 12%). */
  readonly percent?: "points" | "fractions";
  /** An apostrophe at the start means text. True for typing, not for pasted or imported data. */
  readonly apostrophe?: boolean;
  /** The current year, for offering 2-5 as a date. */
  readonly year?: number;
}

/** Ways to read some characters. `stay` keeps them as text and only offers the rest; `doubt` offers text as well. */
export interface Found {
  readonly choices: readonly ReadingChoice[];
  readonly stay?: boolean;
  readonly doubt?: boolean;
}
