import { latexSourceArgument, latexCommands, maskLatexSource } from "../latexSourceSyntax";
import { latexMathGlyphs, latexFrontMatterText } from "../latexFrontMatter";
import { type LatexVisualSetup, type LatexVisualDocument } from "./model";
import { SCIENTIFIC_ENVIRONMENTS } from "./rich";
import { optionalArgumentRange } from "./syntax";
import { parseInline, documentDefines } from "./inline";
import { editableTableCell } from "./fields";
import { MATH_ALPHABET_COMMANDS } from "../mathAlphabets";
import { MATH_SYMBOLS } from "../mathSymbols";
import { type JSONContent } from "../nodes";
import { STRUCTURED_MATH_ENVIRONMENT, parseLatexVisualDisplayMath } from "./math";
import {
  latexEnvironmentContainer,
  latexEnvironmentContainerLayout,
} from "../latexEnvironmentContainers";
import { type LatexLetterValues, latexLetterDeclarations } from "../latexLetterValues";
import { documentOwnNames } from "./setup";
import { type AlgorithmSegment, parseLatexAlgorithm } from "../latexAlgorithm";

export function scientificSourceRanges(source: string, setup: LatexVisualSetup) {
  // The command form of an abstract (sn-jnl and many thesis classes): only its argument changes.
  const command = /^\\abstract(?![A-Za-z@*])[\t ]*/u.exec(source);
  if (command) {
    const argument = latexSourceArgument(source, command[0].length);
    if (!argument || argument.open !== command[0].length || source.slice(argument.end).trim())
      return null;
    const { from, to } = argument;
    return {
      environment: "abstract",
      title: null,
      titleRange: null,
      openingTo: from,
      from,
      to,
      command: true,
    };
  }
  const opening = /^\\begin\{([A-Za-z*]+)\}/u.exec(source);
  const environment = opening?.[1] ?? "";
  const declaration = setup.declarations.environments.get(environment);
  if (
    !opening ||
    setup.declarations.unsupported.has(environment) ||
    (!SCIENTIFIC_ENVIRONMENTS.has(environment) && !declaration)
  )
    return null;
  const titleRange = optionalArgumentRange(source, opening[0].length);
  if (titleRange && declaration?.kind === "quote") return null;
  const titleContent = titleRange ? parseInline(titleRange.source) : null;
  const richTitle = titleContent?.every(
    (node) =>
      node.type === "text" ||
      node.type === "latexInlineMath" ||
      node.type === "hardBreak" ||
      (node.type === "latexInlineCommand" &&
        (["ref", "eqref"].includes(String(node.attrs?.name)) ||
          (node.attrs?.name === "cite" && /^\\cite\{[^{}]+\}$/u.test(String(node.attrs.raw))))),
  );
  const title = titleRange
    ? (editableTableCell(titleRange.source, titleRange.from) ??
      (richTitle
        ? {
            from: titleRange.from,
            to: titleRange.to,
            display: titleContent!
              .map(
                (node) =>
                  node.text ??
                  (node.type === "hardBreak"
                    ? " "
                    : node.type === "latexInlineMath"
                      ? latexMathGlyphs(String(node.attrs?.tex ?? "")) ||
                        String(node.attrs?.tex ?? "")
                      : `[${String(node.attrs?.argument)}]`),
              )
              .join(""),
          }
        : null))
    : null;
  if (titleRange && !title) return null;
  const afterTitle = titleRange?.end ?? opening[0].length;
  // Keep the line-start instruction before a theorem's list in its original header.
  const lead = /^\s*\\leavevmode(?=\s*\\begin\{(?:enumerate|itemize)\})/u.exec(
    source.slice(afterTitle),
  );
  const from =
    lead && !documentDefines("leavevmode", setup) ? afterTitle + lead[0].length : afterTitle;
  const to = source.lastIndexOf("\\end{" + environment + "}");
  if (to < from || source.slice(to + environment.length + 6).trim()) return null;
  return { environment, title, titleRange, openingTo: opening[0].length, from, to, command: false };
}

