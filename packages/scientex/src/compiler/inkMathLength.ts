import type { InkLength } from "../display";
import { latexLengthInches, TEX_POINTS_PER_INCH } from "../latexVisualLayout";

// A TeX unit ends the dimension. The next letter can be the start of a variable.
const dimension = /^\s*([+-]?)\s*(\d+(?:\.\d*)?|\.\d+)\s*(mu|em|ex|pt|mm|cm|in|bp|pc|sp)\s?/u;

function measure(match: RegExpExecArray): InkLength | undefined {
  const [, sign, amount, unit] = match;
  const width = Number(sign! + amount!);
  if (!Number.isFinite(width)) return;
  if (unit === "em" || unit === "ex") return { width, unit };
  if (unit === "mu") return { width: width / 18, unit: "em" };
  const inches = latexLengthInches((sign === "-" ? "-" : "") + amount! + unit!);
  if (inches === null) return;
  const points = inches * TEX_POINTS_PER_INCH;
  return Number.isFinite(points) ? { width: points, unit: "pt" } : undefined;
}

/** The natural length, including the extent of any finite stretch and shrink in the source. */
export function readMathLength(text: string, command: string) {
  const mathUnits = command === "mkern" || command === "mskip" || command === "mspace";
  const match = dimension.exec(text);
  if (!match || (match[3] === "mu") !== mathUnits) return;
  const length = measure(match);
  if (!length) return;
  let end = match[0].length;
  if (command.endsWith("skip") || command.endsWith("space")) {
    for (const keyword of [/^\s*plus/u, /^\s*minus/u]) {
      const part = keyword.exec(text.slice(end));
      if (!part) continue;
      const extra = dimension.exec(text.slice(end + part[0].length));
      if (!extra || (extra[3] === "mu") !== mathUnits || !measure(extra)) return;
      end += part[0].length + extra[0].length;
    }
  }
  return { length, end };
}

/** A kern or skip in text units keeps its size even when the math around it shrinks. */
export function spaceInFormula(space: InkLength, command: string): InkLength {
  return space.unit === "pt" || command.startsWith("m") ? space : { ...space, text: true };
}
