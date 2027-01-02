import type { MacroArgument } from "./compiler/inkMathExpansion";
import type { DocumentMathMacro } from "./latexDocumentMacros";

// physics.sty gives one name several meanings, chosen by the delimiters that follow it.
// Read the call as the package does, then return the plain LaTeX it prints. The macro
// reader expands that text, so each argument keeps its own place in the source.

/** What one call of a physics command prints: `#1`…`#9` stand for its arguments. */
export interface PhysicsCall {
  readonly definition: string;
  readonly args: readonly MacroArgument[];
  readonly end: number;
}
/** Null when TeX would read past the formula. Undefined leaves the name its ordinary meaning. */
type Reading = string | null | undefined;
type Reader = (call: Call) => Reading;

function skipSpace(source: string, at: number, end: number): number {
  for (; at < end; at++) {
    if (source[at] === "%") while (at + 1 < end && source[at + 1] !== "\n") at++;
    else if (!/\s/u.test(source[at]!)) break;
  }
  return at;
}

/** The token after `at`. At the end of an expansion, TeX reads on in the caller's text. */
export function followingToken(source: string, at: number, end: number, outer = ""): string {
  const next = skipSpace(source, at, end);
  return next < end ? /^(?:\\[a-zA-Z]+|[^])/u.exec(source.slice(next, end))![0] : outer;
}

/** Reads a call's arguments in order. Each method returns the argument's place, `#n`. */
class Call {
  readonly args: MacroArgument[] = [];
  /** The call goes on in the text around an expansion, or an argument never closes. */
  broken = false;

  readonly source: string;
  at: number;
  readonly limit: number;
  readonly outer: string | undefined;

  constructor(source: string, at: number, limit: number, outer: string | undefined) {
    this.source = source;
    this.at = at;
    this.limit = limit;
    this.outer = outer;
  }

  next(token: string): boolean {
    if (followingToken(this.source, this.at, this.limit, this.outer) !== token) return false;
    const at = skipSpace(this.source, this.at, this.limit);
    if (at < this.limit) this.at = at;
    else this.broken = true;
    return !this.broken;
  }

  take(token: string): boolean {
    const found = this.next(token);
    if (found) this.at += token.length;
    return found;
  }

  private add(from: number, to: number, bare: boolean): string {
    return "#" + this.args.push({ from, to, bare });
  }

  /** An optional argument between delimiters, which nest and which braces hide. */
  optional(open: string, close: string): string | undefined {
    if (!this.take(open)) return;
    const from = this.at;
    let depth = 0;
    let braces = 0;
    for (let at = from; at < this.limit; at++) {
      const token = this.source[at]!;
      if (token === "\\") at++;
      else if (token === "%") at = skipSpace(this.source, at, this.limit) - 1;
      else if (token === close && !braces && !depth) {
        this.at = at + 1;
        return this.add(from, at, false);
      } else if (token === "{") braces++;
      else if (token === "}") {
        if (--braces < 0) break;
      } else if (!braces && token === open) depth++;
      else if (!braces && token === close) depth--;
    }
    this.broken = true;
  }

  group = () => this.optional("{", "}");

