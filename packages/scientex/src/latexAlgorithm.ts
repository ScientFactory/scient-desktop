import { activeLatexSource, inlineLatexLiteral, unboundedInlineLatexLiteral } from "./latexLiteral";

/**
 * Literal pseudocode structure in three dialects: algpseudocode (`\State`), the
 * uppercase algorithmic package (`\STATE`) and algorithm2e (`\For{…}{…}`, `\;`).
 * Rows keep the source ranges of their editable text; keywords and pieces the text
 * mapper cannot edit exactly become locked atoms. Unknown layouts stay in Source.
 */
export const algorithmKeywords: Record<string, { prefix: string; suffix: string }> = {
  Require: { prefix: "Require:", suffix: "" },
  Ensure: { prefix: "Ensure:", suffix: "" },
  // Not algpseudocode's own: drawn only for the usual preamble definition (`pseudocodeSetup`).
  Input: { prefix: "Input:", suffix: "" },
  Output: { prefix: "Output:", suffix: "" },
  State: { prefix: "", suffix: "" },
  Statex: { prefix: "", suffix: "" },
  Return: { prefix: "return", suffix: "" },
  For: { prefix: "for", suffix: "do" },
  ForAll: { prefix: "for all", suffix: "do" },
  While: { prefix: "while", suffix: "do" },
  If: { prefix: "if", suffix: "then" },
  ElsIf: { prefix: "else if", suffix: "then" },
  Else: { prefix: "else", suffix: "" },
  EndFor: { prefix: "end for", suffix: "" },
  EndWhile: { prefix: "end while", suffix: "" },
  EndIf: { prefix: "end if", suffix: "" },
  Repeat: { prefix: "repeat", suffix: "" },
  Until: { prefix: "until", suffix: "" },
  Loop: { prefix: "loop", suffix: "" },
  EndLoop: { prefix: "end loop", suffix: "" },
  Procedure: { prefix: "procedure", suffix: "" },
  EndProcedure: { prefix: "end procedure", suffix: "" },
  Function: { prefix: "function", suffix: "" },
  EndFunction: { prefix: "end function", suffix: "" },
  // algorithm2e
  KwData: { prefix: "Data:", suffix: "" },
  KwResult: { prefix: "Result:", suffix: "" },
  KwIn: { prefix: "Input:", suffix: "" },
  KwOut: { prefix: "Output:", suffix: "" },
  KwState: { prefix: "", suffix: ";" },
  KwLine: { prefix: "", suffix: "" },
  KwReturn: { prefix: "return", suffix: "" },
  KwComment: { prefix: "", suffix: "" },
  KwFor: { prefix: "for", suffix: "do" },
  KwForEach: { prefix: "foreach", suffix: "do" },
  KwForAll: { prefix: "forall", suffix: "do" },
  KwWhile: { prefix: "while", suffix: "do" },
  KwIf: { prefix: "if", suffix: "then" },
  KwElseIf: { prefix: "else if", suffix: "then" },
  KwElse: { prefix: "else", suffix: "" },
  KwEnd: { prefix: "end", suffix: "" },
  KwRepeat: { prefix: "repeat", suffix: "" },
  KwUntil: { prefix: "until", suffix: "" },
  KwFunction: { prefix: "Function", suffix: "" },
  KwProcedure: { prefix: "Procedure", suffix: "" },
  /** A `\\SetKwProg` program; its declared words are locked atoms in the row. */
  KwProgram: { prefix: "", suffix: "" },
  KwProgramEnd: { prefix: "", suffix: "" },
  /** The silent close of a block printed without an end line. */
  KwBlockEnd: { prefix: "", suffix: "" },
  KwLineIf: { prefix: "if", suffix: "" },
  KwLineElseIf: { prefix: "else if", suffix: "" },
  KwLineElse: { prefix: "else", suffix: "" },
  KwLineFor: { prefix: "for", suffix: "" },
  KwLineForEach: { prefix: "foreach", suffix: "" },
  KwLineWhile: { prefix: "while", suffix: "" },
};
const argumentsRequired = new Set(["For", "ForAll", "While", "If", "ElsIf", "Until"]);
const empty = new Set([
  "Else",
  "EndFor",
  "EndWhile",
  "EndIf",
  "Repeat",
  "Loop",
  "EndLoop",
  "EndProcedure",
  "EndFunction",
]);
const twoArguments = new Set(["Procedure", "Function"]);
/** algpseudocode and uppercase algorithmic blocks: each opener and the row that closes it. */
export const algorithmBlockPairs: Readonly<Record<string, string>> = {
  For: "EndFor",
  ForAll: "EndFor",
  If: "EndIf",
  While: "EndWhile",
  Repeat: "Until",
  Loop: "EndLoop",
  Procedure: "EndProcedure",
  Function: "EndFunction",
};
const blockEnds: Readonly<Record<string, string>> = {
  EndFor: "For",
  EndWhile: "While",
  EndIf: "If",
  Until: "Repeat",
  EndLoop: "Loop",
  EndProcedure: "Procedure",
  EndFunction: "Function",
  KwEnd: "Kw",
  KwBlockEnd: "Kw",
  KwUntil: "KwRepeat",
  KwProgramEnd: "Kw",
};
const blockOpeners: Readonly<Record<string, string>> = {
  For: "For",
  ForAll: "For",
  While: "While",
  If: "If",
  Repeat: "Repeat",
  Loop: "Loop",
  Procedure: "Procedure",
  Function: "Function",
  KwFor: "Kw",
  KwForEach: "Kw",
  KwForAll: "Kw",
  KwWhile: "Kw",
  KwIf: "Kw",
  KwRepeat: "KwRepeat",
  KwFunction: "Kw",
  KwProcedure: "Kw",
  KwProgram: "Kw",
};
const unnumbered = new Set([
  "KwBlockEnd",
  "Require",
  "Ensure",
  "Input",
  "Output",
  "Statex",
  "KwData",
  "KwResult",
  "KwIn",
  "KwOut",
  "KwEnd",
  "KwProgramEnd",
]);
/** Uppercase algorithmic commands and their algpseudocode rows. */
const uppercase: Readonly<Record<string, string>> = {
  STATE: "State",
  RETURN: "Return",
  REQUIRE: "Require",
  ENSURE: "Ensure",
  IF: "If",
  ELSIF: "ElsIf",
  ELSE: "Else",
  ENDIF: "EndIf",
  FOR: "For",
  FORALL: "ForAll",
  ENDFOR: "EndFor",
  WHILE: "While",
  ENDWHILE: "EndWhile",
  REPEAT: "Repeat",
  UNTIL: "Until",
  LOOP: "Loop",
  ENDLOOP: "EndLoop",
};
const bold = (word: string) => `\\textbf{${word}}`;
/** Inline keywords: name → argument count (-1: one optional) and the TeX the locked atom shows. */
const inlineKeywords: Readonly<
  Record<AlgorithmDialect, Record<string, [number, (...values: string[]) => string]>>