const scientificMathCommands = new Set([
  // These formatting commands are round-tripped by the math field, including in macro bodies.
  "bm",
  "boldsymbol",
  "mathbf",
  ...MATH_ALPHABET_COMMANDS,
  "rightarrow",
  "leftarrow",
  "hookrightarrow",
  "hookleftarrow",
  "uparrow",
  "downarrow",
  "allowbreak",
  ...MATH_SYMBOLS.flatMap((symbol) => latexCommands(symbol.latex).map((match) => match[1]!)),
  "le",
  "ge",
  "to",
  "text",
  "textrm",
  "textsf",
  "texttt",
  "textbf",
  "textit",
  "textnormal",
  "texthebrew",
  "textenglish",
  "color",
  "textcolor",
  "colorbox",
  "fcolorbox",
  "operatorname",
  "limits",
  "nolimits",
  "displaylimits",
  "substack",
  "lhd",
  "rhd",
  "unlhd",
  "unrhd",
  "gtrsim",
  "lesssim",
  "overset",
  "underset",
  "mathop",
  "mathbin",
  "mathrel",
  "mathord",
  "mathopen",
  "mathclose",
  "mathpunct",
  "mathinner",
  // Preserve scoped legacy notation when projecting the math.
  "rm",
  "bf",
  "it",
  "sf",
  "tt",
  "cal",
  "bigl",
  "vert",
  "Vert",
  "big",
  "Big",
  "bigg",
  "Bigg",
  "bigr",
  "bigm",
  "Bigl",
  "Bigr",
  "Bigm",
  "biggl",
  "biggr",
  "biggm",
  "Biggl",
  "Biggr",
  "Biggm",
]);

function supportedScientificMath(node: JSONContent, setup: LatexVisualSetup): boolean {
  const supportedEnvironments = (tex: string) =>
    [...tex.matchAll(/\\(?:begin|end)\{([^}]+)\}/gu)].every(
      (match) =>
        STRUCTURED_MATH_ENVIRONMENT.test(match[1]!) || /^(?:split|smallmatrix)$/u.test(match[1]!),
    );
  const supportedCommand = (name: string, depth = 0): boolean => {
    const macro = Object.hasOwn(setup.math.macros, name) ? setup.math.macros[name] : undefined;
    if (!macro) return !setup.math.unsupported.includes(name) && scientificMathCommands.has(name);
    if (macro.nativeSymbol || macro.unit || macro.quantity) return true;
    return (
      depth < 32 &&
      supportedEnvironments(macro.def) &&
      latexCommands(macro.def).every(
        (match) => !/^[A-Za-z]/u.test(match[1]!) || supportedCommand(match[1]!, depth + 1),
      )
    );
  };
  if (node.type === "latexInlineMath" || node.type === "latexDisplayMath") {
    const tex = String(node.attrs?.tex ?? "");
    if (
      latexCommands(tex).some(
        (match) => /^[A-Za-z]/u.test(match[1]!) && !supportedCommand(match[1]!),
      )
    )
      return false;
    if (!supportedEnvironments(tex)) return false;
  }
  return node.content?.every((child) => supportedScientificMath(child, setup)) ?? true;
}