  /** A required argument: a group or one token. */
  argument(): string {
    const group = this.group();
    if (group) return group;
    const from = skipSpace(this.source, this.at, this.limit);
    const token = /^(?:\\(?:[a-zA-Z]+|[^\r\n])|[^\\{}^_$%&#~\s])/u.exec(
      this.source.slice(from, this.limit),
    );
    if (this.broken || !token) {
      this.broken = true;
      return "";
    }
    this.at = from + token[0].length;
    return this.add(from, this.at, true);
  }

  star = () => (this.take("*") ? "*" : "");

  size(): string {
    return ["\\big", "\\Big", "\\bigg", "\\Bigg"].find((size) => this.take(size)) ?? "";
  }
}

/** Delimiters that grow with their contents, keep their natural size (`*`) or have a given one. */
function fence(size: string, open: string, body: string, close: string): string {
  if (size === "*") return open + body.replaceAll("\\middle", "") + close;
  return size ? `${size}l${open}${body}${size}r${close}` : `\\left${open}${body}\\right${close}`;
}

/** `\abs{x}`, `\abs*{x}` or `\abs\big{x}`. */
const braces =
  (open: string, close: string, parts = 1, before = ""): Reader =>
  (call) => {
    const size = call.star() || call.size();
    const body = [call.group()];
    while (body.length < parts) body.push(call.argument());
    return body[0] ? before + fence(size, open, `{${body.join(",")}}`, close) : null;
  };

/** `\qty(x)`, `\qty[x]`, `\qty{x}` and `\qty|x|`. With none of them TeX prints `()`. */
const quantity: Reader = (call) => {
  const size = call.size();
  for (const [open, close, printed = open, end = close] of [
    ["{", "}", "\\lbrace", "\\rbrace"],
    ["[", "]"],
    ["(", ")"],
    ["|", "|", "\\lvert", "\\rvert"],
  ] as const) {
    const body = call.optional(open, close);
    if (body) return fence(size, printed, open === "|" ? `{${body}}` : body, end);
  }
  return null;
};

const inner = (size: string, left: string, right: string) =>
  fence(size, "\\langle", `{${left}}\\middle\\vert{${right}}`, "\\rangle");

const innerProduct: Reader = (call) => {
  const size = call.star();
  const left = call.argument();
  return inner(size, left, call.group() ?? left);
};

const bra: Reader = (call) => {
  const size = call.star();
  const left = call.argument();
  // The package joins a bra and the ket right after it into one inner product.
  if (!call.take("\\ket")) return fence(size, "\\langle", `{${left}}`, "\\rvert");
  const star = call.star();
  const right = call.group();
  return right ? inner(size || star, left, right) : null;
};

const ket: Reader = (call) => fence(call.star(), "\\lvert", `{${call.argument()}}`, "\\rangle");

const outerProduct: Reader = (call) => {
  const size = call.star();
  const left = call.argument();
  const right = call.group() ?? left;
  return fence(
    size,
    "\\lvert",
    `{${left}}\\middle\\rangle\\!\\middle\\langle{${right}}`,
    "\\rvert",
  );
};

/** The operator does not stretch the fences around it, unless the call has two stars. */
const sandwich = (call: Call, parts: (body: string) => readonly string[]) => {
  const star = call.star();
  const size = star && call.star() ? "" : "*";
  const first = call.argument();
  const args = parts(first);
  const body = args.map((part) => `{${part}}`).join("\\middle\\vert");
  return fence(args.length === 1 ? star : size, "\\langle", body, "\\rangle");
};
const expectation: Reader = (call) =>
  sandwich(call, (body) => {
    const state = call.group();
    return state ? [state, body, state] : [body];
  });
const matrixElement: Reader = (call) =>
  sandwich(call, (body) => [body, call.argument(), call.argument()]);

const differential =
  (sign: string): Reader =>
  (call) => {
    const order = call.optional("[", "]");
    const prefix = order ? `${sign}^{${order}}` : sign;
    const body = call.group();
    return body ? `\\mathinner{${prefix}${body}}` : prefix;
  };

/** `\dv[n]{f}{x}` and `\pdv{f}{x}{y}`. A star prints the fraction on one line. */
const derivative =
  (sign: string, mixed: boolean): Reader =>
  (call) => {
    const flat = call.star();
    const order = call.optional("[", "]");
    const first = call.argument();
    const second = call.group();
    const third = mixed && second && call.group();
    // With a numerator TeX still consumes a following (…), but never prints it.
    // Do not expose that text as a separate, editable term.
    if (second && call.next("(")) return null;
    const power = third ? "^2" : order ? `^{${order}}` : "";
    const top = `${sign}${power}${second ? first : ""}`;
    const bottom = third ? `${sign}${second}${sign}${third}` : `${sign}${second ?? first}${power}`;
    return flat ? `${top}/${bottom}` : `\\frac{${top}}{${bottom}}`;
  };

/** An operator that prints the delimiters of its argument, braces included. */
const operator =
  (name: string, delimiters: readonly string[]): Reader =>
  (call) => {
    const body = delimiters.some((token) => call.next(token)) ? quantity(call) : "";
    return body === null ? null : `\\operatorname{${name}}${body}`;
  };

/** `\exp{x}` prints its braces. Every other form reads as it does without the package. */
const bracedFunction =
  (name: string): Reader =>
  (call) => {
    const body = call.group();
    return body && `\\${name}${fence("", "\\lbrace", body, "\\rbrace")}`;
  };

/** `\sin[2](x)` is a power. Without both arguments the brackets print as typed. */
const trigonometric =
  (name: string): Reader =>
  (call) => {
    const power = call.optional("[", "]");
    const body = power && call.optional("(", ")");
    return body ? `\\${name}^{${power}}${fence("", "(", body, ")")}` : undefined;
  };

/** A shorthand calls its long form at use time. It is not a copy of the meaning at load. */
export interface PhysicsCommand {
  /** Only data travels with the document. The grammar supplies the local reader. */
  readonly reader: string;
  readonly italic: boolean;
  readonly trig: boolean;
  readonly uses: readonly string[];
}

type Entry = readonly [names: string, read: Reader, uses?: string];

/** Names the package replaces even when we cannot yet represent their output. */
const unsupported = (
  "vnabla pmqty Pmqty bmqty vmqty matrixquantity mqty matrixdeterminant mdet " +
  "spmqty sPmqty sbmqty svmqty smallmatrixquantity smqty smallmatrixdeterminant smdet " +
  "argopen argclose braces fbraces evaluated eval gradient grad divergence divisionsymbol " +
  "div curl laplacian real imaginary opbraces trigbraces arccsc arcsec arccot asin acos atan " +
  "acsc asec acot csch sech qqtext qq qcomma qc qif qthen qelse qotherwise qunless qgiven " +
  "qusing qassume qsince qlet qfor qall qeven qodd qinteger qand qor qas qin qcc " +
  "identitymatrix imat xmatrix xmat zeromatrix zmat paulixmatrix pauliymatrix paulizmatrix " +
  "paulimatrix pmat diagonalmatrix dmat antidiagonalmatrix admat flatfrac homework"
).split(" ");

const trigCopies = (
  "sine cosine tangent cosecant secant cotangent arcsine arccosine arctangent arccosecant " +
  "arcsecant arccotangent asine acosine atangent acosecant asecant acotangent hypsine " +
  "hypcosine hyptangent hypcosecant hypsecant hypcotangent exponential logarithm " +
  "naturallogarithm determinant Probability"
).split(" ");

const vector =
  (mark?: "vec" | "hat"): Reader =>
  (call) => {
    const face = call.star() ? "\\boldsymbol" : "\\mathbf";
    const body = `${face}{${call.argument()}}`;
    return mark ? `\\${mark}{${body}}` : body;
  };

export function physicsCommands(optionList: string) {
  const options = optionList.split(",").map((option) => option.trim());
  return grammar(options.includes("italicdiff"), !options.includes("notrig")).bindings;
}

interface Grammar {
  readonly bindings: ReadonlyMap<string, PhysicsCommand | null>;
  readonly readers: ReadonlyMap<string, Reader>;
}

// There are four grammars, independent of the document and its spelling of the options.
const grammars = new Map<string, Grammar>();

function grammar(italic: boolean, trig: boolean): Grammar {
  const key = `${italic} ${trig}`;
  const cached = grammars.get(key);
  if (cached) return cached;
  const d = italic ? "d" : "\\mathrm{d}";
  const fences = trig ? ["{", "[", "("] : [];
  // In each row the long name comes first, followed by its shorthands.
  const rows: Entry[] = [
    ["bra", bra, "braket"],
    ["ket", ket],
    ["innerproduct braket ip", innerProduct],
    ["outerproduct dyad op", outerProduct],
    ["ketbra", outerProduct, "dyad outerproduct"],
    ["expectationvalue expval ev", expectation],
    ["vev", (call) => `\\langle 0\\vert{${call.argument()}}\\vert 0\\rangle`, "expectationvalue"],
    ["matrixelement mel matrixel", matrixElement],
    ["differential dd", differential(d)],
    ["derivative dv", derivative(d, false)],
    ["partialderivative pdv pderivative", derivative("\\partial ", true)],
    ["variation var", differential("\\delta ")],
    ["functionalderivative fderivative fdv", derivative("\\delta ", false), "variation"],
    ["vectorbold vb", vector()],
    ["vectorarrow va", vector("vec")],
    ["vectorunit vu", vector("hat")],
    ["dotproduct vdot", () => "\\boldsymbol{\\cdot}"],
    ["crossproduct cross cp", () => "\\boldsymbol{\\times}"],
    ["principalvalue pv", () => "\\mathcal{P}"],
    ["PV", () => "\\mathrm{P.V.}"],
    ["quantity qty", quantity],
    ["pqty", braces("(", ")")],
    ["bqty", braces("\\lbrack", "\\rbrack")],
    ["Bqty", braces("\\lbrace", "\\rbrace")],
    ["vqty", braces("\\lvert", "\\rvert")],
    ["absolutevalue abs", braces("\\lvert", "\\rvert")],
    ["norm", braces("\\lVert", "\\rVert")],
    ["order", braces("(", ")", 1, "\\mathcal{O}")],
    ["commutator comm", braces("\\lbrack", "\\rbrack", 2)],
    ["anticommutator acommutator acomm", braces("\\lbrace", "\\rbrace", 2)],
    ["poissonbracket pb", braces("\\lbrace", "\\rbrace", 2)],
    ["Re", operator("Re", ["{"])],
    ["Im", operator("Im", ["{"])],
    ["trace", operator("tr", [])],
    ["Trace", operator("Tr", [])],
    ["rank", operator("rank", [])],
    ["erf", operator("erf", [])],
    ["Residue", operator("Res", [])],
    ["tr", operator("tr", fences), "trace"],
    ["Tr", operator("Tr", fences), "Trace"],
    ["Res", operator("Res", fences), "Residue"],
  ];
  if (trig) {
    for (const name of ["exp", "det", "Pr"]) rows.push([name, bracedFunction(name)]);
    for (const name of "sin cos tan csc sec cot arcsin arccos arctan sinh cosh tanh coth log ln".split(
      " ",
    ))
      rows.push([name, trigonometric(name)]);
  }
  const readers = new Map<string, Reader>();
  const bindings = new Map<string, PhysicsCommand | null>();
  for (const name of unsupported) bindings.set(name, null);
  if (trig) for (const name of trigCopies) bindings.set(name, null);
  for (const [names, read, dependencies] of rows) {
    const [name, ...aliases] = names.split(" ");
    if (!name) continue;
    const uses = dependencies?.split(" ") ?? [];
    readers.set(name, read);
    const command = { reader: name, italic, trig, uses };
    bindings.set(name, command);
    for (const alias of aliases) bindings.set(alias, { ...command, uses: [name, ...uses] });
  }
  const result = { bindings, readers };
  grammars.set(key, result);
  return result;
}

/** The bra-ket commands of braket.sty. Each takes one argument and has one meaning. */
export function braketMacros(): readonly (readonly [string, DocumentMathMacro])[] {
  const commands = [
    ["bra", "\\langle{#1}|"],
    ["ket", "|{#1}\\rangle"],
    ["braket", "\\langle{#1}\\rangle"],
    ["Bra", "\\left\\langle #1\\right|"],
    ["Ket", "\\left|#1\\right\\rangle"],
    ["Braket", "\\left\\langle #1\\right\\rangle"],
    ["set", "\\lbrace{#1}\\rbrace"],
    ["Set", "\\left\\lbrace{#1}\\right\\rbrace"],
  ] as const;
  return commands.map(([name, def]) => [
    name,
    { def, args: 1, expand: false, captureSelection: true },
  ]);
}

/** Read a call from `at`, just after its name. `outer` is the token after this expansion. */
export function readPhysicsCall(
  command: PhysicsCommand,
  source: string,
  at: number,
  end: number,
  outer?: string,
): PhysicsCall | null | undefined {
  const read = grammar(command.italic, command.trig).readers.get(command.reader);
  if (!read) return null;
  const call = new Call(source, at, end, outer);
  const definition = read(call);
  if (call.broken) return null;
  return definition == null ? definition : { definition, args: call.args, end: call.at };
}