> = {
  algpseudocode: { Call: [2, (name, values) => `${name}(${values})`] },
  algorithmic: Object.fromEntries(
    ["AND", "OR", "NOT", "XOR", "TO", "TRUE", "FALSE"].map((name) => [
      name,
      [0, () => bold(name.toLowerCase())],
    ]),
  ),
  algorithm2e: {
    KwTo: [0, () => bold("to")],
    KwDownto: [0, () => bold("downto")],
    KwRet: [-1, (value = "") => `${bold("return")} ${value}`],
    Return: [-1, (value = "") => `${bold("return")} ${value}`],
    True: [0, () => bold("true")],
    False: [0, () => bold("false")],
    And: [0, () => bold("and")],
    Or: [0, () => bold("or")],
  },
};

export type AlgorithmDialect = "algpseudocode" | "algorithmic" | "algorithm2e";
/** A source range of row text; `display` marks a locked atom and the TeX it shows. */
export type AlgorithmSegment = { from: number; to: number; display?: string };
type Range = { from: number; to: number };
type Row = {
  command: string;
  body: string;
  comment: string | null;
  /** The row's own source, without the comments and spaces that follow it. */
  from: number;
  to: number;
  segments: AlgorithmSegment[];
  commentRange: Range | null;
  /** Where a comment command starts, after the row text and its spaces. */
  commentFrom: number | null;
  /** algorithm2e prints `\\tcc` as a block comment, `\\tcp` as a line comment. */
  commentKind: "tcp" | "tcc" | null;
};

/** Skip `\\verb`-like literal text; null when TeX's end of it cannot be read. */
function literalEnd(source: string, at: number) {
  const literal = inlineLatexLiteral(source, at);
  if (literal) return literal.end;
  return unboundedInlineLatexLiteral(source, at) ? null : at;
}

function argument(source: string, at: number) {
  while (/\s/u.test(source[at] ?? "")) at++;
  if (source[at] !== "{") return null;
  let depth = 1;
  for (let end = at + 1; end < source.length; end++) {
    if (source[end] === "\\") {
      const literal = literalEnd(source, end);
      if (literal === null) return null;
      end = literal > end ? literal - 1 : end + 1;
    } else if (source[end] === "%") {
      const newline = source.indexOf("\n", end);
      if (newline < 0) return null;
      end = newline;
    } else if (source[end] === "{") depth++;
    else if (source[end] === "}" && --depth === 0)
      return { from: at + 1, to: end, end: end + 1, value: source.slice(at + 1, end) };
  }
  return null;
}

