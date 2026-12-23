import { fontForLatexCode } from "@scientfactory/scient-markdown/fonts";
/** Dimensions are kept in TeX points or inches until the presentation boundary. */
import { msg } from "gt-react";
import { latexDocumentLanguage, latexLanguageFont } from "./latexLanguage";
import { latexPreambleEnd } from "./latexSourceSyntax";

export const TEX_POINTS_PER_INCH = 72.27;
export const CSS_PIXELS_PER_INCH = 96;

export type LatexVisualListKind = "itemize" | "enumerate" | "description";
export interface LatexVisualListLayout {
  readonly topSepEm: number;
  readonly itemSepEm: number;
  readonly parsepEm: number;
  readonly leftMarginEm: number;
  readonly nested?: LatexVisualListLayout;
}

export { latexVisualFontMetrics } from "@scientfactory/scient-document/latex";

/** Labels are `msg()` strings: resolve them with `useMessages()` where they are shown. */
export const LATEX_PAPER_SIZES = {
  letter: { label: msg({ context: "paper size" })`Letter`, width: 8.5, height: 11 },
  a4: { label: "A4", width: 210 / 25.4, height: 297 / 25.4 },
  a5: { label: "A5", width: 148 / 25.4, height: 210 / 25.4 },
  b5: { label: "B5", width: 176 / 25.4, height: 250 / 25.4 },
  legal: { label: msg({ context: "paper size" })`Legal`, width: 8.5, height: 14 },
  executive: { label: msg({ context: "paper size" })`Executive`, width: 7.25, height: 10.5 },
} as const;

export interface LatexVisualLayoutProfile {
  readonly documentClass: string;
  readonly paper: keyof typeof LATEX_PAPER_SIZES;
  readonly paperWidthIn: number;
  readonly paperHeightIn: number;
  readonly baseFontPt: 10 | 11 | 12;
  readonly fontSizePt: number;
  readonly fontFamily: string;
  readonly marginTopIn: number;
  readonly marginRightIn: number;
  readonly marginBottomIn: number;
  readonly marginLeftIn: number;
  readonly lineHeight: number;
  readonly paragraphIndentEm: number;
  readonly paragraphGapEm: number;
  readonly columnGapPt: number;
  readonly columnRulePt: number;
  readonly indentAfterHeading: boolean;
  readonly textAlign: "justify" | "left";
  readonly sectionSizePt: number;
  readonly subsectionSizePt: number;
  readonly subsubsectionSizePt: number;
  readonly titleSizePt: number;
  readonly authorSizePt: number;
  readonly lists: Readonly<Record<LatexVisualListKind, LatexVisualListLayout>>;
  readonly twoSided: boolean;
  readonly bindingOffsetIn: number;
  readonly sectionBefore: string;
  readonly sectionAfter: string;
  readonly sansFontFamily: string;
  readonly monoFontFamily: string;
}

export function latexLengthInches(value: string): number | null {
  const match = /^\s*(-?(?:\d+(?:\.\d*)?|\.\d+))\s*(in|cm|mm|pt|bp|pc|sp)\s*$/u.exec(value);
  if (!match) return null;
  const amount = Number(match[1]);
  const units: Record<string, number> = {
    in: 1,
    cm: 1 / 2.54,
    mm: 1 / 25.4,
    pt: 1 / TEX_POINTS_PER_INCH,
    bp: 1 / 72,
    pc: 12 / TEX_POINTS_PER_INCH,
    sp: 1 / (65536 * TEX_POINTS_PER_INCH),
  };
  return Number.isFinite(amount) ? amount * units[match[2]!]! : null;
}

function lengthEm(value: string, fontSizePt: number): number | null {
  // The natural part of glue determines the preview; stretch/shrink is TeX's job.
  const natural = value.split(/\s+(?:plus|minus)\s+/u)[0] ?? "";
  const em = /^\s*(-?(?:\d+(?:\.\d*)?|\.\d+))\s*em\s*$/u.exec(natural);
  if (em) return Number(em[1]);
  const inches = latexLengthInches(natural);
  return inches === null ? null : (inches * TEX_POINTS_PER_INCH) / fontSizePt;
}

