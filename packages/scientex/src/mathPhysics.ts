import { latexDefinitionSites } from "@scientfactory/scient-document/latex";
import type { MacroArgument } from "./compiler/inkMathExpansion";
import type { DocumentMathMacro } from "./latexDocumentMacros";
import type { latexPackageInventory } from "./latexPackages";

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

/** The physics commands of a document, kept beside its macro table. */
export const physicsMathCommands = new WeakMap<object, ReadonlyMap<string, Reader>>();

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
    return body[0] ? before + fence(size, open, body.join(","), close) : null;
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
    if (body) return fence(size, printed, body, end);
  }
  return null;
};

const inner = (size: string, left: string, right: string) =>
  fence(size, "\\langle", `${left}\\middle\\vert${right}`, "\\rangle");

const innerProduct: Reader = (call) => {
  const size = call.star();
  const left = call.argument();
  return inner(size, left, call.group() ?? left);
};

const bra: Reader = (call) => {
  const size = call.star();
  const left = call.argument();
  // The package joins a bra and the ket right after it into one inner product.
  if (!call.take("\\ket")) return fence(size, "\\langle", left, "\\rvert");
  const star = call.star();
  const right = call.group();
  return right ? inner(size || star, left, right) : null;
};

const ket: Reader = (call) => fence(call.star(), "\\lvert", call.argument(), "\\rangle");

const outerProduct: Reader = (call) => {
  const size = call.star();
  const left = call.argument();
  const right = call.group() ?? left;
  return fence(size, "\\lvert", `${left}\\middle\\rangle\\!\\middle\\langle${right}`, "\\rvert");
};

/** The operator does not stretch the fences around it, unless the call has two stars. */
const sandwich = (call: Call, parts: (body: string) => readonly [string, string] | undefined) => {
  const star = call.star();
  const size = star && call.star() ? "" : "*";
  const first = call.argument();
  const ends = parts(first);
  return ends
    ? fence(size, "\\langle", `${ends[0]}\\middle\\vert${ends[1]}`, "\\rangle")
    : fence(star, "\\langle", first, "\\rangle");
};
const expectation: Reader = (call) =>
  sandwich(call, (body) => {
    const state = call.group();
    return state ? [state, `${body}\\middle\\vert${state}`] : undefined;
  });
const matrixElement: Reader = (call) =>
  sandwich(call, (body) => [body, `${call.argument()}\\middle\\vert${call.argument()}`]);

