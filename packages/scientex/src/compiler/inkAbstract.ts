import type { InkNode } from "../display";
import { abstractSource } from "./abstractScope";
import type { LatexVisualSourceBlock } from "../latexVisualDocument";
import { BlockState, cell } from "./inkFields";
import { readRawTabular } from "./inkFloats";
import { protectedBlockLabel } from "./inkProtected";
import { existingStatementStyle, type InkContext, statementBody } from "./inkProse";
import { projectionLimit } from "./model";
import { matchingEnvironmentEnd } from "./syntax";

const OPENING = "\\begin{abstract}";
const CLOSING = "\\end{abstract}";
const EDGE = /\\(begin|end)\s*\{abstract\}/gu;
/** Source that prints nothing of its own beside the abstract. */
const LAYOUT_ONLY =
  /\\(?:begin|end)\s*\{[A-Za-z@]+\*?\}|\\[vh]space\*?\s*\{[^{}]*\}|\\vskip\s*-?[\d.]+\s*[a-z]{2}|\\(?:smallskip|medskip|bigskip|vfill|noindent|centering|par|twocolumn|(?:begin|end|[be])group)(?![A-Za-z@])|[{}[\]\s]/gu;

/** The one abstract inside a block, where it is certain to print. */
function enclosedAbstract(block: LatexVisualSourceBlock, context: InkContext) {
  const { node, source } = block;
  const masked = abstractSource(source);
  const [begin, end, more] = [...masked.matchAll(EDGE)];
  if (!begin?.index || begin[1] !== "begin" || end?.[1] !== "end" || more) return;
  // The compiler has already read an unknown environment it shows as a container.
  const container =
    node.attrs?.layout?.kind === "environment" ? (node.attrs.environment ?? undefined) : undefined;
  // `to` ends the `\begin{…}` at `from`.
  const prints = (from: number, to: number) => {
    const place = context.abstractScope(block, from, to);
    return place === "" || (place !== undefined && place === container);
  };
  if (!prints(begin.index, begin.index + begin[0].length)) return;
  const body = { from: begin.index + begin[0].length, to: end.index };
  return { from: begin.index, to: end.index + end[0].length, body, masked, prints };
}

/**
 * Opens the abstract in a title page or another wrapper that Visual cannot read. Everything
 * around it stays protected at its exact place. Undefined unless the abstract certainly prints
 * there and can itself be read.
 */
export function readEnclosedAbstract(
  block: LatexVisualSourceBlock,
  context: InkContext,
  gapBefore: string,
): { state: BlockState; tree: InkNode } | undefined {
  const { source } = block;
  if (
    !source.includes("{abstract}") ||
    context.skipped.has(block.id) ||
    source.length > projectionLimit ||
    block.node.attrs?.lockedSource ||
    context.setup?.beamer.enabled ||
    // Declarations print through the title, and the title edits them there.
    context.title?.declarations.includes(block.id)
  )
    return;
  const found = enclosedAbstract(block, context);
  const statement = found && existingStatementStyle("abstract", context.setup);
  // TeX skips spaces after `\begin`, which the shared reader does not expect.
  const text = found && OPENING + source.slice(found.body.from, found.body.to) + CLOSING;
  const body = text && statementBody(text, "abstract");
  if (!found || !statement || !body || body.from >= body.to) return;

  const base = found.body.from - OPENING.length;
  const state = new BlockState(block, context, gapBefore);
  state.sourceCells = [];
  const items: InkNode[] = [];
  const protect = (from: number, to: number) => {
    if (from === to) return;
    state.hasProtectedChip = state.hasOpaqueChip = true;
    (state.protectedRanges ??= []).push({ from, to });
    if (!found.masked.slice(from, to).replace(LAYOUT_ONLY, "")) return;
    const label = protectedBlockLabel({ ...block, source: source.slice(from, to) });
    items.push({ kind: "block", block: { protectedBlock: { label }, tree: null } });
  };
  const field = (from: number, to: number, chips: "atoms" | "literals") =>
    cell(state, source.slice(base + from, base + to), base + from, true, false, chips);

  // A title page can place a table of affiliations on either side. Only
  // hand the table reader its own environment, never the enclosing page.
  const surroundings = (from: number, to: number) => {
    const part = found.masked.slice(from, to);
    const start = /\\begin\{(tabularx?|longtable)\}/u.exec(part);
    if (start) {
      const at = from + start.index;
      const end = matchingEnvironmentEnd(source, at);
      if (end && end <= to && found.prints(at, at + start[0].length)) {
        const restore = state.mark();
        const table = readRawTabular(state, source.slice(at, end), at);
        if (table && !state.invalid) {
          protect(from, at);
          items.push({ kind: "block", block: table });
          protect(end, to);
          return;
        }
        restore();
      }
    }
    protect(from, to);
  };
  surroundings(0, found.from);
  const content: InkNode[] = [];
  if (body.title) {
    const { from, value } = body.title;
    const title = field(from, from + value.length, "atoms");
    content.push({ kind: "row", presentation: "note", items: [title] });
  }
  content.push(field(body.from, body.to, "literals"));
  const tree: InkNode = { kind: "row", items: content };
  items.push({ kind: "block", block: { statement, rich: true, tree } });
  surroundings(found.to, source.length);
  if (state.invalid || !state.fields.length) return;
  state.rich = true;
  return { state, tree: { kind: "row", items } };
}
