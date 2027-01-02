import type { VisualProject } from "./latexProjectContext";
import {
  latexProjectText,
  scanLatexProjectFile,
  type SourceSpan,
  type VisualProjectEditPlan,
  type VisualProjectFile,
} from "./latexProjectVisual";
import { latexOpensConditional } from "./latexDocumentOwnCommands";
import type { LatexVisualEditRequest } from "./latexSourceEditPlan";
import { latexLoopEnd, latexPreambleEnd } from "./latexSourceSyntax";

// A paper is partial when TeX may read files Visual did not. What those files do is unknown, so
// only text that means itself, in a place no command reads, can be edited there.

/** One replacement, in the assembled paper and in the single file that owns it. */
interface LiteralEdit {
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
  readonly span: SourceSpan;
}

const LETTERS =
  "\\p{L}\\p{M}\\p{N}.,;:!?'\"\\u2013\\u2014\\u2018\\u2019\\u201c\\u201d\\u2026()/+\\-";
const LITERAL = new RegExp(`^[${LETTERS} ]*$`, "u");
const STARTS_PLAIN = new RegExp(`^\\s*[${LETTERS}]`, "u");
const STARTS_APART = new RegExp(`^\\s+[${LETTERS}]`, "u");
// Environments whose body is ordinary text. Any other may read it as math, cells or code.
const TEXT_ENVIRONMENTS = new Set([
  "document",
  "abstract",
  "quote",
  "quotation",
  "verse",
  "center",
  "flushleft",
  "flushright",
  "itemize",
  "enumerate",
  "description",
]);
// Commands that read nothing after them. The space that ends the name must stay.
const ALONE = new Set(["item", "par", "noindent", "indent", "ldots", "dots", "LaTeX", "TeX"]);
// Signs that stand for themselves. An accent would take the next letter.
const SIGNS = new Set("%&$#_{} ,;:!/\\-");
const INCLUDE =
  /\\(?:(?:sub)?(?:input|include|subfile|subfileinclude|import|inputfrom|includefrom)|InputIfFileExists|@@?input|@iinput)(?![A-Za-z@])/u;

/**
 * Whether anything in this project can be edited while it is partial. The view asks before it
 * accepts typing. Every edit is still checked by `partialLiteralEdit` when it is written.
 */
export function allowsPartialEdits({ document, context }: VisualProject): boolean {
  return (
    !document.errors.length &&
    !document.missing.length &&
    !context.missing.length &&
    // Which text TeX reads at all is not known.
    !document.changesIncludes &&
    !context.changesIncludes &&
    !context.uncertain
  );
}

/** Where the paragraph holding `at` starts: after the last blank line, comments not counted. */
function paragraphStart(source: string, at: number, floor: number) {
  let line = source.lastIndexOf("\n", at - 1) + 1;
  while (line > floor) {
    const previous = line === 1 ? 0 : source.lastIndexOf("\n", line - 2) + 1;
    if (!source.slice(previous, line).trim()) return line;
    line = previous;
  }
  return floor;
}

/** Whether the text at `start` is prose that no command, condition or environment reads. */
function inLiteralProse(
  source: string,
  { start, end, replacement }: LiteralEdit,
  own: () => string,
) {
  const { masked, uncertain } = scanLatexProjectFile(source);
  if (uncertain) return false;
  const opening = latexPreambleEnd(source);
  const whole = opening < source.length;
  if (!whole && /\\document(?:class|style)(?![A-Za-z@])/u.test(masked)) return false;
  const from = whole ? opening : 0;
  if (start < from) return false;
  const paragraph = paragraphStart(source, start, from);
  // A comment or inline code in the way may hide where the text before it ends.
  const before = source.slice(paragraph, end);
  if (masked.slice(paragraph, end) !== before || INCLUDE.test(before)) return false;

  const open: string[] = [];
  let depth = 0,
    brackets = 0,
    conditions = 0,
    dollar = false,
    text = paragraph,
    last = "";
  const tokens = /\\([A-Za-z@]+|[^])|[{}[\]$]/gu;
  tokens.lastIndex = from;
  for (let token; (token = tokens.exec(masked)) && token.index < start;) {
    const [mark, name] = token;
    const local = token.index >= paragraph;
    const after = token.index + mark.length;
    // The edit would name this command.
    if (after > start) return false;
    if (mark === "[" || mark === "]") {
      if (local && (brackets += mark === "[" ? 1 : -1) < 0) return false;
      continue;
    }
    if (local) {
      text = after;
      last = name ?? "";
    }
    if (mark === "{") depth++;
    else if (mark === "}") {
      if (--depth < 0) return false;
    } else if (mark === "$") {
      if (local) dollar = !dollar;
    } else if (!name) continue;
    else if (name === "newif") {
      // The flag it declares is not opened here.
      const flag = /^\s*\\[A-Za-z@]+/u.exec(masked.slice(after, after + 128));
      if (flag) tokens.lastIndex = after + flag[0].length;
    } else if (name === "loop") {
      const close = latexLoopEnd(masked, after);
      if (close === null || close > start) return false;
      tokens.lastIndex = close;
    } else if (name === "fi") {
      if (--conditions < 0) return false;
    } else if (name.startsWith("if")) {
      if (latexOpensConditional(name, source, after, own)) conditions++;
    } else if (depth === 0 && (name === "(" || name === "[")) open.push(name);
    else if (depth === 0 && (name === ")" || name === "]")) {
      if (open.pop() !== (name === ")" ? "(" : "[")) return false;
    } else if (depth === 0 && (name === "begin" || name === "end")) {
      const environment = /^\s*\{([^{}]*)\}/u.exec(masked.slice(after, after + 128))?.[1]?.trim();
      if (!environment) return false;
      if (name === "begin") open.push(environment);
      else if (open.pop() !== environment) return false;
    }
  }
  if (
    depth ||
    brackets ||
    conditions ||
    dollar ||
    (whole && !open.length) ||
    !open.every((name) => TEXT_ENVIRONMENTS.has(name))
  )
    return false;

  const next = /[\\{}$%]/gu;
  next.lastIndex = end;
  const close = next.exec(source)?.index ?? source.length;
  // The one reader of plain text across a blank line: `\csname name\endcsname`.
  if (source.startsWith("\\endcsname", close)) return false;
  const lead = source.slice(text, start);
  const tail = source.slice(end, close);
  const both = (test: RegExp) =>
    test.test(lead + source.slice(start, end) + tail) && test.test(lead + replacement + tail);
  if (/^[A-Za-z@]/u.test(last)) return ALONE.has(last) && both(STARTS_APART);
  // Text must not run into an argument, a star or an option of what stands before it.
  return /\S/u.test(lead) || ((!last || SIGNS.has(last)) && both(STARTS_PLAIN));
}

