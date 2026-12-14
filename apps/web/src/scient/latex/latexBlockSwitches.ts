import type { JSONContent } from "@tiptap/core";
import type { LatexBodyDefinition } from "./latexDocumentMacros";
import type { LatexDocumentNames } from "./latexDocumentRedefinitions";
import { latexSourceArgument, latexSpacesEnd, latexWithoutComments } from "./latexSourceSyntax";

/**
 * Bare declarations, spacing and counter commands standing at block level: `\footnotesize`,
 * `\raggedright`, `\vspace{-1ex}`, `\setlength{\parindent}{0pt}`, `\setcounter{page}{3}`.
 * Visual keeps them in place as small protected pieces and lets the content after them stay
 * editable. They are never rewritten, moved or evaluated.
 */
const ARGUMENTS: Readonly<Record<string, number>> = {
  tiny: 0,
  scriptsize: 0,
  footnotesize: 0,
  small: 0,
  normalsize: 0,
  large: 0,
  Large: 0,
  LARGE: 0,
  huge: 0,
  Huge: 0,
  bfseries: 0,
  mdseries: 0,
  itshape: 0,
  upshape: 0,
  slshape: 0,
  scshape: 0,
  normalfont: 0,
  rmfamily: 0,
  sffamily: 0,
  ttfamily: 0,
  bf: 0,
  it: 0,
  rm: 0,
  sf: 0,
  tt: 0,
  sc: 0,
  sl: 0,
  em: 0,
  centering: 0,
  raggedright: 0,
  raggedleft: 0,
  RaggedRight: 0,
  RaggedLeft: 0,
  Centering: 0,
  justifying: 0,
  singlespacing: 0,
  onehalfspacing: 0,
  doublespacing: 0,
  frenchspacing: 0,
  nonfrenchspacing: 0,
  sloppy: 0,
  fussy: 0,
  normalcolor: 0,
  selectfont: 0,
  raggedbottom: 0,
  flushbottom: 0,
  smallskip: 0,
  medskip: 0,
  bigskip: 0,
  vfill: 0,
  hfill: 0,
  par: 0,
  noindent: 0,
  indent: 0,
  leavevmode: 0,
  linespread: 1,
  setstretch: 1,
  color: 1,
  pagestyle: 1,
  thispagestyle: 1,
  vspace: 1,
  hspace: 1,
  addvspace: 1,
  fontsize: 2,
  setlength: 2,
  addtolength: 2,
  // Commands that print nothing where they stand.
  linenumbers: 0,
  nolinenumbers: 0,
  FloatBarrier: 0,
  nobreak: 0,
  goodbreak: 0,
  smallbreak: 0,
  medbreak: 0,
  bigbreak: 0,
  phantomsection: 0,
  allowdisplaybreaks: 0,
  frontmatter: 0,
  mainmatter: 0,
  backmatter: 0,
  selectlanguage: 1,
  hypersetup: 1,
  nocite: 1,
  pdfbookmark: 2,
  definecolor: 3,
  setcounter: 2,
  addtocounter: 2,
  stepcounter: 1,
  refstepcounter: 1,
};

/** Commands that read an optional `[…]` argument first; lineno's is the starting line number. */
const OPTIONAL = new Set([
  "color",
  "definecolor",
  "pdfbookmark",
  "allowdisplaybreaks",
  "linenumbers",
]);

/** Commands that do nothing visible on their own; a run of only these is not a switch. */
const NEUTRAL = new Set(["par", "noindent", "indent", "leavevmode"]);

const GLUE_NUMBER = /^[+-]?[\t ]*(?:\d+(?:\.\d*)?|\.\d+)[\t ]*/u;

const GLUE_UNIT = /^(?:true[\t ]*)?(?:pt|em|ex|cm|mm|in|bp|pc|sp|dd|cc)(?![A-Za-z])/iu;

const GLUE_REGISTER =
  /^\\(?:baselineskip|parskip|parindent|medskipamount|bigskipamount|smallskipamount)(?![A-Za-z@])/u;

/**
 * The length of the glue after `\vskip` or `\hskip`: a dimension, then `plus` and `minus` parts
 * as TeX reads them, across spaces, comments and one line break and in either case. A keyword TeX would
 * start reading that does not end in a supported part is uncertain, so the skip stays source.
 */
