import { type LatexBodyDefinition, latexBodyDefinitionRun } from "../latexDocumentMacros";
import {
  latexPreambleDefinedNames,
  latexCommandSignature,
  readLatexSignature,
} from "../latexCommandSignatures";
import { latexDocumentNames } from "../latexDocumentRedefinitions";
import { type LatexVisualSetup } from "./model";
import { latexDocumentNamesInForce } from "../latexBlockSwitches";
import { MATH_ALPHABET_COMMANDS } from "../mathAlphabets";
import { MATH_SYMBOLS } from "../mathSymbols";
import { LATEX_INLINE_MARKS, latexTextDeclarationAt } from "../latexTextFormatting";
import { TEXT_ACCENTS, TEXT_SYMBOLS } from "./tokens";
import { closingBrace } from "./syntax";
import { maskLatexSource, latexCommands } from "../latexSourceSyntax";

/**
 * Reads comment-masked source in order and tells, for increasing offsets, whether a
 * definition there is at the top level: outside braces, groups, environments and
 * conditionals.
 */
function latexTopLevelReader(masked: string): (offset: number) => boolean {
  let at = 0;
  let braces = 0;
  let groups = 0;
  let conditionals = 0;
  let previous = "";
  let prior = "";
  return (offset) => {
    for (; at < offset && at < masked.length; at++) {
      const character = masked[at]!;
      if (character === "{") braces++;
      else if (character === "}") braces--;
      else if (character === "\\") {
        const word = /^[A-Za-z@]+/u.exec(masked.slice(at + 1))?.[0];
        if (!word) {
          at++;
          continue;
        }
        // Text a definition stores, in braces or as what \let copies, opens and closes nothing.
        const stored = braces > 0 || prior === "let" || previous === "let";
        // An environment is a group too: a definition inside it ends with it.
        if (stored) {
          // Neither a group nor a conditional.
        } else if (word === "begingroup" || word === "bgroup" || word === "begin") groups++;
        else if (word === "endgroup" || word === "egroup" || word === "end") groups--;
        else if (word === "fi") conditionals--;
        // \newif\ifdraft and \def\ifx… name a conditional; they do not open one.
        else if (
          /^if/u.test(word) &&
          word !== "ifthenelse" &&
          !/^(?:newif|[egx]?def|let|(?:re|provide|new)command)$/u.test(previous)
        )
          conditionals++;
        prior = previous;
        previous = word;
        at += word.length;
      }
    }
    return braces === 0 && groups === 0 && conditionals === 0;
  };
}

const preambleDefinitions = new WeakMap<object, ReadonlyMap<string, LatexBodyDefinition | null>>();

/**
 * Preamble command definitions by name: the literal definition when it is the name's
 * only one and `latexBodyDefinitionRun` reads it, otherwise null.
 */