/**
 * The one literal replacement an accepted plan makes in a partial project, or null when the edit
 * needs the files that are not there. An undo is a plan like any other: it is checked by the same
 * rules, and every rule reads the text both with and without the edit, so what is accepted here
 * can also be undone here.
 */
export function partialLiteralEdit(
  project: VisualProject,
  files: ReadonlyMap<string, VisualProjectFile>,
  { edit, acceptsProjection }: LatexVisualEditRequest,
  plan: VisualProjectEditPlan,
): LiteralEdit | null {
  if (!allowsPartialEdits(project) || edit.root || edit.projectSelection || acceptsProjection)
    return null;
  const [owned, other] = plan.edits;
  if (!owned || other) return null;
  const [path, { patches }] = owned;
  const [patch, second] = patches;
  const file = files.get(path);
  if (!patch || second || !file) return null;
  const { source, spans } = project.document;
  // Shown once, and wholly inside one stretch of the file.
  const shown = spans.filter((span) => span.path === path);
  const span = shown.find(
    (item) => item.sourceFrom <= patch.start && patch.end <= item.sourceFrom + item.to - item.from,
  );
  if (!span || shown.some((item) => item.occurrence !== span.occurrence)) return null;
  const start = span.from + patch.start - span.sourceFrom;
  const end = start + patch.end - patch.start;
  const expected = source.slice(start, end);
  const { replacement } = patch;
  if (
    expected !== file.contents.slice(patch.start, patch.end) ||
    !LITERAL.test(expected) ||
    !LITERAL.test(replacement)
  )
    return null;
  // A line left empty, or no longer empty, is a paragraph break.
  const line = source.lastIndexOf("\n", start - 1) + 1;
  const lineEnd = source.indexOf("\n", end);
  const around = source.slice(line, start) + source.slice(end, lineEnd < 0 ? undefined : lineEnd);
  if (!around.trim() && (!expected.trim() || !replacement.trim())) return null;
  const literal = { start, end, replacement, span };
  return inLiteralProse(source, literal, () => latexProjectText(files)) ? literal : null;
}

/**
 * Whether the project read after the edit is the one read before it, with only this text changed:
 * the same files found, asked for and missing, the same includes, and the same declarations.
 */
export function onlyTextChanged(
  before: VisualProject,
  after: VisualProject,
  { start, end, replacement, span }: LiteralEdit,
): boolean {
  const splice = (source: string, by = 0) =>
    source.slice(0, start + by) + replacement + source.slice(end + by);
  const delta = replacement.length - (end - start);
  const at = before.document.spans.indexOf(span);
  const expected: VisualProject = {
    document: {
      ...before.document,
      source: splice(before.document.source),
      spans: before.document.spans.map((item, index) => ({
        ...item,
        from: item.from + (index > at ? delta : 0),
        to: item.to + (index >= at ? delta : 0),
        // The rest of the same file, past an include it holds.
        sourceFrom:
          item.sourceFrom +
          (item.path === span.path && item.sourceFrom > span.sourceFrom ? delta : 0),
      })),
    },
    context: {
      ...before.context,
      // Declarations of other files stand before the body, so the paper keeps its distance
      // from the end.
      setupSource: splice(
        before.context.setupSource,
        before.context.setupSource.length - before.document.source.length,
      ),
    },
  };
  return sameReading(expected, after);
}

function sameReading(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  const left = Object.entries(a);
  return (
    Array.isArray(a) === Array.isArray(b) &&
    left.length === Object.keys(b).length &&
    left.every(([key, value]) => sameReading(value, (b as Record<string, unknown>)[key]))
  );
}