const differential =
  (sign: string): Reader =>
  (call) => {
    const order = call.optional("[", "]");
    return order ? `${sign}^{${order}}` : sign;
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

const table = (rows: readonly (readonly [names: string, reader: Reader])[]) =>
  rows.flatMap(([names, reader]) => names.split(" ").map((name) => [name, reader] as const));

/** `d` is the differential sign, upright unless the package is loaded with `italicdiff`. */
const commands = (d: string) =>
  table([
    ["bra", bra],
    ["ket", ket],
    ["braket innerproduct ip", innerProduct],
    ["ketbra outerproduct dyad op", outerProduct],
    ["expval expectationvalue ev", expectation],
    ["mel matrixel matrixelement", matrixElement],
    ["dd differential", differential(d)],
    ["dv derivative", derivative(d, false)],
    ["pdv pderivative partialderivative", derivative("\\partial ", true)],
    ["qty quantity", quantity],
    ["pqty", braces("(", ")")],
    ["bqty", braces("\\lbrack", "\\rbrack")],
    ["Bqty", braces("\\lbrace", "\\rbrace")],
    ["abs absolutevalue vqty", braces("\\lvert", "\\rvert")],
    ["norm", braces("\\lVert", "\\rVert")],
    ["order", braces("(", ")", 1, "\\mathcal{O}")],
    ["comm commutator", braces("\\lbrack", "\\rbrack", 2)],
    ["acomm acommutator anticommutator pb poissonbracket", braces("\\lbrace", "\\rbrace", 2)],
    ["Re", operator("Re", ["{"])],
    ["Im", operator("Im", ["{"])],
    ["trace", operator("tr", [])],
    ["Trace", operator("Tr", [])],
    ["rank", operator("rank", [])],
    ["erf", operator("erf", [])],
    ["Residue", operator("Res", [])],
  ]);

const traces = [
  ["tr", "tr"],
  ["Tr", "Tr"],
  ["Res", "Res"],
] as const;
/** The default option `trig` also changes these. */
const withTrig = [
  ...traces.map(([name, printed]) => [name, operator(printed, ["{", "[", "("])] as const),
  ...["exp", "det", "Pr"].map((name) => [name, bracedFunction(name)] as const),
  ..."sin cos tan csc sec cot arcsin arccos arctan sinh cosh tanh coth log ln"
    .split(" ")
    .map((name) => [name, trigonometric(name)] as const),
];
const withoutTrig = traces.map(([name, printed]) => [name, operator(printed, [])] as const);

/** The bra-ket commands of braket.sty. Each takes one argument and has one meaning. */
export function braketMacros(): readonly (readonly [string, DocumentMathMacro])[] {
  const commands = [
    ["bra", "\\langle #1|"],
    ["ket", "|#1\\rangle"],
    ["braket", "\\langle #1\\rangle"],
    ["Bra", "\\left\\langle #1\\right|"],
    ["Ket", "\\left|#1\\right\\rangle"],
    ["Braket", "\\left\\langle #1\\right\\rangle"],
  ] as const;
  return commands.map(([name, def]) => [
    name,
    { def, args: 1, expand: false, captureSelection: true },
  ]);
}

/**
 * The commands whose meaning physics.sty decides, and the names the document defines where
 * their meaning is unknown. The package replaces an earlier definition without a warning,
 * and a later one, or braket.sty loaded after it, replaces the package's.
 */
export function physicsCommands(packages: ReturnType<typeof latexPackageInventory>) {
  const physics = packages.declarations.findIndex(({ name }) => name === "physics");
  const load = packages.declarations[physics];
  if (!load) return;
  const options = load.options.split(",").map((option) => option.trim());
  const known = new Map([
    ...commands(options.includes("italicdiff") ? "d" : "\\mathrm{d}"),
    ...(options.includes("notrig") ? withoutTrig : withTrig),
  ]);
  // A comma-separated list loads left to right. A second request for a
  // package already loaded has no effect on its commands.
  if (packages.declarations.findIndex(({ name }) => name === "braket") > physics)
    for (const name of ["bra", "ket", "braket"]) known.delete(name);
  const unknown = new Set<string>();
  const definitions = latexDefinitionSites(packages.preamble).filter(
    ({ name, index }) =>
      known.has(name) && !/^\\[Pp]rovide/u.test(packages.preamble.slice(index, index + 9)),
  );
  // Sites are in source order. Follow only the groups leading to a
  // redefinition, without building a per-character index of the preamble.
  const tokens = /\\(?:[a-zA-Z]+|[^])|[{}]/gu;
  let depth = 0;
  for (const { name, index } of definitions) {
    while (tokens.lastIndex < index) {
      const token = tokens.exec(packages.preamble);
      if (!token) break;
      if (token[0] === "{" || token[0] === "\\begingroup") depth++;
      else if (token[0] === "}" || token[0] === "\\endgroup") depth--;
    }
    // A definition inside another command runs when that command does.
    if (depth) unknown.add(name);
    if (depth || index > load.from) known.delete(name);
  }
  return { known, unknown };
}

/** Read a call from `at`, just after its name. `outer` is the token after this expansion. */
export function readPhysicsCall(
  read: Reader,
  source: string,
  at: number,
  end: number,
  outer?: string,
): PhysicsCall | null | undefined {
  const call = new Call(source, at, end, outer);
  const definition = read(call);
  if (call.broken) return null;
  return definition == null ? definition : { definition, args: call.args, end: call.at };
}