function withoutComments(source: string): string {
  return source
    .split(/\r?\n/u)
    .map((line) => {
      for (let index = 0; index < line.length; index += 1) {
        if (line[index] === "\\") {
          index += 1;
          continue;
        }
        if (line[index] === "%") return line.slice(0, index);
      }
      return line;
    })
    .join("\n");
}

function optionList(value: string): string[] {
  // geometry accepts pairs such as hmargin={2cm,3cm}.
  return value
    .split(/,(?![^{}]*\})/u)
    .map((option) => option.trim())
    .filter(Boolean);
}

/** A bounded interpretation of familiar class/geometry settings, never a TeX evaluator. */
const profileCache = new Map<string, LatexVisualLayoutProfile>();

// Body edits revisit the same layout many times. Reuse only a boundary
// already verified by the scanner, including the entire first environment
// opener. An ambiguous or non-canonical opener always goes through the scanner.
const documentOpener = "\\begin{document}";
let recentLayout: { prefix: string; profile: LatexVisualLayoutProfile } | undefined;

function rememberLayout(source: string, end: number, profile: LatexVisualLayoutProfile) {
  if (
    end <= 65_536 &&
    source.startsWith(documentOpener, end) &&
    source.indexOf("\\begin") === end
  ) {
    // A sliced string can keep the entire manuscript alive after its tab closes.
    const prefix = JSON.parse(
      JSON.stringify(source.slice(0, end + documentOpener.length)),
    ) as string;
    recentLayout = { prefix, profile };
  }
  return profile;
}

