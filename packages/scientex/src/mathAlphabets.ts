import type { MathAlphabet } from "./display";
import type { latexPackageInventory } from "./latexPackages";
import { latexSourceArgument } from "./latexSourceSyntax";

// unicode-math's `\sym…` commands restyle the letters, Greek and digits their alphabet
// has. Operators and the other characters of the argument print as they would outside it.

const symbolAlphabets = new Map<string, MathAlphabet>([
  ["bb", "bb"],
  ["bbit", "bbit"],
  ["up", "up"],
  ["rm", "up"],
  ["it", "it"],
  ["bf", "bf"],
  ["bfup", "bfup"],
  ["bfit", "bfit"],
  ["sf", "sf"],
  ["sfup", "sf"],
  ["sfit", "sfit"],
  ["bfsf", "bfsf"],
  ["bfsfup", "bfsf"],
  ["bfsfit", "bfsfit"],
  ["tt", "tt"],
  ["bfscr", "bfscr"],
  ["bfcal", "bfcal"],
  ["bffrak", "bffrak"],
]);

/** The alphabets that unicode-math and font packages also name `\math…`. */
const fontAlphabets = [
  "bfup",
  "sfup",
  "sfit",
  "bfsf",
  "bfsfup",
  "bfsfit",
  "bfscr",
  "bfcal",
  "bffrak",
];

const alphabets = new Map<string, MathAlphabet>([
  ...Array.from(symbolAlphabets, ([style, alphabet]) => ["sym" + style, alphabet] as const),
  ...fontAlphabets.map((style) => ["math" + style, symbolAlphabets.get(style)!] as const),
]);

/** Names unicode-math gives to a command that already has a reader. */
const equivalents = new Map([
  ["symcal", "mathcal"],
  ["symscr", "mathscr"],
  ["symfrak", "mathfrak"],
  ["symnormal", "mathnormal"],
  ["mathup", "mathrm"],
]);

/** Every alphabet command read here. Each takes one argument. */
export const MATH_ALPHABET_COMMANDS: readonly string[] = [
  ...alphabets.keys(),
  ...equivalents.keys(),
];

export const mathAlphabet = (name: string) =>
  name === "mathds" || name === "mathbbm" ? "bb" : alphabets.get(name);
export const mathAlphabetCommand = (name: string) => equivalents.get(name) ?? name;

/**
 * How `\symbf`, `\symsf` and `\symbfsf` slant their letters, which options of unicode-math
 * decide. Null leaves a name unread. With the default options they need no definition.
 */
export function unicodeMathStyles(
  packages: ReturnType<typeof latexPackageInventory>,
): ReadonlyMap<string, string | null> {
  const styles = new Map<string, string | null>();
  const { preamble, documentClass } = packages;
  const classOptions = /^\\documentclass\s*\[([^\]]*)\]/u.exec(preamble.slice(documentClass ?? 0));
  const options = [
    // The package reads its keys from the options of the class too.
    classOptions?.[1] ?? "",
    ...Array.from(
      preamble.matchAll(/\\PassOptionsToPackage\s*\{([^{}]*)\}\s*\{\s*unicode-math\s*\}/gu),
      (match) => match[1]!,
    ),
    packages.declarations.find(({ name }) => name === "unicode-math")?.options ?? "",
    ...Array.from(
      preamble.matchAll(/\\unimathsetup(?![A-Za-z@])/gu),
      (match) => latexSourceArgument(preamble, match.index + match[0].length)?.value ?? "",
    ),
  ];
  let bold = "TeX";
  let sans = "upright";
  // Later options win, and `math-style` sets the two others.
  for (const [, key, value] of options
    .join(",")
    .matchAll(/(?<![A-Za-z-])(math|bold|sans)-style\s*=\s*\{?\s*([A-Za-z]*)/gu)) {
    if (key === "math") {
      bold = value === "french" ? "upright" : value!;
      sans = value === "ISO" ? "italic" : value === "literal" ? "literal" : "upright";
    } else if (key === "bold") bold = value!;
    else sans = value!;
  }
  // The upright alphabet also has the digits, which an italic one leaves to it.
  if (bold !== "TeX")
    styles.set(
      "symbf",
      bold === "ISO" ? "\\symbfup{\\symbfit{#1}}" : bold === "upright" ? "\\symbfup{#1}" : null,
    );
  if (sans !== "upright") {
    styles.set("symsf", sans === "italic" ? "\\symsfup{\\symsfit{#1}}" : null);
    for (const name of ["symbfsf", "mathbfsf"])
      styles.set(name, sans === "italic" ? "\\symbfsfup{\\symbfsfit{#1}}" : null);
  }
  return styles;
}
