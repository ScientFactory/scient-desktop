import { latexWithoutComments, latexDocumentBoundary, latexPreambleEnd } from "./latexSourceSyntax";

export type LatexTextDirection = "ltr" | "rtl";
import type { LatexWritingLanguage } from "./settingsView";
export type { LatexWritingLanguage } from "./settingsView";
export const DEFAULT_HEBREW_DOCUMENT_FONT = "Times New Roman";

export const LATEX_DIRECTION_MARKS = [
  { command: "textenglish", name: "latexEnglish", direction: "ltr", language: "english" },
  { command: "texthebrew", name: "latexHebrew", direction: "rtl", language: "hebrew" },
  { command: "LR", name: "latexLR", direction: "ltr", language: null },
  { command: "RL", name: "latexRL", direction: "rtl", language: null },
  { command: "textLR", name: "latexTextLR", direction: "ltr", language: null },
  { command: "textRL", name: "latexTextRL", direction: "rtl", language: null },
  // xepersian's short forms.
  { command: "lr", name: "latexLr", direction: "ltr", language: null },
  { command: "rl", name: "latexRl", direction: "rtl", language: null },
  {
    command: "foreignlanguage{english}",
    name: "latexForeignEnglish",
    direction: "ltr",
    language: "english",
  },
  {
    command: "foreignlanguage{hebrew}",
    name: "latexForeignHebrew",
    direction: "rtl",
    language: "hebrew",
  },
] as const;

export function latexDirectionMark(name: string) {
  return LATEX_DIRECTION_MARKS.find((mark) => mark.name === name);
}

/** Only literal, top-level declarations are settings; macro bodies are not evaluated. */
function preambleDeclarations(source: string) {
  const clean = latexWithoutComments(source.slice(0, latexPreambleEnd(source)));
  const depths = new Int32Array(clean.length);
  let depth = 0;
  for (let at = 0; at < clean.length; at++) {
    depths[at] = depth;
    if (clean[at] === "\\") {
      at++;
      depths[at] = depth;
    } else if (clean[at] === "{") depth++;
    else if (clean[at] === "}") depth--;
  }
  return {
    clean,
    find: (pattern: RegExp) =>
      [...clean.matchAll(pattern)].filter((match) => depths[match.index] === 0),
  };
}

import { GUARDED_MAIN_FONT } from "@scientfactory/scient-document/latex";