/** Match commands only outside groups, math, comments and literal text; null if unbounded. */
function commands(source: string, names: ReadonlySet<string>) {
  const result: { name: string; from: number; end: number }[] = [];
  let depth = 0,
    math = "";
  for (let at = 0; at < source.length; at++) {
    if (source[at] === "%") {
      const newline = source.indexOf("\n", at);
      if (newline < 0) break;
      at = newline;
      continue;
    }
    if (source[at] === "$" && (!math || math === "$")) {
      math = math ? "" : "$";
      continue;
    }
    if (source[at] === "\\") {
      const literal = literalEnd(source, at);
      if (literal === null) return null;
      if (literal > at) {
        at = literal - 1;
        continue;
      }
      if (source.startsWith("\\(", at) && !math) {
        math = "\\)";
        at++;
        continue;
      }
      if (math && source.startsWith(math, at)) {
        math = "";
        at++;
        continue;
      }
      // A Unicode letter continues a control word under XeTeX and LuaTeX.
      const command = /^\\([A-Za-z][\p{L}\p{M}]*)(?![\p{L}\p{M}\d_])/u.exec(source.slice(at));
      if (command) {
        if (!depth && !math && names.has(command[1]!))
          result.push({ name: command[1]!, from: at, end: at + command[0].length });
        at += command[0].length - 1;
      } else at++;
    } else if (!math && source[at] === "{") depth++;
    else if (!math && source[at] === "}") depth--;
  }
  return result;
}

export function algorithmLineLayout(names: readonly string[], interval: number) {
  const stack: { name: string; otherwise: boolean }[] = [];
  let line = 0;
  const rows: { indent: number; number: string }[] = [];
  for (const name of names) {
    if (!Object.hasOwn(algorithmKeywords, name)) return null;
    const closing = blockEnds[name];
    if (closing) {
      const open = stack.pop()?.name;
      if (open !== closing && !(closing === "Kw" && open === "KwIf")) return null;
    }
    const branch = ["Else", "ElsIf", "KwElse", "KwElseIf"].includes(name);
    const branchOf = name.startsWith("Kw") ? "KwIf" : "If";
    if (branch && (stack.at(-1)?.name !== branchOf || stack.at(-1)?.otherwise)) return null;
    if (name === "Else" || name === "KwElse") stack.at(-1)!.otherwise = true;
    const numbered = !unnumbered.has(name);
    if (numbered) line++;
    rows.push({
      indent: Math.max(0, stack.length - (branch ? 1 : 0)),
      number: numbered && interval > 0 && line % interval === 0 ? `${line}:` : "",
    });
    const opener = blockOpeners[name];
    if (opener) stack.push({ name: name === "KwIf" ? "KwIf" : opener, otherwise: false });
  }
  return stack.length ? null : rows;
}

/** Row text without edge spaces, with dialect keywords split out as locked atoms. */
function segmentsOf(
  source: string,
  from: number,
  to: number,
  dialect: AlgorithmDialect,
  extra: Readonly<Record<string, [number, (...values: string[]) => string]>> = {},
): AlgorithmSegment[] | null {
  while (from < to && /\s/u.test(source[from]!)) from++;
  while (to > from && /\s/u.test(source[to - 1]!)) to--;
  const keywords = { ...inlineKeywords[dialect], ...extra };
  const result: AlgorithmSegment[] = [];
  let text = from;
  const found = commands(source.slice(from, to), new Set(Object.keys(keywords)));
  if (!found) return null;
  for (const command of found) {
    const at = from + command.from;
    const [count, show] = keywords[command.name]!;
    let end = from + command.end;
    const values: string[] = [];
    for (let index = 0; index < Math.abs(count); index++) {
      const value = argument(source, end);
      if (count < 0 && (!value || value.end > to)) break;
      if (!value || value.end > to) return null;
      values.push(value.value);
      end = value.end;
    }
    if (at > text) result.push({ from: text, to: at });
    result.push({ from: at, to: end, display: show(...values) });
    text = end;
  }
  if (to > text) result.push({ from: text, to });
  return result;
}

function row(
  source: string,
  command: string,
  from: number,
  to: number,
  segments: AlgorithmSegment[],
  commentRange: Range | null = null,
  commentFrom: number | null = null,
  commentKind: Row["commentKind"] = null,
): Row {
  return {
    command,
    body: segments.length ? source.slice(segments[0]!.from, segments.at(-1)!.to) : "",
    comment: commentRange ? source.slice(commentRange.from, commentRange.to) : null,
    from,
    to,
    segments,
    commentRange,
    commentFrom,
    commentKind,
  };
}

/** The end of `from..to` before the spaces and `%` comments that finish it. */
function beforeTrailingComments(source: string, from: number, to: number) {
  for (;;) {
    while (to > from && /\s/u.test(source[to - 1]!)) to--;
    let comment = -1;
    for (let at = Math.max(from, source.lastIndexOf("\n", to - 1) + 1); at < to; at++) {
      if (source[at] === "%") {
        comment = at;
        break;
      }
      if (source[at] !== "\\") continue;
      const literal = literalEnd(source, at);
      at = literal !== null && literal > at ? literal - 1 : at + 1;
    }
    if (comment < 0) return to;
    to = comment;
  }
}