/** A letter also shows what the class prints above it: the sender, the date and the recipient. */
export function environmentContainerLayout(
  source: string,
  range: NonNullable<ReturnType<typeof latexEnvironmentContainer>>,
  setup: LatexVisualSetup,
  before: LatexLetterValues | null = setup.letter,
  own = documentOwnNames(source, setup),
) {
  const layout = latexEnvironmentContainerLayout(source, range);
  if (range.environment !== "letter" || !before) return layout;
  const recipient = latexSourceArgument(source, "\\begin{letter}".length);
  // The values current at \opening and \closing, the letter's own declarations included.
  const masked = maskLatexSource(source, { literals: true });
  const at = (command: string) => {
    const found = new RegExp(`\\\\${command}(?![A-Za-z@])`, "u").exec(masked);
    return found ? found.index : source.length;
  };
  // The head is what the letter class's \opening prints: none for one the document redefines.
  if (own.has("opening") || at("opening") === source.length) return layout;
  const opening = latexLetterDeclarations(source, before, at("opening"));
  const closing = latexLetterDeclarations(source, before, at("closing"));
  return {
    ...layout,
    letter: {
      known: opening.known,
      address: opening.address,
      date: opening.date,
      recipient: recipient ? latexFrontMatterText(recipient.value) : "",
      signature: closing.known ? (closing.signature ?? closing.name) : null,
    },
  };
}

/**
 * A statement formula using a command outside the editor's set renders as usual but is locked:
 * only Source changes it, and the rest of the statement stays editable. A locked display keeps
 * its source as written, so copying it gives those bytes.
 */
export function lockUnsupportedMath(
  nodes: JSONContent[],
  setup: LatexVisualSetup,
  body: LatexVisualDocument,
): JSONContent[] {
  return nodes.map((node) =>
    (node.type === "latexInlineMath" || node.type === "latexDisplayMath") &&
    !supportedScientificMath(node, setup)
      ? { ...node, attrs: { ...node.attrs, locked: true, ...writtenDisplay(node, body) } }
      : node.content && node.type !== "latexScientific"
        ? { ...node, content: lockUnsupportedMath(node.content, setup, body) }
        : node,
  );
}

function writtenDisplay(node: JSONContent, body: LatexVisualDocument): { lockedSource?: string } {
  if (node.type !== "latexDisplayMath" || node.attrs?.lockedSource) return {};
  const block = body.blocks.find((candidate) => candidate.id === node.attrs?.sourceId);
  const source = block?.node.type === "latexDisplayMath" ? block.source.trim() : "";
  return source && parseLatexVisualDisplayMath(source)?.tex === node.attrs?.tex
    ? { lockedSource: source }
    : {};
}

/** Keywords and text the mapper cannot edit exactly are locked atoms that keep their source. */
export const ALGORITHM_ATOM = "algorithmKeyword";

/** Text segments between atoms, including empty insertion points at the edges. */
export function algorithmTextSlots(segments: readonly AlgorithmSegment[]) {
  const slots: { from: number; to: number; display?: string }[] = [];
  for (const segment of segments) {
    const afterText = slots.length > 0 && slots.at(-1)!.display === undefined;
    if (segment.display !== undefined && !afterText)
      slots.push({ from: segment.from, to: segment.from });
    slots.push(segment);
  }
  const last = slots.at(-1);
  if (last?.display !== undefined && last) slots.push({ from: last.to, to: last.to });
  return slots;
}

function algorithmRowContent(source: string, segments: readonly AlgorithmSegment[]) {
  return algorithmTextSlots(segments).flatMap((segment): JSONContent[] => {
    const text = source.slice(segment.from, segment.to);
    const parsed = segment.display === undefined ? parseInline(text) : null;
    return (
      parsed ?? [
        {
          type: "latexInlineCommand",
          attrs: {
            name: "proseMacro",
            argument: ALGORITHM_ATOM,
            raw: text,
            linkText: segment.display ?? text,
          },
        },
      ]
    );
  });
}

export function algorithmContent(
  algorithm: NonNullable<ReturnType<typeof parseLatexAlgorithm>>,
  source: string,
): JSONContent[] {
  return algorithm.rows.map((row) => {
    const content = algorithmRowContent(source, row.segments);
    if (row.commentRange)
      content.push({
        type: "latexAlgorithmComment",
        attrs: { kind: row.commentKind === "tcc" ? "tcc" : null },
        content: algorithmRowContent(source, [row.commentRange]),
      });
    return { type: "latexAlgorithmLine", attrs: { command: row.command, source: null }, content };
  });
}
