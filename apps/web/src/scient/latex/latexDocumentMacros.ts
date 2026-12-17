import { latexPackageInventory } from "./latexPackages";
import { latexCommands, maskLatexSource } from "./latexSourceSyntax";
import { MATH_SYMBOLS } from "./mathSymbols";
import { mathLiveFontDeclarations } from "./mathLiveFontDeclarations";

export interface DocumentMathMacro {
  def: string;
  args: number;
  expand: false;
  captureSelection: true;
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
      ].includes(command)
    )
      continue;
    let at = skipSpace(preamble, tokens.lastIndex);
    const starred = preamble[at] === "*";
    if (starred) at++;
    const named = macroName(preamble, at);
    if (!named) continue;
    const { name } = named;
    if (
      [
        "let",
        "NewDocumentCommand",
        "RenewDocumentCommand",
        "ProvideDocumentCommand",
        "DeclarePairedDelimiter",
        "DeclarePairedDelimiterX",
        "DeclarePairedDelimiterXPP",
      ].includes(command)
    ) {
      unsupported.add(name);
      declared.add(name);
      candidates.delete(name);
      tokens.lastIndex = named.end;
      continue;
    }
    let args = 0;
    let supported = conditional === 0 && !["edef", "xdef"].includes(command);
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
    } else if (preamble[at] === "[") {
      const count = /^\[\s*([0-9])\s*\]/u.exec(preamble.slice(at));
      if (!count) {
        unsupported.add(name);
        declared.add(name);
        candidates.delete(name);
        continue;
      }
      args = Number(count[1]);
      at = skipSpace(preamble, at + count[0].length);
      // Optional arguments need TeX's argument rules, which this adapter does not infer.
      if (preamble[at] === "[") {
        supported = false;
        const end = optionalArgumentEnd(preamble, at);
        if (end === null) {
          unsupported.add(name);
          declared.add(name);
          candidates.delete(name);
          continue;
        }
        at = skipSpace(preamble, end);
      }
    }
    const body = group(preamble, at);
    if (!body) {
      unsupported.add(name);
      declared.add(name);
      candidates.delete(name);
      continue;
    }
    tokens.lastIndex = body.end;
    if (command === "providecommand" && (declared.has(name) || predefined.has(name))) {
      declared.add(name);
      continue;
    }
    if (declared.has(name) && !["renewcommand", "def", "gdef", "edef", "xdef"].includes(command))
      supported = false;
    declared.add(name);
    const definition =
      command === "DeclareMathOperator"
        ? `\\operatorname${starred ? "*" : ""}{${body.body}}`
        : body.body;
    const parameters = definition.replace(/\\(?:[A-Za-z]+|[^\r\n])/gu, "");
    supported &&=
      definition.length <= 4096 &&
      !/\\(?:if[A-Za-z]*|else|fi|csname|endcsname|catcode|let|newcommand|renewcommand|providecommand|def|gdef|edef|xdef|input|include|usepackage|RequirePackage|label|tag|notag|nonumber|setcounter|addtocounter)\b/u.test(
        definition,
      ) &&
      !/\\(?:begin|end)\s*\{(?:equation|align|gather|multline|document)\*?\}/u.test(definition) &&
      !/#(?![1-9])/u.test(parameters) &&
      ![...parameters.matchAll(/#([1-9])/gu)].some((match) => Number(match[1]) > args);
    candidates.delete(name);
    unsupported.delete(name);
    if (supported)
      candidates.set(name, {
        def: mathLiveFontDeclarations(definition),
        args,
        expand: false,
        captureSelection: true,
      });
    else unsupported.add(name);
  }
  // Bound expansion and reject both recursive definitions and aliases to them.
  const costs = new Map<string, number>();
  const cost = (name: string, path: Set<string>): number => {
    const cached = costs.get(name);
    if (cached !== undefined) return cached;
    if (unsupported.has(name) || path.has(name) || path.size >= 32) return Infinity;
    const macro = candidates.get(name);
    if (!macro) return 0;
    const nextPath = new Set(path).add(name);
    let size = macro.def.length;
    for (const command of latexCommands(macro.def)) {
      size += cost(command[1]!, nextPath);
      if (size > 16384) break;
    }
    costs.set(name, size);
    return size;
  };
  const macros: Record<string, DocumentMathMacro> = {};
  for (const [name, macro] of candidates) {
    if (cost(name, new Set()) > 16384) unsupported.add(name);
    else macros[name] = macro;
  }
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
      const literal = letters ? null : latexBodyDefinitionRun(masked, at);
      if (literal) {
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