function glueEnd(source: string, from: number): number | null {
  const dimension = (at: number, stretch: boolean): number | null => {
    const start = latexSpacesEnd(source, at);
    const register = GLUE_REGISTER.exec(source.slice(start));
    if (register) return start + register[0].length;
    const number = GLUE_NUMBER.exec(source.slice(start));
    if (!number) return null;
    const unitAt = start + number[0].length;
    const fill = stretch ? /^fil(?:l{1,2})?(?![A-Za-z])/iu.exec(source.slice(unitAt)) : null;
    // TeX reads further letters l of a fill unit across spaces.
    if (fill)
      return /^l/iu.test(source.slice(latexSpacesEnd(source, unitAt + fill[0].length)))
        ? null
        : unitAt + fill[0].length;
    const unit = GLUE_UNIT.exec(source.slice(unitAt));
    return unit ? unitAt + unit[0].length : null;
  };
  let at = dimension(from, false);
  if (at === null) return null;
  for (const keyword of ["plus", "minus"]) {
    const start = latexSpacesEnd(source, at);
    if (source.slice(start, start + keyword.length).toLowerCase() !== keyword) continue;
    const end = dimension(start + keyword.length, true);
    if (end === null) return null;
    at = end;
  }
  const rest = source.slice(latexSpacesEnd(source, at));
  return /^(?:plus|minus)/iu.test(rest) ? null : at;
}

// Names the document defines itself, anywhere in it, with the definition when every one of
// them reads the same: their meaning is the document's, never a built-in reader's.
let documentDefined: ReadonlyMap<string, LatexBodyDefinition | null> = new Map();

/**
 * Runs `read` with the commands the document defines itself. A nested run, such as checking
 * one block of the same document, adds its names to the document's.
 */
export function withLatexDocumentDefinitions<T>(
  definitions: ReadonlyMap<string, LatexBodyDefinition | null>,
  read: () => T,
  names: LatexDocumentNames | null = null,
): T {
  const previous = documentDefined;
  documentDefined = previous.size ? new Map([...definitions, ...previous]) : definitions;
  // A nested run reads part of the same document: the whole document's meanings stand.
  try {
    return withUpdatedLatexDocumentNames(documentNames ?? names, read);
  } finally {
    documentDefined = previous;
  }
}

let documentNames: LatexDocumentNames | null = null;

/** A full re-open after an edit needs the new body's offsets, even during a reading. */
export function withUpdatedLatexDocumentNames<T>(
  names: LatexDocumentNames | null,
  read: () => T,
): T {
  const previous = documentNames;
  documentNames = names;
  try {
    return read();
  } finally {
    documentNames = previous;
  }
}

/** The meanings of the names the document being read defines, by place. */
export function latexDocumentNamesInForce(): LatexDocumentNames | null {
  return documentNames;
}

/** Whether the document being read defines `name` itself, in its preamble or body. */
export function latexDocumentDefines(name: string): boolean {
  return documentDefined.has(name);
}

/** The document's one reading of its own `name`, or null when it is unknown or differs. */
export function latexDocumentDefinition(name: string): LatexBodyDefinition | null {
  return documentDefined.get(name) ?? null;
}

/**
 * The end of a run of block-level switches at the start of `source`, or null. Arguments are
 * the balanced groups each command takes; a command with an unexpected form ends the run.
 */
export function latexBlockSwitchEnd(source: string): number | null {
  return latexBlockSwitchRun(source)?.end ?? null;
}

const COUNTER_COMMANDS = new Set(["setcounter", "addtocounter", "stepcounter", "refstepcounter"]);

/**
 * A leading run that declares more than counter changes, or null. Counter changes before a
 * definition stay with it, as one piece.
 */
export function latexDeclarationSwitchEnd(source: string): number | null {
  const run = latexBlockSwitchRun(source);
  return run?.commands.some((name) => !COUNTER_COMMANDS.has(name)) ? run.end : null;
}