/** `algorithmic` bodies: algpseudocode or the uppercase algorithmic package. */
function algorithmicRows(
  source: string,
  from: number,
  to: number,
): [AlgorithmDialect, Row[]] | null {
  const body = source.slice(from, to);
  const upper = commands(body, new Set(Object.keys(uppercase)));
  if (!upper) return null;
  const dialect: AlgorithmDialect = upper.length ? "algorithmic" : "algpseudocode";
  const starts = upper.length
    ? upper
    : commands(
        body,
        new Set(
          Object.keys(algorithmKeywords).filter(
            (name) => !name.startsWith("Kw") && name !== "Return",
          ),
        ),
      );
  if (
    !starts?.length ||
    starts.length > 500 ||
    beforeTrailingComments(body, 0, starts[0]!.from) > 0
  )
    return null;
  if (upper.length && commands(body, new Set(["State", "Statex"]))?.length !== 0) return null;
  const rows: Row[] = [];
  for (const [index, start] of starts.entries()) {
    let command = dialect === "algorithmic" ? uppercase[start.name]! : start.name;
    let textFrom = from + start.end,
      textTo = from + (starts[index + 1]?.from ?? body.length);
    const skip = () => {
      while (textTo > textFrom && /\s/u.test(source[textTo - 1]!)) textTo--;
      while (textFrom < textTo && /\s/u.test(source[textFrom]!)) textFrom++;
    };
    skip();
    textTo = beforeTrailingComments(source, textFrom, textTo);
    const rowTo = textTo;
    if (dialect === "algpseudocode" && command === "State") {
      const returning = /^\\Return(?![\p{L}\p{M}])/u.exec(source.slice(textFrom, textTo));
      if (returning) {
        command = "Return";
        textFrom += returning[0].length;
        skip();
      }
    }
    const commentName = dialect === "algorithmic" ? "COMMENT" : "Comment";
    const comments = commands(source.slice(textFrom, textTo), new Set([commentName]));
    if (!comments || comments.length > 1) return null;
    let commentRange: Range | null = null,
      commentFrom: number | null = null;
    if (comments[0]) {
      const value = argument(source, textFrom + comments[0].end);
      if (!value || source.slice(value.end, textTo).trim()) return null;
      commentRange = { from: value.from, to: value.to };
      textTo = textFrom + comments[0].from;
      skip();
      commentFrom = textTo;
    }
    let segments: AlgorithmSegment[] | null;
    if (twoArguments.has(command)) {
      const name = argument(source, textFrom);
      const values = name && argument(source, name.end);
      if (!name || !values || source.slice(values.end, textTo).trim()) return null;
      // Name and parameters are text; the braces between them read as parentheses.
      segments = [
        { from: name.from, to: name.to },
        { from: name.to, to: values.from, display: "(" },
        { from: values.from, to: values.to },
        { from: values.to, to: values.end, display: ")" },
      ];
    } else if (argumentsRequired.has(command)) {
      const value = argument(source, textFrom);
      if (!value || source.slice(value.end, textTo).trim()) return null;
      segments = segmentsOf(source, value.from, value.to, dialect);
    } else if (empty.has(command)) {
      if (textTo > textFrom) return null;
      segments = [];
    } else segments = segmentsOf(source, textFrom, textTo, dialect);
    if (!segments) return null;
    const result = row(
      source,
      command,
      from + start.from,
      rowTo,
      segments,
      commentRange,
      commentFrom,
    );
    if (argumentsRequired.has(command) || twoArguments.has(command))
      result.body = source.slice(segments[0]?.from ?? textFrom, segments.at(-1)?.to ?? textFrom);
    rows.push(result);
  }
  return [dialect, rows];
}

const structure2e: Readonly<Record<string, string>> = {
  For: "KwFor",
  ForEach: "KwForEach",
  ForAll: "KwForAll",
  While: "KwWhile",
  If: "KwIf",
  uIf: "KwIf",
  eIf: "KwIf",
  ElseIf: "KwElseIf",
  uElseIf: "KwElseIf",
  Else: "KwElse",
  uElse: "KwElse",
  Repeat: "KwRepeat",
};
const setup2e =
  /^\\(?:DontPrintSemicolon|PrintSemicolon|SetAlgoLined|SetAlgoNoLine|SetAlgoVlined|SetAlgoNoEnd|LinesNumbered|LinesNotNumbered|LinesNumberedHidden|SetNoFillComment|SetFillComment|SetSideCommentLeft|SetSideCommentRight|BlankLine|centering|tiny|scriptsize|footnotesize|small|normalsize|large)(?![\p{L}\p{M}])/u;

/** algorithm2e: brace blocks, `\;` statements and keyword lines. */
/** algorithm2e package options that decide whether blocks print an end line. */
export type Algorithm2eOptions = {
  readonly noEnd: boolean;
  readonly vlined: boolean;
  /** The preamble defines `\Input` and `\Output` as their usual unnumbered lines. */
  readonly inputOutput?: boolean;
  /** The preamble redefines pseudocode keywords or their words: Visual has not read them. */
  readonly pseudocodeRedefined?: boolean;
};