export function latexDocumentLanguage(source: string) {
  const { find } = preambleDeclarations(source);
  const packages = find(/\\(?:usepackage|RequirePackage)\s*(?:\[([^\]]*)\])?\s*\{([^{}]*)\}/gu);
  const has = (name: string) =>
    packages.some((match) => match[2]!.split(",").some((part) => part.trim() === name));
  const defaults = find(/\\set(?:default|main)language\s*(?:\[[^\]]*\])?\s*\{([^{}]+)\}/gu);
  const babel = packages.find((match) =>
    match[2]!.split(",").some((part) => part.trim() === "babel"),
  );
  const babelOptions = (babel?.[1] ?? "").split(",").map((part) => part.trim());
  const provided = find(/\\babelprovide\s*(?:\[([^\]]*)\])?\s*\{([^{}]+)\}/gu);
  const providedMain = provided.findLast((match) =>
    (match[1] ?? "").split(",").some((option) => option.trim() === "main"),
  );
  const babelMain =
    babelOptions.find((part) => part.startsWith("main="))?.slice(5) ??
    babelOptions.findLast((part) => part.length > 0 && !part.includes("="));
  const main = defaults.at(-1)?.[1]?.trim() ?? providedMain?.[2]?.trim() ?? babelMain ?? "english";
  const languages = new Set<string>([main]);
  defaults.forEach((declaration) => languages.add(declaration[1]!.trim()));
  const otherLanguages = new Set<string>();
  for (const declaration of find(/\\setotherlanguages?\s*(?:\[[^\]]*\])?\s*\{([^{}]+)\}/gu))
    declaration[1]!.split(",").forEach((language) => {
      languages.add(language.trim());
      otherLanguages.add(language.trim());
    });
  if (babel)
    babelOptions
      .filter((part) => part.length > 0 && !part.includes("="))
      .forEach((language) => languages.add(language));
  provided.forEach((declaration) => languages.add(declaration[2]!.trim()));
  const babelFonts = find(
    /\\babelfont\s*(?:\[([^\]]*)\])?\s*\{(rm|sf|tt)\}\s*(?:\[[^\]]*\])?\s*\{([^{}]+)\}/gu,
  );
  const babelFont = (language: string, family = "rm") =>
    babelFonts.findLast(
      (match) =>
        match[2] === family && match[1]?.split(",").some((name) => name.trim() === language),
    )?.[3] ??
    babelFonts.findLast((match) => match[2] === family && !match[1])?.[3] ??
    null;
  const hebrewFont =
    babelFont("hebrew") ??
    find(
      /\\newfontfamily\s*(?:\{\\hebrewfont\}|\\hebrewfont\b)\s*(?:\[[^\]]*\])?\s*\{([^{}]+)\}/gu,
    ).at(-1)?.[1] ??
    null;
  const mainFont =
    babelFont(main) ??
    [...find(GUARDED_MAIN_FONT), ...find(/\\setmainfont\s*(?:\[[^\]]*\])?\s*\{([^{}]+)\}/gu)]
      .sort((a, b) => a.index - b.index)
      .at(-1)?.[1] ??
    null;
  const englishFont = babelFont("english") ?? mainFont;
  const languageTags = new Map<string, LatexWritingLanguage>();
  for (const declaration of find(/\\babeltags\s*\{([^{}]+)\}/gu)) {
    for (const tag of declaration[1]!.split(",")) {
      const pair = /^\s*([A-Za-z]+)\s*=\s*(english|hebrew)\s*$/u.exec(tag);
      if (pair) languageTags.set(pair[1]!, pair[2] as LatexWritingLanguage);
    }
  }
  const issues: string[] = [];
  if (!["english", "hebrew"].includes(main))
    issues.push(`Visual does not yet support the declared main language “${main}”.`);
  // The token after a newif names the flag being declared. Only a later use
  // can open a conditional. Comments are already blanked by the preamble reader.
  const uncertain = find(
    /\\(?:newif\s*\\if[A-Za-z@]+|(input|include|if[A-Za-z@]*)(?![A-Za-z@]))/gu,
  ).some((match) => match[1] !== undefined);
  if (uncertain)
    issues.push(
      "Language declarations in included files or conditional TeX cannot be resolved by Visual.",
    );
  if (babel && !babelMain && !providedMain && !defaults.length)
    issues.push("Visual could not resolve this Babel document's main language.");
  const polyglossia = has("polyglossia");
  return {
    main,
    // The main language sets the page's direction, whether or not Visual styles the language.
    direction: (latexLanguageDirection(main) === "rtl" ? "rtl" : "ltr") as LatexTextDirection,
    directionKnown: latexLanguageDirection(main) !== null,
    languages,
    otherLanguages,
    provider: polyglossia ? ("polyglossia" as const) : babel ? ("babel" as const) : null,
    hebrewFont,
    mainFont,
    englishFont,
    languageTags,
    resolved: issues.length === 0,
    issues,
    // bidi supplies pure direction switches; language switches also select the language's font.
    bidi:
      has("bidi") ||
      (polyglossia && [...languages].some((language) => RIGHT_TO_LEFT_LANGUAGES.has(language))) ||
      babelOptions.some((option) => /^bidi\s*=/u.test(option)),
    canConfigure:
      !babel &&
      latexPreambleEnd(source) < source.length &&
      (main === "english" || main === "hebrew") &&
      !uncertain &&
      find(/\\(?:babelprovide|babelfont)\b/gu).length === 0 &&
      !defaults.some((declaration) => declaration[0].includes("[")),
  };
}

export type LatexLanguageSetup = ReturnType<typeof latexDocumentLanguage>;

