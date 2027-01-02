import { emptyMath, type DocumentMath, type DocumentMathMacro } from "../latexDocumentMacros";
import type { InkLength, InkNode } from "../display";
import { resolveLatexColor } from "../latexColorBoxes";
import { readMathLength, spaceInFormula } from "./inkMathLength";
import { latexSourceArgument, maskLatexSource } from "../latexSourceSyntax";
import mathSymbolCatalog from "../mathSymbolCatalog.json";
import { pairedDelimiterForm } from "../mathPairedDelimiters";
import { followingToken, readPhysicsCall } from "../mathPhysics";
import { unsupportedQuantity } from "../mathQuantities";
import {
  bareArguments,
  expandMathMacro,
  expansionRange,
  limitPlacement,
  operatorNames,
  projectMathExpansion,
  scoped,
  scriptPlacement,
  selectionScopes,
  withoutMathChoice,
  type MacroArgument,
} from "./inkMathExpansion";
import { mathAlphabet, mathAlphabetCommand } from "../mathAlphabets";
export { bareArguments, scoped, selectionScopes };
// All positions are half-open UTF-16 offsets in the original paragraph.
function run(source: string, from: number, to: number, math: boolean): InkNode {
  return { kind: "run", text: source.slice(from, to), from, to, math };
}

const maxDepth = 32;
const maxExpansion = 65536;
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
  "gathered",
  "alignedat",
  "alignat",
  "alignat*",
  "flalign",
  "flalign*",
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
  vec: "\u20d7",
  dot: "\u02d9",
  ddot: "\u00a8",
  dddot: "\u02d9\u02d9\u02d9",
  ddddot: "\u02d9\u02d9\u02d9\u02d9",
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
  Hat: "^",
  Tilde: "~",
  Bar: "\u00af",
  Vec: "\u20d7",
  Dot: "\u02d9",
  Ddot: "\u00a8",
  Check: "\u02c7",
  Breve: "\u02d8",
  Acute: "\u00b4",
  Grave: "`",
};

