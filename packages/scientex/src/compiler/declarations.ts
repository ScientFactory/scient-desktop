import { latexDocumentDefinition, latexDocumentDefines } from "../latexBlockSwitches";
import { maskLatexSource, latexSourceArgument } from "../latexSourceSyntax";
import { latexOwnCommandMayChangeState } from "../latexDocumentOwnCommands";
import { type LatexVisualSetup } from "./model";
import { documentDefines } from "./inline";
import { preambleLiteralDefinitions, calledNames, inertReplacement } from "./macros";
import { withoutVisualComments, matchingEnvironmentEnd } from "./syntax";
import { TEXT_SYMBOLS } from "./tokens";
import { type LatexDocumentNames } from "../latexDocumentRedefinitions";
import { builtInReading } from "./boundaries";
import { type LatexBodyDefinition } from "../latexDocumentMacros";
import { latexPreambleDefinedNames } from "../latexCommandSignatures";

const DEFINED_NAME =
  /\\(?:(?:renew|provide|new)command|DeclareRobustCommand|[gex]?def|let)\*?\s*\{?\s*\\[A-Za-z@]+/gu;

/**
 * Whether `source` calls a command the document defines that may step or set a counter, change
 * a label or open a condition, followed through the document's own definitions.
 */
export function callsStatefulOwnCommand(source: string, setup: LatexVisualSetup): boolean {
  const definitionOf = (name: string) => {
    if (!documentDefines(name, setup)) return undefined;
    const definition =
      latexDocumentDefinition(name) ??
      (latexDocumentDefines(name) ? null : preambleLiteralDefinitions(setup).get(name));
    if (definition) return definition;
    // A math operator only prints its name.
    const operator = new RegExp(
      `\\\\DeclareMathOperator\\*?\\s*\\{?\\s*\\\\${name}(?![A-Za-z@])`,
      "u",
    );
    return operator.test(setup.math.packages.preamble) ? { body: "" } : null;
  };
  // Naming a command in a definition does not run it.
  const calls = maskLatexSource(source, { literals: true }).replace(DEFINED_NAME, "");
  return [...calls.matchAll(/\\([A-Za-z@]+)/gu)].some((call) =>
    latexOwnCommandMayChangeState(call[1]!, definitionOf),
  );
}

// TeX skips an inactive branch by tokens, irrespective of brace depth. A stray
// opening group around an otherwise complete environment can swallow the rest
// of the document. Keep that branch as source. Only recover at a standalone
// terminator with one literal environment and no other executable material.
export function isolatedConditionalEnd(source: string, own: ReadonlySet<string>): number | null {
  const start = /^\\(if[A-Za-z]+)(?![A-Za-z@])/u.exec(source);
  if (
    !start ||
    /^(?:iff|iftrue|ifcase|ifnum|ifdim|ifcat|ifx|ifdefined|ifcsname)$/u.test(start[1]!) ||
    own.has(start[1]!) ||
    own.has("fi")
  )
    return null;
  const end = /^\\fi[\t ]*(?=%|\r?$)/mu.exec(source);
  if (!end) return null;
  const branch = withoutVisualComments(source.slice(start[0].length, end.index));
  const match = /^\s*\{\s*\\begin\{([A-Za-z]+)\}([^{}]*)\\end\{\1\}\s*$/u.exec(branch);
  if (!match || match[1] === "document" || own.has(match[1]!)) return null;
  const text = match[2]!;
  if (/[#$&^_]/u.test(text) || /\\(?![A-Za-z]+| )/u.test(text)) return null;
  for (const name of calledNames(text))
    if (!name || (name !== " " && (!Object.hasOwn(TEXT_SYMBOLS, name) || own.has(name))))
      return null;
  return end.index + end[0].length;
}

// Names Visual reads only for how its own drawing looks or is numbered: printed counters,
// fixed names, list labels, running heads, page styles, bookmark levels, page breaks,
// lengths and fonts.
// Redefining one changes no reading of later source.
export const PRESENTATION_NAMES =
  /^(?:the[A-Za-z]+|p@[A-Za-z]+|[A-Za-z]+name|label(?:enum|item)[iv]+|(?:part|chapter|section|subsection|subsubsection)mark|[A-Za-z]*(?:font|stretch|sep|skip|width|height|default)|ps@[A-Za-z]+|toclevel@[A-Za-z]+|@(?:odd|even)(?:head|foot)|@mkboth|clearpage|cleardoublepage|newpage)$/u;

// Names whose own words say they count, define, measure or read.
const STATE_WORDS =
  /counter|def|let|global|code|advance|multiply|divide|length|skip|box|toks|csname|expandafter|input|write|group|after/iu;

/** Whether a copy of `original` changes nothing when called: no reader draws it, nor does it change state. */
export function quietOriginal(original: string, names: LatexDocumentNames): boolean {
  return !builtInReading(original) && !STATE_WORDS.test(original) && !names.changesState(original);
}

// A line that starts a run of body definitions or counter changes.
export const BODY_STATEMENT_LINE =
  /(?:^|\n)([\t ]*)(?=(?:\\(?:long|protected)\s*)*\\(?:newenvironment|newcommand|renewcommand|providecommand|DeclareRobustCommand|DeclareMathOperator|def|gdef|edef|let|setcounter|addtocounter|stepcounter|refstepcounter|makeatletter)(?![A-Za-z@]))/gu;

/** The meaning `\let` gives a name: a copy of a body definition, nothing, or the command. */
export function copiedDefinition(
  name: string,
  copies: string,
  commands: ReadonlyMap<string, LatexBodyDefinition | null>,
): LatexBodyDefinition {
  const original = commands.get(copies);
  return original
    ? { ...original, name }
    : { name, args: 0, body: copies === "relax" ? "" : `\\${copies}` };
}

const BOXES =
  "raisebox|mbox|makebox|fbox|framebox|parbox|textcolor|colorbox|fcolorbox|includegraphics|scalebox|resizebox|rotatebox";

const BOX_COMMAND = new RegExp(String.raw`^\\(?:${BOXES})\*?(?![A-Za-z@])`, "u");

// The built-ins a bounded replacement may call: boxes, pictures and what draws inside them.
const BOUNDED_CALLS = new Set([
  ...BOXES.split("|"),
  ..."begin end tikzpicture endtikzpicture pgfpicture endpgfpicture draw node fill filldraw path coordinate".split(
    " ",
  ),
]);

/**
 * Whether a replacement is only pictures, boxes and brace groups, TeX groups that end at the
 * call, calling only built-ins no definition in the document has changed.
 */
export function boundedReplacement(
  body: string,
  setup: LatexVisualSetup,
  commands: ReadonlyMap<string, LatexBodyDefinition | null>,
): boolean {
  const defined = latexPreambleDefinedNames(setup.math.packages.preamble);
  const builtIn = (name: string | null) =>
    name !== null && BOUNDED_CALLS.has(name) && !commands.has(name) && !defined.has(name);
  if (!calledNames(body).every(builtIn)) return false;
  const masked = maskLatexSource(body);
  for (let at = 0; ;) {
    at += /^\s*/u.exec(masked.slice(at))![0].length;
    if (at >= masked.length) return true;
    const rest = masked.slice(at);
    if (/^\\begin\{(?:tikzpicture|pgfpicture)\}/u.test(rest)) {
      const end = matchingEnvironmentEnd(masked, at);
      if (end === null) return false;
      at = end;
    } else if (rest[0] === "{") {
      const group = latexSourceArgument(masked, at);
      if (!group) return false;
      at = group.end;
    } else {
      const box = BOX_COMMAND.exec(rest);
      if (!box) return false;
      at += box[0].length;
      for (
        let argument = latexSourceArgument(masked, at, "[", "]") ?? latexSourceArgument(masked, at);
        argument;
        argument = latexSourceArgument(masked, at, "[", "]") ?? latexSourceArgument(masked, at)
      )
        at = argument.end;
    }
  }
}

// An input the project did not expand may call any name.
const UNREAD_INPUT =
  /^(?:(?:sub)?(?:input|include|import)(?:from)?|subfile(?:include)?|InputIfFileExists|@@?input|@iinput)$/u;

const mayCallAny = (name: string | null) => name === null || UNREAD_INPUT.test(name);

/** How many groups and environments are open at `to` in comment-masked source. */
export function groupDepth(masked: string, to: number): number {
  let depth = 0;
  for (const token of masked
    .slice(0, to)
    .matchAll(/\\(begin|begingroup|bgroup|end|endgroup|egroup)(?![A-Za-z@])|\\[\s\S]|[{}]/gu)) {
    const name = token[1] ?? "";
    if (token[0] === "{" || ["begin", "begingroup", "bgroup"].includes(name)) depth++;
    else if (token[0] === "}" || ["end", "endgroup", "egroup"].includes(name)) depth--;
  }
  return depth;
}

/** Whether active source uses a body definition whose effect Visual cannot bound. */
export function usesLeakyName(source: string, setup: LatexVisualSetup): boolean {
  const leaky = setup.opaque?.leaky;
  if (!leaky?.size) return false;
  // The kernel typesets title metadata inside a group. A font switch in a
  // title can escape the replacement, but not that group. Keep the metadata
  // opaque and require a fresh proof with the definitions at this call.
  const field = /^\\(title|author|date)\s*\{\s*\\([A-Za-z]+)\s*\}\s*$/u.exec(source);
  if (field && setup.opaque?.styled?.size) {
    const commands = setup.opaque.commands;
    const replacement = setup.opaque.styled.get(field[2]!);
    const defined = latexPreambleDefinedNames(setup.math.packages.preamble);
    const builtin = (name: string) => !commands.has(name) && !defined.has(name);
    if (replacement && builtin(field[1]!)) {
      const plain = replacement.replace(
        /\\(tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge|bfseries|itshape|rmfamily|sffamily)(?![A-Za-z@])/gu,
        (call, name: string) => (builtin(name) ? " " : call),
      );
      if (plain !== replacement && inertReplacement(plain, setup, commands)) return false;
    }
  }
  return calledNames(source).some((name) => mayCallAny(name) || leaky.has(name!));
}