function algorithm2eRows(
  source: string,
  from: number,
  to: number,
  options: Algorithm2eOptions = { noEnd: false, vlined: false },
) {
  const rows: Row[] = [];
  const keywords = new Map([
    ["KwData", "KwData"],
    ["KwResult", "KwResult"],
    ["KwIn", "KwIn"],
    ["KwOut", "KwOut"],
  ]);
  const roles: Readonly<Record<string, string>> = {
    input: "KwIn",
    inputs: "KwIn",
    output: "KwOut",
    outputs: "KwOut",
    data: "KwData",
    result: "KwResult",
    results: "KwResult",
  };
  let semicolons = true,
    numbered = false,
    // `\\SetAlgoNoEnd` lasts; a vlined style hides end lines until another style is set.
    noEnd = options.noEnd,
    vlined = options.vlined;
  const ending = () => (noEnd || vlined ? "KwBlockEnd" : "KwEnd");
  const functions: Record<string, [number, (...values: string[]) => string]> = {};
  const programs = new Map<string, { word: string; punctuation: string; end: string }>();
  const captions: { name: string; value: NonNullable<ReturnType<typeof argument>>; at: number }[] =
    [];
  const text = (range: Range | null) =>
    range ? segmentsOf(source, range.from, range.to, "algorithm2e", functions) : [];
  const lines: Readonly<Record<string, string>> = {
    lIf: "KwLineIf",
    lElseIf: "KwLineElseIf",
    lElse: "KwLineElse",
    lFor: "KwLineFor",
    lForEach: "KwLineForEach",
    lWhile: "KwLineWhile",
  };
  /** After an unended block (`\uIf`…), close it silently unless its chain continues. */
  const continues = (at: number, end: number) =>
    /^(?:\s|%[^\n]*\n)*\\u?(?:ElseIf|Else)(?![\p{L}\p{M}])/u.test(source.slice(at, end));
  const block = (start: number, end: number, depth: number): boolean => {
    if (depth > 32) return false;
    let at = start;
    for (;;) {
      while (at < end && /\s/u.test(source[at]!)) at++;
      if (at >= end) return true;
      if (source[at] === "%") {
        const newline = source.indexOf("\n", at);
        at = newline < 0 || newline >= end ? end : newline + 1;
        continue;
      }
      const setup = setup2e.exec(source.slice(at, end));
      if (setup) {
        if (setup[0] === "\\DontPrintSemicolon") semicolons = false;
        if (setup[0] === "\\PrintSemicolon") semicolons = true;
        if (setup[0] === "\\LinesNumbered") numbered = true;
        if (setup[0] === "\\SetAlgoNoEnd") noEnd = true;
        if (setup[0] === "\\SetAlgoVlined") vlined = true;
        if (setup[0] === "\\SetAlgoLined" || setup[0] === "\\SetAlgoNoLine") vlined = false;
        at += setup[0].length;
        continue;
      }
      const command = /^\\([A-Za-z][\p{L}\p{M}]*)(\*)?/u.exec(source.slice(at, end));
      const name = command?.[1] ?? "";
      const after = at + (command?.[0].length ?? 0);
      if (name === "SetKwFunction") {
        const macro = argument(source, after);
        const shown = macro && argument(source, macro.end);
        if (!macro || !shown || shown.end > end || !/^\w+$/u.test(shown.value.trim())) return false;
        const title = shown.value.trim();
        functions[macro.value.trim()] = [-1, (values = "") => `${title}(${values})`];
        at = shown.end;
        continue;
      }
      if (name === "SetKwProg") {
        const values: NonNullable<ReturnType<typeof argument>>[] = [];
        let cursor = after;
        for (let index = 0; index < 4; index++) {
          const value = argument(source, cursor);
          if (!value || value.end > end) return false;
          values.push(value);
          cursor = value.end;
        }
        // The declared words print as written: keyword, header punctuation, end text.
        const [word, punctuation, closing] = values.slice(1).map((value) => value.value.trim());
        programs.set(values[0]!.value.trim(), {
          word: word!,
          punctuation: punctuation!,
          end: closing!,
        });
        at = cursor;
        continue;
      }
      const program = programs.get(name);
      if (program && !command?.[2]) {
        const header = argument(source, after);
        const body = header && argument(source, header.end);
        const segments = text(header);
        if (!header || !body || body.end > end || !segments) return false;
        rows.push(
          row(source, "KwProgram", at, body.from, [
            ...(program.word ? [{ from: at, to: header.from, display: bold(program.word) }] : []),
            ...segments,
            ...(program.punctuation
              ? [{ from: header.to, to: body.from, display: program.punctuation }]
              : []),
          ]),
        );
        if (!block(body.from, body.to, depth + 1)) return false;
        rows.push(
          program.end && ending() === "KwEnd"
            ? row(source, "KwProgramEnd", body.to, body.end, [
                { from: body.to, to: body.end, display: bold(program.end) },
              ])
            : row(source, "KwBlockEnd", body.to, body.end, []),
        );
        at = body.end;
        continue;
      }
      const line = command?.[2] ? undefined : lines[name];
      if (line) {
        const condition = name === "lElse" ? null : argument(source, after);
        const body = argument(source, condition?.end ?? after);
        const head = text(condition);
        const tail = body && text(body);
        if ((name !== "lElse" && !condition) || !body || body.end > end || !head || !tail)
          return false;
        const marker =
          name === "lElse"
            ? []
            : [
                {
                  from: condition!.to,
                  to: body.from,
                  display: bold(name.includes("If") ? "then" : "do"),
                },
              ];
        rows.push(row(source, line, at, body.end, [...head, ...marker, ...tail]));
        at = body.end;
        continue;
      }
      if (name === "SetKwInOut" || name === "SetKwInput") {
        const macro = argument(source, after);
        const shown = macro && argument(source, macro.end);
        const role = shown && roles[shown.value.trim().toLowerCase()];
        if (!macro || !shown || !role || shown.end > end) return false;
        keywords.set(macro.value.trim(), role);
        at = shown.end;
        continue;
      }
      if (depth === 0 && (name === "caption" || name === "label") && !command?.[2]) {
        const value = argument(source, after);
        if (!value || value.end > end) return false;
        captions.push({ name, value, at });
        at = value.end;
        continue;
      }
      if (keywords.has(name) && !command?.[2]) {
        const value = argument(source, after);
        const segments = value && value.end <= end && text(value);
        if (!value || !segments) return false;
        rows.push(row(source, keywords.get(name)!, at, value.end, segments));
        at = value.end;
        continue;
      }
      const kind = command?.[2] ? undefined : structure2e[name];
      if (kind) {
        if (/^\s*\(/u.test(source.slice(after))) return false;
        const condition = name.endsWith("Else") ? null : argument(source, after);
        if (!name.endsWith("Else") && !condition) return false;
        const first = argument(source, condition?.end ?? after);
        const segments = text(condition);
        if (!first || first.end > end || !segments) return false;
        if (name === "Repeat") {
          // \Repeat{end condition}{body} prints the condition on its closing line.
          rows.push(row(source, "KwRepeat", at, first.from, []));
          if (!block(first.from, first.to, depth + 1)) return false;
          rows.push(row(source, "KwUntil", first.to, first.end, segments));
          at = first.end;
          continue;
        }
        rows.push(row(source, kind, at, first.from, segments));
        if (!block(first.from, first.to, depth + 1)) return false;
        let last = first;
        if (name === "eIf") {
          const second = argument(source, first.end);
          if (!second || second.end > end) return false;
          rows.push(row(source, "KwElse", first.to, second.from, []));
          if (!block(second.from, second.to, depth + 1)) return false;
          last = second;
        }
        if (!name.startsWith("u")) rows.push(row(source, ending(), last.to, last.end, []));
        else if (!continues(last.end, end))
          rows.push(row(source, "KwBlockEnd", last.end, last.end, []));
        at = last.end;
        continue;
      }
      if ((name === "tcp" || name === "tcc") && !command?.[2]) {
        const value = argument(source, after);
        if (!value || value.end > end) return false;
        rows.push(row(source, "KwComment", at, value.end, [], value, null, name as "tcp" | "tcc"));
        at = value.end;
        continue;
      }
      if (/^Set[A-Z]/u.test(name)) return false;
      // A statement runs to `\;`, a side comment or the next structure at its level.
      let cursor = at,
        braces = 0,
        math = "",
        stop: "semicolon" | "comment" | "structure" | null = null;
      while (cursor < end) {
        const character = source[cursor]!;
        if (character === "%") {
          const newline = source.indexOf("\n", cursor);
          cursor = newline < 0 || newline >= end ? end : newline + 1;
          continue;
        }
        if (character === "\\") {
          const literal = literalEnd(source, cursor);
          if (literal === null) return false;
          if (literal > cursor) {
            cursor = literal;
            continue;
          }
          const token = /^\\([A-Za-z][\p{L}\p{M}]*|.)(\*)?/su.exec(source.slice(cursor))!;
          if (!math && !braces) {
            if (token[1] === ";") {
              stop = "semicolon";
              break;
            }
            if (token[1] === "tcp" || token[1] === "tcc") {
              stop = "comment";
              break;
            }
            if (
              structure2e[token[1]!] ||
              lines[token[1]!] ||
              programs.has(token[1]!) ||
              keywords.has(token[1]!) ||
              ["caption", "label"].includes(token[1]!)
            ) {
              stop = "structure";
              break;
            }
          }
          if (token[1] === "(" && !math) math = ")";
          else if (token[1] === ")" && math === ")") math = "";
          cursor += token[1]!.length + 1;
          continue;
        }
        if (character === "$" && math !== ")") math = math ? "" : "$";
        else if (!math && character === "{") braces++;
        else if (!math && character === "}" && --braces < 0) return false;
        cursor++;
      }
      if (cursor === at || braces || math) return false;
      const segments = segmentsOf(source, at, cursor, "algorithm2e", functions);
      if (!segments) return false;
      if (stop === "semicolon") {
        rows.push(row(source, semicolons ? "KwState" : "KwLine", at, cursor + 2, segments));
        at = cursor + 2;
        continue;
      }
      if (stop === "comment") {
        const marker = /^\\(tcp|tcc)(\*)?(?:\[[a-z]\])?/u.exec(source.slice(cursor))!;
        const value = argument(source, cursor + marker[0].length);
        if (!value || value.end > end) return false;
        // A starred side comment ends the statement, with its semicolon if those print.
        rows.push(
          row(
            source,
            marker[2] && semicolons ? "KwState" : "KwLine",
            at,
            value.end,
            segments,
            value,
            null,
            marker[1] as "tcp" | "tcc",
          ),
        );
        at = value.end;
        continue;
      }
      rows.push(row(source, "KwLine", at, cursor, segments));
      at = cursor;
    }
  };
  if (!block(from, to, 0) || !rows.length || rows.length > 500) return null;
  return { rows, captions, numbered };
}

/** `\\usepackage[…]{algorithm2e}` options, and pseudocode definitions, in a preamble. */
export function latexAlgorithm2eOptions(preamble: string): Algorithm2eOptions {
  const options = /\\usepackage\s*\[([^\]]*)\]\s*\{algorithm2e\}/u.exec(preamble)?.[1] ?? "";
  const names = new Set(options.split(",").map((option) => option.trim()));
  return { noEnd: names.has("noend"), vlined: names.has("vlined"), ...pseudocodeSetup(preamble) };
}

