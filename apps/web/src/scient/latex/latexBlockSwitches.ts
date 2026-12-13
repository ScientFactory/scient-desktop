import type { JSONContent } from "@tiptap/core";
import { latexSourceArgument } from "./latexSourceSyntax";

/**
 * Bare declarations and spacing commands standing at block level: `\footnotesize`,
 * `\raggedright`, `\vspace{-1ex}`, `\setlength{\parindent}{0pt}`. Visual keeps them in place as
 * small protected pieces and lets the content after them stay editable. They are never
 * rewritten, moved or evaluated.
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
};

/** Commands that do nothing visible on their own; a run of only these is not a switch. */
const NEUTRAL = new Set(["par", "noindent", "indent", "leavevmode"]);

const DIMENSION =
  /^[\t ]*(?:-?(?:\d+(?:\.\d*)?|\.\d+)[\t ]*(?:pt|em|ex|cm|mm|in|bp|pc|sp|dd|cc)|\\(?:baselineskip|parskip|parindent|medskipamount|bigskipamount|smallskipamount))(?:[\t ]+(?:plus|minus)[\t ]*-?(?:\d+(?:\.\d*)?|\.\d+)[\t ]*(?:pt|em|ex|cm|mm|in|fil{1,3}))*/u;

/**
 * The end of a run of block-level switches at the start of `source`, or null. Arguments are
 * the balanced groups each command takes; a command with an unexpected form ends the run.
 */
export function latexBlockSwitchEnd(source: string): number | null {
  let at = 0;
  let end = 0;
  let visible = false;
  for (let count = 0; count < 32; count++) {
    const trivia = /^(?:\s|%[^\r\n]*(?:\r?\n|$))*/u.exec(source.slice(at))![0];
    // A blank line ends the run: what follows is the next paragraph.
    if (count > 0 && /\r?\n[\t ]*(?:%[^\r\n]*)?\r?\n/u.test(trivia)) break;
    const next = at + trivia.length;
    const command = /^\\([A-Za-z]+)(?![A-Za-z@])(\*)?/u.exec(source.slice(next));
    if (!command) break;
    const name = command[1]!;
    let cursor = next + command[0].length;
    if (name === "vskip" || name === "hskip") {
      const dimension = DIMENSION.exec(source.slice(cursor));
      if (!dimension) break;
      cursor += dimension[0].length;
    } else {
      const count = ARGUMENTS[name];
      if (count === undefined) break;
      if (command[2] && !["vspace", "hspace"].includes(name)) break;
      if (name === "color") {
        const option = latexSourceArgument(source, cursor, "[", "]");
        if (option && !/[\r\n]/u.test(source.slice(cursor, option.end))) cursor = option.end;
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
    }
    at = cursor;
    end = cursor;
    if (!NEUTRAL.has(name)) visible = true;
  }
  return visible && end > 0 ? end : null;
}

export function latexBlockSwitchNode(source: string): JSONContent {
  return { type: "latexRichPreview", attrs: { kind: "switch", raw: source, editable: true } };
}

export function isLatexBlockSwitch(node: JSONContent): boolean {
  return node.type === "latexRichPreview" && node.attrs?.kind === "switch";
}
