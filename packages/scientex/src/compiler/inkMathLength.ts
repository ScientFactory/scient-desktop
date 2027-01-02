import type { InkLength } from "../display";
import {
  latexLengthInches,
  TEX_POINTS_PER_INCH,
  type LatexVisualLayoutProfile,
} from "../latexVisualLayout";
import { latexClassColumns } from "../latexFrontMatterFields";

/** The document's normal text area. Local settings within a box can differ. */
export function documentLengths(layout: LatexVisualLayoutProfile, preamble: string) {
  const columns = latexClassColumns(preamble);
  const text =
    (layout.paperWidthIn - layout.marginLeftIn - layout.marginRightIn) * TEX_POINTS_PER_INCH;
  const line = (text - (columns - 1) * layout.columnGapPt) / columns;
  return new Map([
    ["textwidth", text],
    ["columnwidth", line],
    ["linewidth", line],
    ["baselineskip", layout.fontSizePt * layout.lineHeight],
    ["parindent", layout.fontSizePt * layout.paragraphIndentEm],
    ["columnsep", layout.columnGapPt],
  ]);
}

// A TeX unit ends the dimension. The next letter can be the start of a variable.
const factor = /^\s*(?:([+-])\s*)?(?:(\d+(?:[.,]\d*)?|[.,]\d+)\s*)?/u;
const dimension = /^(mu|em|ex|(?:true\s*)?(?:pt|mm|cm|in|bp|pc|sp))\s?/u;
const register = /^\\([A-Za-z@]+)\s*/u;
const mathSkips = new Map([
  ["thinmuskip", 3],
  ["medmuskip", 4],
  ["thickmuskip", 5],
]);

function measure(
  text: string,
  math: boolean,
  lengths: ReadonlyMap<string, number> | undefined,
  stretch = false,
): { length: InkLength; end: number } | undefined {
  const prefix = factor.exec(text)!;
  const [, sign, amount] = prefix;
  const width = (sign === "-" ? -1 : 1) * Number((amount ?? "1").replace(",", "."));
  if (!Number.isFinite(width)) return;
  const rest = text.slice(prefix[0].length);
  // Infinite stretch or shrink contributes no natural width.
  const infinite = stretch && amount && /^fil{1,3}\s?/u.exec(rest);
  if (infinite)
    return {
      length: { width: 0, unit: "pt" },
      end: prefix[0].length + infinite[0].length,
    };
  const named = register.exec(rest);
  const match = named ?? (amount && dimension.exec(rest));
  if (!match) return;
  const end = prefix[0].length + match[0].length;
  const unit = match[1]!;
  if (math) {
    const mu = named ? mathSkips.get(unit) : unit === "mu" ? 1 : undefined;
    if (mu === undefined) return;
    return { length: { width: width * (mu / 18), unit: "em" }, end };
  }
  if (!named && (unit === "em" || unit === "ex")) return { length: { width, unit }, end };
  let points: number | undefined;
  if (named) points = unit === "fill" ? 0 : lengths?.get(unit);
  else {
    const inches = latexLengthInches("1" + unit.replace(/^true\s*/u, ""));
    if (inches !== null) points = inches * TEX_POINTS_PER_INCH;
  }
  if (points === undefined || !Number.isFinite(width * points)) return;
  return { length: { width: width * points, unit: "pt" }, end };
}

/** Read all of a glue specification. Only its natural width is drawn. */
export function readMathLength(
  text: string,
  command: string,
  lengths?: ReadonlyMap<string, number>,
) {
  const mathUnits = command === "mkern" || command === "mskip" || command === "mspace";
  const natural = measure(text, mathUnits, lengths);
  if (!natural) return;
  let end = natural.end;
  if (command.endsWith("skip") || command.endsWith("space")) {
    for (const keyword of [/^\s*plus/u, /^\s*minus/u]) {
      const part = keyword.exec(text.slice(end));
      if (!part) continue;
      const rest = text.slice(end + part[0].length);
      const extra = measure(rest, mathUnits, lengths, true)?.end;
      if (!extra) return;
      end += part[0].length + extra;
    }
  }
  return { length: natural.length, end };
}

/** A kern or skip in text units keeps its size even when the math around it shrinks. */
export function spaceInFormula(space: InkLength, command: string): InkLength {
  return space.unit === "pt" || command.startsWith("m") ? space : { ...space, text: true };
}
