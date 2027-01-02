import { latexPackageInventory } from "./latexPackages";
import { latexDefinitionSites } from "@scientfactory/scient-document/latex";
import { braketMacros, physicsCommands, type PhysicsCommand } from "./mathPhysics";
import { installQuantityMacros } from "./mathQuantities";
import { latexCommands, maskLatexSource } from "./latexSourceSyntax";
import { MATH_SYMBOLS } from "./mathSymbols";
import { mathLiveFontDeclarations } from "./mathLiveFontDeclarations";
import { MATH_ALPHABET_COMMANDS, unicodeMathStyles } from "./mathAlphabets";
import {
  declaredDelimiters,
  unscaledDelimiters,
  type MathDelimiters,
} from "./mathPairedDelimiters";
import {
  optionalMathDefinition,
  optionalPrefix,
  type OptionalMathForm,
} from "./mathOptionalMacros";

export interface DocumentMathMacro {
  nativeSymbol?: boolean;
  quantity?: boolean;
  unit?: boolean;
  optional?: OptionalMathForm;
  /** Fences that a star or a size after the command scales. */
  delimiters?: MathDelimiters;
  def: string;
  args: number;
  expand: false;
  captureSelection: true;
}

// Lower only a closed, argument-free glyph. MathLive supplies discrete TeX
// sizes, so use the nearest size while retaining the author's exact macro.
function nativeSymbol(body: string): string | null {
  const text = body.trim();
  const outer = group(text, 0);
  const value = outer?.end === text.length ? outer.body.trim() : text;
  if (/^\\mathchar\s*'26\s*\\mkern\s*-12mu\s*d$/u.test(value)) return "\\mathord{\u0111}";
  const match =
    /^\\raisebox\{([+-]?(?:\d(?:\.\d{1,4})?|\.\d{1,4})(?:em|ex|pt))\}\{\\scalebox\{(\d(?:\.\d{1,4})?|\.\d{1,4})\}\{\$(\\(?:cdot|circ|bullet|ast|star|diamond|times|oplus|otimes))\$\}\}$/u.exec(
      value,
    );
  if (!match) return null;
  const scale = Number(match[2]);
  if (scale < 0.5 || scale > 2.49) return null;
  const sizes = [0.5, 0.7, 0.8, 0.9, 1, 1.2, 1.44, 1.73, 2.07, 2.49];
  const names = [
    "tiny",
    "scriptsize",
    "footnotesize",
    "small",
    "normalsize",
    "large",
    "Large",
    "LARGE",
    "huge",
    "Huge",
  ];
  const index = sizes.reduce(
    (best, size, i) => (Math.abs(size - scale) < Math.abs(sizes[best]! - scale) ? i : best),
    0,
  );
  return "\\raise{" + match[1] + "}{\\" + names[index] + match[3] + "}";
}

function skipSpace(source: string, at: number): number {
  while (at < source.length && /\s/u.test(source[at]!)) at++;
  return at;
}

function group(source: string, from: number) {
  const opening = skipSpace(source, from);
  if (source[opening] !== "{") return null;
  let depth = 1;
  for (let at = opening + 1; at < source.length; at++) {
    if (source[at] === "\\") at++;
    else if (source[at] === "{") depth++;
    else if (source[at] === "}" && --depth === 0)
      return { body: source.slice(opening + 1, at), end: at + 1 };
  }
  return null;
}

/** An argument taken without braces. */
function singleToken(source: string, from: number) {
  const at = skipSpace(source, from);
  const token = /^(?:\\[A-Za-z]+|[^\\{}\s])/u.exec(source.slice(at));
  return token ? { body: token[0], end: at + token[0].length } : null;
}

function macroName(source: string, from: number) {
  const at = skipSpace(source, from);
  const braced = group(source, at);
  const match = /^\\([A-Za-z]+)\s*$/u.exec(braced?.body ?? "");
  if (braced) return match ? { name: match[1]!, end: braced.end } : null;
  const token = /^\\([A-Za-z]+)/u.exec(source.slice(at));
  return token ? { name: token[1]!, end: at + token[0].length } : null;
}

function optionalArgumentEnd(source: string, from: number): number | null {
  let depth = 0;
  for (let at = from + 1; at < source.length; at++) {
    if (source[at] === "\\") at++;
    else if (source[at] === "{") depth++;
    else if (source[at] === "}") depth--;
    else if (source[at] === "]" && depth === 0) return at + 1;
  }
  return null;
}

/** Definitions as written, where `def` is adapted for MathLive and hides how far a font reaches. */
export const writtenMathDefinitions = new WeakMap<DocumentMathMacro, string>();

type Macros = Readonly<Record<string, DocumentMathMacro>>;
const maxExpansionSize = 16_384;
const maxExpansionDepth = 32;
interface MathBindings {
  readonly unread: ReadonlySet<string>;
  readonly packages: ReadonlySet<string>;
  readonly physics: ReadonlyMap<string, PhysicsCommand>;
}

// The public table contains only literal macros. A command the document replaces can
// also have a package grammar or a meaning Visual cannot represent. Neither may fall
// through to a built-in symbol when reading in a different scope.
const bindings = new WeakMap<Macros, MathBindings>();
export const mathBindings = (macros: Macros) => bindings.get(macros);

function bind(
  macros: Macros,
  unread: Set<string>,
  physics: ReadonlyMap<string, PhysicsCommand>,
  packages: ReadonlySet<string>,
) {
  // A package shorthand resolves its long name when called. All dependencies in
  // the table are direct or flattened, so no recursive evaluation is needed.
  for (const [name, command] of physics)
    if (command.uses.some((target) => !physics.has(target) || unread.has(target))) unread.add(name);
  bindings.set(macros, { unread, physics, packages });
}

/** Hide ambiguous names, preserving all other grammar and redefinition information. */
export function withoutMathNames(macros: Macros, names: ReadonlySet<string>) {
  const result = Object.fromEntries(Object.entries(macros).filter(([name]) => !names.has(name)));
  const prior = mathBindings(macros);
  const unread = new Set(prior?.unread);
  for (const name of names) unread.add(name);
  bind(result, unread, prior?.physics ?? new Map(), prior?.packages ?? new Set());
  return result;
}

/** Package definitions take effect in source order. Comma lists load left to right,
 * and the second load of a package is a no-op. */
function mathPackageLoads(packages: ReturnType<typeof latexPackageInventory>, preamble: string) {
  const loads = new Map<number, Map<string, DocumentMathMacro | PhysicsCommand | null>>();
  if (!packages.loaded.has("physics") && !packages.loaded.has("braket")) return loads;
  // Removing TeX comments may have changed the offsets used by the definition reader.
  const inventory =
    packages.preamble.length === preamble.length ? packages : latexPackageInventory(preamble);
  const seen = new Set<string>();
  for (const { name, from, options } of inventory.declarations) {
    if (seen.has(name) || (name !== "braket" && name !== "physics")) continue;
    seen.add(name);
    const at = loads.get(from) ?? new Map<string, DocumentMathMacro | PhysicsCommand | null>();
    for (const [key, command] of name === "physics" ? physicsCommands(options) : braketMacros())
      at.set(key, command);
    loads.set(from, at);
  }
  return loads;
}

/** The author's own name for an unnumbered row, such as `\nn`. */
const unnumberedRow = /^\s*\\(nonumber|notag)\s*$/u;

/** Literal preamble definitions only; this adapter does not execute TeX or package code. */
export function latexDocumentMathSetup(source: string) {
  const packages = latexPackageInventory(source);
  // TeX comments consume their newline. In operator names that affects spacing.
  const preamble = source
    .slice(0, packages.end)
    .replace(/\\(?:[A-Za-z]+|[^\r\n])|%[^\r\n]*(?:\r?\n[\t ]*)?/gu, (token) =>
      token.startsWith("%") ? "" : token,
    );
  const candidates = new Map<string, DocumentMathMacro>();
  const predefined = new Set(
    MATH_SYMBOLS.filter(
      (symbol) =>
        /^\\[A-Za-z]+$/u.test(symbol.command) &&
        symbol.packages.every((name) => packages.loaded.has(name)),
    ).map((symbol) => symbol.command.slice(1)),
  );
  const unsupported = new Set<string>();
  const declared = new Set<string>();
  // A font package or a class can load it. Only it defines its setup command.
  if (
    packages.loaded.has("unicode-math") ||
    /\\unimathsetup(?![A-Za-z@])/u.test(packages.preamble)
  ) {
    for (const name of MATH_ALPHABET_COMMANDS) predefined.add(name);
    for (const [name, def] of unicodeMathStyles(packages))
      if (def) candidates.set(name, { def, args: 1, expand: false, captureSelection: true });
      else unsupported.add(name);
  }
  // REVTeX 4.2 author guide, table III. Other classes (notably beamer)
  // give \alt a different meaning. Local definitions take precedence.
  const classHead = packages.preamble.slice(packages.documentClass ?? packages.preamble.length);
  if (
    packages.loaded.has("revsymb") ||
    /^\\documentclass\s*(?:\[[^\]]*\]\s*)?\{revtex4-2\}/u.test(classHead)
  ) {
    for (const [name, def] of [
      ["agt", "\\gtrsim"],
      ["alt", "\\lesssim"],
    ] as const) {
      candidates.set(name, { def, args: 0, expand: false, captureSelection: true });
      predefined.add(name);
    }
  }
  const loads = mathPackageLoads(packages, preamble);
  const physics = new Map<string, PhysicsCommand>();
  // Hook bodies and other nested declarations may run later, in any order.
  // Remove only sites the literal reader below can account for.
  const unseen = new Map(
    latexDefinitionSites(maskLatexSource(preamble, { literals: true }))
      .filter((site) => site.overrides)
      .map(({ name, index }) => [index, name]),
  );
  const relaxed = new Set<string>();
  // `\let\x\phi` copies the symbol's meaning. Written as a call, the copy is only
  // right while nothing redefines the symbol.
  const copied = new Map<string, string>();
  // `\bmdefine\x{\phi}` keeps the meaning its commands have there. Written as a call to
  // `\bm`, it is only right while nothing redefines them.
  const captured = new Map<DocumentMathMacro, ReadonlyMap<string, DocumentMathMacro | boolean>>();
  const meaning = (name: string) => candidates.get(name) ?? declared.has(name);
  const captureBold = (argument: string) => {
    const uses = new Map<string, DocumentMathMacro | boolean>([["bm", meaning("bm")]]);
    // Capture happens before expansion is checked. A chain of earlier
    // declarations must respect the same limits even if it never prints.
    let remaining = maxExpansionSize;
    function capture(text: string, depth: number): boolean {
      remaining -= text.length;
      if (remaining < 0 || depth >= maxExpansionDepth) return false;
      for (const command of latexCommands(text)) {
        const name = command[1]!;
        if (uses.has(name)) continue;
        const value = meaning(name);
        uses.set(name, value);
        if (typeof value !== "boolean" && !capture(value.def, depth + 1)) return false;
      }
      return true;
    }
    return capture(argument, 0) ? uses : undefined;
  };
  let depth = 0;
  let conditional = 0;
  const tokens = /\\([A-Za-z]+|[^\r\n])|[{}]/gu;
  let token: RegExpExecArray | null;
  while ((token = tokens.exec(preamble))) {
    const command = token[1];
    if (token[0] === "{" || command === "begingroup") {
      depth++;
      continue;
    }
    if (token[0] === "}" || command === "endgroup") {
      depth--;
      continue;
    }
    if (depth !== 0) continue;
    const load = loads.get(token.index);
    if (load) {
      for (const [name, binding] of load) {
        predefined.add(name);
        relaxed.delete(name);
        copied.delete(name);
        physics.delete(name);
        candidates.delete(name);
        unsupported.delete(name);
        if (!binding || conditional) unsupported.add(name);
        else if ("read" in binding) physics.set(name, binding);
        else candidates.set(name, binding);
      }
      continue;
    }
    if (command === "newif") {
      const name = macroName(preamble, tokens.lastIndex);
      if (name) tokens.lastIndex = name.end;
      continue;
    }
    if (command?.startsWith("if")) {
      conditional++;
      continue;
    }
    if (command === "fi") {
      conditional = Math.max(0, conditional - 1);
      continue;
    }
    if (
      !command ||
      ![
        "DeclareMathOperator",
        "DeclareRobustCommand",
        "newcommand",
        "renewcommand",
        "providecommand",
        "def",
        "gdef",
        "edef",
        "xdef",
        "let",
        "NewDocumentCommand",
        "RenewDocumentCommand",
        "ProvideDocumentCommand",
        "DeclarePairedDelimiter",
        "DeclarePairedDelimiterX",
        "DeclarePairedDelimiterXPP",
        "bmdefine",
        "hmdefine",
        "DeclareBoldMathCommand",
      ].includes(command)
    )
      continue;
    let at = skipSpace(preamble, tokens.lastIndex);
    const bold = ["bmdefine", "hmdefine", "DeclareBoldMathCommand"].includes(command);
    let version = command === "hmdefine" ? "heavy" : "bold";
    if (command === "DeclareBoldMathCommand" && preamble[at] === "[") {
      const end = optionalArgumentEnd(preamble, at);
      if (end === null) continue;
      version = preamble.slice(at + 1, end - 1).trim();
      at = skipSpace(preamble, end);
    }
    const starred = preamble[at] === "*";
    if (starred) at++;
    const named = macroName(preamble, at);
    if (!named) continue;
    const { name } = named;
    unseen.delete(token.index);
    const wasRelaxed = relaxed.delete(name);
    if (
      !wasRelaxed &&
      (command === "providecommand" || command === "ProvideDocumentCommand") &&
      (declared.has(name) || predefined.has(name))
    ) {
      tokens.lastIndex = named.end;
      continue;
    }
    physics.delete(name);
    copied.delete(name);
    if (command === "let") {
      // A literal \let copies the current meaning, even if the target is
      // redefined later. Never resolve a forward reference or run a primitive.
      const start = skipSpace(preamble, named.end);
      const rhs = preamble[start] === "=" ? skipSpace(preamble, start + 1) : start;
      const token = /^\\([A-Za-z]+)(?![A-Za-z@])/u.exec(preamble.slice(rhs));
      const target = !starred && preamble[at] === "\\" && !conditional ? token?.[1] : undefined;
      const symbol =
        target &&
        !declared.has(target) &&
        predefined.has(target) &&
        !physics.has(target) &&
        !unsupported.has(target) &&
        !candidates.has(target);
      const known = symbol
        ? { def: "\\" + target, args: 0, expand: false as const, captureSelection: true as const }
        : target && candidates.get(target);
      const origin = symbol ? target : target && copied.get(target);
      if (origin) copied.set(name, origin);
      declared.add(name);
      candidates.delete(name);
      // Equation counting reads only a definition of an unnumbered row, never a copy.
      if (known && !unnumberedRow.test(known.def)) {
        const copy = { ...known };
        candidates.set(name, copy);
        const uses = captured.get(known);
        if (uses) captured.set(copy, uses);
        unsupported.delete(name);
      } else {
        unsupported.add(name);
        // \relax permits a later \newcommand but isn't a drawable symbol itself.
        if (target === "relax" && !declared.has("relax")) relaxed.add(name);
      }
      tokens.lastIndex = token ? rhs + token[0].length : named.end;
      continue;
    }
    if (
      [
        "NewDocumentCommand",
        "RenewDocumentCommand",
        "ProvideDocumentCommand",
        "DeclarePairedDelimiter",
        "DeclarePairedDelimiterX",
        "DeclarePairedDelimiterXPP",
      ].includes(command)
    ) {
      const pair =
        command === "DeclarePairedDelimiter" ? declaredDelimiters(preamble, named.end) : null;
      // The declaration fails for a name in use, and a custom wrapper changes what it prints.
      const supported =
        pair &&
        !starred &&
        !conditional &&
        (wasRelaxed || (!declared.has(name) && !predefined.has(name))) &&
        !preamble.includes("DeclarePairedDelimiterInnerWrapper");
      declared.add(name);
      candidates.delete(name);
      unsupported.delete(name);
      if (supported)
        candidates.set(name, {
          def: unscaledDelimiters(pair.fences),
          args: 1,
          delimiters: pair.fences,
          expand: false,
          captureSelection: true,
        });
      else unsupported.add(name);
      tokens.lastIndex = pair?.end ?? named.end;
      continue;
    }
    let args = 0;
    let fallback: string | undefined;
    let supported =
      conditional === 0 &&
      !["edef", "xdef"].includes(command) &&
      (!bold || (version === "bold" && packages.loaded.has("bm")));
    at = skipSpace(preamble, named.end);
    if (["def", "gdef", "edef", "xdef"].includes(command)) {
      const opening = preamble.indexOf("{", at);
      if (opening < 0) continue;
      const parameters = preamble.slice(at, opening);
      args = parameters.length / 2;
      supported &&=
        Number.isInteger(args) &&
        args <= 9 &&
        parameters === Array.from({ length: args }, (_, index) => `#${index + 1}`).join("");
      at = opening;
    } else if (!bold && preamble[at] === "[") {
      const count = /^\[\s*([0-9])\s*\]/u.exec(preamble.slice(at));
      if (!count) {
        unsupported.add(name);
        declared.add(name);
        candidates.delete(name);
        continue;
      }
      args = Number(count[1]);
      at = skipSpace(preamble, at + count[0].length);
      if (preamble[at] === "[") {
        const end = optionalArgumentEnd(preamble, at);
        if (end === null) {
          unsupported.add(name);
          declared.add(name);
          candidates.delete(name);
          continue;
        }
        fallback = preamble.slice(at + 1, end - 1);
        at = skipSpace(preamble, end);
      }
    }
    const body = group(preamble, at) ?? (bold ? singleToken(preamble, at) : null);
    if (!body) {
      unsupported.add(name);
      declared.add(name);
      candidates.delete(name);
      continue;
    }
    tokens.lastIndex = body.end;
    if (
      !wasRelaxed &&
      declared.has(name) &&
      !bold &&
      !["renewcommand", "def", "gdef", "edef", "xdef"].includes(command)
    )
      supported = false;
    const uses = bold && supported ? captureBold(body.body) : undefined;
    if (bold && !uses) supported = false;
    declared.add(name);
    const optional =
      fallback === undefined ? null : optionalMathDefinition(body.body, fallback, args);
    if (fallback !== undefined) {
      supported &&= !!optional && !source.includes("\\" + optionalPrefix);
      args = 1;
    }
    const symbol =
      args === 0 && !bold && command !== "DeclareMathOperator" ? nativeSymbol(body.body) : null;
    const definition =
      symbol ??
      optional?.def ??
      (command === "DeclareMathOperator"
        ? `\\operatorname${starred ? "*" : ""}{${body.body}}`
        : bold
          ? `\\bm{${body.body}}`
          : body.body);
    // Accept the forms equation counting follows, or the row would print a number it lacks.
    const unnumbered =
      unnumberedRow.test(definition) &&
      ["newcommand", "renewcommand", "providecommand", "def"].includes(command) &&
      preamble[skipSpace(preamble, named.end)] === "{";
    const parameters = definition.replace(/\\(?:[A-Za-z]+|[^\r\n])/gu, "");
    supported &&=
      definition.length <= 4096 &&
      (unnumbered ||
        !/\\(?:if[A-Za-z]*|else|fi|csname|endcsname|catcode|let|newcommand|renewcommand|providecommand|def|gdef|edef|xdef|input|include|usepackage|RequirePackage|label|tag|notag|nonumber|setcounter|addtocounter)\b/u.test(
          definition,
        )) &&
      !/\\(?:begin|end)\s*\{(?:equation|align|gather|multline|document)\*?\}/u.test(definition) &&
      !/#(?![1-9])/u.test(parameters) &&
      ![...parameters.matchAll(/#([1-9])/gu)].some((match) => Number(match[1]) > args);
    candidates.delete(name);
    unsupported.delete(name);
    if (supported) {
      const macro: DocumentMathMacro = {
        ...(symbol && { nativeSymbol: true }),
        ...(optional && { optional: optional.optional }),
        def: mathLiveFontDeclarations(definition),
        args,
        expand: false,
        captureSelection: true,
      };
      if (macro.def !== definition) writtenMathDefinitions.set(macro, definition);
      if (uses) captured.set(macro, uses);
      candidates.set(name, macro);
    } else unsupported.add(name);
  }
  for (const name of unseen.values()) {
    candidates.delete(name);
    declared.add(name);
    unsupported.add(name);
  }
  for (const [name, target] of copied)
    if (
      (declared.has(target) || physics.has(target) || unsupported.has(target)) &&
      candidates.get(name)?.def === "\\" + target
    ) {
      candidates.delete(name);
      unsupported.add(name);
    }
  for (const [name, macro] of candidates) {
    const target = unnumberedRow.exec(macro.def)?.[1];
    if (target && declared.has(target)) {
      candidates.delete(name);
      unsupported.add(name);
    }
  }
  for (const [name, macro] of candidates) {
    const uses = captured.get(macro);
    if (!uses) continue;
    // `\bmdefine` runs the package's `\bm`, whatever the document makes of that name.
    if (uses.get("bm") !== false || [...uses].some(([use, kept]) => meaning(use) !== kept)) {
      candidates.delete(name);
      unsupported.add(name);
    }
  }
  // Bound expansion and reject both recursive definitions and aliases to them.
  const costs = new Map<string, number>();
  const cost = (name: string, path: Set<string>): number => {
    const cached = costs.get(name);
    if (cached !== undefined) return cached;
    if (unsupported.has(name) || path.has(name) || path.size >= maxExpansionDepth) return Infinity;
    const macro = candidates.get(name);
    if (!macro) return 0;
    const nextPath = new Set(path).add(name);
    let size = macro.def.length;
    for (const command of latexCommands(macro.def)) {
      // Equation counting does not look for an unnumbered row inside another definition.
      const inner = candidates.get(command[1]!);
      size += inner && unnumberedRow.test(inner.def) ? Infinity : cost(command[1]!, nextPath);
      if (size > maxExpansionSize) break;
    }
    costs.set(name, size);
    return size;
  };
  const macros: Record<string, DocumentMathMacro> = {};
  for (const [name, macro] of candidates) {
    if (cost(name, new Set()) > maxExpansionSize) unsupported.add(name);
    else macros[name] = macro;
  }
  if (packages.loaded.has("siunitx") && !/\\(?:sisetup|DeclareSIUnit)\b/u.test(preamble))
    // siunitx leaves \qty to physics when both are loaded.
    installQuantityMacros(
      macros,
      packages.loaded.has("physics") ? new Set(declared).add("qty") : declared,
    );
  bind(macros, unsupported, physics, packages.loaded);
  return { macros, unsupported: [...unsupported], declarations: [...declared], packages };
}

export interface LatexBodyDefinition {
  readonly name: string;
  /** Required arguments, `#1`…`#9`. */
  readonly args: number;
  /** The literal replacement text. */
  readonly body: string;
}

// A replacement that defines, counts, measures or reads changes state beyond its call.
const DEFINITION_SIDE_EFFECTS =
  /\\(?:def|gdef|edef|xdef|let|global|futurelet|catcode|uccode|lccode|mathcode|newcommand|renewcommand|providecommand|DeclareRobustCommand|DeclareMathOperator|NewDocumentCommand|RenewDocumentCommand|ProvideDocumentCommand|newenvironment|renewenvironment|newtheorem|makeatletter|makeatother|csname|endcsname|expandafter|noexpand|uppercase|lowercase|newif|newcounter|setcounter|addtocounter|stepcounter|refstepcounter|newlength|setlength|addtolength|input|include|usepackage|RequirePackage|write|openout|immediate|aftergroup|afterassignment|begingroup|endgroup|bgroup|egroup)(?![A-Za-z])/u;

/**
 * Literal `\newcommand`/`\renewcommand` (no optional default) and `\def\name#1…` from
 * `from`, separated by whitespace, in comment-masked source. `end` follows the last
 * complete definition; null when none starts at `from`.
 */
export function latexBodyDefinitionRun(
  masked: string,
  from = 0,
  limit = Infinity,
): { readonly definitions: LatexBodyDefinition[]; readonly end: number } | null {
  const definitions: LatexBodyDefinition[] = [];
  let at = skipSpace(masked, from);
  let end = from;
  // Readers visiting every site need only its own definition, never all later ones again.
  while (at < masked.length && definitions.length < limit) {
    const head = /^\\(newcommand|renewcommand|def)(?![A-Za-z])/u.exec(masked.slice(at));
    if (!head) break;
    const command = head[1]!;
    let cursor = skipSpace(masked, at + head[0].length);
    if (masked[cursor] === "*" && command !== "def") cursor = skipSpace(masked, cursor + 1);
    let name: string;
    let args = 0;
    if (command === "def") {
      const token = /^\\([A-Za-z]+)/u.exec(masked.slice(cursor));
      if (!token) break;
      name = token[1]!;
      cursor += token[0].length;
      const opening = masked.indexOf("{", cursor);
      if (opening < 0) break;
      const parameters = masked.slice(cursor, opening);
      args = parameters.length / 2;
      if (
        !Number.isInteger(args) ||
        args > 9 ||
        parameters !== Array.from({ length: args }, (_, index) => `#${index + 1}`).join("")
      )
        break;
      cursor = opening;
    } else {
      const named = macroName(masked, cursor);
      if (!named) break;
      name = named.name;
      cursor = skipSpace(masked, named.end);
      if (masked[cursor] === "[") {
        const count = /^\[\s*([0-9])\s*\]/u.exec(masked.slice(cursor));
        if (!count) break;
        args = Number(count[1]);
        cursor = skipSpace(masked, cursor + count[0].length);
        // An optional default changes how calls read their arguments.
        if (masked[cursor] === "[") break;
      }
    }
    const body = group(masked, cursor);
    if (!body || DEFINITION_SIDE_EFFECTS.test(body.body)) break;
    const parameters = body.body.replace(/\\(?:[A-Za-z]+|[^\r\n])/gu, "");
    if (
      /#(?![1-9])/u.test(parameters) ||
      [...parameters.matchAll(/#([1-9])/gu)].some((use) => Number(use[1]) > args)
    )
      break;
    definitions.push({ name, args, body: body.body });
    end = body.end;
    at = skipSpace(masked, end);
  }
  return definitions.length ? { definitions, end } : null;
}

/** One statement of a run of body definitions. */
export interface LatexBodyStatement {
  /** The command it defines; null for a counter change. */
  readonly name: string | null;
  /** How calls read, when `latexBodyDefinitionRun` reads the definition literally. */
  readonly definition: LatexBodyDefinition | null;
  /** For `\let`, the command whose meaning the name takes. */
  readonly copies?: string;
  /** The replacement text of a definition not read literally. */
  readonly replacement?: string;
  /** Whether `\newcommand` makes it, which fails for a name already defined. */
  readonly created?: boolean;
  readonly dimension?: boolean;
  /** Expansion of a literal counter number, kept opaque at its uses. */
  readonly counterSnapshot?: string;
  /** One of the two control sequences stored by a new environment. */
  readonly environment?: boolean;
}

/** A defined name, `\name` or `{\name}`; `@` is a letter inside `\makeatletter`. */
function definedName(source: string, from: number, letters: boolean) {
  const word = letters ? /^\\([A-Za-z@]+)/u : /^\\([A-Za-z]+)/u;
  const at = skipSpace(source, from);
  const braced = group(source, at);
  if (braced) {
    const inner = word.exec(braced.body.trim());
    return inner && inner[0].length === braced.body.trim().length
      ? { name: inner[1]!, end: braced.end }
      : null;
  }
  const token = word.exec(source.slice(at));
  return token ? { name: token[1]!, end: at + token[0].length } : null;
}

// Both halves of a new environment store tokens. Neither half runs at
// declaration time. Keep both control sequences opaque until their use.
function environmentDefinition(source: string, at: number) {
  const head = /^\\newenvironment(?![A-Za-z@])\s*\*?\s*\{([A-Za-z]+)\}/u.exec(source.slice(at));
  if (!head) return null;
  const name = head[1]!;
  let cursor = skipSpace(source, at + head[0].length);
  if (source[cursor] === "[") {
    const arity = /^\[([0-9])\]/u.exec(source.slice(cursor));
    if (!arity) return null;
    cursor = skipSpace(source, cursor + arity[0].length);
    if (source[cursor] === "[") {
      if (arity[1] === "0") return null;
      const end = optionalArgumentEnd(source, cursor);
      if (end === null) return null;
      cursor = end;
    }
  }
  const opening = group(source, cursor);
  const closing = opening && group(source, opening.end);
  if (!opening || !closing) return null;
  return { name, end: closing.end };
}

/** One definition or counter change at `at` that is not literal enough for `latexBodyDefinitionRun`. */
function bodyStatement(
  masked: string,
  at: number,
  letters: boolean,
): { readonly statement: LatexBodyStatement; readonly end: number } | null {
  const rest = masked.slice(at);
  // Inside `\makeatletter`, page-numbering switches belong to the run: they cannot stand alone.
  const page = letters
    ? /^\\(?:(?:front|main|back)matter(?![A-Za-z@])|(?:pagenumbering|pagestyle|thispagestyle)\s*\{[A-Za-z@]+\})/u.exec(
        rest,
      )
    : null;
  if (page) return { statement: { name: null, definition: null }, end: at + page[0].length };
  // A package can allocate a private dimension and immediately initialize it.
  // Keep both statements together. An expression or another target could run
  // arbitrary commands, so accept only a literal length for the new register.
  if (letters && rest.startsWith("\\newdimen")) {
    const length =
      /^\\newdimen\s*\\([A-Za-z@]+)\s*\\setlength\s*\{\s*\\\1\s*\}\s*\{\s*[+-]?(?:\d+(?:\.\d+)?|\.\d+)\s*(?:pt|bp|in|cm|mm|pc|sp)\s*\}/u.exec(
        rest,
      );
    if (!length) return null;
    return {
      statement: { name: length[1]!, definition: null, created: true, dimension: true },
      end: at + length[0].length,
    };
  }
  const snapshot = /^\\edef\s*\\([A-Za-z]+)\s*\{\s*\\arabic\s*\{([A-Za-z]+)\}\s*\}/u.exec(rest);
  if (snapshot)
    return {
      statement: { name: snapshot[1]!, definition: null, counterSnapshot: snapshot[2]! },
      end: at + snapshot[0].length,
    };
  const head =
    /^(?:\\(?:long|protected)\s*)*\\(newcommand|renewcommand|providecommand|DeclareRobustCommand|DeclareMathOperator|def|gdef|let|setcounter|addtocounter|stepcounter|refstepcounter)(?![A-Za-z@])\s*/u.exec(
      rest,
    );
  if (!head) return null;
  const command = head[1]!;
  let cursor = at + head[0].length;
  if (/counter$/u.test(command)) {
    const counter = group(masked, cursor);
    if (!counter || !/^\s*[A-Za-z@*]+\s*$/u.test(counter.body)) return null;
    const value = /^(?:set|addto)counter$/u.test(command) ? group(masked, counter.end) : counter;
    // A value of numbers and `\value{…}`: any other command in it runs here.
    return value &&
      (value === counter ||
        /^(?:[\s\d+\-*/()]|\\value\s*\{\s*[A-Za-z@*]+\s*\}|\\(?:numexpr|relax)(?![A-Za-z@]))*$/u.test(
          value.body,
        ))
      ? { statement: { name: null, definition: null }, end: value.end }
      : null;
  }
  if (masked[cursor] === "*" && !["def", "gdef", "let"].includes(command)) cursor++;
  const named = definedName(masked, cursor, letters);
  if (!named) return null;
  cursor = named.end;
  if (command === "let") {
    const target = (
      letters ? /^\s*=?\s?(\\[A-Za-z@]+|\\[^A-Za-z@\s])/u : /^\s*=?\s?(\\[A-Za-z]+|\\[^A-Za-z\s])/u
    ).exec(masked.slice(cursor));
    if (!target) return null;
    return {
      statement: { name: named.name, definition: null, copies: target[1]!.slice(1) },
      end: cursor + target[0].length,
    };
  }
  if (command === "DeclareMathOperator") {
    const body = group(masked, cursor);
    return body
      ? {
          statement: {
            name: named.name,
            definition: { name: named.name, args: 0, body: `\\operatorname{${body.body}}` },
          },
          end: body.end,
        }
      : null;
  }
  if (command === "def" || command === "gdef") {
    // Delimited parameters: any tokens up to the replacement's brace.
    const opening = masked.indexOf("{", cursor);
    if (opening < 0 || /[}%]/u.test(masked.slice(cursor, opening))) return null;
    cursor = opening;
  } else {
    cursor = skipSpace(masked, cursor);
    if (masked[cursor] === "[") {
      const count = /^\[\s*[0-9]\s*\]/u.exec(masked.slice(cursor));
      if (!count) return null;
      cursor = skipSpace(masked, cursor + count[0].length);
      if (masked[cursor] === "[") {
        const end = optionalArgumentEnd(masked, cursor);
        if (end === null) return null;
        cursor = end;
      }
    }
  }
  const body = group(masked, cursor);
  return body
    ? {
        statement: {
          name: named.name,
          definition: null,
          replacement: body.body,
          created: command === "newcommand",
        },
        end: body.end,
      }
    : null;
}

/**
 * Definitions whose name and extent are known (literal ones with their grammar), counter
 * changes and closed `\makeatletter … \makeatother` groups from `from`, in comment-masked
 * source. A group left open ends the run before it. Null when none starts at `from`.
 */
export function latexBodyStatementRun(
  masked: string,
  from = 0,
): { readonly statements: LatexBodyStatement[]; readonly end: number } | null {
  const statements: LatexBodyStatement[] = [];
  let at = skipSpace(masked, from);
  let end = from;
  let kept = 0;
  let letters = false;
  while (at < masked.length) {
    const switched = /^\\makeat(letter|other)(?![A-Za-z@])/u.exec(masked.slice(at));
    if (switched) {
      if (letters === (switched[1] === "letter")) break;
      letters = !letters;
      at += switched[0].length;
    } else {
      const environment =
        !letters && masked.startsWith("\\newenvironment", at)
          ? environmentDefinition(masked, at)
          : null;
      const literal = letters || environment ? null : latexBodyDefinitionRun(masked, at);
      if (environment) {
        for (const name of [environment.name, "end" + environment.name])
          statements.push({ name, definition: null, created: true, environment: true });
        at = environment.end;
      } else if (literal) {
        for (const definition of literal.definitions)
          statements.push({ name: definition.name, definition });
        at = literal.end;
      } else {
        const next = bodyStatement(masked, at, letters);
        if (!next) break;
        statements.push(next.statement);
        at = next.end;
      }
    }
    if (!letters) {
      end = at;
      kept = statements.length;
    }
    at = skipSpace(masked, at);
  }
  return end > from ? { statements: statements.slice(0, kept), end } : null;
}

/** Whether source changes a counter or how one prints, so later numbers are unknown. */
export function latexChangesNumbering(source: string): boolean {
  // A comment may split a command from its argument, as TeX reads past it.
  return /\\(?:setcounter|addtocounter|stepcounter|refstepcounter|counterwithin|counterwithout|numberwithin|frontmatter|mainmatter|backmatter)(?![A-Za-z@])|\\(?:newcommand|renewcommand|providecommand|DeclareRobustCommand|def|gdef|let)\s*\*?\s*\{?\s*\\(?:the|p@)[A-Za-z]/u.test(
    maskLatexSource(source),
  );
}