export function latexLanguageFont(font: string | null, fallback: string): string {
  // A LaTeX font declaration is data, never a CSS declaration or URL.
  return font && /^[\p{L}\p{N} ._()+-]+$/u.test(font)
    ? `${JSON.stringify(font)}, ${fallback}`
    : fallback;
}

const RIGHT_TO_LEFT_LANGUAGES = new Set([
  "hebrew",
  "arabic",
  "farsi",
  "persian",
  "urdu",
  "pashto",
  "sindhi",
  "syriac",
  "yiddish",
  "divehi",
  "dhivehi",
  "uyghur",
  "uighur",
  "centralkurdish",
  "sorani",
]);

/** Babel and Polyglossia names of languages written left to right. */
const LEFT_TO_RIGHT_LANGUAGES = new Set(
  [
    "english american british USenglish UKenglish canadian australian newzealand",
    "french francais acadian canadien german ngerman austrian naustrian swissgerman",
    "nswissgerman spanish catalan italian portuguese portuges brazilian brazil dutch",
    "afrikaans danish swedish norsk norwegian nynorsk finnish icelandic faroese polish",
    "czech slovak slovene slovenian croatian bosnian serbian serbianc russian ukrainian",
    "belarusian bulgarian macedonian greek polutonikogreek latin romanian hungarian magyar",
    "turkish estonian latvian lithuanian irish scottish welsh breton basque galician",
    "esperanto interlingua indonesian bahasa malay vietnamese albanian armenian georgian",
    "hindi bengali tamil telugu marathi sanskrit thai mongolian kazakh",
  ].flatMap((line) => line.split(" ")),
);

/**
 * The direction a named language is written in, or null when Visual does not know the name
 * or the script it uses (Kurdish and Punjabi are written in more than one).
 */
export function latexLanguageDirection(language: string): LatexTextDirection | null {
  if (RIGHT_TO_LEFT_LANGUAGES.has(language)) return "rtl";
  return LEFT_TO_RIGHT_LANGUAGES.has(language) ? "ltr" : null;
}