export function latexVisualLayoutProfile(source: string): LatexVisualLayoutProfile {
  if (recentLayout && source.startsWith(recentLayout.prefix)) return recentLayout.profile;
  const end = latexPreambleEnd(source);
  const preamble = withoutComments(source.slice(0, end));
  const cached = profileCache.get(preamble);
  if (cached) return rememberLayout(source, end, cached);
  const depthAt = new Uint32Array(preamble.length + 1);
  let depth = 0;
  for (let index = 0; index < preamble.length; index += 1) {
    depthAt[index] = depth;
    if (preamble[index] === "\\") {
      index += 1;
      depthAt[index] = depth;
    } else if (preamble[index] === "{") depth += 1;
    else if (preamble[index] === "}") depth = Math.max(0, depth - 1);
  }
  const topLevel = (pattern: RegExp) =>
    [...preamble.matchAll(pattern)].filter((match) => depthAt[match.index] === 0);
  const classMatch = topLevel(/\\documentclass\s*(?:\[([^\]]*)\])?\s*\{([^{}]+)\}/gu)[0];
  const classOptions = optionList(classMatch?.[1] ?? "");
  const documentClass = classMatch?.[2]?.trim() || "article";
  const baseFontPt = classOptions.includes("12pt") ? 12 : classOptions.includes("11pt") ? 11 : 10;
  // Standard LaTeX's 11pt option uses a 10.95pt normal font.
  const fontSizePt = baseFontPt === 11 ? 10.95 : baseFontPt;
  const baselinePt = baseFontPt === 11 ? 13.6 : baseFontPt === 12 ? 14.5 : 12;
  const packages = new Set<string>();
  const geometry = new Map<string, string>();
  const readGeometry = (options: string) => {
    for (const option of optionList(options)) {
      const equal = option.indexOf("=");
      const key = (equal < 0 ? option : option.slice(0, equal)).trim();
      const value =
        equal < 0
          ? "true"
          : option
              .slice(equal + 1)
              .trim()
              .replace(/^\{(.*)\}$/u, "$1");
      if (key === "paper" || Object.hasOwn(LATEX_PAPER_SIZES, key.replace(/paper$/u, ""))) {
        geometry.delete("paper");
        for (const name of Object.keys(LATEX_PAPER_SIZES)) geometry.delete(`${name}paper`);
      }
      if ((key === "portrait" || key === "landscape") && value === "true")
        geometry.delete(key === "portrait" ? "landscape" : "portrait");
      geometry.set(key, value);
      // Later shorthand assignments must override earlier individual margins.
      const sides =
        key === "margin"
          ? ["top", "bottom", "left", "right"]
          : key === "hmargin"
            ? ["left", "right"]
            : key === "vmargin"
              ? ["top", "bottom"]
              : [];
      const pair = value.split(",");
      sides.forEach((side, index) => geometry.set(side, pair[index % pair.length]!.trim()));
      if (key === "inner") geometry.set("left", value);
      if (key === "outer") geometry.set("right", value);
    }
  };
  readGeometry(
    classOptions.filter((option) => /paper$|^(?:landscape|portrait)$/u.test(option)).join(","),
  );
  let lastGeometry = -1;
  for (const match of topLevel(
    /\\(?:usepackage|RequirePackage)\s*(?:\[([^\]]*)\])?\s*\{([^{}]+)\}|\\geometry\s*\{((?:[^{}]|\{[^{}]*\})*)\}/gu,
  )) {
    if (match[2]) {
      const names = optionList(match[2]);
      names.forEach((name) => packages.add(name));
      if (!names.includes("geometry")) continue;
      readGeometry(match[1] ?? "");
    } else readGeometry(match[3] ?? "");
    lastGeometry = match.index;
  }
  let paper: keyof typeof LATEX_PAPER_SIZES = "letter";
  for (const [key, value] of geometry) {
    const name = key === "paper" ? value.replace(/paper$/u, "") : key.replace(/paper$/u, "");
    if (Object.hasOwn(LATEX_PAPER_SIZES, name)) paper = name as typeof paper;
  }
  const dimensions = LATEX_PAPER_SIZES[paper];
  let paperWidthIn = latexLengthInches(geometry.get("paperwidth") ?? "") ?? dimensions.width;
  let paperHeightIn = latexLengthInches(geometry.get("paperheight") ?? "") ?? dimensions.height;
  if (geometry.get("landscape") === "true")
    [paperWidthIn, paperHeightIn] = [paperHeightIn, paperWidthIn];
  paperWidthIn = paperWidthIn > 0 ? paperWidthIn : dimensions.width;
  paperHeightIn = paperHeightIn > 0 ? paperHeightIn : dimensions.height;

  // Standard classes.dtx dimensions. Custom classes retain a conservative profile.
  // https://github.com/latex3/latex2e/blob/main/base/classes.dtx
  const standardClass = /^(?:article|report|book)$/u.test(documentClass);
  const standardWidth = Math.min(
    paperWidthIn - 2,
    (baseFontPt === 12 ? 390 : baseFontPt === 11 ? 360 : 345) / TEX_POINTS_PER_INCH,
  );
  const standardHeight =
    (Math.floor(((paperHeightIn - 3.5) * TEX_POINTS_PER_INCH) / baselinePt) * baselinePt +
      baseFontPt) /
    TEX_POINTS_PER_INCH;
  const hasGeometry = packages.has("geometry") || topLevel(/\\geometry\s*\{/gu).length > 0;
  const horizontalSpace =
    standardClass && !hasGeometry ? paperWidthIn - standardWidth : paperWidthIn * 0.3;
  const verticalSpace =
    standardClass && !hasGeometry ? paperHeightIn - standardHeight : paperHeightIn * 0.3;
  const twoSided =
    classOptions.includes("twoside") ||
    (documentClass === "book" && !classOptions.includes("oneside"));
  const defaultLeft = horizontalSpace * (twoSided ? 0.4 : 0.5);
  const headerPt = 12 + (documentClass === "book" ? (baseFontPt === 10 ? 18.0675 : 19.873) : 25);
  const defaultTop =
    standardClass && !hasGeometry
      ? verticalSpace / 2 + (headerPt - 30) / (2 * TEX_POINTS_PER_INCH)
      : verticalSpace * 0.4;
  const horizontal = (first: string, second: string, total: number, fallback: number) => {
    const a = latexLengthInches(geometry.get(first) ?? "");
    const b = latexLengthInches(geometry.get(second) ?? "");
    return [
      a ?? (b === null ? fallback : total - b),
      b ?? (a === null ? total - fallback : total - a),
    ] as const;
  };
  let [marginLeftIn, marginRightIn] = horizontal("left", "right", horizontalSpace, defaultLeft);
  let [marginTopIn, marginBottomIn] = horizontal("top", "bottom", verticalSpace, defaultTop);
  const explicitWidth = latexLengthInches(geometry.get("textwidth") ?? geometry.get("width") ?? "");
  const explicitHeight = latexLengthInches(
    geometry.get("textheight") ?? geometry.get("height") ?? "",
  );
  if (explicitWidth !== null && explicitWidth > 0 && explicitWidth < paperWidthIn) {
    marginLeftIn = geometry.has("left") ? marginLeftIn : (paperWidthIn - explicitWidth) / 2;
    marginRightIn = paperWidthIn - explicitWidth - marginLeftIn;
  }
  if (explicitHeight !== null && explicitHeight > 0 && explicitHeight < paperHeightIn) {
    marginTopIn = geometry.has("top") ? marginTopIn : (paperHeightIn - explicitHeight) * 0.4;
    marginBottomIn = paperHeightIn - explicitHeight - marginTopIn;
  }
  // Keep invalid/incomplete input from making the editing surface unusable.
  const fitMargins = (first: number, second: number, size: number) => {
    const a = Math.max(0, first),
      b = Math.max(0, second);
    const scale = Math.min(1, (size * 0.9) / Math.max(a + b, 0.001));
    return [a * scale, b * scale] as const;
  };
  const bindingOffsetIn = Math.max(0, latexLengthInches(geometry.get("bindingoffset") ?? "") ?? 0);
  marginLeftIn += bindingOffsetIn;
  // Explicit lengths following geometry override its computed registers.
  // Changing the left edge alone preserves the measure, not the right margin.
  for (const match of topLevel(
    /\\setlength\s*\{\\(textwidth|oddsidemargin|textheight|topmargin)\}\s*\{([^{}]+)\}/gu,
  )) {
    if (match.index < lastGeometry) continue;
    const value = latexLengthInches(match[2]!);
    if (value === null) continue;
    if (match[1] === "topmargin") {
      // TeX places the header here. The body starts below the header and its gap.
      if (
        standardClass &&
        !topLevel(/\\(?:headheight|headsep|voffset)\b/gu).length &&
        !geometry.has("headheight") &&
        !geometry.has("headsep")
      ) {
        const top = 1 + value + headerPt / TEX_POINTS_PER_INCH;
        const height = paperHeightIn - marginTopIn - marginBottomIn;
        if (top >= 0 && height > 0 && top + height <= paperHeightIn) {
          marginTopIn = top;
          marginBottomIn = paperHeightIn - top - height;
        }
      }
      continue;
    }
    if (match[1] === "textheight") {
      if (value > 0 && value + marginTopIn <= paperHeightIn)
        marginBottomIn = paperHeightIn - marginTopIn - value;
      continue;
    }
    const width = match[1] === "textwidth" ? value : paperWidthIn - marginLeftIn - marginRightIn;
    const left = match[1] === "oddsidemargin" ? 1 + value : marginLeftIn;
    if (width > 0 && left >= 0 && left + width <= paperWidthIn) {
      marginLeftIn = left;
      marginRightIn = paperWidthIn - left - width;
    }
  }
  [marginLeftIn, marginRightIn] = fitMargins(marginLeftIn, marginRightIn, paperWidthIn);
  [marginTopIn, marginBottomIn] = fitMargins(marginTopIn, marginBottomIn, paperHeightIn);

  let spread = 1;
  let columnGapPt = 10,
    columnRulePt = 0;
  for (const match of topLevel(/\\setlength\s*\{\\(columnsep|columnseprule)\}\s*\{([^{}]+)\}/gu)) {
    const value = lengthEm(match[2]!, fontSizePt);
    if (value === null || value < 0) continue;
    if (match[1] === "columnsep") columnGapPt = value * fontSizePt;
    else columnRulePt = value * fontSizePt;
  }
  let paragraphIndentEm = packages.has("parskip") ? 0 : baseFontPt === 10 ? 1.5 : 17 / fontSizePt;
  let paragraphGapEm = packages.has("parskip") ? baselinePt / fontSizePt / 2 : 0;
  for (const match of topLevel(
    /\\(?:linespread|setstretch)\s*\{([^{}]+)\}|\\(onehalfspacing|doublespacing|singlespacing)\b|\\setlength\s*\{\\(parindent|parskip)\}\s*\{([^{}]+)\}|\\(parindent|parskip)\s*=\s*(-?[\d.]+\s*(?:pt|cm|mm|in|em))\b/gu,
  )) {
    if (match[1]) {
      const value = Number(match[1]);
      if (Number.isFinite(value) && value > 0) spread = value;
    }
    if (match[2])
      spread =
        match[2] === "singlespacing"
          ? 1
          : match[2] === "onehalfspacing"
            ? baseFontPt === 10
              ? 1.25
              : baseFontPt === 11
                ? 1.213
                : 1.241
            : baseFontPt === 10
              ? 1.667
              : baseFontPt === 11
                ? 1.618
                : 1.655;
    if (match[3] || match[5]) {
      const value = lengthEm(match[4] ?? match[6] ?? "", fontSizePt);
      if (value !== null) {
        if ((match[3] ?? match[5]) === "parindent") paragraphIndentEm = value;
        else paragraphGapEm = value;
      }
    }
  }
  let fontFamily = '"KaTeX_Main", "Cambria", "Times New Roman", serif';
  if (["times", "mathptmx", "newtxtext", "tgtermes"].some((name) => packages.has(name)))
    fontFamily = '"TeX Gyre Termes", "Times New Roman", serif';
  if (["palatino", "mathpazo", "newpxtext", "tgpagella"].some((name) => packages.has(name)))
    fontFamily = '"TeX Gyre Pagella", "Palatino Linotype", "Palatino", serif';
  const family = topLevel(/\\renewcommand\s*\{\\familydefault\}\s*\{\\?([A-Za-z0-9]+)\}/gu).at(
    -1,
  )?.[1];
  const language = latexDocumentLanguage(source);
  if (family === "sfdefault") fontFamily = '"KaTeX_SansSerif", "Arial", sans-serif';
  else if (family === "ttdefault") fontFamily = '"KaTeX_Typewriter", monospace';
  else
    fontFamily = fontForLatexCode(family)?.css ?? latexLanguageFont(language.mainFont, fontFamily);
  if (language.main === "hebrew") fontFamily = latexLanguageFont(language.hebrewFont, fontFamily);
  const lists = {} as Record<LatexVisualListKind, LatexVisualListLayout>;
  const listSettings = topLevel(/\\setlist\s*(?:\[([^\]]*)\])?\s*\{([^{}]*)\}/gu);
  for (const kind of ["itemize", "enumerate", "description"] as const) {
    const settings = new Map<string, string>();
    // enumitem applies global settings before type settings, regardless of
    // their source order. Only first-level settings belong to this profile.
    for (const typed of [false, true]) {
      for (const match of listSettings) {
        const targets = optionList(match[1] ?? "");
        const types = targets.filter((target) => !/^\d+$/u.test(target));
        const level = targets.find((target) => /^\d+$/u.test(target));
        if (level && level !== "1") continue;
        if (typed ? !types.includes(kind) : types.length > 0) continue;
        for (const option of optionList(match[2] ?? "")) {
          const [key, value = ""] = option.split("=").map((part) => part.trim());
          if (key === "nosep" || key === "noitemsep") {
            settings.set("itemsep", "0pt");
            settings.set("parsep", "0pt");
            if (key === "nosep") settings.set("topsep", "0pt");
          } else if (key) settings.set(key, value);
        }
      }
    }
    const length = (name: string, points: number) =>
      lengthEm(settings.get(name) ?? `${points}pt`, fontSizePt) ?? points / fontSizePt;
    lists[kind] = {
      nested: {
        topSepEm: length("topsep", baseFontPt === 12 ? 5 : baseFontPt === 11 ? 4.5 : 4),
        itemSepEm: length("itemsep", baseFontPt === 12 ? 2.5 : 2),
        parsepEm: length("parsep", baseFontPt === 12 ? 2.5 : 2),
        leftMarginEm:
          settings.get("leftmargin") === "*"
            ? kind === "itemize"
              ? 1
              : kind === "enumerate"
                ? 1.25
                : 2.2
            : (lengthEm(settings.get("leftmargin") ?? "2.2em", fontSizePt) ?? 2.2),
      },
      topSepEm: length("topsep", baseFontPt === 12 ? 10 : baseFontPt === 11 ? 9 : 8),
      itemSepEm: length("itemsep", baseFontPt === 10 ? 4 : baseFontPt === 11 ? 4.5 : 5),
      parsepEm: length("parsep", baseFontPt === 10 ? 4 : baseFontPt === 11 ? 4.5 : 5),
      // Standard first-level bullet and "1." metrics; custom label formats
      // still require the compiler's label measurement.
      leftMarginEm:
        settings.get("leftmargin") === "*"
          ? kind === "itemize"
            ? 1
            : kind === "enumerate"
              ? 1.25
              : 2.5
          : (lengthEm(settings.get("leftmargin") ?? "2.5em", fontSizePt) ?? 2.5),
    };
  }
  const profile: LatexVisualLayoutProfile = {
    documentClass,
    paper,
    paperWidthIn,
    paperHeightIn,
    baseFontPt,
    fontSizePt,
    fontFamily,
    marginTopIn,
    marginRightIn,
    marginBottomIn,
    marginLeftIn,
    lineHeight: (baselinePt * spread) / fontSizePt,
    paragraphIndentEm,
    paragraphGapEm,
    columnGapPt,
    columnRulePt,
    indentAfterHeading: packages.has("indentfirst"),
    textAlign: topLevel(/\\(?:raggedright|RaggedRight)\b/gu).length > 0 ? "left" : "justify",
    sectionSizePt: baseFontPt === 12 ? 17.28 : 14.4,
    subsectionSizePt: baseFontPt === 12 ? 14.4 : 12,
    subsubsectionSizePt: fontSizePt,
    titleSizePt: baseFontPt === 12 ? 20.74 : 17.28,
    authorSizePt: baseFontPt === 12 ? 14.4 : 12,
    lists,
    twoSided,
    bindingOffsetIn,
    sectionBefore:
      topLevel(/\\titlespacing\*?\s*\{\\section\}\s*\{[^{}]*\}\s*\{([^{}]*)\}\s*\{([^{}]*)\}/gu).at(
        -1,
      )?.[1] ?? "",
    sectionAfter:
      topLevel(/\\titlespacing\*?\s*\{\\section\}\s*\{[^{}]*\}\s*\{([^{}]*)\}\s*\{([^{}]*)\}/gu).at(
        -1,
      )?.[2] ?? "",
    sansFontFamily: latexLanguageFont(
      topLevel(/\\setsansfont\s*(?:\[[^\]]*\])?\s*\{([^{}]+)\}/gu).at(-1)?.[1] ?? null,
      '"KaTeX_SansSerif", sans-serif',
    ),
    monoFontFamily: latexLanguageFont(
      topLevel(/\\setmonofont\s*(?:\[[^\]]*\])?\s*\{([^{}]+)\}/gu).at(-1)?.[1] ?? null,
      '"KaTeX_Typewriter", monospace',
    ),
  };
  const sectionFont = topLevel(
    /\\titleformat\s*\{\\section\}\s*\{\\normalfont\\fontsize\{([\d.]+)\}\{[\d.]+\}\\selectfont\\bfseries\}/gu,
  ).at(-1);
  if (sectionFont) Object.assign(profile, { sectionSizePt: Number(sectionFont[1]) });
  const titleFont = topLevel(
    /\\pretitle\s*\{\\begin\{center\}\\fontsize\{([\d.]+)\}\{[\d.]+\}\\selectfont\}/gu,
  ).at(-1);
  if (titleFont) Object.assign(profile, { titleSizePt: Number(titleFont[1]) });
  // A file without a document environment can have a manuscript-sized
  // preamble. Do not retain those strings in a session-wide layout cache.
  if (end <= 65_536) {
    if (profileCache.size >= 16) profileCache.delete(profileCache.keys().next().value!);
    profileCache.set(preamble, profile);
  }
  return rememberLayout(source, end, profile);
}

/** The standard Computer Modern setup substitutes unsupported explicit sizes; scalable fonts keep them. */
export function resolvedLatexFontSize(points: number, source: string): number {
  const preamble = source.slice(
    0,
    source.indexOf("\\begin{document}") < 0 ? source.length : source.indexOf("\\begin{document}"),
  );
  if (
    /\\(?:setmainfont|babelfont)\b|\\(?:usepackage|RequirePackage)(?:\[[^\]]*\])?\{[^{}]*\b(?:fontspec|fix-cm|lmodern|newtxtext|newpxtext|tgtermes|tgpagella)\b/u.test(
      preamble,
    )
  )
    return points;
  const sizes = [5, 6, 7, 8, 9, 10, 10.95, 12, 14.4, 17.28, 20.74, 24.88];
  return sizes.reduce((nearest, size) =>
    Math.abs(points - size) < Math.abs(points - nearest) ? size : nearest,
  );
}
