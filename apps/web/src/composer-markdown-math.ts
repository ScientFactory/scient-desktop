import { installMarkdownMathRanges } from "@t3tools/client-runtime/composer-editor/markdown-math";

// SCIENT-FORK:START — the composer reads formulas in source order, footnotes included (scient/math).
import { scientFormulaRanges } from "~/scient/math/scientFormulaRanges";

installMarkdownMathRanges(scientFormulaRanges);
// SCIENT-FORK:END