export function preambleLiteralDefinitions(
  setup: LatexVisualSetup,
): ReadonlyMap<string, LatexBodyDefinition | null> {
  const cached = preambleDefinitions.get(setup.math);
  if (cached) return cached;
  const masked = setup.math.packages.preamble;
  const definitions = new Map<string, LatexBodyDefinition | null>();
  for (const name of latexPreambleDefinedNames(masked)) definitions.set(name, null);
  const counts = new Map<string, number>();
  const topLevel = latexTopLevelReader(masked);
  for (const match of masked.matchAll(/\\(?:newcommand|renewcommand|def)(?![A-Za-z])/gu)) {
    const definition = latexBodyDefinitionRun(masked, match.index, 1)?.definitions[0];
    if (!definition) {
      // A definition Visual cannot read still replaces any earlier one: the name is unknown.
      const name = /^\\[A-Za-z]+\*?\s*\{?\s*\\([A-Za-z@]+)/u.exec(masked.slice(match.index))?.[1];
      if (name) {
        counts.set(name, 2);
        definitions.set(name, null);
      }
      continue;
    }
    // A definition in a group or a conditional may not hold at the call: its name is unknown.
    const active = topLevel(match.index);
    counts.set(definition.name, (counts.get(definition.name) ?? 0) + (active ? 1 : 2));
    definitions.set(definition.name, counts.get(definition.name) === 1 ? definition : null);
  }
  // Any other definer of the same name, such as \providecommand or \let, leaves it unknown.
  for (const match of masked.matchAll(
    /\\(?![A-Za-z]*(?:newcommand|renewcommand)\b|def\b)[A-Za-z]+\*?\s*\{?\s*\\([A-Za-z@]+)/gu,
  ))
    if (latexPreambleDefinedNames(match[0]).size) definitions.set(match[1]!, null);
  // A name with another definition of any form, `\csdef{name}` or a hook included, is unknown.
  const names = latexDocumentNames(masked, "");
  for (const [name, definition] of definitions)
    if (definition && names.count(name) !== 1) definitions.set(name, null);
  preambleDefinitions.set(setup.math, definitions);
  return definitions;
}

const classPackages = new WeakMap<object, ReadonlySet<string>>();

/** The loaded packages and the document class, which defines commands as a package does. */
export function signaturePackages(setup: LatexVisualSetup): ReadonlySet<string> {
  const { packages } = setup.math;
  const cached = classPackages.get(packages);
  if (cached) return cached;
  const documentClass = /^\\documentclass\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}/u.exec(
    packages.preamble.slice(packages.documentClass ?? packages.preamble.length),
  )?.[1];
  const loaded = documentClass
    ? new Set([...packages.loaded, documentClass.trim()])
    : packages.loaded;
  classPackages.set(packages, loaded);
  return loaded;
}

// A drawing inside math needs its own preview. Keep its delimiters
// and arguments together so that Source can still open the original call.
const picture = /\\(?:tikz(?![A-Za-z])|begin\s*\{(?:tikzpicture|pgfpicture)\})/u;

const drawingMacros = new WeakMap<object, Set<string>>();

export function containsMathDrawing(source: string, setup: LatexVisualSetup): boolean {
  if (picture.test(source)) return true;
  if (!source.includes("\\")) return false;
  let names = drawingMacros.get(setup.math);
  if (!names) {
    names = new Set<string>();
    if (picture.test(setup.math.packages.preamble))
      for (const [name, definition] of preambleLiteralDefinitions(setup))
        if (definition && picture.test(definition.body)) names.add(name);
    drawingMacros.set(setup.math, names);
  }
  if (!names.size) return false;
  for (const call of source.matchAll(/\\([A-Za-z@]+)/gu)) {
    if (names.has(call[1]!)) return true;
  }
  return false;
}

export function layoutContext(setup: LatexVisualSetup) {
  const preamble = setup.math.packages.preamble;
  const names = latexDocumentNamesInForce();
  return {
    uncertain: (key: string) => {
      if (setup.opaque?.commands.has(key)) return true;
      const meaning = names?.meaning(key, null);
      if (meaning?.kind === "unknown" || (names?.count(key) ?? 0) > 1) return true;
      return (
        meaning?.kind === "defined" &&
        (!meaning.created || !preambleLiteralDefinitions(setup).get(key))
      );
    },
    preamble,
    definitions: preambleLiteralDefinitions(setup),
    colors: setup.colors,
    columns: setup.tableColumnTypes,
    topLevel: latexTopLevelReader(preamble),
  };
}

let mathCommandNames: ReadonlySet<string> | undefined;

export function visualMathCommandNames(): ReadonlySet<string> {
  return (mathCommandNames ??= new Set(
    MATH_SYMBOLS.flatMap((symbol) => /^\\([A-Za-z]+)/u.exec(symbol.command)?.[1] ?? []),
  ));
}

// Commands a replacement may use and still end with its call: arguments, symbols and
// self-contained formatting. Declarations such as `\\bfseries` reach past the call.
const INERT_REPLACEMENT_COMMANDS = new Set([
  ...MATH_ALPHABET_COMMANDS,
  ...(
    "mathbb mathcal mathbf mathrm mathit mathsf mathtt mathfrak mathscr boldsymbol bm " +
    "operatorname ensuremath text mbox xspace ref eqref cref Cref autoref pageref cite " +
    "citep citet url frac dfrac tfrac sqrt left right middle ldots dots cdots vdots ddots " +
    "quad qquad arabic roman Roman alph Alph fnsymbol clearpage cleardoublepage newpage"
  ).split(" "),
]);

// Inert commands that read braced arguments, and how many.
const INERT_ARGUMENT_COUNTS: Readonly<Record<string, number>> = {
  ...Object.fromEntries(MATH_ALPHABET_COMMANDS.map((name) => [name, 1])),
  ...Object.fromEntries(
    (
      "mathbb mathcal mathbf mathrm mathit mathsf mathtt mathfrak mathscr boldsymbol bm " +
      "operatorname ensuremath text mbox ref eqref cref Cref autoref pageref cite citep " +
      "citet url sqrt arabic roman Roman alph Alph fnsymbol"
    )
      .split(" ")
      .map((name) => [name, 1]),
  ),
  frac: 2,
  textcolor: 2,
  dfrac: 2,
  tfrac: 2,
};

/** A kernel, class or package grammar, unless the document defines the name itself. */
function packageSignature(
  name: string,
  setup: LatexVisualSetup,
  definitions: ReadonlyMap<string, LatexBodyDefinition | null>,
): string | null {
  return definitions.has(name) || preambleLiteralDefinitions(setup).has(name)
    ? null
    : latexCommandSignature(name, signaturePackages(setup));
}

/** Whether the command used at `after` finds the arguments it reads within `masked`. */
function suppliesArguments(
  masked: string,
  after: number,
  name: string,
  setup: LatexVisualSetup,
  definitions: ReadonlyMap<string, LatexBodyDefinition | null>,
): boolean {
  const rest = masked.slice(after).trimStart();
  const signature = packageSignature(name, setup, definitions);
  if (signature !== null) {
    const read = readLatexSignature(masked, after, signature);
    // An optional slot left open at the end would read the text after the call.
    return read !== null && !(read.open.length && !masked.slice(read.end).trim());
  }
  // An accent or a delimiter reads the next token.
  if (Object.hasOwn(TEXT_ACCENTS, name) || ["left", "right", "middle"].includes(name))
    return rest.length > 0;
  const count =
    definitions.get(name)?.args ??
    (Object.hasOwn(LATEX_INLINE_MARKS, name) ? 1 : INERT_ARGUMENT_COUNTS[name]) ??
    preambleLiteralDefinitions(setup).get(name)?.args ??
    0;
  let at = after;
  for (let index = 0; index < count; index++) {
    at += /^\s*/u.exec(masked.slice(at))![0].length;
    if (index === 0 && masked[at] === "[") {
      const close = masked.indexOf("]", at);
      if (close < 0) return false;
      at = close + 1 + /^\s*/u.exec(masked.slice(close + 1))![0].length;
    }
    if (masked[at] !== "{") return false;
    const close = closingBrace(masked, at);
    if (close === null) return false;
    at = close + 1;
  }
  return true;
}

/** Whether a replacement only produces output at its call, with no lasting effect. */
export function inertReplacement(
  body: string,
  setup: LatexVisualSetup,
  definitions: ReadonlyMap<string, LatexBodyDefinition | null>,
  seen: Set<string> = new Set(),
): boolean {
  const masked = maskLatexSource(body, { literals: true });
  if ((masked.match(/(?<!\\)\$/gu)?.length ?? 0) % 2) return false;
  for (const use of masked.matchAll(/\\([A-Za-z]+|[^\r\n])/gu)) {
    const name = use[1]!;
    // A command must find its arguments inside the replacement, or it reads the text
    // after the call: `\newcommand{\strong}{\textbf}` makes `\strong{Next}` bold.
    if (!suppliesArguments(masked, use.index + use[0].length, name, setup, definitions))
      return false;
    if (!/^[A-Za-z]/u.test(name)) {
      // Opening display or inline math reaches past the call.
      if ("()[]".includes(name)) return false;
      continue;
    }
    if (definitions.get(name)) continue;
    if (latexTextDeclarationAt(`\\${name} `) !== null) return false;
    if (
      INERT_REPLACEMENT_COMMANDS.has(name) ||
      ((name === "TeX" || name === "LaTeX") &&
        !definitions.has(name) &&
        !preambleLiteralDefinitions(setup).has(name)) ||
      (name === "textcolor" &&
        !definitions.has(name) &&
        !preambleLiteralDefinitions(setup).has(name)) ||
      packageSignature(name, setup, definitions) !== null ||
      Object.hasOwn(LATEX_INLINE_MARKS, name) ||
      Object.hasOwn(TEXT_SYMBOLS, name) ||
      Object.hasOwn(TEXT_ACCENTS, name)
    )
      continue;
    if (
      visualMathCommandNames().has(name) &&
      !/style$|^(?:begin|end|color|over|atop|choose)$/u.test(name)
    )
      continue;
    const macro = preambleLiteralDefinitions(setup).get(name);
    if (macro && !seen.has(name)) {
      seen.add(name);
      if (inertReplacement(macro.body, setup, definitions, seen)) continue;
    }
    return false;
  }
  return true;
}

/**
 * The commands active source runs: control words, the commands `\begin` and `\end` run
 * for an environment, and names built with `\csname` or `\@nameuse`; null for one Visual cannot read.
 */
export function calledNames(source: string): (string | null)[] {
  const masked = maskLatexSource(source, { literals: true });
  return [
    ...latexCommands(source).map((use) => use[1]!),
    ...Array.from(masked.matchAll(/\\(begin|end)\s*\{([^{}]*)\}/gu), (use) =>
      use[1] === "end" ? `end${use[2]!.trim()}` : use[2]!.trim(),
    ),
    ...Array.from(
      masked.matchAll(
        /\\(?:(?:if)?csname(?![A-Za-z@])([\s\S]*?)(?:\\endcsname|$)|(?:@nameuse|@namedef|@ifundefined|csuse|csdef|csgdef|cslet|ifcsdef|ifcsundef)(?![A-Za-z@])\s*(?:\{([^{}]*)\})?)/gu,
      ),
      (use) => {
        const name = use[1] ?? use[2] ?? "";
        return /^\s*[A-Za-z@]+\s*$/u.test(name) ? name.trim() : null;
      },
    ),
  ];
}

/** Whether active source (not comments or literal text) mentions an opaque name. */
export function usesOpaqueName(source: string, setup: LatexVisualSetup): boolean {
  const commands = setup.opaque?.commands;
  return (
    !!commands?.size && calledNames(source).some((name) => name === null || commands.has(name))
  );
}
