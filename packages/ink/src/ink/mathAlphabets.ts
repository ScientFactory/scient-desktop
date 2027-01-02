import type { InkNode, MathAlphabet } from "@scientfactory/scientex/display";

type LetterClass = "latin" | "greek" | "capital" | "digit" | "sign";
interface LetterFace {
  readonly family: string;
  readonly bold?: true;
  readonly italic?: true;
}
export type Alphabet = Partial<Record<LetterClass, LetterFace>>;

/** What kind of letter a math alphabet can restyle a character as. */
export function letterClass(token: string): LetterClass | undefined {
  if (/^[a-zA-Z]$/u.test(token)) return "latin";
  if (/^\d+(?:\.\d+)?$/u.test(token)) return "digit";
  if (/^[α-ωϵϑϕϖϱϰ]$/u.test(token)) return "greek";
  if (/^[Α-Ω]$/u.test(token)) return "capital";
  return /^[∂∇]$/u.test(token) ? "sign" : undefined;
}

// The bundled AMS face has capitals only. Unicode also supplies lowercase
// letters, the digits and five italic double-struck letters.
const doubleStruck = { family: "KaTeX_AMS,'Latin Modern Math',math" };
const doubleStruckItalic = { family: "'Latin Modern Math',math" };
const upright = { family: "KaTeX_Main,'Latin Modern Math',math" };
const italic = { family: "KaTeX_Math,'Latin Modern Math',math", italic: true } as const;
const sans = { family: "KaTeX_SansSerif,sans-serif" };
const bold = { ...upright, bold: true } as const;
const boldItalic = { ...italic, bold: true } as const;
const boldSans = { ...sans, bold: true } as const;
const boldScript = { family: "KaTeX_Caligraphic,KaTeX_Main,serif", bold: true } as const;
const slantedSans = { ...sans, italic: true } as const;
const slantedBoldSans = { ...boldSans, italic: true } as const;
const mono = { family: "KaTeX_Typewriter,monospace" };
/** The letters each alphabet has. Any other character prints as it would outside it. */
const alphabets: Readonly<Record<MathAlphabet, Alphabet>> = {
  bb: { latin: doubleStruck, digit: doubleStruck },
  bbit: { latin: doubleStruckItalic },
  up: { latin: upright, greek: upright, capital: upright, digit: upright },
  it: { latin: italic, greek: italic, capital: italic },
  bf: { latin: bold, greek: boldItalic, capital: bold, digit: bold, sign: bold },
  bfup: { latin: bold, greek: bold, capital: bold, digit: bold, sign: bold },
  bfit: { latin: boldItalic, greek: boldItalic, capital: boldItalic, sign: bold },
  sf: { latin: sans, digit: sans },
  sfit: { latin: slantedSans },
  bfsf: { latin: boldSans, greek: boldSans, capital: boldSans, digit: boldSans, sign: bold },
  bfsfit: {
    latin: slantedBoldSans,
    greek: slantedBoldSans,
    capital: slantedBoldSans,
    sign: bold,
  },
  tt: { latin: mono, digit: mono },
  bfscr: { latin: boldScript },
  bfcal: { latin: boldScript },
  bffrak: { latin: { family: "KaTeX_Fraktur,KaTeX_Main,serif", bold: true } },
};

/** The alphabets around the contents of a node. An inner one leaves the rest to an outer one. */
export function alphabetWithin(
  node: Extract<InkNode, { kind: "row" }>,
  outer: Alphabet | undefined,
): Alphabet | undefined {
  if (node.alphabet) return { ...outer, ...alphabets[node.alphabet] };
  const ownFace =
    (node.mathGroup && node.mathGroup !== "argument") ||
    node.presentation === "blackboard" ||
    node.presentation === "calligraphic" ||
    node.presentation === "fraktur" ||
    node.presentation === "script";
  return ownFace ? undefined : outer;
}

export function applyFace(atom: MathMLElement, face: LetterFace) {
  if (face === doubleStruck) {
    atom.textContent = atom.textContent.replace(/[a-z0-9]/gu, (c) =>
      String.fromCodePoint(c >= "a" ? 0x1d552 + c.charCodeAt(0) - 97 : 0x1d7d8 + Number(c)),
    );
  } else if (face === doubleStruckItalic) {
    const index = "Ddeij".indexOf(atom.textContent);
    if (index < 0) return;
    atom.textContent = String.fromCodePoint(0x2145 + index);
  }
  atom.style.textTransform = "none";
  atom.style.fontFamily = face.family;
  atom.style.fontStyle = face.italic ? "italic" : "normal";
  // Without a weight of its own, the letter keeps that of a surrounding \bm.
  if (face.bold) atom.style.fontWeight = "bold";
}