export function latexDirectionOpening(source: string, setup?: LatexLanguageSetup) {
  const opening = /^\\begin\{([A-Za-z]+\*?)\}/u.exec(source);
  if (!opening) return null;
  const environment = opening[1]!;
  const tagged = setup?.languageTags.get(environment);
  if (!tagged && !/^(english|hebrew|LTR|RTL|otherlanguage\*?)$/u.test(environment)) return null;
  let from = opening[0].length;
  let language: LatexWritingLanguage | null =
    tagged ?? (environment === "english" || environment === "hebrew" ? environment : null);
  let rightToLeft = environment === "RTL";
  if (environment.startsWith("otherlanguage")) {
    // A known language sets the passage's direction; only English and Hebrew also choose
    // Visual's language styling. An unknown name or an option form stays source.
    const argument = /^\s*\{([A-Za-z]+)\}/u.exec(source.slice(from));
    const named = argument && latexLanguageDirection(argument[1]!);
    if (!argument || !named) return null;
    language = ["english", "hebrew"].includes(argument[1]!)
      ? (argument[1] as LatexWritingLanguage)
      : null;
    rightToLeft = named === "rtl";
    from += argument[0].length;
  }
  // Options and uncommon variants stay source-owned rather than being silently dropped.
  if (/^\s*\[/u.test(source.slice(from))) return null;
  const direction: LatexTextDirection = rightToLeft || language === "hebrew" ? "rtl" : "ltr";
  return {
    environment,
    from,
    layout: {
      kind: "direction",
      direction,
      language,
      paragraphDirection: tagged || environment === "otherlanguage*" ? "inherit" : direction,
    },
  };
}

export function latexLanguageLabels(language: string) {
  return language === "hebrew"
    ? {
        abstract: "תקציר",
        contents: "תוכן העניינים",
        figures: "רשימת האיורים",
        tables: "רשימת הטבלאות",
        figure: "איור",
        table: "טבלה",
        references: "מקורות",
        keywords: "מילות מפתח",
        concepts: "CCS Concepts",
        cc: "העתקים",
        encl: 'רצ"ב',
        bibliography: "ביבליוגרפיה",
      }
    : {
        abstract: "Abstract",
        contents: "Contents",
        figures: "List of Figures",
        tables: "List of Tables",
        figure: "Figure",
        table: "Table",
        references: "References",
        keywords: "Keywords",
        concepts: "CCS Concepts",
        cc: "cc",
        encl: "encl",
        bibliography: "Bibliography",
      };
}

/** A deliberate settings action; never invoked just because Hebrew characters were typed. */
export function updateLatexLanguageSource(
  source: string,
  main: LatexWritingLanguage,
  font: string,
): string | null {
  const setup = latexDocumentLanguage(source);
  if (!setup.canConfigure || !/^[\p{L}\p{N} ._()+-]+$/u.test(font.trim())) return null;
  const { find } = preambleDeclarations(source);
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const end = latexDocumentBoundary(source)?.from ?? -1;
  if (end < 0) return null;
  const declarations = find(/\\set(?:default|main)language\s*(?:\[[^\]]*\])?\s*\{[^{}]+\}/gu);
  const fonts = find(
    /\\newfontfamily\s*(?:\{\\hebrewfont\}|\\hebrewfont\b)\s*(?:\[[^\]]*\])?\s*\{[^{}]+\}/gu,
  );
  if (fonts.length > 1) return null;
  // Loading Hebrew loads bidi. On first enabling it, wait until after the existing
  // packages (notably hyperref) rather than loading bidi at an earlier English declaration.
  const deferMain = main === "hebrew" && !setup.languages.has("hebrew");
  const replacements = [
    // Unicode fonts replace the standard 8-bit setup in existing templates too.
    ...find(/\\usepackage\s*(?:\[T1\]\{fontenc\}|\[utf8\]\{inputenc\}|\{lmodern\})/gu).map(
      (match) => ({ from: match.index, to: match.index + match[0].length, text: "" }),
    ),
    ...declarations
      .slice(-1)
      .filter(() => !deferMain)
      .map((match) => ({
        from: match.index,
        to: match.index + match[0].length,
        text: match[0].replace(/\{[^{}]+\}$/u, `{${main}}`),
      })),
    ...fonts.map((match) => ({
      from: match.index,
      to: match.index + match[0].length,
      text: match[0].replace(/\{[^{}]+\}$/u, `{${font.trim()}}`),
    })),
  ];
  const additions: string[] = [];
  if (!setup.provider) {
    const hasFontspec = find(
      /\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{([^{}]+)\}/gu,
    ).some((match) => match[1]!.split(",").some((name) => name.trim() === "fontspec"));
    if (!hasFontspec) additions.push("\\usepackage{fontspec}");
    additions.push("\\usepackage{polyglossia}");
  }
  if (!declarations.length || deferMain) additions.push(`\\setdefaultlanguage{${main}}`);
  for (const language of ["english", "hebrew"])
    if (language !== main && !setup.otherLanguages.has(language))
      additions.push(`\\setotherlanguage{${language}}`);
  if (!fonts.length) additions.push(`\\newfontfamily\\hebrewfont[Script=Hebrew]{${font.trim()}}`);
  let result =
    source.slice(0, end) +
    (additions.length ? `${eol}${additions.join(eol)}${eol}` : "") +
    source.slice(end);
  for (const change of replacements.toSorted((a, b) => b.from - a.from))
    result = result.slice(0, change.from) + change.text + result.slice(change.to);
  // Keep a working Unicode engine; otherwise the explicit language setup selects XeLaTeX.
  const engine = /^%\s*!\s*tex\s+(?:program|ts-program)\s*=\s*([^\r\n]+)/imu;
  const selected = engine.exec(result);
  if (selected && !/^(?:xelatex|lualatex)\s*$/iu.test(selected[1]!))
    result =
      result.slice(0, selected.index) +
      "% !TEX program = xelatex" +
      result.slice(selected.index + selected[0].length);
  else if (!selected) result = `% !TEX program = xelatex${eol}${result}`;
  return result;
}
