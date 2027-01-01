import type { DocumentMathMacro } from "../latexDocumentMacros";
import type { InkNode } from "../display";
import mathSymbolCatalog from "../mathSymbolCatalog.json";
// All positions are half-open UTF-16 offsets in the original paragraph.
function run(source: string, from: number, to: number, math: boolean): InkNode {
  return { kind: "run", text: source.slice(from, to), from, to, math };
}

const maxDepth = 32;
const special = /[\\{}^_$%&#~\r\n\t]/u;
const environments = [
  "matrix",
  "pmatrix",
  "bmatrix",
  "Bmatrix",
  "vmatrix",
  "Vmatrix",
  "smallmatrix",
  "aligned",
  "align",
  "align*",
  "eqnarray",
  "eqnarray*",
  "gather",
  "gather*",
  "multline",
  "multline*",
  "split",
];

// Populate all single-command symbols and functions from mathSymbolCatalog.json,
// then overlay our curated glyph table so standard spellings stay exact.
const catalogSymbols: Record<string, string> = {};
for (const entry of mathSymbolCatalog as readonly {
  readonly category: string;
  readonly command: string;
  readonly glyph?: string;
}[]) {
  if (!/^\\[A-Za-z]+$/u.test(entry.command)) continue;
  const cmdName = entry.command.slice(1);
  if (entry.glyph) catalogSymbols[cmdName] = entry.glyph;
  else if (entry.category === "functions") catalogSymbols[cmdName] = cmdName;
}

const ACCENT_MARKS: Readonly<Record<string, string>> = {
  hat: "^",
  widehat: "^",
  tilde: "~",
  widetilde: "~",
  bar: "\u00af",
  overline: "\u00af",
  vec: "\u2192",
  dot: "\u02d9",
  ddot: "\u00a8",
  dddot: "\u20db",
  ddddot: "\u20dc",
  utilde: "~",
  check: "\u02c7",
  breve: "\u02d8",
  acute: "\u00b4",
  grave: "`",
  mathring: "\u02da",
  overrightarrow: "\u2192",
  overleftarrow: "\u2190",
  overleftrightarrow: "\u2194",
  overarc: "\u2322",
  wideparen: "\u2322",
  undertilde: "~",
  underrightarrow: "\u2192",
  underleftarrow: "\u2190",
  underleftrightarrow: "\u2194",
};

// Only control words with a single glyph or standard operator name.
// Keep aliases separate in the source.
const symbols: Readonly<Record<string, string>> = {
  ...catalogSymbols,
  coth: "coth",
  thinspace: "\u2009",
  medspace: "\u2005",
  thickspace: "\u2004",
  enspace: "\u2002",
  enskip: "\u2002",
  negthinspace: "",
  negmedspace: "",
  negthickspace: "",
  space: " ",
  // Specialist AMS/stmaryrd/wasysym/mathtools symbols without a catalog glyph field
  idotsint: "\u222b\u22ef\u222b",
  sqiint: "\u2a16",
  sqiintop: "\u2a16",
  landupint: "\u2a1a",
  landupintop: "\u2a1a",
  landdownint: "\u2a19",
  landdownintop: "\u2a19",
  varcopyright: "\u00a9",
  invdiameter: "\u2349",
  octagon: "\u2bc3",
  Leftcircle: "\u25d0",
  Rightcircle: "\u25d1",
  HF: "\u2301",
  photon: "\u223f",
  gluon: "\u223f",
  cent: "\u00a2",
  ataribox: "\u25a1",
  APLcomment: "\u235d",
  APLdown: "\u2357",
  APLinput: "\u235e",
  APLstar: "\u235f",
  APLup: "\u2350",
  shortleftarrow: "\u2190",
  shortrightarrow: "\u2192",
  shortuparrow: "\u2191",
  shortdownarrow: "\u2193",
  leftrightarroweq: "\u2194",
  curlyveedownarrow: "\u2193",
  curlyveeuparrow: "\u2191",
  nnwarrow: "\u2196",
  nnearrow: "\u2197",
  sswarrow: "\u2199",
  ssearrow: "\u2198",
  curlywedgeuparrow: "\u2191",
  curlywedgedownarrow: "\u2193",
  leftrightarrowtriangle: "\u21ff",
  trianglelefteqslant: "\u22b4",
  trianglerighteqslant: "\u22b5",
  inplus: "\u2a2d",
  niplus: "\u2a2e",
  subsetplus: "\u2abf",
  supsetplus: "\u2ac0",
  subsetpluseq: "\u2ac1",
  supsetpluseq: "\u2ac2",
  minuso: "\u29b5",
  baro: "\u29b6",
  bbslash: "\u2afd",
  moo: "\u2296",
  lbag: "\u27c5",
  rbag: "\u27c6",
  oblong: "\u25ad",
  fatslash: "\u2af8",
  fatbslash: "\u2af7",
  ldotp: ".",
  vcentcolon: ":",
  coloneq: "\u2254",
  Coloneq: "\u2a74",
  eqcolon: "\u2255",
  Eqcolon: "\u2255",
  Eqqcolon: "\u2255",
  logof: "\u2310",
  ntrianglelefteqslant: "\u22ec",
  ntrianglerighteqslant: "\u22ed",
  boxempty: "\u25a1",
  bigcurlyvee: "\u22ce",
  bigcurlywedge: "\u22cf",
  bigbox: "\u25a1",
  bigparallel: "\u2afc",
  bignplus: "\u2a04",
  nplus: "\u228e",
  Yup: "\u2144",
  Ydown: "\u2144",
  Yleft: "\u227a",
  Yright: "\u227b",
  obar: "\u233d",
  obslash: "\u29b8",
  olessthan: "\u29c0",
  ogreaterthan: "\u29c1",
  ovee: "\u2295",
  owedge: "\u2297",
  varcurlyvee: "\u22ce",
  varcurlywedge: "\u22cf",
  vartimes: "\u00d7",
  varotimes: "\u2297",
  varoast: "\u229b",
  varoslash: "\u2298",
  varoplus: "\u2295",
  varominus: "\u2296",
  varovee: "\u2295",
  varowedge: "\u2297",
  varbigcirc: "\u25ef",
  llfloor: "\u230a",
  rrfloor: "\u230b",
  llceil: "\u2308",
  rrceil: "\u2309",
  binampersand: "\u214b",
  AA: "\u00c5",
  O: "\u00d8",
  mathcircumflex: "^",
  ceil: "\u2308",
  lceil: "\u2308",
  rceil: "\u2309",
  lfloor: "\u230a",
  rfloor: "\u230b",
  gets: "\u2190",
  langle: "\u27e8",
  rangle: "\u27e9",
  llbracket: "\u27e6",
  rrbracket: "\u27e7",
  vert: "|",
  lvert: "|",
  rvert: "|",
  lbrace: "{",
  rbrace: "}",
  Vert: "\u2016",
  lVert: "\u2016",
  rVert: "\u2016",
  colon: ":",
  ell: "\u2113",
  ominus: "\u2296",
  ldots: "\u2026",
  cdots: "\u22ef",
  dots: "\u2026",
  ddots: "\u22f1",
  vdots: "\u22ee",
  setminus: "\u2216",
  oplus: "\u2295",
  otimes: "\u2297",
  emptyset: "\u2205",
  varnothing: "\u2205",
  quad: "\u2003",
  qquad: "\u2003\u2003",
  sin: "sin",
  cos: "cos",
  tan: "tan",
  cot: "cot",
  sec: "sec",
  csc: "csc",
  arcsin: "arcsin",
  arccos: "arccos",
  arctan: "arctan",
  sinh: "sinh",
  cosh: "cosh",
  tanh: "tanh",
  log: "log",
  ln: "ln",
  lg: "lg",
  exp: "exp",
  lim: "lim",
  liminf: "lim inf",
  limsup: "lim sup",
  max: "max",
  min: "min",
  sup: "sup",
  inf: "inf",
  det: "det",
  dim: "dim",
  deg: "deg",
  arg: "arg",
  gcd: "gcd",
  hom: "hom",
  ker: "ker",
  Pr: "Pr",
  mod: "mod",
  bmod: "mod",
  alpha: "α",
  beta: "β",
  gamma: "γ",
  delta: "δ",
  epsilon: "ϵ",
  varepsilon: "ε",
  zeta: "ζ",
  eta: "η",
  theta: "θ",
  vartheta: "ϑ",
  iota: "ι",
  kappa: "κ",
  varkappa: "ϰ",
  lambda: "λ",
  mu: "μ",
  nu: "ν",
  xi: "ξ",
  pi: "π",
  varpi: "ϖ",
  rho: "ρ",
  varrho: "ϱ",
  sigma: "σ",
  varsigma: "ς",
  tau: "τ",
  upsilon: "υ",
  phi: "ϕ",
  varphi: "φ",
  chi: "χ",
  psi: "ψ",
  omega: "ω",
  Gamma: "Γ",
  Delta: "Δ",
  Theta: "Θ",
  Lambda: "Λ",
  Xi: "Ξ",
  Pi: "Π",
  Sigma: "Σ",
  Upsilon: "Υ",
  Phi: "Φ",
  Psi: "Ψ",
  Omega: "Ω",
  le: "≤",
  leq: "≤",
  ge: "≥",
  geq: "≥",
  ne: "≠",
  neq: "≠",
  equiv: "≡",
  sim: "∼",
  simeq: "≃",
  approx: "≈",
  cong: "≅",
  propto: "∝",
  ll: "≪",
  gg: "≫",
  in: "∈",
  ni: "∋",
  notin: "∉",
  subset: "⊂",
  supset: "⊃",
  subseteq: "⊆",
  supseteq: "⊇",
  subsetneq: "⊊",
  supsetneq: "⊋",
  prec: "≺",
  succ: "≻",
  preceq: "⪯",
  succeq: "⪰",
  perp: "⊥",
  bot: "⊥",
  top: "⊤",
  parallel: "∥",
  mid: "∣",
  to: "→",
  rightarrow: "→",
  leftarrow: "←",
  leftrightarrow: "↔",
  longrightarrow: "⟶",
  longleftarrow: "⟵",
  Longleftrightarrow: "⟺",
  hookrightarrow: "↪",
  twoheadrightarrow: "↠",
  mapsto: "↦",
  Rightarrow: "⇒",
  Leftarrow: "⇐",
  Leftrightarrow: "⇔",
  implies: "⟹",
  impliedby: "⟸",
  iff: "⟺",
  sum: "∑",
  prod: "∏",
  coprod: "∐",
  int: "∫",
  iint: "∬",
  iiint: "∭",
  oint: "∮",
  bigcup: "⋃",
  bigcap: "⋂",
  bigoplus: "⨁",
  bigotimes: "⨂",
  bigvee: "⋁",
  bigwedge: "⋀",
  infty: "∞",
  cdot: "⋅",
  times: "×",
  div: "÷",
  pm: "±",
  mp: "∓",
  star: "⋆",
  circ: "∘",
  bigcirc: "◯",
  bullet: "∙",
  triangle: "△",
  square: "□",
  blacksquare: "■",
  partial: "∂",
  nabla: "∇",
  forall: "∀",
  exists: "∃",
  neg: "¬",
  lnot: "¬",
  land: "∧",
  lor: "∨",
  wedge: "∧",
  vee: "∨",
  cap: "∩",
  cup: "∪",
  aleph: "ℵ",
  hbar: "ℏ",
  prime: "′",
  angle: "∠",
  vdash: "⊢",
  models: "⊨",
  asymp: "≍",
  doteq: "≐",
  Re: "ℜ",
  Im: "ℑ",
  wp: "℘",
};

export function mathSymbol(name: string) {
  return Object.hasOwn(symbols, name) ? symbols[name] : undefined;
}

// Math glue is measured in eighteenths of the current em (mu).
const glue: Readonly<Record<string, number>> = {
  ",": 3,
  ":": 4,
  ";": 5,
  "!": -3,
  thinspace: 3,
  medspace: 4,
  thickspace: 5,
  negthinspace: -3,
  negmedspace: -4,
  negthickspace: -5,
  enspace: 9,
  enskip: 9,
  quad: 18,
  qquad: 36,
};

type MathSpace = NonNullable<Extract<InkNode, { kind: "symbol" }>["space"]>;
const lengthPattern = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*(mu|em|ex|pt|mm|cm|in|bp|pc)\b/u;
function mathSpace(length: string): MathSpace | undefined {
  const match = lengthPattern.exec(length);
  if (!match || match[0].length !== length.length) return;
  const width = Number(match[1]);
  const unit = match[2]!;
  if (!Number.isFinite(width)) return;
  if (unit === "em" || unit === "ex") return { width, unit };
  if (unit === "mu") return { width: width / 18, unit: "em" };
  const points = { pt: 1, mm: 72.27 / 25.4, cm: 72.27 / 2.54, in: 72.27, bp: 72.27 / 72, pc: 12 };
  return { width: width * points[unit as keyof typeof points], unit: "pt" };
}

const mathStyles = {
  displaystyle: "display",
  textstyle: "text",
  scriptstyle: "script",
  scriptscriptstyle: "scriptscript",
} as const;
const delimiterSizes = { big: 1.2, Big: 1.8, bigg: 2.4, Bigg: 3 } as const;
const delimiterToken =
  /^(?:[()[\]|./<>]|\\[{}|]|\\(?:[lr]?(?:vert|Vert)|lbrace|rbrace|lceil|rceil|lfloor|rfloor|langle|rangle|backslash|[dD]ownarrow|[uU]p(?:down)?arrow)\b)/u;

const BLACKBOARD: Readonly<Record<string, string>> = {
  C: "ℂ",
  H: "ℍ",
  N: "ℕ",
  P: "ℙ",
  Q: "ℚ",
  R: "ℝ",
  Z: "ℤ",
};

const CALLIGRAPHIC: Readonly<Record<string, string>> = {
  A: "𝒜",
  B: "ℬ",
  C: "𝒞",
  D: "𝒟",
  E: "ℰ",
  F: "ℱ",
  G: "𝒢",
  H: "ℋ",
  I: "ℐ",
  J: "𝒥",
  K: "𝒦",
  L: "ℒ",
  M: "ℳ",
  N: "𝒩",
  O: "𝒪",
  P: "𝒫",
  Q: "𝒬",
  R: "ℛ",
  S: "𝒮",
  T: "𝒯",
  U: "𝒰",
  V: "𝒱",
  W: "𝒲",
  X: "𝒳",
  Y: "𝒴",
  Z: "𝒵",
};

type MathReveal = {
  from: number;
  to: number;
  end: number;
  hidden?: false;
  alternate?: boolean;
  spansCells: boolean;
};

// Nested grids own their separators. A literal \& or a commented-out
// row must not turn an ordinary grouped atom into a multi-cell reveal.
function spansAlignment(
  source: string,
  { from, to }: MathReveal,
  overlay: NonNullable<ParseMathOptions["overlay"]>,
) {
  let nested = 0;
  let braces = 0;
  for (let at = from; at < to; at++) {
    if (source[at] === "%") {
      at = source.indexOf("\n", at);
      if (at < 0) return false;
    } else if (source[at] === "{") {
      braces++;
    } else if (source[at] === "}" && braces) {
      braces--;
    } else if (source[at] === "\\") {
      if (braces) {
        at++;
        continue;
      }
      if (!nested && source[at + 1] === "\\") return true;
      // Only non-boxed reveals can forward an inner group's separators
      // to this alignment. Other groups (e.g. \substack) own their rows.
      const inner = !nested && overlay(source, at, to);
      if (inner) {
        at = !inner.hidden && inner.spansCells ? inner.from - 1 : inner.end - 1;
        continue;
      }
      if (source.startsWith("\\begin{", at)) nested++;
      if (source.startsWith("\\end{", at)) nested--;
      at++;
    } else if (!nested && !braces && source[at] === "&") return true;
  }
  return false;
}

export interface ParseMathOptions {
  /** Undefined for an ordinary command, null for an unsupported overlay. */
  overlay?: (
    source: string,
    at: number,
    end: number,
  ) => MathReveal | { hidden: true; end: number; chip?: boolean } | null | undefined;
  onOverlayBoundary?: (from: number, to: number) => void;
  readonly allowProtectedChips?: boolean;
  onProtectedChip?: (kind?: "reference") => void;
}

// A token consumed without braces must remain one argument after a visual edit.
// Keep source ownership private to the compiler, outside the display tree.
// Keep source boundaries private to the compiler. A single run can be
// both a nested construct and the entire contents of an inline formula.
type SelectionScope = { from: number; to: number; matrix?: "cell" | "grid"; operatorEnd?: number };
export const selectionScopes = new WeakMap<InkNode, SelectionScope[]>();
export function scoped(node: InkNode, from: number, to: number, matrix?: SelectionScope["matrix"]) {
  const scopes = selectionScopes.get(node) ?? [];
  scopes.push({ from, to, ...(matrix ? { matrix } : {}) });
  selectionScopes.set(node, scopes);
  return node;
}

export const bareArguments = new WeakSet<InkNode>();
// Keep layout stable when a cell's last empty gap becomes a literal.
export const structuredCells = new WeakSet<InkNode>();

export function symbolChoices(prefix: string) {
  if (!prefix) return [];
  return Object.keys(symbols)
    .filter((name) => name.startsWith(prefix) && /^[A-Za-z]+$/u.test(name))
    .sort((a, b) => a.length - b.length || a.localeCompare(b))
    .slice(0, 8)
    .map((name) => ({ name, glyph: symbols[name]! }));
}

// Peel complete styling layers. Extra operators, scripts or sibling groups
// change the expression and must never disappear from the projection.
function stylesOnlyArgument(definition: string) {
  let body = definition;
  for (let layer = 0; layer < maxDepth; layer++) {
    const start = /^\\(?:textsf|textbf|textit|mathrm|textcolor\{[a-zA-Z]+\})\{/u.exec(body);
    if (!start || !body.endsWith("}")) return false;
    body = body.slice(start[0].length, -1);
    if (body === "#1") return true;
  }
  return false;
}

export function parseMath(
  source: string,
  start: number,
  end: number,
  macros?: Readonly<Record<string, DocumentMathMacro>>,
  options?: ParseMathOptions,
): InkNode | undefined {
  let pos = start;

  function skipSpace() {
    while (pos < end) {
      if (/\s/u.test(source[pos]!)) {
        pos++;
      } else if (macros && source[pos] === "%") {
        while (pos < end && source[pos] !== "\n") pos++;
      } else {
        break;
      }
    }
  }

  function skipBalanced(open: string, close: string): { from: number; to: number } | undefined {
    if (source[pos] !== open) return;
    const from = ++pos;
    let depth = 1;
    while (pos < end && depth > 0) {
      const ch = source[pos]!;
      if (ch === "\\" && pos + 1 < end) {
        pos += 2;
        continue;
      }
      if (ch === open) depth++;
      else if (ch === close) depth--;
      if (depth > 0) pos++;
    }
    if (depth !== 0 || source[pos] !== close) return;
    const to = pos++;
    return { from, to };
  }

  function grid(depth: number): InkNode | undefined {
    if (depth >= maxDepth) return;
    const env =
      macros && source.startsWith("\\begin{cases}", pos)
        ? "cases"
        : macros && source.startsWith("\\begin{array}", pos)
          ? "array"
          : environments.find((name) => source.startsWith("\\begin{" + name + "}", pos));
    if (!env) return;
    pos += "\\begin{}".length + env.length;
    return gridBody(depth, env, "\\end{" + env + "}");
  }

  function gridBody(depth: number, env: string, close: string): InkNode | undefined {
    const rows: InkNode[][] = [];
    const gaps: number[] = [];
    let cells: InkNode[] = [];
    skipSpace();
    if (env === "aligned" && source[pos] === "[") {
      // The explicit centered baseline is the default. Other alignments
      // still need a distinct baseline in the display model.
      if (!source.startsWith("[c]", pos)) return;
      pos += 3;
      skipSpace();
    }
    if (env === "array") {
      if (source[pos] === "[") {
        if (!skipBalanced("[", "]")) return;
        skipSpace();
      }
      if (!skipBalanced("{", "}")) return;
      skipSpace();
    }
    // A non-boxed step can end just after & or \\, so its closing
    // brace belongs to the grid reader, not to the following cell.
    const steps: MathReveal[] = [];
    function finishStep() {
      while (steps.length) {
        const step = steps.at(-1)!;
        if (
          source.startsWith("\\hline", pos) &&
          pos + 6 <= step.to &&
          !/[a-zA-Z@]/u.test(source[pos + 6]!)
        ) {
          pos += 6;
          skipSpace();
          continue;
        }
        if (pos !== step.to) break;
        pos = step.end;
        steps.pop();
        skipSpace();
      }
    }
    while (pos < end) {
      while (options?.overlay && source[pos] === "\\") {
        const step = options.overlay(source, pos, steps.at(-1)?.to ?? end);
        if (
          !step ||
          step.hidden ||
          !step.spansCells ||
          !spansAlignment(source, step, options.overlay)
        )
          break;
        if (!options.onOverlayBoundary || depth + steps.length >= maxDepth) return;
        options.onOverlayBoundary(pos, step.from);
        options.onOverlayBoundary(step.to, step.end);
        steps.push(step);
        pos = step.from;
        skipSpace();
      }
      const cellStart = pos;
      const cell = row(depth + 1, env);
      if (!cell) return;
      // The parser owns the slot. Separators and row spacing stay outside it.
      let cellEnd = pos;
      while (cellEnd > cellStart && /\s/u.test(source[cellEnd - 1]!)) cellEnd--;
      cells.push(scoped(cell, cellStart, cellEnd, "cell"));
      finishStep();
      if (source[pos] === "&") {
        pos++;
        skipSpace();
        finishStep();
        continue;
      }
      rows.push(cells);
      if (source.startsWith("\\\\", pos)) {
        pos += 2;
        skipSpace();
        finishStep();
        if (source[pos] === "[") {
          if (!macros) return;
          const gap = /^\[(-?\d{1,3}(?:\.\d+)?)(?:pt|mm|cm|ex|em|mu)\]/u.exec(
            source.slice(pos, end),
          );
          if (!gap) return;
          const val = Number(gap[1]);
          if (val > 0) gaps[rows.length - 1] = val;
          pos += gap[0].length;
          skipSpace();
          finishStep();
        }
        if (source[pos] === "*") return;
        if (!source.startsWith(close, pos)) {
          cells = [];
          continue;
        }
      }
      if (steps.length || !source.startsWith(close, pos)) return;
      pos += close.length;
      return {
        kind: "grid",
        env:
          env === "cases"
            ? "cases"
            : env === "array"
              ? "array"
              : env === "pmatrix"
                ? "round"
                : env === "bmatrix"
                  ? "square"
                  : env === "Bmatrix"
                    ? "brace"
                    : env === "vmatrix"
                      ? "bar"
                      : env === "Vmatrix"
                        ? "doubleBar"
                        : env.startsWith("align") ||
                            env.startsWith("eqnarray") ||
                            env.startsWith("gather") ||
                            env.startsWith("multline")
                          ? "aligned"
                          : "plain",
        rows,
        ...(gaps.length ? { gaps } : {}),
      };
    }
  }

  function group(depth: number): InkNode | undefined {
    if (depth >= maxDepth || source[pos] !== "{") return;
    pos++;
    // A declaration changes the alphabet for the rest of this group.
    // Keep the group's contents in their original source coordinates.
    const declaration =
      macros && /^\s*\\(rm|sf|tt|it|bf|cal)(?![a-zA-Z])/u.exec(source.slice(pos, end));
    if (declaration) {
      pos += declaration[0].length;
      skipSpace();
    }
    const body = row(depth + 1);
    if (!body || source[pos] !== "}") return;
    pos++;
    if (!declaration) return body;
    const face = declaration[1];
    if (face === "cal") return { kind: "row", presentation: "calligraphic", items: [body] };
    if (face === "bf")
      return { kind: "row", presentation: "vector", mathGroup: "bold", items: [body] };
    return {
      kind: "row",
      mathGroup:
        face === "sf" ? "sans" : face === "tt" ? "mono" : face === "it" ? "italic" : "roman",
      items: [body],
    };
  }

  function textArg(depth: number): InkNode | undefined {
    if (depth >= maxDepth || source[pos] !== "{") return;
    pos++;
    const items: InkNode[] = [];
    while (pos < end && source[pos] !== "}") {
      if (source[pos] === "\r" || source[pos] === "\n" || source[pos] === "\t") {
        const from = pos;
        while (pos < end && (source[pos] === "\r" || source[pos] === "\n" || source[pos] === "\t"))
          pos++;
        items.push({ kind: "symbol", text: " ", from, to: pos });
        continue;
      }
      // Text inside an equation can itself switch back into math. Retain
      // the same parser cursor so edits and selections keep source offsets.
      if (source[pos] === "$") {
        const from = pos++;
        if (source[pos] === "$") return;
        const math = row(depth + 1, undefined, true);
        if (!math || pos >= end || source[pos] !== "$") return;
        items.push(scoped({ kind: "row", mathGroup: "italic", items: [math] }, from, ++pos));
        continue;
      }
      if (source[pos] === "~") {
        const from = pos++;
        items.push({ kind: "symbol", text: "\u00a0", from, to: pos });
        continue;
      }
      if (source[pos] === "\\" && pos + 1 < end && /[A-Za-z]/u.test(source[pos + 1]!)) {
        const cmdFrom = pos + 1;
        let cmdEnd = cmdFrom;
        while (cmdEnd < end && /[A-Za-z]/u.test(source[cmdEnd]!)) cmdEnd++;
        const cmdName = source.slice(cmdFrom, cmdEnd);
        if (cmdName === "ensuremath" && !Object.hasOwn(macros ?? {}, cmdName)) {
          const symbol = /^\{\\([a-zA-Z]+)\}/u.exec(source.slice(cmdEnd, end));
          const glyph =
            symbol && !Object.hasOwn(macros ?? {}, symbol[1]!) && mathSymbol(symbol[1]!);
          if (!symbol || !glyph) return;
          const from = pos;
          pos = cmdEnd + symbol[0].length;
          items.push({ kind: "symbol", text: glyph, from, to: pos });
          continue;
        }
        if (
          cmdName === "texthebrew" ||
          cmdName === "textenglish" ||
          cmdName === "textbf" ||
          cmdName === "textit" ||
          cmdName === "emph" ||
          cmdName === "textrm" ||
          cmdName === "textsf" ||
          cmdName === "texttt" ||
          cmdName === "text" ||
          cmdName === "mbox"
        ) {
          pos = cmdEnd;
          while (pos < end && source[pos] === " ") pos++;
          const inner = textArg(depth + 1);
          if (!inner) return;
          items.push(inner);
          continue;
        }
      }
      if (
        macros &&
        source[pos] === "\\" &&
        pos + 1 < end &&
        " ,;:!&#%$_{}".includes(source[pos + 1]!)
      ) {
        const from = pos;
        const ch = source[pos + 1]!;
        pos += 2;
        items.push({ kind: "symbol", text: ch === "!" ? "" : ch, from, to: pos });
        continue;
      }
      const first = pos;
      while (pos < end && !special.test(source[pos]!)) pos++;
      if (pos === first) return;
      items.push({
        kind: "run",
        math: true,
        upright: true,
        text: source.slice(first, pos),
        from: first,
        to: pos,
      });
    }
    if (pos >= end || source[pos] !== "}") return;
    pos++;
    if (items.length === 1) return items[0]!;
    if (!items.length)
      return { kind: "run", math: true, upright: true, text: "", from: pos - 1, to: pos - 1 };
    return { kind: "row", items };
  }

  function expandMacro0(
    def: string,
    glyph: (text: string, chip?: boolean) => InkNode,
  ): InkNode | undefined {
    const trimmed = def
      .trim()
      .replace(/^\{([\s\S]*)\}$/u, "$1")
      .trim();
    const op = /^\\operatorname\*?\{([^{}\\%]+)\}$/u.exec(trimmed);
    if (op) return glyph(op[1]!);
    const styled = /^\\(mathrm|text|textsf|mathsf|mathbf|textbf|mathtt)\{([^{}\\%]+)\}$/u.exec(
      trimmed,
    );
    if (styled) return glyph(styled[2]!);
    const bb = /^\\mathbb\{([A-Z])\}$/u.exec(trimmed);
    if (bb) return glyph(BLACKBOARD[bb[1]!] ?? bb[1]!);
    const cal = /^\\mathcal\{([A-Z])\}$/u.exec(trimmed);
    if (cal) return glyph(CALLIGRAPHIC[cal[1]!] ?? cal[1]!);
    const m = /^\\([A-Za-z]+)(?:([_^])(?:\{\\([A-Za-z]+)\}|([0-9=+-])))?$/u.exec(trimmed);
    if (!m || !Object.hasOwn(symbols, m[1]!)) return;
    const base = glyph(symbols[m[1]!]!);
    if (!m[2]) return base;
    const script = m[4] ?? (m[3] && Object.hasOwn(symbols, m[3]) ? symbols[m[3]] : undefined);
    if (!script) return;
    return m[2] === "_"
      ? { kind: "script", base, sub: glyph(script) }
      : { kind: "script", base, sup: glyph(script) };
  }

  // Math whitespace before a script is not a separate base. Preserve
  // every offset, including the gap, when building the selection scope.
  function scriptPosition(at: number) {
    if (macros) while (at < end && /\s/u.test(source[at]!)) at++;
    return at < end && (source[at] === "_" || source[at] === "^") ? at : -1;
  }

  function atom(depth: number): InkNode | undefined {
    if (pos >= end) return;
    // In ordinary LaTeX a tie contributes nonbreaking interword
    // space. Keep its original source span outside editable math runs.
    if (source[pos] === "~") {
      const from = pos++;
      return { kind: "symbol", text: "\u00a0", from, to: pos, space: { width: 1 / 3, unit: "em" } };
    }
    if (source[pos] === "{") return group(depth);
    if (source[pos] === "\\") {
      if (source.startsWith("\\begin{", pos)) {
        const start = pos;
        const result = grid(depth);
        return result && scoped(result, start, pos, "grid");
      }
      // Read the entire control word before dispatching. Keep the original
      // spelling so the braced slots of \dfrac and \tfrac stay one unit later.
      const from = pos++;
      while (pos < end && /[a-zA-Z]/u.test(source[pos]!)) pos++;
      const name = source.slice(from + 1, pos);
      const overlay = options?.overlay?.(source, from, end);
      if (overlay === null) return;
      if (overlay) {
        if (overlay.hidden || overlay.alternate) {
          if (options?.onOverlayBoundary) {
            options.onOverlayBoundary(from, overlay.hidden ? overlay.end : overlay.from);
            if (!overlay.hidden) options.onOverlayBoundary(overlay.to, overlay.end);
          } else if (options?.onProtectedChip) options.onProtectedChip();
          else return;
        }
        if (overlay.hidden) {
          pos = overlay.end;
          return overlay.chip
            ? { kind: "symbol", text: "\u2b1a", chip: true, from, to: pos }
            : { kind: "symbol", text: "", from, to: pos };
        }
        pos = overlay.from - 1;
        const body = group(depth);
        if (!body || pos !== overlay.to + 1) return;
        pos = overlay.end;
        return scoped(body, from, pos);
      }
      if (macros && name === "substack" && depth < maxDepth) {
        skipSpace();
        if (source[pos] !== "{") return;
        pos++;
        const stack = gridBody(depth, "substack", "}");
        return stack && scoped(stack, from, pos);
      }
      const glyph = (text: string, chip = false): Extract<InkNode, { kind: "symbol" }> => ({
        kind: "symbol",
        text,
        from,
        to: pos,
        ...(chip ? { chip: true } : {}),
      });
      if (Object.hasOwn(glue, name))
        return {
          ...glyph(symbols[name] ?? ""),
          space: { width: glue[name]! / 18, unit: "em" },
        };
      const explicitSize = /^([bB]igg?)[lrm]?$/u.exec(name);
      if (explicitSize) {
        skipSpace();
        const token = delimiterToken.exec(source.slice(pos, end))?.[0];
        if (!token) return glyph("");
        const at = pos;
        const item = source[pos] === "\\" ? atom(depth) : run(source, at, ++pos, true);
        if (item?.kind !== "run" && item?.kind !== "symbol") return;
        item.delimiterSize = delimiterSizes[explicitSize[1] as keyof typeof delimiterSizes];
        return scoped(item, from, pos);
      }
      if (macros && name === "not") {
        const negated =
          /^\s*(?:\\(equiv|in|subseteq|subset|sim|approx|leq|geq)(?![a-zA-Z])|(=))/u.exec(
            source.slice(pos, end),
          );
        if (negated) {
          const forms: Record<string, string> = {
            equiv: "≢",
            in: "∉",
            subseteq: "⊈",
            subset: "⊄",
            sim: "≁",
            approx: "≉",
            leq: "≰",
            geq: "≱",
            "=": "≠",
          };
          pos += negated[0].length;
          return glyph(forms[negated[1] ?? negated[2]!]!);
        }
      }
      if (
        !name &&
        pos < end &&
        ("{},;: !|".includes(source[pos]!) || (macros && "&%$#_".includes(source[pos]!)))
      ) {
        const ch = source[pos++]!;
        const space = glyph(
          ch === "!"
            ? ""
            : ch === ","
              ? "\u2009"
              : ch === ";"
                ? "\u2004"
                : ch === ":"
                  ? "\u2005"
                  : ch === "|"
                    ? "\u2016"
                    : ch,
        );
        if (Object.hasOwn(glue, ch)) space.space = { width: glue[ch]! / 18, unit: "em" };
        return space;
      }
      if (
        macros &&
        (name === "notag" ||
          name === "nonumber" ||
          name === "middle" ||
          name === "hline" ||
          name === "toprule" ||
          name === "midrule" ||
          name === "bottomrule")
      ) {
        return glyph("");
      }
      if (macros && (name === "label" || name === "tag" || name === "cline")) {
        if (name === "tag" && source[pos] === "*") pos++;
        if (!skipBalanced("{", "}")) return;
        return glyph("");
      }
      if (name === "hspace" || name === "mspace" || name === "mkern" || name === "kern") {
        if (source[pos] === "*") pos++;
        skipSpace();
        const arg = skipBalanced("{", "}");
        const length = arg
          ? source.slice(arg.from, arg.to).trim()
          : lengthPattern.exec(source.slice(pos, end))?.[0];
        if (length === undefined) return;
        if (!arg) pos += length.length;
        const space = mathSpace(length);
        return space ? { ...glyph(""), space } : glyph("");
      }
      if (
        name === "text" ||
        name === "mbox" ||
        name === "mathrm" ||
        name === "operatorname" ||
        name === "textsf" ||
        name === "textbf" ||
        name === "textit" ||
        name === "textrm" ||
        name === "textmd" ||
        name === "textup" ||
        name === "textsl" ||
        name === "textsc" ||
        name === "textnormal" ||
        name === "texthebrew" ||
        name === "textenglish" ||
        name === "mathsf" ||
        name === "mathtt" ||
        name === "texttt"
      ) {
        if (name === "operatorname" && source[pos] === "*") pos++;
        skipSpace();
        if (source[pos] === "{") {
          const text = textArg(depth + 1);
          if (!text) return;
          if (
            name === "mathsf" ||
            name === "mathtt" ||
            name === "mathrm" ||
            name === "text" ||
            name === "mbox" ||
            name === "operatorname"
          ) {
            return {
              kind: "row",
              mathGroup: name === "mathsf" ? "sans" : name === "mathtt" ? "mono" : "roman",
              items: [text],
            };
          }
          return text;
        }
        if (depth >= maxDepth) return;
        const item = argument(depth + 1);
        if (item && (name === "mathsf" || name === "mathtt" || name === "mathrm"))
          return {
            kind: "row",
            mathGroup: name === "mathsf" ? "sans" : name === "mathtt" ? "mono" : "roman",
            items: [item],
          };
        return item;
      }
      if (
        name === "phantom" ||
        name === "hphantom" ||
        name === "vphantom" ||
        name === "smash" ||
        name === "smasht" ||
        name === "smashb" ||
        name === "mathllap" ||
        name === "mathclap" ||
        name === "mathrlap" ||
        name === "mathrel" ||
        name === "mathbin" ||
        name === "mathop" ||
        name === "mathord" ||
        name === "mathnormal" ||
        name === "mathit"
      ) {
        if (depth >= maxDepth) return;
        if (name === "smash" && source[pos] === "[") skipBalanced("[", "]");
        skipSpace();
        const item = argument(depth + 1);
        if (!item) return;
        return name === "mathit" ? { kind: "row", mathGroup: "italic", items: [item] } : item;
      }
      if (
        name === "mathbf" ||
        name === "bm" ||
        name === "boldsymbol" ||
        name === "pmb" ||
        name === "mathbfit"
      ) {
        if (depth >= maxDepth) return;
        skipSpace();
        const item = argument(depth + 1);
        if (!item) return;
        return {
          kind: "row",
          presentation: "vector",
          ...(name === "mathbf" ? { mathGroup: "bold" as const } : {}),
          items: [item],
        };
      }
      if (
        name === "mathbb" ||
        name === "mathds" ||
        name === "mathcal" ||
        name === "mathfrak" ||
        name === "mathscr"
      ) {
        if (depth >= maxDepth) return;
        skipSpace();
        const item = argument(depth + 1);
        if (!item) return;
        return {
          kind: "row",
          presentation:
            name === "mathbb" || name === "mathds"
              ? "blackboard"
              : name === "mathfrak"
                ? "fraktur"
                : name === "mathscr"
                  ? "script"
                  : "calligraphic",
          items: [item],
        };
      }
      if (name === "boxed" || name === "cancel" || name === "bcancel" || name === "xcancel") {
        if (depth >= maxDepth) return;
        skipSpace();
        const item = argument(depth + 1);
        if (!item) return;
        return {
          kind: "row",
          presentation: name === "boxed" ? "boxed" : "cancel",
          items: [item],
        };
      }
      if (name === "cancelto") {
        if (depth >= maxDepth) return;
        skipSpace();
        const val = argument(depth + 1);
        skipSpace();
        const body = val && argument(depth + 1);
        if (!val || !body) return;
        return {
          kind: "row",
          presentation: "overset",
          annotation: val,
          items: [{ kind: "row", presentation: "cancel", items: [body] }],
        };
      }
      if (name === "sideset" || name === "sidesetr" || name === "sidesetl" || name === "sidesetn") {
        if (depth >= maxDepth) return;
        skipSpace();
        const first = argument(depth + 1);
        skipSpace();
        const second = first && argument(depth + 1);
        skipSpace();
        const third = name === "sideset" ? second && argument(depth + 1) : undefined;
        const parts = [first, second, third].filter((v): v is InkNode => Boolean(v));
        if (parts.length) return { kind: "row", items: parts };
      }
      if (name === "stackrelthree") {
        if (depth >= maxDepth) return;
        skipSpace();
        const top = argument(depth + 1);
        skipSpace();
        const mid = top && argument(depth + 1);
        skipSpace();
        const bot = mid && argument(depth + 1);
        if (top && mid && bot) {
          return {
            kind: "row",
            presentation: "underset",
            annotation: bot,
            items: [{ kind: "row", presentation: "overset", annotation: top, items: [mid] }],
          };
        }
      }
      if (name === "textcolor" && macros) {
        if (!skipBalanced("{", "}")) return;
        skipSpace();
        const body = group(depth + 1);
        return body;
      }
      if (name === "underline") {
        if (depth >= maxDepth) return;
        skipSpace();
        const item = argument(depth + 1);
        if (!item) return;
        return { kind: "row", presentation: "underline", items: [item] };
      }
      if (Object.hasOwn(ACCENT_MARKS, name)) {
        if (depth >= maxDepth) return;
        skipSpace();
        const item = argument(depth + 1);
        if (!item) return;
        if (name === "overline") return { kind: "row", presentation: "overline", items: [item] };
        return {
          kind: "row",
          presentation: "accent",
          accent: ACCENT_MARKS[name]!,
          items: [item],
        };
      }
      if (name === "overset" || name === "underset" || name === "stackrel") {
        if (depth >= maxDepth) return;
        skipSpace();
        const annotation = argument(depth + 1);
        skipSpace();
        const body = annotation && argument(depth + 1);
        if (!annotation || !body) return;
        return {
          kind: "row",
          presentation: name === "underset" ? "underset" : "overset",
          annotation,
          items: [body],
        };
      }
      if (
        name === "xrightarrow" ||
        name === "xleftarrow" ||
        name === "xRightarrow" ||
        name === "xLeftarrow" ||
        name === "xleftrightarrow"
      ) {
        if (depth >= maxDepth) return;
        skipSpace();
        if (source[pos] === "[") skipBalanced("[", "]");
        skipSpace();
        const above = group(depth + 1);
        if (!above) return;
        const arrowChar =
          name === "xleftarrow"
            ? "\u2190"
            : name === "xRightarrow"
              ? "\u21d2"
              : name === "xLeftarrow"
                ? "\u21d0"
                : name === "xleftrightarrow"
                  ? "\u2194"
                  : "\u2192";
        return {
          kind: "row",
          presentation: "overset",
          annotation: above,
          items: [glyph(arrowChar)],
        };
      }
      if (name === "not") {
        if (depth >= maxDepth) return;
        skipSpace();
        const next = argument(depth + 1);
        if (!next) return glyph("\u2209");
        if (next.kind === "symbol" && next.text.length === 1)
          return { ...next, from, text: next.text + "\u0338" };
        return { kind: "row", items: [glyph("/"), next] };
      }
      if (name === "underbrace" || name === "overbrace") {
        if (depth >= maxDepth) return;
        skipSpace();
        const body = group(depth + 1);
        if (!body) return;
        skipSpace();
        let annotation: InkNode | undefined;
        const expected = name === "underbrace" ? "_" : "^";
        if (source[pos] === expected) {
          pos++;
          skipSpace();
          annotation = argument(depth + 1);
          if (!annotation) return;
        }
        return {
          kind: "row",
          presentation: name,
          items: [body],
          ...(annotation ? { annotation } : {}),
        };
      }
      // Macro definitions are immutable. Accept declared operators, symbols,
      // single-argument wrappers, and multi-argument drawing macros.
      const macro = macros && Object.hasOwn(macros, name) ? macros[name] : undefined;
      if (macro && !macro.optional) {
        if (macro.args === 0) {
          return expandMacro0(macro.def, glyph);
        }
        if (macro.args === 1) {
          const def = macro.def.trim();
          if (/^\\(?:bm|mathbf)\{#1\}$/u.test(def)) {
            if (depth >= maxDepth) return;
            skipSpace();
            const item = argument(depth + 1);
            if (!item) return;
            return { kind: "row", presentation: "vector", items: [item] };
          }
          // A styling wrapper can be transparent only if its entire body
          // is the argument. Generated operators and fences own no editable bytes.
          const operator = /^\\mathrm\{([A-Za-z]+)\}\(#1\)$/u.exec(def);
          if (operator) {
            if (depth >= maxDepth) return;
            skipSpace();
            const arg = group(depth + 1);
            if (!arg) return;
            return scoped(
              {
                kind: "row",
                items: [
                  { ...glyph(operator[1]!), uprightOperator: true },
                  glyph("("),
                  arg,
                  glyph(")"),
                ],
              },
              from,
              pos,
            );
          }
          if (stylesOnlyArgument(def)) {
            if (depth >= maxDepth) return;
            skipSpace();
            const item = textArg(depth + 1) ?? argument(depth + 1);
            if (!item) return;
            return { kind: "row", presentation: "sans", items: [item] };
          }
          // The matrix cells belong to the invocation, even when its fences
          // and environment are supplied by the definition.
          const matrix =
            /^(?:\\left\s*([[(])\s*)?\\begin\{([pbBvV]?matrix)\}\s*#1\s*\\end\{\2\}(?:\s*\\right\s*([\])]))?$/u.exec(
              def,
            );
          if (matrix) {
            if (depth >= maxDepth) return;
            let env = matrix[2]!;
            if (matrix[1] || matrix[3]) {
              if (env !== "matrix") return;
              if (matrix[1] === "[" && matrix[3] === "]") env = "bmatrix";
              else if (matrix[1] === "(" && matrix[3] === ")") env = "pmatrix";
              else return;
            }
            skipSpace();
            if (source[pos] !== "{") return;
            pos++;
            const result = gridBody(depth + 1, env, "}");
            return result && scoped(result, from, pos, "grid");
          }
          const bbFence =
            /^\\mathbb\{([A-Z])\}(?:\\!)?\\left\s*([([])\s*#1\s*\\right\s*([\])])$/u.exec(def);
          if (bbFence) {
            if (depth >= maxDepth) return;
            skipSpace();
            const operatorEnd = pos;
            const arg = group(depth + 1);
            if (!arg) return;
            // The operator and fences are generated by this invocation.
            // Only the braced argument owns literal editable characters.
            const wrapper: InkNode = {
              kind: "row",
              items: [
                { ...glyph(BLACKBOARD[bbFence[1]!] ?? bbFence[1]!), operatorPrefix: true },
                {
                  kind: "row",
                  stretchFences: true,
                  items: [glyph(bbFence[2]!), arg, glyph(bbFence[3]!)],
                },
              ],
            };
            selectionScopes.set(wrapper, [{ from, to: pos, operatorEnd }]);
            return wrapper;
          }
          const symFence =
            /^\{?(?:\\left)?\\(lceil|lfloor|llbracket|langle)\s*#1\s*(?:\\right)?\\(rceil|rfloor|rrbracket|rangle)\}?$/u.exec(
              def,
            );
          if (symFence) {
            if (depth >= maxDepth) return;
            skipSpace();
            const arg = group(depth + 1);
            if (arg)
              return {
                kind: "row",
                items: [glyph(symbols[symFence[1]!]!), arg, glyph(symbols[symFence[2]!]!)],
              };
          }
        }
        if (macro.args >= 2) {
          const def = macro.def.trim();
          const saved = pos;
          const args: { from: number; to: number }[] = [];
          let ok = true;
          for (let a = 0; a < macro.args; a++) {
            skipSpace();
            const part = skipBalanced("{", "}");
            if (!part) {
              ok = false;
              break;
            }
            args.push(part);
          }
          if (!ok) {
            pos = saved;
            return;
          }
          // Declared TikZ / drawing macros render as a protected inline symbol chip.
          if (/tikzpicture|\\draw|\\fill/u.test(def)) {
            return glyph("⬚", true);
          }
          // Repeated parameters are not independent fields. Render a
          // bounded algebraic expansion with the invocation as its sole
          // source owner. Never recurse into a project definition.
          if (
            def.length <= 512 &&
            /^\\(?:binom|frac)\{[ #1-9a-zA-Z0+^_=-]+\}\{[ #1-9a-zA-Z0+^_=-]+\}$/u.test(def)
          ) {
            const values = args.map((a) => source.slice(a.from, a.to));
            if (values.every((value) => /^[a-zA-Z0-9]$/u.test(value))) {
              const expanded = def.replace(
                /#(\d)/gu,
                (_, digit) => values[Number(digit) - 1] ?? "#",
              );
              if (!expanded.includes("#")) {
                const parsed = parseMath(expanded, 0, expanded.length, {});
                const generated = (node: InkNode): InkNode => {
                  switch (node.kind) {
                    case "row":
                      return { kind: "row", items: node.items.map(generated) };
                    case "frac":
                      return { ...node, top: generated(node.top), bottom: generated(node.bottom) };
                    case "script":
                      return {
                        kind: "script",
                        base: generated(node.base),
                        ...(node.sub ? { sub: generated(node.sub) } : {}),
                        ...(node.sup ? { sup: generated(node.sup) } : {}),
                      };
                    case "run":
                      return { kind: "row", items: Array.from(node.text, (ch) => glyph(ch)) };
                    case "symbol":
                      return glyph(node.text);
                    default:
                      return glyph("⬚", true);
                  }
                };
                if (parsed) return generated(parsed);
              }
            }
          }
          // Simple two-argument tuple macro e.g. ({#1, #2})
          if (macro.args === 2 && /^\(\{#1,\s*#2\}\)$/u.test(def)) {
            const first = parseMath(source, args[0]!.from, args[0]!.to, macros);
            const second = parseMath(source, args[1]!.from, args[1]!.to, macros);
            if (first && second) {
              return {
                kind: "row",
                items: [glyph("("), first, glyph(", "), second, glyph(")")],
              };
            }
          }
          return glyph("⬚", true);
        }
        return;
      }
      if (
        name === "frac" ||
        name === "dfrac" ||
        name === "tfrac" ||
        name === "cfrac" ||
        name === "cfracleft" ||
        name === "cfracright" ||
        name === "nicefrac" ||
        name === "binom" ||
        name === "tbinom" ||
        name === "dbinom"
      ) {
        if (name === "cfrac" && source[pos] === "[") skipBalanced("[", "]");
        const slot = () => {
          skipSpace();
          if (!macros || source[pos] === "{") return group(depth);
          // Unbraced arguments are one TeX token, never a whole command
          // with arguments that would consume the following slot.
          if (source[pos] === "\\") {
            const command = /^\\([a-zA-Z]+)/u.exec(source.slice(pos, end));
            if (command && Object.hasOwn(symbols, command[1]!)) return argument(depth + 1);
          } else if (pos < end && /[a-zA-Z0-9]/u.test(source[pos]!)) return argument(depth);
        };
        const top = slot();
        const bottom = top && slot();
        if (top && bottom) {
          const binom = name === "binom" || name === "tbinom" || name === "dbinom";
          return scoped(
            {
              kind: "frac",
              top,
              bottom,
              ...(name === "tfrac" || name === "tbinom" ? { compact: true } : {}),
              ...(name === "dfrac" || name === "dbinom" || name === "cfrac"
                ? { displayStyle: true }
                : {}),
              ...(binom ? { binom: true } : {}),
            },
            from,
            pos,
          );
        }
      } else if (name === "sqrt") {
        skipSpace();
        let index: InkNode | undefined;
        if (source[pos] === "[") {
          const opt = skipBalanced("[", "]");
          if (!opt) return;
          index = parseMath(source, opt.from, opt.to, macros, options);
          if (!index) return;
          skipSpace();
        }
        const body = group(depth);
        if (body) return scoped({ kind: "root", body, ...(index ? { index } : {}) }, from, pos);
      } else if (name === "root") {
        skipSpace();
        const ofAt = source.indexOf("\\of", pos);
        if (ofAt > pos && ofAt < end) {
          const index = parseMath(source, pos, ofAt, macros, options);
          pos = ofAt + 3;
          skipSpace();
          const body = index && group(depth);
          if (index && body) return { kind: "root", body, index };
        }
      } else if (
        name === "unitone" ||
        name === "unittwo" ||
        name === "unitfrac" ||
        name === "unitfracthree"
      ) {
        skipSpace();
        const opt = source[pos] === "[" ? skipBalanced("[", "]") : undefined;
        skipSpace();
        const first = group(depth);
        skipSpace();
        const second = name === "unitfrac" || name === "unitfracthree" ? group(depth) : undefined;
        if (first) {
          const body: InkNode = second ? { kind: "frac", top: first, bottom: second } : first;
          if (opt) {
            const val = parseMath(source, opt.from, opt.to, macros, options);
            if (val) return { kind: "row", items: [val, glyph("\u2009"), body] };
          }
          return body;
        }
      } else if (macros && (name === "pmod" || name === "pod")) {
        skipSpace();
        if (depth >= maxDepth) return;
        const open = glyph(name === "pmod" ? "(mod\u2003" : "(");
        const body = argument(depth + 1);
        if (!body) return;
        return scoped(
          {
            kind: "row",
            items: [open, body, { kind: "symbol", text: ")", from: pos, to: pos }],
          },
          from,
          pos,
        );
      } else if (Object.hasOwn(symbols, name)) {
        return { kind: "symbol", text: symbols[name]!, from, to: pos };
      } else if (options?.allowProtectedChips && name) {
        // Unknown math command in a mixed document: consume optional/braced arguments
        // and keep it protected inline so surrounding math and prose stay editable.
        let cursor = pos;
        while (cursor < end) {
          let next = cursor;
          while (next < end && /[ \t]/u.test(source[next]!)) next++;
          if (source[next] === "[") {
            const saved = pos;
            pos = next;
            if (!skipBalanced("[", "]")) {
              pos = saved;
              break;
            }
            cursor = pos;
          } else if (source[next] === "{") {
            const saved = pos;
            pos = next;
            if (!skipBalanced("{", "}")) {
              pos = saved;
              break;
            }
            cursor = pos;
          } else {
            break;
          }
        }
        pos = cursor;
        options.onProtectedChip?.();
        return glyph("\u2b1a", true);
      }
      return;
    }

    // Leave a scripted base separate from the preceding literal run.
    const from = pos;
    while (pos < end && !special.test(source[pos]!)) {
      const next = pos + (source.codePointAt(pos)! > 0xffff ? 2 : 1);
      if (!/\s/u.test(source[pos]!) && scriptPosition(next) >= 0) {
        if (pos === from) pos = next;
        break;
      }
      pos = next;
    }
    if (pos > from) return run(source, from, pos, true);
  }

  function argument(depth: number): InkNode | undefined {
    if (source[pos] === "{" || source[pos] === "\\") return atom(depth);
    if (pos >= end || special.test(source[pos]!) || /\s/u.test(source[pos]!)) return;
    const from = pos;
    pos += source.codePointAt(pos)! > 0xffff ? 2 : 1;
    const item = run(source, from, pos, true);
    bareArguments.add(item);
    return item;
  }

  function row(depth: number, inCell?: string, inline = false): InkNode | undefined {
    const items: InkNode[] = [];
    // Keep the span consumed by the row parser. An atom's own selection
    // scope may be inside an extra pair of grouping braces.
    const spans =
      depth === 0 ||
      (inCell && (inCell.endsWith("matrix") || inCell === "cases" || inCell === "array"))
        ? new Map<InkNode, { from: number; to: number }>()
        : undefined;
    const fences: { index: number; from: number; styles: number }[] = [];
    // A style declaration applies until the next declaration or the end of
    // this group, alignment cell or automatic delimiter pair. Group only the
    // affected leaves so field coordinates and script ownership stay intact.
    const styles: { index: number; value: (typeof mathStyles)[keyof typeof mathStyles] }[] = [];
    function closeStyles(first: number) {
      if (styles.length === first) return;
      const changes = styles.splice(first);
      const offset = changes[0]!.index;
      const affected = items.splice(offset);
      for (const [i, change] of changes.entries()) {
        const until = changes[i + 1]?.index ?? offset + affected.length;
        const children = affected.slice(change.index - offset, until - offset);
        if (children.length) items.push({ kind: "row", mathStyle: change.value, items: children });
      }
    }
    while (pos < end && source[pos] !== "}") {
      if (source[pos] === "\r" || source[pos] === "\n" || source[pos] === "\t") {
        skipSpace();
        continue;
      }
      if (macros && source[pos] === "%") {
        skipSpace();
        continue;
      }
      if (inline && source[pos] === "$") break;
      // Alignment padding after a grouped value is not another argument.
      if (
        inCell &&
        source[pos - 1] === "}" &&
        source[pos] === " " &&
        /^ +(?:&|\\\\|\\end\{)/u.test(source.slice(pos, end))
      ) {
        skipSpace();
        continue;
      }
      // Only the immediate environment consumes its separators. Nested
      // groups and grids parse independently in the same source coordinates.
      if (
        inCell &&
        (source[pos] === "&" || source.startsWith("\\\\", pos) || source.startsWith("\\end{", pos))
      )
        break;
      const command = source[pos] === "\\" ? source.slice(pos, end) : "";
      const style = /^\\(displaystyle|textstyle|scriptstyle|scriptscriptstyle)\b/u.exec(command);
      if (style) {
        styles.push({
          index: items.length,
          value: mathStyles[style[1] as keyof typeof mathStyles],
        });
        pos += style[0].length;
        skipSpace();
        continue;
      }
      const fence = /^\\(left|right)(?![a-zA-Z])\s*/u.exec(command);
      let baseStart = pos;
      let delimiter: InkNode | undefined;
      if (fence) {
        const fenceStart = pos;
        pos += fence[0].length;
        if (!delimiterToken.test(source.slice(pos, end))) return;
        // Give the paired delimiters their own row. Other tall terms on the
        // same line (e.g. an annotated underbrace) must not stretch them.
        if (source[pos] === ".") {
          pos++;
          delimiter = { kind: "symbol", text: "", from: fenceStart, to: pos };
        } else if (source[pos] === "\\") {
          delimiter = atom(depth);
          if (!delimiter) return;
        } else {
          const start = pos++;
          delimiter = run(source, start, pos, true);
        }
        if (fence[1] === "left") {
          if (fences.length >= maxDepth) return;
          fences.push({ index: items.length, from: fenceStart, styles: styles.length });
          items.push(delimiter);
          continue;
        }
        const start = fences.pop();
        if (start === undefined) return;
        closeStyles(start.styles);
        baseStart = start.from;
        delimiter = scoped(
          { kind: "row", stretchFences: true, items: [...items.splice(start.index), delimiter] },
          baseStart,
          pos,
        );
      }
      if (!delimiter && macros && (source[pos] === "^" || source[pos] === "_")) {
        // A leading script (e.g. an affiliation number) has no printed
        // nucleus. Preserve the insertion stop without reserving a letter
        // as we do for a real, empty argument such as the index in x^{}.
        const emptyBase: InkNode = {
          kind: "run",
          math: true,
          from: pos,
          to: pos,
          text: "",
          cellBoundary: true,
        };
        const script: Extract<InkNode, { kind: "script" }> = { kind: "script", base: emptyBase };
        while (source[pos] === "^" || source[pos] === "_") {
          const slot = source[pos++] === "^" ? "sup" : "sub";
          if (script[slot]) return;
          const value = argument(depth);
          if (!value) return;
          script[slot] = value;
        }
        items.push(script);
        continue;
      }
      const base = delimiter ?? atom(depth);
      if (!base) return;
      // Reuse a preceding literal as the outside stop. Otherwise the
      // generated prefix needs its own insertion point before the command.
      if (selectionScopes.get(base)?.some((scope) => scope.operatorEnd !== undefined)) {
        const prior = items.at(-1);
        if (prior?.kind !== "run" || prior.to !== baseStart) {
          items.push({
            kind: "run",
            math: true,
            from: baseStart,
            to: baseStart,
            text: "",
            cellBoundary: true,
          });
        }
      }
      const modifier = /^\s*\\(limits|nolimits|displaylimits)(?![A-Za-z])\s*/u.exec(
        source.slice(pos, end),
      );
      if (modifier) pos += modifier[0].length;
      const scriptAt = scriptPosition(pos);
      if (scriptAt >= 0) pos = scriptAt;
      const structure =
        spans &&
        !fences.length &&
        (base.kind === "frac" || (inCell && (base.kind === "root" || base.kind === "grid")));
      if (source[pos] !== "^" && source[pos] !== "_") {
        // An argument has two distinct stops at its right edge. Reuse
        // the following literal run when possible so typing at the outer
        // stop never creates a second field at the same source offset.
        if (
          base.kind === "row" &&
          (source[pos - 1] === "}" ||
            (base.items.length === 1 && bareArguments.has(base.items[0]!))) &&
          (base.mathGroup ||
            base.presentation === "accent" ||
            base.presentation === "blackboard" ||
            base.presentation === "calligraphic" ||
            base.presentation === "fraktur" ||
            base.presentation === "script" ||
            base.presentation === "vector") &&
          source[baseStart] === "\\"
        ) {
          base.mathGroup ??= source.startsWith("\\mathbf{", baseStart) ? "bold" : "argument";
          items.push(scoped(base, baseStart, pos));
          if (pos === end || special.test(source[pos]!))
            items.push({ kind: "run", math: true, from: pos, to: pos, text: "", exit: true });
        } else {
          if (structure) spans.set(base, { from: baseStart, to: pos });
          items.push(base);
        }
        continue;
      }
      const script: Extract<InkNode, { kind: "script" }> = { kind: "script", base };
      if (modifier)
        script.placement =
          modifier[1] === "limits" ? "stacked" : modifier[1] === "nolimits" ? "side" : "auto";
      while (source[pos] === "^" || source[pos] === "_") {
        const slot = source[pos++] === "^" ? "sup" : "sub";
        if (script[slot]) return;
        if (macros) skipSpace();
        const value = argument(depth);
        if (!value) return;
        script[slot] = value;
        const nextScript = scriptPosition(pos);
        if (nextScript >= 0) pos = nextScript;
      }
      // A script on a structure belongs to the same cell atom. Its
      // outer stop must come after the complete script argument.
      if (structure) spans.set(script, { from: baseStart, to: pos });
      items.push(scoped(script, baseStart, pos));
    }
    if (fences.length) return;
    closeStyles(0);
    if (spans?.size) {
      // In a row containing just a fraction, the existing fields belong
      // to its arguments. Give the parent row its own gaps. A literal run
      // already supplies both ends, and adjacent structures share one gap.
      const rowItems: InkNode[] = [];
      const gap = (at: number): InkNode => ({
        kind: "run",
        math: true,
        from: at,
        to: at,
        text: "",
        cellBoundary: true,
      });
      for (const [index, item] of items.entries()) {
        const span = spans.get(item);
        if (span && rowItems.at(-1)?.kind !== "run") rowItems.push(gap(span.from));
        rowItems.push(item);
        if (span && items[index + 1]?.kind !== "run") rowItems.push(gap(span.to));
      }
      const cell: InkNode = { kind: "row", items: rowItems };
      if (inCell) structuredCells.add(cell);
      return cell;
    }
    if (!items.length) return run(source, pos, pos, true);
    return items.length === 1 ? items[0] : { kind: "row", items };
  }

  const result = row(0);
  return pos === end ? result : undefined;
}

/** Unsupported formulas stay in the surrounding literal text, delimiters included. */
export function parseLine(
  source: string,
  macros?: Readonly<Record<string, DocumentMathMacro>>,
  options?: ParseMathOptions,
): InkNode {
  const first = source.length - source.trimStart().length;
  const end = source.trimEnd().length;
  if (
    source.startsWith("\\begin{subequations}", first) &&
    source.endsWith("\\end{subequations}", end)
  ) {
    let innerStart = first + "\\begin{subequations}".length;
    const innerEnd = end - "\\end{subequations}".length;
    const label = /^\s*\\label\{[^{}\\%\s]+\}/u.exec(source.slice(innerStart, innerEnd));
    if (label) innerStart += label[0].length;
    while (innerStart < innerEnd && /\s/u.test(source[innerStart]!)) innerStart++;
    let trimmedEnd = innerEnd;
    while (trimmedEnd > innerStart && /\s/u.test(source[trimmedEnd - 1]!)) trimmedEnd--;
    const math = parseMath(source, innerStart, trimmedEnd, macros ?? {}, options);
    if (math) return { kind: "row", items: [math] };
    return { kind: "row", items: [run(source, 0, source.length, false)] };
  }
  if (
    source.startsWith("\\begin{displaymath}", first) &&
    source.endsWith("\\end{displaymath}", end)
  ) {
    const math = parseMath(
      source,
      first + "\\begin{displaymath}".length,
      end - "\\end{displaymath}".length,
      macros,
      options,
    );
    if (math) return { kind: "row", items: [math] };
    return { kind: "row", items: [run(source, 0, source.length, false)] };
  }
  if (source.startsWith("\\begin{equation", first)) {
    const env = source.startsWith("\\begin{equation*}", first) ? "equation*" : "equation";
    const opening = "\\begin{" + env + "}";
    const closing = "\\end{" + env + "}";
    if (
      source.startsWith(opening, first) &&
      source.endsWith(closing, end) &&
      !/\n[ \t]*\r?\n/u.test(source)
    ) {
      let bodyStart = first + opening.length;
      const bodyEnd = end - closing.length;
      if (macros) {
        const label = /^\s*\\label\{[^{}\\%\s]+\}/u.exec(source.slice(bodyStart, bodyEnd));
        if (label) bodyStart += label[0].length;
      }
      const math = parseMath(source, bodyStart, bodyEnd, macros, options);
      if (math) return { kind: "row", items: [math] };
    }
    return { kind: "row", items: [run(source, 0, source.length, false)] };
  }
  if (macros && source.startsWith("$$", first) && source.endsWith("$$", end) && end > first + 4) {
    const body = source.slice(first + 2, end - 2);
    const tag = body.includes("%") ? null : /\\eqno\s*\{([A-Za-z0-9()*.+-]+)\}\s*$/u.exec(body);
    const math = parseMath(
      source,
      first + 2,
      tag ? first + 2 + tag.index : end - 2,
      macros,
      options,
    );
    if (math) return { kind: "row", items: [math], ...(tag ? { equationNumber: tag[1]! } : {}) };
    return { kind: "row", items: [run(source, 0, source.length, false)] };
  }
  const brackets = source.startsWith("\\[", first);
  if (
    brackets ||
    source.startsWith("\\begin{align}", first) ||
    source.startsWith("\\begin{align*}", first) ||
    source.startsWith("\\begin{eqnarray}", first) ||
    source.startsWith("\\begin{eqnarray*}", first) ||
    source.startsWith("\\begin{gather}", first) ||
    source.startsWith("\\begin{gather*}", first) ||
    source.startsWith("\\begin{multline}", first) ||
    source.startsWith("\\begin{multline*}", first)
  ) {
    if (brackets && source.endsWith("\\]", end)) {
      const math = parseMath(source, first + 2, end - 2, macros, options);
      if (math) return { kind: "row", items: [math] };
    } else if (!brackets) {
      const grid = parseMath(source, first, end, macros, options);
      if (grid?.kind === "grid") return { kind: "row", items: [grid] };
    }
    return { kind: "row", items: [run(source, 0, source.length, false)] };
  }
  const items: InkNode[] = [];
  let plain = 0;
  let open = -1;
  let close = "";
  let skip = -1;
  // Consume escape pairs, including doubled backslashes before parentheses.
  // Keep unsupported double-dollar displays opaque to the other delimiters.
  for (const match of source.matchAll(/\\[\s\S]|\$/gu)) {
    const token = match[0];
    const at = match.index;
    if (at === skip) continue;
    if (open < 0) {
      if (token !== "$" && token !== "\\(") continue;
      close = token === "\\(" ? "\\)" : source[at + 1] === "$" ? "$$" : "$";
      open = at;
      continue;
    }
    if (close === "$$") {
      if (at > open + 1 && token === "$" && source[at + 1] === "$") {
        skip = at + 1;
        open = -1;
      }
      continue;
    }
    if (token !== close) continue;
    const start = open + close.length;
    if (at > start && (close === "$" || !source.slice(start, at).includes("\n"))) {
      const math = parseMath(source, start, at, macros, options);
      if (math) {
        if (plain < open) items.push(run(source, plain, open, false));
        items.push(scoped(math, open, at + close.length));
        plain = at + close.length;
      }
    }
    open = -1;
  }
  if (plain < source.length || !items.length) items.push(run(source, plain, source.length, false));
  return { kind: "row", items };
}