// Only control words with a single glyph or standard operator name.
// Keep aliases separate in the source.
const symbols: Readonly<Record<string, string>> = {
  ...catalogSymbols,
  coth: "coth",
  dag: "\u2020",
  ddag: "\u2021",
  backslash: "\\",
  lbrack: "[",
  rbrack: "]",
  slash: "/",
  Box: "\u25a1",
  dotsc: "\u2026",
  dotso: "\u2026",
  dotsb: "\u22ef",
  dotsm: "\u22ef",
  dotsi: "\u22ef",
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

/** Boxes that take no width, by the side their contents print on. */
const laps = { rlap: "right", llap: "left", clap: "center" } as const;
const mathLaps = { mathrlap: "right", mathllap: "left", mathclap: "center" } as const;
const placing = new Set(["raise", "lower", "raisebox", ...Object.keys(laps)]);
/** `\hbox to 0pt{#1\hss}`, the definition of `\rlap`, and its mirror images. */
const zeroWidth = /^\s*to\s*(?:0+(?:\.0*)?|\.0+)\s*(?:pt|em|ex|mm|cm|in|bp|pc)\s*(?=\{)/u;

/** Whether an expression moves or overlaps its parts by fixed lengths. */
function placesBoxes(node: InkNode): boolean {
  return node.kind === "row" && (!!node.raise || !!node.lap || node.items.some(placesBoxes));
}

// amsmath, mathtools and extarrows use [below]{above} in that order.
const labelledArrows = new Map([
  ["xleftarrow", "←"],
  ["xrightarrow", "→"],
  ["xleftrightarrow", "↔"],
  ["xLeftarrow", "⇐"],
  ["xRightarrow", "⇒"],
  ["xLeftrightarrow", "⇔"],
  ["xhookleftarrow", "↩"],
  ["xhookrightarrow", "↪"],
  ["xmapsto", "↦"],
  ["xleftharpoonup", "↼"],
  ["xleftharpoondown", "↽"],
  ["xrightharpoonup", "⇀"],
  ["xrightharpoondown", "⇁"],
  ["xleftrightharpoons", "⇋"],
  ["xrightleftharpoons", "⇌"],
  ["xlongleftarrow", "←"],
  ["xlongrightarrow", "→"],
  ["xlongleftrightarrow", "↔"],
  ["xLongleftarrow", "⇐"],
  ["xLongrightarrow", "⇒"],
  ["xLongleftrightarrow", "⇔"],
  ["xlongequal", "="],
]);

/** Whether an expression prints an operator that could space itself from its neighbours. */
function printsSign(node: InkNode): boolean {
  if (node.kind === "row")
    return !!node.mathClass || (!node.raise && !node.lap && node.items.some(printsSign));
  return (node.kind === "run" || node.kind === "symbol") && /[^\p{L}\p{N}\s]/u.test(node.text);
}

/** The commands that make one atom of their argument. */
const mathClasses = {
  mathord: "ordinary",
  mathop: "operator",
  mathbin: "binary",
  mathrel: "relation",
  mathopen: "opening",
  mathclose: "closing",
  mathpunct: "punctuation",
  mathinner: "inner",
} as const;

const mathStyles = {
  displaystyle: "display",
  textstyle: "text",
  scriptstyle: "script",
  scriptscriptstyle: "scriptscript",
} as const;
type MathFont = "rm" | "sf" | "tt" | "it" | "sl" | "bf" | "cal";
/** A font declaration, which applies to the rest of its group. */
const fontDeclaration = /^(?:rm|sf|tt|it|sl|bf|cal)$/u;
function fontRow(face: MathFont, items: InkNode[]): Extract<InkNode, { kind: "row" }> {
  if (face === "cal") return { kind: "row", presentation: "calligraphic", items };
  if (face === "bf") return { kind: "row", presentation: "vector", mathGroup: "bold", items };
  return {
    kind: "row",
    mathGroup:
      face === "sf"
        ? "sans"
        : face === "tt"
          ? "mono"
          : face === "it" || face === "sl"
            ? "italic"
            : "roman",
    items,
  };
}
// Size changes and vertical spacing outside the formula's own structure.
const layoutOnly = new Set(
  (
    "notag nonumber middle hline toprule midrule bottomrule xspace relax protect null strut mathstrut " +
    "allowbreak nobreak smallskip medskip bigskip tiny scriptsize footnotesize small normalsize " +
    "large Large LARGE huge Huge"
  ).split(" "),
);
const textStyles: Readonly<Record<string, MathFont | undefined>> = {
  textbf: "bf",
  textit: "it",
  textsl: "sl",
  emph: "it",
  textsf: "sf",
  texttt: "tt",
};
const textFonts: Readonly<Record<string, MathFont | "boldmath" | undefined>> = {
  rm: "rm",
  normalfont: "rm",
  rmfamily: "rm",
  sf: "sf",
  sffamily: "sf",
  tt: "tt",
  ttfamily: "tt",
  it: "it",
  itshape: "it",
  em: "it",
  sl: "sl",
  slshape: "sl",
  bf: "bf",
  bfseries: "bf",
  boldmath: "boldmath",
};
const textSizes =
  /^(?:tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge)$/u;
const displayAlignments =
  /^(?:dcases|(?:align|alignat|flalign|gather|eqnarray|multline|split)(?:ed|at|edat)?\*?)$/u;
const infixCommand = /^(?:over|atop|choose|brace|brack)$/u;
/**
 * Expansions that reach past their call: a top-level `\over` takes the caller's formula on
 * both sides, and a font or color declaration styles what follows. Each can only end its group.
 */
const openExpansions = new WeakMap<InkNode, "infix" | "declaration">();
/** Expansions of several atoms, of which a script takes only the first. */
const severalAtoms = new WeakSet<InkNode>();

const delimiterSizes = { big: 1.2, Big: 1.8, bigg: 2.4, Bigg: 3 } as const;
const mathAlphabets: Readonly<Record<string, "roman" | "sans" | "mono" | undefined>> = {
  mathrm: "roman",
  operatorname: "roman",
  mathsf: "sans",
  mathtt: "mono",
};
const rowBreak = /^\\(?:\\|cr(?![a-zA-Z]))/u;
const rowGap = /^\[\s*(-?(?:\d{1,3}(?:\.\d*)?|\.\d+))\s*(?:pt|mm|cm|in|ex|em|mu)\s*\]/u;
const delimiterToken =
  /^(?:[()[\]|./<>]|\\[{}|]|\\(?:[lr]?(?:vert|Vert)|lbrace|rbrace|lceil|rceil|lfloor|rfloor|langle|rangle|backslash|[lr]brack|[dD]ownarrow|[uU]p(?:down)?arrow)(?![a-zA-Z]))/u;

const BLACKBOARD: Readonly<Record<string, string>> = {
  C: "ℂ",
  H: "ℍ",
  N: "ℕ",
  P: "ℙ",
  Q: "ℚ",
  R: "ℝ",
  Z: "ℤ",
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
  readonly colors?: Readonly<Record<string, string>>;
  readonly lengths?: ReadonlyMap<string, number>;
  readonly fontSizePt?: number;
  /** Undefined for an ordinary command, null for an unsupported overlay. */
  overlay?: (
    source: string,
    at: number,
    end: number,
  ) => MathReveal | { hidden: true; end: number; chip?: boolean } | null | undefined;
  onOverlayBoundary?: (from: number, to: number) => void;
  readonly allowProtectedChips?: boolean;
  onProtectedChip?: (kind?: "reference") => void;
  /** The printed number of a label. Undefined when the formula has no document around it. */
  readonly referenceNumber?: (key: string) => string | undefined;
  /** Set while reading the expansion of a project macro. The budget is shared by one formula. */
  readonly expansion?: {
    readonly depth: number;
    readonly budget: { characters: number };
    /** The caller's next token, which a command ending the expansion can still read. */
    readonly following?: string;
  };
  /** Whether the formula is set as a display, where limits stack. */
  readonly display?: boolean;
}

/** Roughly how wide a formula prints, for `\phantom`, whose contents must not show. */
function inkWidth(node: InkNode): number {
  if (node.kind === "symbol" && node.space?.unit === "em") return node.space.width;
  if (node.kind === "symbol" || node.kind === "run")
    return Array.from(node.text.replace(/\s/gu, "")).reduce(
      (width, token) => width + (/[=+\-\u2192\u2264\u2265]/u.test(token) ? 0.78 : 0.5),
      0,
    );
  if (node.kind === "row")
    return node.lap ? 0 : node.items.reduce((width, item) => width + inkWidth(item), 0);
  if (node.kind === "frac") return Math.max(inkWidth(node.top), inkWidth(node.bottom)) * 0.7;
  if (node.kind === "root") return inkWidth(node.body) + 0.8;
  if (node.kind === "script")
    return (
      inkWidth(node.base) +
      Math.max(node.sup ? inkWidth(node.sup) : 0, node.sub ? inkWidth(node.sub) : 0) * 0.7
    );
  return 1;
}

/** Whether an expansion is more than one math atom. Spacing does not count. */
function printsSeveralAtoms(node: InkNode): boolean {
  if (node.kind === "run") return !node.upright && Array.from(node.text.trim()).length > 1;
  if (node.kind === "script") return true;
  if (node.kind !== "row" || node.presentation || node.mathGroup || node.stretchFences)
    return false;
  if (node.raise || node.lap || node.mathClass) return false;
  const items = node.items.filter(
    (item) => !((item.kind === "run" || item.kind === "symbol") && !item.text.trim()),
  );
  return items.length > 1 || items.some(printsSeveralAtoms);
}

/** `\def\bs{\boldsymbol}` leaves the command to read its argument after the call. */
function aliasedCommand(name: string, macros: Readonly<Record<string, DocumentMathMacro>>) {
  let target = name;
  for (let step = 0; step < maxDepth && Object.hasOwn(macros, target); step++) {
    const macro = macros[target]!;
    const definition = macro.written ?? macro.def;
    const alias = macro.args === 0 && /^\s*\\([a-zA-Z]+)\s*$/u.exec(definition)?.[1];
    if (!alias || mathSymbol(alias) !== undefined || Object.hasOwn(glue, alias)) break;
    target = alias;
  }
  return target;
}

export function symbolChoices(prefix: string) {
  if (!prefix) return [];
  return Object.keys(symbols)
    .filter((name) => name.startsWith(prefix) && /^[A-Za-z]+$/u.test(name))
    .sort((a, b) => a.length - b.length || a.localeCompare(b))
    .slice(0, 8)
    .map((name) => ({ name, glyph: symbols[name]! }));
}

export function parseMath(
  source: string,
  start: number,
  end: number,
  scope?: DocumentMath,
  options?: ParseMathOptions,
): InkNode | undefined {
  let pos = start;
  let budgets: { characters: number } | undefined;
  const macros = scope?.macros;
  const unread = scope?.unsupported;
  /** Whether the document gives this command a meaning of its own, read or not. */
  const redefined = (name: string) =>
    !!macros && (Object.hasOwn(macros, name) || !!unread?.has(name));
  // What a row tells the atom it reads next. An argument never sees it.
  let inDisplay = false;
  let openEnd: "infix" | "declaration" | undefined;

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

  function colorArgument() {
    skipSpace();
    const model = skipBalanced("[", "]");
    skipSpace();
    const value = skipBalanced("{", "}");
    if (!value) return;
    skipSpace();
    return resolveLatexColor(
      source.slice(value.from, value.to),
      model && source.slice(model.from, model.to),
      options?.colors,
    );
  }

  function grid(depth: number): InkNode | undefined {
    if (depth >= maxDepth) return;
    const env =
      macros && /^\\begin\{d?cases\}/u.test(source.slice(pos, pos + 14))
        ? source.startsWith("\\begin{d", pos)
          ? "dcases"
          : "cases"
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
    if (env.includes("alignat") || env === "alignedat") {
      if (!skipBalanced("{", "}")) return;
      skipSpace();
    }
    if ((env === "aligned" || env === "gathered") && source[pos] === "[") {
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
      const rowEnd = rowBreak.exec(source.slice(pos, pos + 4))?.[0];
      if (rowEnd) {
        pos += rowEnd.length;
        if (macros && source[pos] === "*") pos++;
        const adjacent = source[pos] === "[";
        skipSpace();
        finishStep();
        // After a space, a bracket that is not a length starts the next row.
        if (source[pos] === "[" && (adjacent || rowGap.test(source.slice(pos, end)))) {
          if (!macros) return;
          const gap = rowGap.exec(source.slice(pos, end));
          if (!gap) return;
          const val = Number(gap[1]);
          if (val > 0) gaps[rows.length - 1] = val;
          pos += gap[0].length;
          skipSpace();
          finishStep();
        }
        if (source[pos] === "*") return;
        // A trailing break adds a numbered empty row in an AMS alignment.
        // A matrix or an inner aligned environment simply ends there.
        if (!source.startsWith(close, pos) || /^(?:align|alignat|flalign|gather)$/u.test(env)) {
          cells = [];
          continue;
        }
      }
      if (steps.length || !source.startsWith(close, pos)) return;
      pos += close.length;
      return {
        kind: "grid",
        env:
          env === "cases" || env === "dcases"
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
                            env.startsWith("flalign") ||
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
    const body = row(depth + 1);
    if (!body || source[pos] !== "}") return;
    pos++;
    return body;
  }

  // An optional argument ends at a bracket outside braces. Read it with
  // this parser's depth and expansion budget, like any other group.
  function delimitedRow(depth: number, to: number): InkNode | undefined {
    if (depth >= maxDepth || to > end) return;
    const limit = end;
    end = to;
    const body = row(depth + 1);
    end = limit;
    return pos === to ? body : undefined;
  }

  function optionalRow(depth: number): InkNode | undefined {
    const opt = latexSourceArgument(source, pos, "[", "]");
    if (!opt || opt.end > end) return;
    pos = opt.from;
    const value = delimitedRow(depth, opt.to);
    pos = opt.end;
    return value;
  }

  // A short operand is one TeX token. A command needing its own arguments
  // would consume a later operand, so require braces around those calls.
  function operand(depth: number) {
    skipSpace();
    if (!macros || source[pos] === "{") return group(depth);
    if (source[pos] === "\\") {
      const command = /^\\([a-zA-Z]+)/u.exec(source.slice(pos, end));
      if (command && Object.hasOwn(symbols, command[1]!)) return argument(depth + 1);
    } else if (pos < end && /[a-zA-Z0-9]/u.test(source[pos]!)) return argument(depth);
  }

  function textArg(depth: number): InkNode | undefined {
    if (depth >= maxDepth || source[pos] !== "{") return;
    pos++;
    const items: InkNode[] = [];
    let first = 0;
    let font: MathFont | "boldmath" | undefined;
    let color: string | undefined;
    const closeStyle = () => {
      if ((font || color) && first < items.length) {
        let body = items.splice(first);
        if (font)
          body = [
            font === "boldmath"
              ? { kind: "row", presentation: "vector", items: body }
              : fontRow(font, body),
          ];
        if (color) items.push({ kind: "row", color, items: body });
        else items.push(...body);
      }
      first = items.length;
    };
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
        items.push(
          scoped({ kind: "row", mathGroup: "italic", formula: true, items: [math] }, from, ++pos),
        );
        continue;
      }
      if (macros && source[pos] === "{") {
        const inner = textArg(depth + 1);
        if (!inner) return;
        items.push(inner);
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
        if (unread?.has(cmdName)) return;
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
        if (readsReference(cmdName)) {
          const from = pos;
          pos = cmdEnd;
          const reference = referenceCall(cmdName, from);
          if (!reference) return;
          items.push(reference);
          continue;
        }
        const builtin = macros && !Object.hasOwn(macros, cmdName);
        if (builtin && (cmdName === "textsubscript" || cmdName === "textsuperscript")) {
          const from = pos;
          pos = cmdEnd;
          const script = textScript(cmdName, depth);
          if (!script) return;
          items.push(scoped(script, from, pos));
          continue;
        }
        if (builtin && (Object.hasOwn(glue, cmdName) || textSizes.test(cmdName))) {
          const from = pos;
          pos = cmdEnd;
          while (pos < end && source[pos] === " ") pos++;
          const width = glue[cmdName];
          items.push({
            kind: "symbol",
            text: "",
            from,
            to: pos,
            ...(width ? { space: { width: width / 18, unit: "em" as const } } : {}),
          });
          continue;
        }
        if (builtin && /^(?:hskip|kern|hspace|hss)$/u.test(cmdName)) {
          const from = pos;
          pos = cmdEnd;
          // At its natural width, a box gives `\hss` no space.
          const space =
            cmdName === "hss" ? { width: 0, unit: "pt" as const } : lengthArgument(cmdName);
          if (!space) return;
          if (cmdName === "hss") skipSpace();
          items.push({ kind: "symbol", text: "", from, to: pos, space });
          continue;
        }
        if (builtin && (placing.has(cmdName) || (cmdName === "hbox" && !bracedNext(cmdEnd)))) {
          const from = pos;
          pos = cmdEnd;
          const box = placedBox(cmdName, from, depth + 1, true);
          if (!box) return;
          items.push(box);
          continue;
        }
        const face = builtin ? textFonts[cmdName] : undefined;
        if (face) {
          closeStyle();
          font = face;
          pos = cmdEnd;
          while (pos < end && source[pos] === " ") pos++;
          continue;
        }
        if (builtin && cmdName === "color") {
          closeStyle();
          pos = cmdEnd;
          color = colorArgument();
          if (!color) return;
          continue;
        }
        if (builtin && cmdName === "textcolor") {
          pos = cmdEnd;
          const local = colorArgument();
          if (!local) return;
          const inner = textArg(depth + 1);
          if (!inner) return;
          items.push({ kind: "row", color: local, items: [inner] });
          continue;
        }
        if (
          cmdName === "texthebrew" ||
          cmdName === "textenglish" ||
          cmdName === "hbox" ||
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
          const face = macros && textStyles[cmdName];
          items.push(face ? fontRow(face, [inner]) : inner);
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
        items.push(
          Object.hasOwn(glue, ch)
            ? {
                kind: "symbol",
                text: "",
                from,
                to: pos,
                space: { width: glue[ch]! / 18, unit: "em" },
              }
            : { kind: "symbol", text: ch === " " ? "\u00a0" : ch, from, to: pos },
        );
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
    closeStyle();
    if (items.length === 1) return items[0]!;
    if (!items.length)
      return { kind: "run", math: true, upright: true, text: "", from: pos - 1, to: pos - 1 };
    return { kind: "row", items };
  }

  const bracedNext = (at: number) => /^\s*\{/u.test(source.slice(at, end));

  function lengthArgument(name: string): InkLength | undefined {
    if (name === "hspace" && source[pos] === "*") pos++;
    skipSpace();
    if (source[pos] === "{") {
      const group = skipBalanced("{", "}");
      if (!group) return;
      const arg = source.slice(group.from, group.to);
      const read = readMathLength(arg, name, options?.lengths);
      if (read && !arg.slice(read.end).trim()) return read.length;
      // A private length may have no preview. The braces still delimit
      // its source exactly, so adjoining math can be edited independently.
      if (name === "hspace" || name === "mspace") return { width: 0, unit: "pt" };
      return;
    }
    const read = readMathLength(source.slice(pos, end), name, options?.lengths);
    if (!read) return;
    pos += read.end;
    return read.length;
  }

  /** The text of a box: a group, or one character without braces. */
  function boxText(depth: number): InkNode | undefined {
    skipSpace();
    if (source[pos] === "{") return textArg(depth);
    if (pos >= end || source[pos] === "[" || special.test(source[pos]!)) return;
    const from = pos;
    pos += source.codePointAt(pos)! > 0xffff ? 2 : 1;
    const text: InkNode = {
      kind: "run",
      math: true,
      upright: true,
      text: source.slice(from, pos),
      from,
      to: pos,
    };
    bareArguments.add(text);
    return text;
  }

  /** A text script is a separate raised or lowered box. It never takes
   * ownership of the preceding letter, which may belong to another field. */
  function textScript(name: string, depth: number): InkNode | undefined {
    if (depth >= maxDepth) return;
    const label = boxText(depth + 1);
    if (!label) return;
    return {
      kind: "script",
      base: { kind: "row", items: [] },
      placement: "side",
      ...(name === "textsubscript" ? { sub: label } : { sup: label }),
    };
  }

  /**
   * A box that TeX moves off the baseline, or that takes no width: `\raise`, `\lower`,
   * `\raisebox`, `\rlap`, `\llap`, `\clap` and `\hbox to 0pt`. The cursor is after the name.
   */
  function placedBox(
    name: string,
    from: number,
    depth: number,
    inText: boolean,
  ): InkNode | undefined {
    if (depth >= maxDepth) return;
    let place: Pick<Extract<InkNode, { kind: "row" }>, "raise" | "lap"> | undefined;
    let body: InkNode | undefined;
    if (Object.hasOwn(laps, name)) {
      place = { lap: laps[name as keyof typeof laps] };
      body = boxText(depth);
    } else if (name === "hbox") {
      const width = zeroWidth.exec(source.slice(pos, end));
      if (!width) return;
      pos += width[0].length;
      const start = pos;
      const inner = skipBalanced("{", "}");
      const text = inner ? source.slice(inner.from, inner.to) : "";
      const left = /^\s*\\hss(?![A-Za-z])/u.test(text);
      const right = /\\hss\s*$/u.test(text);
      // Without glue at an end, or with more elsewhere, the text prints in another place.
      const glue = text.match(/\\hss(?![A-Za-z])/gu)?.length;
      if (!glue || glue !== Number(left) + Number(right)) return;
      place = { lap: !left ? "right" : right ? "center" : "left" };
      pos = start;
      body = textArg(depth);
    } else {
      const raise = lengthArgument(name);
      if (!raise) return;
      place = { raise: name === "lower" ? { ...raise, width: -raise.width } : raise };
      if (name === "raisebox") body = boxText(depth);
      else {
        // TeX takes only a box here.
        const box = /^\s*\\(hbox|[rl]lap|clap)(?![A-Za-z])/u.exec(source.slice(pos, end));
        if (!box || redefined(box[1]!)) return;
        const at = pos + box[0].indexOf("\\");
        pos += box[0].length;
        body =
          box[1] === "hbox" && bracedNext(pos)
            ? boxText(depth)
            : placedBox(box[1]!, at, depth + 1, true);
      }
    }
    if (!body) return;
    // In a formula a box keeps the text size, even in a script, and measures its lengths in it.
    const style = inText ? {} : { mathStyle: "text" as const };
    return scoped(
      { kind: "row", mathGroup: "roman", ...style, ...place, items: [body] },
      from,
      pos,
    );
  }

  // One TeX argument: a group, or a single token.
  function macroArgument(): MacroArgument | undefined {
    skipSpace();
    if (source[pos] === "{") {
      const part = skipBalanced("{", "}");
      return part && { ...part, bare: false };
    }
    const from = pos;
    const token = /^(?:\\(?:[a-zA-Z]+|[^\r\n])|[^\\{}^_$%&#~\s])/u.exec(source.slice(pos, end));
    if (!token) return;
    pos += token[0].length;
    return { from, to: pos, bare: true };
  }

  /** Draw the call of a project macro from its literal definition. */
  function expandMacro(
    name: string,
    macro: DocumentMathMacro,
    from: number,
    display: boolean,
  ): InkNode | undefined {
    const args: MacroArgument[] = [];
    let definition = withoutMathChoice(macro.written ?? macro.def);
    if (macro.delimiters) {
      skipSpace();
      const form = pairedDelimiterForm(macro.delimiters, source, pos);
      if (!form || form.end >= end) return;
      definition = form.def;
      pos = form.end;
    }
    while (args.length < macro.args) {
      // An optional argument changes which definition applies.
      if (macro.optional && !args.length) {
        skipSpace();
        if (source[pos] === "[") return;
      }
      const argument = macroArgument();
      if (!argument) return;
      args.push(argument);
    }
    if (macro.quantity) {
      const call = "\\" + name + source.slice(args[0]!.from - 1, pos);
      // siunitx rewrites an exponent. The literal template would print it as typed.
      if (
        unsupportedQuantity(call, macros ?? {}) ||
        /e/iu.test(source.slice(args[0]!.from, args[0]!.to))
      )
        return;
    }
    return expandDefinition(definition, args, from, display);
  }

  /** Draw a call that ends at the cursor as the text TeX replaces it with. */
  function expandDefinition(
    definition: string,
    args: readonly MacroArgument[],
    from: number,
    display: boolean,
  ): InkNode | undefined {
    const depth = (options?.expansion?.depth ?? 0) + 1;
    const budget = (budgets ??= options?.expansion?.budget ?? { characters: maxExpansion });
    if (depth > maxDepth) return;
    const expansion = expandMathMacro(definition, source, args, budget.characters);
    // A refused expansion is never retried larger, so one oversized call ends the formula's.
    budget.characters -= expansion ? expansion.text.length + 1 : Infinity;
    if (!expansion || budget.characters < 0) return;
    const call = { from, to: pos };
    const boundary = options?.onOverlayBoundary;
    const tree = parseMath(expansion.text, 0, expansion.text.length, scope, {
      expansion: {
        depth,
        budget,
        following: followingToken(source, pos, end, options?.expansion?.following),
      },
      display,
      ...(options?.colors ? { colors: options.colors } : {}),
      ...(options?.lengths ? { lengths: options.lengths } : {}),
      ...(options?.fontSizePt ? { fontSizePt: options.fontSizePt } : {}),
      ...(options?.overlay ? { overlay: options.overlay } : {}),
      ...(boundary
        ? {
            onOverlayBoundary(a: number, b: number) {
              const range = expansionRange(expansion, a, b) ?? call;
              boundary(range.from, range.to);
            },
          }
        : {}),
    });
    if (!tree) return;
    const node = projectMathExpansion(tree, expansion, call);
    // Braces around the whole definition make its operator an ordinary atom.
    const braced = /^\s*\{/u.test(definition);
    if (braced) limitPlacement.delete(node);
    else if (printsSeveralAtoms(tree)) severalAtoms.add(node);
    const open = openExpansions.get(tree);
    if (open) openExpansions.set(node, open);
    return args.length ? scoped(node, from, pos) : node;
  }

  const callGlyph = (from: number, text: string): Extract<InkNode, { kind: "symbol" }> => ({
    kind: "symbol",
    text,
    from,
    to: pos,
  });

  // Null when the shape is known but its argument cannot be read.
  // Calls whose generated parts have editing behavior of their own keep a dedicated
  // reader. Every other literal definition is expanded.
  function dedicatedCall(def: string, from: number, depth: number): InkNode | null | undefined {
    const glyph = (text: string) => callGlyph(from, text);
    // A styling wrapper can be transparent only if its entire body
    // is the argument. Generated operators and fences own no editable bytes.
    const operator = /^\\mathrm\{([A-Za-z]+)\}\(#1\)$/u.exec(def);
    if (operator) {
      skipSpace();
      const arg = group(depth + 1);
      if (!arg) return null;
      return scoped(
        {
          kind: "row",
          items: [{ ...glyph(operator[1]!), uprightOperator: true }, glyph("("), arg, glyph(")")],
        },
        from,
        pos,
      );
    }
    // The matrix cells belong to the invocation, even when its fences
    // and environment are supplied by the definition.
    const matrix =
      /^(?:\\left\s*([[(])\s*)?\\begin\{([pbBvV]?matrix)\}\s*#1\s*\\end\{\2\}(?:\s*\\right\s*([\])]))?$/u.exec(
        def,
      );
    if (matrix) {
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
      return result ? scoped(result, from, pos, "grid") : null;
    }
    const bbFence = /^\\mathbb\{([A-Z])\}(?:\\!)?\\left\s*([([])\s*#1\s*\\right\s*([\])])$/u.exec(
      def,
    );
    if (bbFence) {
      skipSpace();
      const operatorEnd = pos;
      const arg = group(depth + 1);
      if (!arg) return null;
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
  }

  function macroCall(
    name: string,
    macro: DocumentMathMacro,
    from: number,
    depth: number,
    display: boolean,
  ): InkNode | undefined {
    if (depth >= maxDepth) return;
    const saved = pos;
    if (macro.args === 1 && !macro.optional) {
      const result = dedicatedCall(macro.def.trim(), from, depth);
      // Reading the argument again would double the work at every level of nesting.
      if (result !== undefined) return result ?? undefined;
      pos = saved;
    }
    const result = expandMacro(name, macro, from, display);
    if (result || macro.args < 2 || macro.optional) return result;
    // Keep the surrounding formula. Consume the same arguments and show one chip.
    pos = saved;
    for (let index = 0; index < macro.args; index++) if (!macroArgument()) return;
    return { ...callGlyph(from, "\u2b1a"), chip: true };
  }

  // `\ref` and `\eqref` inside a formula print a number, which is never editable text.
  function referenceCall(name: string, from: number): InkNode | undefined {
    const saved = pos;
    if (source[pos] === "*") pos++;
    while (pos < end && source[pos] === " ") pos++;
    const argument = /^\{([^{}\\%]+)\}/u.exec(source.slice(pos, end));
    const number = argument && options?.referenceNumber?.(argument[1]!.trim());
    if (!argument || (!number && !options?.allowProtectedChips)) {
      pos = saved;
      return;
    }
    if (!number) options?.onProtectedChip?.("reference");
    pos += argument[0].length;
    const text = number || "?";
    return callGlyph(from, name === "eqref" ? "(" + text + ")" : text);
  }
  const readsReference = (name: string) =>
    !!options?.referenceNumber && (name === "ref" || name === "eqref") && !redefined(name);

  // Unknown math command in a mixed document: consume optional/braced arguments
  // and keep it protected inline so surrounding math and prose stay editable.
  function protectedCall(from: number): InkNode {
    for (;;) {
      const saved = pos;
      while (pos < end && /[ \t]/u.test(source[pos]!)) pos++;
      const part =
        source[pos] === "["
          ? skipBalanced("[", "]")
          : source[pos] === "{"
            ? skipBalanced("{", "}")
            : undefined;
      if (part) continue;
      pos = saved;
      break;
    }
    options?.onProtectedChip?.();
    return { ...callGlyph(from, "\u2b1a"), chip: true };
  }

  // Math whitespace before a script is not a separate base. Preserve
  // every offset, including the gap, when building the selection scope.
  function scriptPosition(at: number) {
    if (macros) while (at < end && /\s/u.test(source[at]!)) at++;
    return at < end && (source[at] === "_" || source[at] === "^") ? at : -1;
  }

  function atom(depth: number): InkNode | undefined {
    const from = pos;
    const node = readAtom(depth);
    // Arguments can have their own fields, nested commands, or a different
    // visual order (e.g. overset). Keep the caller's exact extent as well.
    if (source[from] !== "\\" || !node || node.kind === "symbol") return node;
    const own = selectionScopes.get(node)?.at(-1);
    return own?.from === from && own.to === pos ? node : scoped(node, from, pos);
  }

  function readAtom(depth: number): InkNode | undefined {
    const display = inDisplay;
    inDisplay = false;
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
      const written = source.slice(from + 1, pos);
      let name = macros ? aliasedCommand(written, macros) : written;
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
      // A project definition replaces a built-in command of the same name.
      const macro = macros && name && Object.hasOwn(macros, name) ? macros[name] : undefined;
      if (macro) {
        return macroCall(name, macro, from, depth, display);
      }
      // A definition we cannot read also replaces it. Never draw the original meaning.
      if (name && unread?.has(name))
        return options?.allowProtectedChips ? protectedCall(from) : undefined;
      const reader = scope?.physics.get(name);
      const call =
        reader && readPhysicsCall(reader, source, pos, end, options?.expansion?.following);
      if (call !== undefined) {
        if (!call) return;
        pos = call.end;
        const node = expandDefinition(call.definition, call.args, from, display);
        if (node || !options?.allowProtectedChips) return node;
        options.onProtectedChip?.();
        return { ...callGlyph(from, "\u2b1a"), chip: true };
      }
      if (macros && (name === "textsubscript" || name === "textsuperscript"))
        return textScript(name, depth);
      const alphabet = mathAlphabet(name);
      if (alphabet) {
        if (depth >= maxDepth) return;
        skipSpace();
        const item = argument(depth + 1);
        return item && { kind: "row", presentation: "alphabet", alphabet, items: [item] };
      }
      name = mathAlphabetCommand(name);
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
        // At the end of an expansion, the delimiter is the next character of the caller.
        if (!token) return options?.expansion && pos >= end ? undefined : glyph("");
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
        ("{},;: !|".includes(source[pos]!) || (macros && "&%$#_>\r\n\t".includes(source[pos]!)))
      ) {
        const typed = source[pos++]!;
        const ch = typed === ">" ? ":" : /\s/u.test(typed) ? " " : typed;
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
      if (macros && layoutOnly.has(name)) return glyph("");
      if (macros && name === "hfill") return { ...glyph(""), space: { width: 1, unit: "em" } };
      if (macros && name === "ensuremath") {
        if (depth >= maxDepth) return;
        skipSpace();
        return argument(depth + 1);
      }
      if (macros && name === "vspace") {
        if (source[pos] === "*") pos++;
        skipSpace();
        if (source[pos] === "[" && !skipBalanced("[", "]")) return;
        if (!skipBalanced("{", "}")) return;
        return glyph("");
      }
      if (macros && (name === "matrix" || name === "pmatrix" || name === "cases")) {
        skipSpace();
        if (source[pos] !== "{") return;
        pos++;
        const result = gridBody(depth, name, "}");
        return result && scoped(result, from, pos, "grid");
      }
      if (macros && (name === "label" || name === "tag" || name === "cline")) {
        skipSpace();
        if (name === "tag" && source[pos] === "*") pos++;
        skipSpace();
        if (!skipBalanced("{", "}")) return;
        return glyph("");
      }
      if (
        name === "hspace" ||
        name === "mspace" ||
        name === "mkern" ||
        name === "kern" ||
        (macros && (name === "hskip" || name === "mskip"))
      ) {
        // A null delimiter is drawn with no width. TeX uses this kern to cancel that width.
        if (macros && name === "kern" && !redefined("nulldelimiterspace")) {
          const cancel = /^\s*-\s*\\nulldelimiterspace(?![A-Za-z])/u.exec(source.slice(pos, end));
          if (cancel) {
            pos += cancel[0].length;
            return glyph("");
          }
        }
        const space = lengthArgument(name);
        return space && { ...glyph(""), space: spaceInFormula(space, name) };
      }
      if (macros && (placing.has(name) || (name === "hbox" && !bracedNext(pos)))) {
        const saved = pos;
        const box = placedBox(name, from, depth, false);
        // Only a call whose arguments are all in braces can become one protected chip below.
        if (box || !(name === "raisebox" || Object.hasOwn(laps, name))) return box;
        pos = saved;
      }
      if (
        name === "text" ||
        name === "mbox" ||
        name === "hbox" ||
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
        const alphabet = mathAlphabets[name];
        const stacked = name === "operatorname" && source[pos] === "*";
        if (stacked) pos++;
        skipSpace();
        const saved = pos;
        const braced = source[pos] === "{";
        let body = braced ? textArg(depth + 1) : undefined;
        if (!body) {
          // A math alphabet can also hold symbols, scripts and other math commands.
          if (depth >= maxDepth || (braced && !alphabet)) return;
          pos = saved;
          body = argument(depth + 1);
          if (!body) return;
          if (!alphabet || (name === "operatorname" && !braced)) return body;
        }
        const face = macros && textStyles[name];
        if (face) return fontRow(face, [body]);
        // A script does not shrink a box. Words are still drawn at the size of their script, but
        // parts that meet at fixed lengths have to keep the size those lengths were chosen for.
        if (macros && (name === "hbox" || name === "mbox") && placesBoxes(body))
          return { kind: "row", mathGroup: "roman", mathStyle: "text", items: [body] };
        const group = alphabet ?? (name === "text" || name === "mbox" ? "roman" : undefined);
        if (!group) return body;
        const result: InkNode = { kind: "row", mathGroup: group, items: [body] };
        if (name === "operatorname") {
          result.mathClass = "operator";
          operatorNames.set(result, { stacked });
        }
        return result;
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
        Object.hasOwn(mathClasses, name) ||
        name === "mathnormal" ||
        name === "mathit"
      ) {
        if (depth >= maxDepth) return;
        if (name === "smash" && source[pos] === "[") skipBalanced("[", "]");
        skipSpace();
        const item = argument(depth + 1);
        if (!item) return;
        if (name === "vphantom") return glyph("");
        if (name === "phantom" || name === "hphantom")
          return { ...glyph(""), space: { width: inkWidth(item), unit: "em" } };
        // `\mathopen{}` only changes spacing.
        if (macros && name !== "mathit" && item.kind === "run" && !item.text) return glyph("");
        if (Object.hasOwn(mathLaps, name))
          return { kind: "row", lap: mathLaps[name as keyof typeof mathLaps], items: [item] };
        if (Object.hasOwn(mathClasses, name)) {
          const mathClass = mathClasses[name as keyof typeof mathClasses];
          const made: InkNode = { kind: "row", mathClass, items: [item] };
          if (name === "mathop" && item.kind === "row") operatorNames.set(made, { stacked: true });
          return made;
        }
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
        name === "EuScript" ||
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
            name === "mathbb"
              ? "blackboard"
              : name === "mathfrak"
                ? "fraktur"
                : name === "mathscr"
                  ? "script"
                  : "calligraphic",
          items: [item],
        };
      }
      if (
        name === "boxed" ||
        name === "cancel" ||
        name === "slashed" ||
        name === "bcancel" ||
        name === "xcancel"
      ) {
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
      if (name === "sideset") return sideSet(depth);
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
        const color = colorArgument();
        if (!color) return;
        const body = group(depth + 1);
        if (!body) return;
        return { kind: "row", color, items: [body] };
      }
      if (
        (name === "medmath" || name === "mfrac" || name === "medop") &&
        scope?.packages.loaded.has("nccmath")
      ) {
        // nccmath rounds its medium-size display to a whole TeX point and raises it by .05em.
        const size = options?.fontSizePt ?? 10;
        const scale = Math.max(5, Math.round(size * (size > 11.5 ? 0.83 : 0.8))) / size;
        const first = operand(depth);
        if (!first) return;
        let body = first;
        if (name === "mfrac") {
          const bottom = operand(depth);
          if (!bottom) return;
          body = { kind: "frac", top: first, bottom };
        }
        const box: InkNode = {
          kind: "row",
          mathClass: name === "medop" ? "operator" : "ordinary",
          mathStyle: "display",
          scale,
          raise: { width: 0.05, unit: "em" },
          items: [body],
        };
        if (name === "medop") operatorNames.set(box, { stacked: true });
        return box;
      }
      if (/^ushortd?w?$/u.test(name) && scope?.packages.loaded.has("ushort")) {
        const body = operand(depth);
        if (!body) return;
        const ruleWidth = name.endsWith("w") ? "wide" : "short";
        const under = (item: InkNode): InkNode => ({
          kind: "row",
          presentation: "underline",
          ruleWidth,
          items: [item],
        });
        return under(name.startsWith("ushortd") ? under(body) : body);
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
          ...(/^u(?:nder|tilde)/u.test(name) ? { under: true } : {}),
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
        const stack: InkNode = {
          kind: "row",
          presentation: name === "underset" ? "underset" : "overset",
          annotation,
          items: [body],
        };
        // `\stackrel` makes a relation of any base. The other two keep the class of theirs.
        return name === "stackrel" ? { kind: "row", mathClass: "relation", items: [stack] } : stack;
      }
      const arrow = labelledArrows.get(name);
      if (arrow) {
        skipSpace();
        let below: InkNode | undefined;
        if (source[pos] === "[") {
          below = optionalRow(depth);
          if (!below) return;
        }
        const above = operand(depth);
        if (!above) return;
        const stack: InkNode = {
          kind: "script",
          placement: "stretch",
          base: glyph(arrow),
          ...(below ? { sub: below } : {}),
          sup: above,
        };
        return scoped({ kind: "row", mathClass: "relation", items: [stack] }, from, pos);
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
        const top = operand(depth);
        const bottom = top && operand(depth);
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
          index = optionalRow(depth);
          if (!index) return;
          skipSpace();
        }
        const body = source[pos] === "{" || !macros ? group(depth) : argument(depth + 1);
        if (body) return scoped({ kind: "root", body, ...(index ? { index } : {}) }, from, pos);
      } else if (name === "root") {
        skipSpace();
        const ofAt = source.indexOf("\\of", pos);
        if (ofAt > pos && ofAt < end) {
          const index = delimitedRow(depth, ofAt);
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
        let quantity: InkNode | undefined;
        if (source[pos] === "[") {
          quantity = optionalRow(depth);
          if (!quantity) return;
          skipSpace();
        }
        const first = group(depth);
        skipSpace();
        const second = name === "unitfrac" || name === "unitfracthree" ? group(depth) : undefined;
        if (first) {
          const body: InkNode = second ? { kind: "frac", top: first, bottom: second } : first;
          if (quantity) return { kind: "row", items: [quantity, glyph("\u2009"), body] };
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
      } else if (readsReference(name)) {
        return referenceCall(name, from);
      } else if (macros && name === "qedhere") {
        return { kind: "symbol", text: "\u25a1", from, to: pos };
      } else if (options?.allowProtectedChips && name) {
        return protectedCall(from);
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
    if (source[pos] === "{" || source[pos] === "\\") {
      inDisplay = false;
      const item = atom(depth);
      return item && openExpansions.has(item) ? undefined : item;
    }
    if (pos >= end || special.test(source[pos]!) || /\s/u.test(source[pos]!)) return;
    const from = pos;
    pos += source.codePointAt(pos)! > 0xffff ? 2 : 1;
    const item = run(source, from, pos, true);
    bareArguments.add(item);
    return item;
  }

  // TeX's own script takes one atom, so a call without braces gives it only the first.
  function scriptArgument(depth: number): InkNode | undefined {
    const bare = source[pos] === "\\";
    const item = argument(depth);
    return bare && item && severalAtoms.has(item) ? undefined : item;
  }

  type Scripts = Pick<Extract<InkNode, { kind: "script" }>, "sub" | "sup">;
  function scripts(depth: number, side = false): Scripts | undefined {
    const pair: Scripts = {};
    while (pos < end) {
      if (side && source[pos] === "'") {
        if (pair.sup) return;
        const from = pos;
        while (pos < end && source[pos] === "'") pos++;
        pair.sup = { kind: "symbol", text: "′".repeat(pos - from), from, to: pos };
      } else if (source[pos] === "_" || source[pos] === "^") {
        const slot = source[pos++] === "^" ? "sup" : "sub";
        if (pair[slot]) return;
        if (macros) skipSpace();
        const value = scriptArgument(depth);
        if (!value) return;
        pair[slot] = value;
      } else break;
      if (side) skipSpace();
      else {
        const next = scriptPosition(pos);
        if (next < 0) break;
        pos = next;
      }
    }
    return pair;
  }

  function sideArgument(depth: number) {
    skipSpace();
    if (source[pos] !== "{") return;
    pos++;
    skipSpace();
    const pair = scripts(depth, true);
    if (!pair || source[pos] !== "}") return;
    pos++;
    return pair;
  }

  // amsmath sets both side pairs on a display-style operator. The result
  // is itself an operator, so its following limits are a separate pair.
  function sideSet(depth: number): InkNode | undefined {
    if (depth >= maxDepth) return;
    const left = sideArgument(depth + 1);
    const right = left && sideArgument(depth + 1);
    if (!left || !right) return;
    skipSpace();
    let base = argument(depth + 1);
    if (!base) return;
    if (right.sub || right.sup) base = { kind: "script", placement: "side", base, ...right };
    if (left.sub || left.sup) base = { kind: "script", placement: "before", base, ...left };
    const result: InkNode = {
      kind: "row",
      mathClass: "operator",
      mathStyle: "display",
      items: [base],
    };
    limitPlacement.set(result, "auto");
    return result;
  }

  function row(depth: number, inCell?: string, inline = false): InkNode | undefined {
    const items: InkNode[] = [];
    // Keep the span consumed by the row parser. An atom's own selection
    // scope may be inside an extra pair of grouping braces.
    const spans =
      depth === 0 ||
      (inCell && (inCell.endsWith("matrix") || inCell.endsWith("cases") || inCell === "array"))
        ? new Map<InkNode, { from: number; to: number }>()
        : undefined;
    interface Level {
      /** The first item between this level's delimiters. */
      readonly first: number;
      readonly from: number;
      /** Where its contents start. */
      readonly body: number;
      readonly styles: number;
      infix?: { name: string; top: InkNode };
    }
    const outer: Level = { first: 0, from: pos, body: pos, styles: 0 };
    const fences: Level[] = [];
    // A style declaration applies until the next declaration or the end of
    // this group, alignment cell or automatic delimiter pair. Group only the
    // affected leaves so field coordinates and script ownership stay intact.
    const styles: {
      index: number;
      value?: (typeof mathStyles)[keyof typeof mathStyles];
      font?: MathFont;
      color?: string;
    }[] = [];
    function closeStyles(first: number) {
      if (styles.length === first) return;
      const changes = styles.splice(first);
      const offset = changes[0]!.index;
      const affected = items.splice(offset);
      let value: (typeof changes)[number]["value"];
      let font: MathFont | undefined;
      let color: string | undefined;
      for (const [i, change] of changes.entries()) {
        value = change.value ?? value;
        font = change.font ?? font;
        color = change.color ?? color;
        const until = changes[i + 1]?.index ?? offset + affected.length;
        const children = affected.slice(change.index - offset, until - offset);
        if (!children.length) continue;
        const inner = font ? [fontRow(font, children)] : children;
        if (value || color) {
          items.push({
            kind: "row",
            ...(value ? { mathStyle: value } : {}),
            ...(color ? { color } : {}),
            items: inner,
          });
        } else items.push(...inner);
      }
    }
    function collect(first: number): InkNode {
      const part = items.splice(first);
      return part.length === 1
        ? part[0]!
        : part.length
          ? { kind: "row", items: part }
          : run(source, pos, pos, true);
    }
    // Whether limits stack here: in the formula itself or in a cell of its alignment.
    function displayed(): boolean {
      const style = styles.findLast(({ value }) => value)?.value;
      if (style) return style === "display";
      return (
        !!options?.display &&
        (depth === 0 || (depth === 1 && !!inCell && displayAlignments.test(inCell)))
      );
    }
    // `a \over b` takes everything on both sides, up to the enclosing group,
    // cell or automatic delimiters.
    function closeLevel(level: Level) {
      closeStyles(level.styles);
      if (!level.infix) return;
      const { name, top } = level.infix;
      const bottom = collect(level.first);
      if (name === "over" || name === "choose") {
        const node: Extract<InkNode, { kind: "frac" }> = {
          kind: "frac",
          top,
          bottom,
          ...(name === "choose" ? { binom: true } : {}),
        };
        items.push(scoped(node, level.body, pos));
        return;
      }
      const stack: InkNode = { kind: "grid", env: "plain", rows: [[top], [bottom]] };
      const fence = name === "brace" ? ["{", "}"] : name === "brack" ? ["[", "]"] : undefined;
      const delimiter = (text: string): InkNode => ({
        kind: "symbol",
        text,
        from: level.body,
        to: pos,
      });
      const node: InkNode = fence
        ? {
            kind: "row",
            stretchFences: true,
            items: [delimiter(fence[0]!), stack, delimiter(fence[1]!)],
          }
        : stack;
      items.push(scoped(node, level.body, pos));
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
        (source[pos] === "&" ||
          rowBreak.test(source.slice(pos, pos + 4)) ||
          source.startsWith("\\end{", pos))
      )
        break;
      const command = source[pos] === "\\" ? source.slice(pos, end) : "";
      const word = /^\\([a-zA-Z]+)/u.exec(command)?.[1] ?? "";
      const declared = macros ? aliasedCommand(word, macros) : word;
      if (Object.hasOwn(mathStyles, declared) && !redefined(declared)) {
        styles.push({
          index: items.length,
          value: mathStyles[declared as keyof typeof mathStyles],
        });
        pos += word.length + 1;
        skipSpace();
        continue;
      }
      if (macros && declared === "color" && !redefined(declared)) {
        pos += word.length + 1;
        const color = colorArgument();
        if (!color) return;
        styles.push({ index: items.length, color });
        continue;
      }
      if (macros && fontDeclaration.test(declared) && !redefined(declared)) {
        styles.push({ index: items.length, font: declared as MathFont });
        pos += word.length + 1;
        skipSpace();
        continue;
      }
      // A line break outside an alignment prints nothing in a display. In an
      // expansion it could end a row of the caller, which this reader cannot do.
      if (macros && depth === 0 && !options?.expansion && command.startsWith("\\\\")) {
        const from = pos;
        pos += 2;
        if (source[pos] === "*") pos++;
        const gap = rowGap.exec(source.slice(pos, end));
        if (gap) pos += gap[0].length;
        items.push({ kind: "symbol", text: "", from, to: pos });
        continue;
      }
      if (macros && infixCommand.test(declared) && !redefined(declared)) {
        const level = fences.at(-1) ?? outer;
        // TeX rejects a second one at the same level as ambiguous.
        if (level.infix) return;
        closeStyles(level.styles);
        level.infix = { name: declared, top: collect(level.first) };
        pos += word.length + 1;
        skipSpace();
        continue;
      }
      const fence = (declared === "left" || declared === "right") && !redefined(declared);
      let baseStart = pos;
      let delimiter: InkNode | undefined;
      if (fence) {
        const fenceStart = pos;
        pos += word.length + 1;
        while (pos < end && /\s/u.test(source[pos]!)) pos++;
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
        if (declared === "left") {
          if (fences.length >= maxDepth) return;
          items.push(delimiter);
          fences.push({
            first: items.length,
            from: fenceStart,
            body: pos,
            styles: styles.length,
          });
          continue;
        }
        const start = fences.pop();
        if (start === undefined) return;
        const after = pos;
        pos = fenceStart;
        closeLevel(start);
        pos = after;
        baseStart = start.from;
        delimiter = scoped(
          {
            kind: "row",
            stretchFences: true,
            items: [...items.splice(start.first - 1), delimiter],
          },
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
        const pair = scripts(depth);
        if (!pair) return;
        items.push({ kind: "script", base: emptyBase, ...pair });
        continue;
      }
      if (!delimiter) inDisplay = displayed();
      const grouped = !delimiter && /^(?:\{|\\textcolor\{)/u.test(source.slice(pos, pos + 11));
      let base = delimiter ?? atom(depth);
      if (!base) return;
      const open = delimiter ? undefined : openExpansions.get(base);
      if (open) {
        openExpansions.delete(base);
        const level = fences.at(-1) ?? outer;
        const alone =
          items.length === level.first && styles.length === level.styles && !level.infix;
        if (open === "infix" && !alone) return;
        // The call must be the last thing in its group, cell or delimiters.
        skipSpace();
        if (
          pos < end &&
          !/^(?:\}|&|\\\\|\\(?:cr|end|right)(?![a-zA-Z]))/u.test(source.slice(pos, pos + 7)) &&
          !(inline && source[pos] === "$")
        )
          return;
        if (depth === 0 && level === outer) openEnd = open;
      }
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
      // Braces make one ordinary atom of their contents, as in `1{,}000` and `n{=}1`.
      if (grouped && !open && printsSign(base))
        base = { kind: "row", mathClass: "ordinary", items: [base] };
      // This is a standalone group in a row. The braces around a command's
      // argument are consumed by its reader and belong to that command.
      if (source[baseStart] === "{" && !delimiter) scoped(base, baseStart, pos);
      const modifier = /^\s*\\(limits|nolimits|displaylimits)(?![A-Za-z])\s*/u.exec(
        source.slice(pos, end),
      );
      const modified =
        modifier &&
        (modifier[1] === "limits" ? "stacked" : modifier[1] === "nolimits" ? "side" : "auto");
      if (modifier) pos += modifier[0].length;
      // A definition can end here, with the scripts after its call.
      if (modified && pos >= end) limitPlacement.set(base, modified);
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
            base.presentation === "vector" ||
            base.presentation === "alphabet") &&
          source[baseStart] === "\\"
        ) {
          base.mathGroup ??= source.startsWith("\\mathbf{", baseStart) ? "bold" : "argument";
          const own = selectionScopes.get(base)?.at(-1);
          items.push(
            own?.from === baseStart && own.to === pos ? base : scoped(base, baseStart, pos),
          );
          if (pos === end || special.test(source[pos]!))
            items.push({ kind: "run", math: true, from: pos, to: pos, text: "", exit: true });
        } else {
          if (structure) spans.set(base, { from: baseStart, to: pos });
          items.push(base);
        }
        continue;
      }
      const pair = scripts(depth);
      if (!pair) return;
      const script: Extract<InkNode, { kind: "script" }> = { kind: "script", base, ...pair };
      if (modified) script.placement = modified;
      else {
        const placement = scriptPlacement(base);
        // Only an operator drawn as one glyph can move its limits by itself.
        if (placement === "auto" && base.kind !== "symbol") {
          if (displayed()) script.placement = "stacked";
        } else if (placement) script.placement = placement;
      }
      // A script on a structure belongs to the same cell atom. Its
      // outer stop must come after the complete script argument.
      if (structure) spans.set(script, { from: baseStart, to: pos });
      items.push(scoped(script, baseStart, pos));
    }
    if (fences.length) return;
    if (options?.expansion && depth === 0) {
      // A declaration with nothing after it acts only on the caller's formula.
      if (styles.at(-1)?.index === items.length) return;
      if (outer.infix) openEnd = "infix";
      else if (styles.some((style) => style.font || style.color)) openEnd ??= "declaration";
    }
    closeLevel(outer);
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
      return { kind: "row", items: rowItems };
    }
    if (!items.length) return run(source, pos, pos, true);
    return items.length === 1 ? items[0] : { kind: "row", items };
  }

  const result = row(0);
  if (pos !== end || !result) return;
  if (openEnd) openExpansions.set(result, openEnd);
  return result;
}

/** Plain TeX's number for a display: a group, a box or the bare characters before its end. */
const equationTag =
  /(?<!\\)\\l?eqno(?![A-Za-z])\s*(?:\{\s*([A-Za-z0-9()*.+\- ]+)\}|\\(?:hbox|mbox|text|rm)\s*\{([A-Za-z0-9()*.+\- ]+)\}|([A-Za-z0-9()*.+-]+))\s*$/u;

/** Unsupported formulas stay in the surrounding literal text, delimiters included. */
export function parseLine(
  source: string,
  scope?: DocumentMath,
  inline?: ParseMathOptions,
): InkNode {
  const macros = scope?.macros;
  const options = { ...inline, display: true };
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
    const math = parseMath(source, innerStart, trimmedEnd, scope ?? emptyMath, options);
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
      scope,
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
      const math = parseMath(source, bodyStart, bodyEnd, scope, options);
      if (math) return { kind: "row", items: [math] };
    }
    return { kind: "row", items: [run(source, 0, source.length, false)] };
  }
  if (macros && source.startsWith("$$", first) && source.endsWith("$$", end) && end > first + 4) {
    const body = source.slice(first + 2, end - 2);
    // Mask only for locating a tag. Parse the original bytes so comments,
    // escaped percent signs, and edit offsets survive unchanged.
    const suffix = body.includes("eqno") ? equationTag.exec(maskLatexSource(body)) : null;
    const command = suffix?.[0].startsWith("\\leqno") ? "leqno" : "eqno";
    const tag =
      suffix && !Object.hasOwn(macros, command) && !scope?.unsupported.has(command) ? suffix : null;
    const math = parseMath(
      source,
      first + 2,
      tag ? first + 2 + tag.index : end - 2,
      scope,
      options,
    );
    if (math)
      return {
        kind: "row",
        items: [math],
        ...(tag ? { equationNumber: (tag[1] ?? tag[2] ?? tag[3])!.trim() } : {}),
      };
    return { kind: "row", items: [run(source, 0, source.length, false)] };
  }
  const brackets = source.startsWith("\\[", first);
  const aligned = /^\\begin\{(?:align|alignat|flalign|eqnarray|gather|multline)\*?\}/u.test(
    source.slice(first, first + 24),
  );
  if (brackets || aligned) {
    if (brackets && source.endsWith("\\]", end)) {
      const math = parseMath(source, first + 2, end - 2, scope, options);
      if (math) return { kind: "row", items: [math] };
    } else if (!brackets) {
      const grid = parseMath(source, first, end, scope, options);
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
      const math = parseMath(source, start, at, scope, close === "$$" ? options : inline);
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