/** algpseudocode's usual `\Input`/`\Output` lines, word and all, as preambles write them. */
const INPUT_OUTPUT = [
  String.raw`\algnewcommand\algorithmicinput{\textbf{Input:}}`,
  String.raw`\algnewcommand\algorithmicoutput{\textbf{Output:}}`,
  String.raw`\algnewcommand\Input{\item[\algorithmicinput]}`,
  String.raw`\algnewcommand\Output{\item[\algorithmicoutput]}`,
];

/**
 * Whether the preamble defines `\Input`/`\Output` exactly as the usual unnumbered lines, and
 * whether it defines or renames any other pseudocode keyword or its printed word.
 */
function pseudocodeSetup(preamble: string) {
  const active = activeLatexSource(preamble);
  let rest = active.replace(/[\t ]+/gu, " ");
  const usual = INPUT_OUTPUT.map((line) => {
    const found = rest.includes(line);
    if (found) rest = rest.replace(line, "");
    return found;
  });
  const keywords = new Set([...Object.keys(algorithmKeywords), ...Object.keys(uppercase)]);
  const redefined = [
    ...rest.matchAll(
      /\\(?:alg(?:new|renew)?(?:command|text)|algdef|algblock(?:defx|x)?|algcblock(?:defx|x)?|algloop(?:defx)?|algcloop(?:defx)?|(?:re|provide)?newcommand\*?|def|let|DeclareRobustCommand)\s*\{?\s*\\?([A-Za-z]+)/gu,
    ),
  ].some(([, name]) => /^algorithmic[a-z]*$/u.test(name!) || keywords.has(name!));
  return { inputOutput: usual.every(Boolean), pseudocodeRedefined: redefined };
}

/**
 * Whether the document defines a pseudocode word itself, by any definition the shared
 * own-names test reads: the algorithm then stays in source. The usual Input/Output lines
 * (`inputOutput`) are the one definition Visual draws.
 */
export function latexAlgorithmWordsDefined(
  own: ReadonlySet<string>,
  options?: Algorithm2eOptions,
): boolean {
  const usual = options?.inputOutput
    ? new Set(["Input", "Output", "algorithmicinput", "algorithmicoutput"])
    : new Set<string>();
  return [...own].some(
    (name) =>
      !usual.has(name) &&
      (/^algorithmic[a-z]*$/u.test(name) || name in algorithmKeywords || name in uppercase),
  );
}

type Argument = NonNullable<ReturnType<typeof argument>> & { commandFrom: number };

export function parseLatexAlgorithm(source: string, options?: Algorithm2eOptions) {
  if (source.length > 100000) return null;
  const opening = /^\\begin\{algorithm\}(?:\[([htbpH!]+)\])?\s*/u.exec(source);
  if (!opening && !source.startsWith("\\begin{algorithmic}")) return null;
  if (opening && !source.endsWith("\\end{algorithm}")) return null;
  let at = opening?.[0].length ?? 0;
  let caption: Argument | null = null,
    label: Argument | null = null;
  const take = (name: string, value: NonNullable<ReturnType<typeof argument>>, from: number) => {
    if (name === "caption") {
      if (caption) return false;
      caption = { ...value, commandFrom: from };
    } else {
      if (!caption || label || /[{}\\%\s#$&~^]/u.test(value.value)) return false;
      label = { ...value, commandFrom: from };
    }
    return true;
  };
  if (opening)
    for (;;) {
      const command = /^\\(caption|label)\b/u.exec(source.slice(at));
      if (!command) break;
      const value = argument(source, at + command[0].length);
      if (!value || !take(command[1]!, value, at)) return null;
      at = value.end;
      while (/\s/u.test(source[at] ?? "")) at++;
    }
  const fontSize =
    /^\\(tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge)\b\s*/u.exec(
      source.slice(at),
    );
  if (fontSize) at += fontSize[0].length;
  // A local paragraph reset precedes the step list in spaced documents.
  // Advance the source cursor so segment offsets still address the original.
  const reset =
    /^\\setlength\s*\{\\parskip\}\s*\{0(?:pt|em|ex|mm|cm|in)\}\s*(?=\\begin\{algorithmic\})/u.exec(
      source.slice(at),
    );
  if (reset) at += reset[0].length;
  const inner = /^\\begin\{algorithmic\}(?:\[(\d+)\])?/u.exec(source.slice(at));
  let dialect: AlgorithmDialect, rows: Row[], from: number, to: number, interval: number;
  if (inner) {
    interval = Number(inner[1] ?? 0);
    if (interval > 100) return null;
    from = at + inner[0].length;
    // Inline code may spell the closing command; it does not close the steps.
    to = activeLatexSource(source).indexOf("\\end{algorithmic}", from);
    if (to < from) return null;
    // A caption and label may also follow the steps.
    let tail = to + "\\end{algorithmic}".length;
    if (opening)
      for (;;) {
        while (/\s/u.test(source[tail] ?? "")) tail++;
        const command = /^\\(caption|label)\b/u.exec(source.slice(tail));
        if (!command) break;
        const value = argument(source, tail + command[0].length);
        if (!value || !take(command[1]!, value, tail)) return null;
        tail = value.end;
      }
    if (!(opening ? /^\s*\\end\{algorithm\}$/u : /^\s*$/u).test(source.slice(tail))) return null;
    const parsed = algorithmicRows(source, from, to);
    if (!parsed) return null;
    [dialect, rows] = parsed;
    // Keywords or words the preamble defines, and input or output lines it does not define
    // as usual, would print otherwise than drawn.
    const inputOutput = rows.some((row) => row.command === "Input" || row.command === "Output");
    if (options?.pseudocodeRedefined || (inputOutput && !options?.inputOutput)) return null;
  } else {
    if (!opening) return null;
    from = at;
    to = source.length - "\\end{algorithm}".length;
    const parsed = algorithm2eRows(source, from, to, options);
    if (!parsed) return null;
    for (const entry of parsed.captions) if (!take(entry.name, entry.value, entry.at)) return null;
    dialect = "algorithm2e";
    rows = parsed.rows;
    interval = parsed.numbered ? 1 : 0;
  }
  if (
    !algorithmLineLayout(
      rows.map((row) => row.command),
      interval,
    )
  )
    return null;
  const captionRange = caption as Argument | null,
    labelRange = label as Argument | null;
  const packageOptions =
    dialect === "algorithm2e" && options && (options.noEnd || options.vlined)
      ? options
      : dialect !== "algorithm2e" &&
          rows.some((row) => row.command === "Input" || row.command === "Output")
        ? { noEnd: false, vlined: false, inputOutput: true }
        : null;
  return {
    from,
    to,
    openingTo: opening?.[0].trimEnd().length ?? 0,
    innerFrom: at,
    innerOpeningTo: from,
    rows,
    caption: captionRange,
    label: labelRange,
    dialect,
    layout: {
      kind: "algorithm",
      ...(!opening ? { floating: false } : {}),
      ...(dialect === "algpseudocode" ? {} : { dialect }),
      fontSize: fontSize?.[1] ?? null,
      interval,
      placement: opening?.[1] ?? "",
      captioned: captionRange !== null,
      label: labelRange?.value ?? "",
      // Package options the block's own source does not show; saving reads it the same way.
      ...(packageOptions ? { packageOptions } : {}),
    },
  };
}

/** A row's identity in its block source: range and bytes. Steps carries it through edits. */
export function algorithmRowIdentity(source: string, row: { from: number; to: number }) {
  // The whole source is in the identity, so one left from an earlier version matches nothing.
  let hash = 0x811c9dc5;
  for (let index = 0; index < source.length; index++)
    hash = Math.imul(hash ^ source.charCodeAt(index), 0x01000193);
  return `${row.from}:${row.to}:${source.length}:${(hash >>> 0).toString(36)}`;
}

/** Source for a regenerated row; algorithm2e rows and procedure headers are only patched. */
export function algorithmLineSource(
  command: string,
  body: string,
  comment: string | null,
  dialect: AlgorithmDialect = "algpseudocode",
): string | null {
  if (
    dialect === "algorithm2e" ||
    !Object.hasOwn(algorithmKeywords, command) ||
    command.startsWith("Kw") ||
    twoArguments.has(command) ||
    (empty.has(command) && body.trim())
  )
    return null;
  const upper = Object.keys(uppercase).find((name) => uppercase[name] === command);
  if (dialect === "algorithmic" && !upper) return null;
  const prefix =
    dialect === "algorithmic"
      ? `\\${upper}`
      : command === "Return"
        ? "\\State \\Return"
        : `\\${command}`;
  const commentCommand = dialect === "algorithmic" ? "COMMENT" : "Comment";
  return (
    prefix +
    (argumentsRequired.has(command) ? `{${body}}` : body ? ` ${body}` : "") +
    (comment === null ? "" : ` \\${commentCommand}{${comment}}`)
  );
}