/** The run's end and the commands in it, in order; arguments and comments are not read. */
export function latexBlockSwitchRun(
  source: string,
): { readonly end: number; readonly commands: readonly string[] } | null {
  let at = 0;
  let end = 0;
  let visible = false;
  const commands: string[] = [];
  for (let count = 0; count < 32; count++) {
    const trivia = /^(?:\s|%[^\r\n]*(?:\r?\n|$))*/u.exec(source.slice(at))![0];
    // A blank line ends the run: what follows is the next paragraph.
    if (count > 0 && /\r?\n[\t ]*(?:%[^\r\n]*)?\r?\n/u.test(trivia)) break;
    const next = at + trivia.length;
    const command = /^\\([A-Za-z]+)(?![A-Za-z@])(\*)?/u.exec(source.slice(next));
    if (!command) break;
    const name = command[1]!;
    if (documentDefined.has(name)) break;
    let cursor = next + command[0].length;
    if (name === "vskip" || name === "hskip") {
      const glue = glueEnd(source, cursor);
      // A skip TeX may read further than Visual can tell keeps the whole block as source.
      if (glue === null) return null;
      cursor = glue;
    } else {
      const count = ARGUMENTS[name];
      if (count === undefined) break;
      if (command[2] && !["vspace", "hspace", "linenumbers"].includes(name)) break;
      if (OPTIONAL.has(name)) {
        // The star and the option are read as \@ifstar and \@ifnextchar do: TeX's next
        // token, past spaces, comments and one line end, never past a blank line.
        if (name === "linenumbers" && !command[2]) {
          const star = latexSpacesEnd(source, cursor);
          if (source[star] === "*") cursor = star + 1;
        }
        const next = latexSpacesEnd(source, cursor);
        if (source[next] === "[") {
          const option = latexSourceArgument(source, next, "[", "]");
          // An option TeX would read but Visual cannot bound leaves the run unknown.
          if (!option || /\r?\n[\t ]*\r?\n/u.test(source.slice(next, option.end))) return null;
          cursor = option.end;
        }
      }
      let valid = true;
      for (let index = 0; index < count; index++) {
        // \setlength\parindent{0pt} names its register without braces.
        const register =
          index === 0 && (name === "setlength" || name === "addtolength")
            ? /^[\t ]*\\[A-Za-z@]+/u.exec(source.slice(cursor))
            : null;
        if (register) {
          cursor += register[0].length;
          continue;
        }
        const argument = latexSourceArgument(source, cursor);
        if (!argument || /\r?\n[\t ]*\r?\n/u.test(source.slice(cursor, argument.end))) {
          valid = false;
          break;
        }
        cursor = argument.end;
      }
      if (!valid) break;
      // An empty group only ends the command name; it belongs to the switch, not to the text.
      if (ARGUMENTS[name] === 0 && source.startsWith("{}", cursor)) cursor += 2;
    }
    at = cursor;
    end = cursor;
    commands.push(name);
    if (!NEUTRAL.has(name)) visible = true;
  }
  return visible && end > 0 ? { end, commands } : null;
}

/** Commands that set what a declaration group shows: size, weight, shape, alignment, color. */
const STYLE = new Set([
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
  "fontsize",
  "selectfont",
  "bfseries",
  "mdseries",
  "itshape",
  "upshape",
  "slshape",
  "scshape",
  "normalfont",
  "rmfamily",
  "sffamily",
  "ttfamily",
  "bf",
  "it",
  "rm",
  "sf",
  "tt",
  "sc",
  "sl",
  "em",
  "centering",
  "raggedright",
  "raggedleft",
  "RaggedRight",
  "RaggedLeft",
  "Centering",
  "justifying",
  "color",
  "normalcolor",
  "setlength",
  "addtolength",
]);

/**
 * The end of a leading style switch that a later paragraph in `source` declares again, or null.
 * Shown as a group to the end, its style would also cover text after `\raggedright`; past
 * that point what applies is uncertain, so the switch stays a piece and the text is unstyled.
 * A paragraph starts after a blank line or an explicit `\par`.
 */
export function latexRedeclaredSwitchEnd(source: string): number | null {
  const run = latexBlockSwitchRun(source);
  if (!run?.commands.some((name) => STYLE.has(name))) return null;
  for (const blank of latexWithoutComments(source).matchAll(
    /(?:\r?\n[\t ]*\r?\n|\\par(?![A-Za-z@]))\s*/gu,
  )) {
    const later = latexBlockSwitchRun(source.slice(blank.index + blank[0].length));
    if (later?.commands.some((name) => STYLE.has(name))) return run.end;
  }
  return null;
}

export function latexBlockSwitchNode(source: string): JSONContent {
  return { type: "latexRichPreview", attrs: { kind: "switch", raw: source, editable: true } };
}

export function isLatexBlockSwitch(node: JSONContent): boolean {
  return node.type === "latexRichPreview" && node.attrs?.kind === "switch";
}
