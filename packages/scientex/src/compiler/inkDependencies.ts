import { sameCitations } from "./inkCitations";
import { mayAffectNumbering } from "./inkCounterSource";
import { sameDisplayTags, type DisplayTags } from "./inkDisplayTags";
import { changedOnlyWords } from "./inkLocalEdit";
import type { Entry } from "./inkProjection";
import type { InkContext } from "./inkProse";

type ContextChange =
  | { kind: "local" }
  | { kind: "move"; id: string; tags: DisplayTags }
  | { kind: "recount"; citationsChanged: boolean };

function contributes(source: string, context: InkContext) {
  return (
    mayAffectNumbering(source, context.numberingCommands, context.tracksEquationReferences) ||
    /\\(?:footnote|clearpage|newpage|mathtoolsset|[A-Za-z]*caption[A-Za-z]*)\b/u.test(source)
  );
}

// Strip only an identical, complete outer environment. Its body may still
// change labels, counter assignments, a package command or a nested display.
function localPair(current: Entry, next: Entry, context: InkContext) {
  if (current === next) return true;
  const { id, node } = current.block;
  if (next.block.id !== id || node.type !== next.block.node.type) return false;
  const display = node.type === "latexDisplayMath";
  if (!display && !(node.attrs?.kind === "table" && next.block.node.attrs?.kind === "table"))
    return false;
  const wrapper = display
    ? /^\s*\\begin\{(equation)\}([^]*)\\end\{\1\}\s*$/u
    : /^\s*\\begin\{(tabular\*?)\}([^]*)\\end\{\1\}\s*$/u;
  const old = wrapper.exec(current.source);
  const replacement = wrapper.exec(next.source);
  if (old?.[1] !== replacement?.[1] || (!old && !display)) return false;
  return (
    !contributes(old?.[2] ?? current.source, context) &&
    !contributes(replacement?.[2] ?? next.source, context)
  );
}

/** The edit, undo and bibliography paths all use this decision before touching
 * the active reading. Ordinary typing only inspects the splice. */
export function planContextChange(
  context: InkContext,
  before: readonly Entry[],
  after: readonly Entry[],
  bibliography: "none" | "present" | "changed",
): ContextChange {
  const citationsChanged =
    bibliography === "changed" || (bibliography === "present" && !sameCitations(before, after));
  if (citationsChanged) return { kind: "recount", citationsChanged };
  if (before.length === 1 && after.length === 1) {
    const current = before[0]!;
    const next = after[0]!;
    const { id, node } = current.block;
    const tags = context.displayTags.get(id);
    if (
      tags &&
      next.block.id === id &&
      next.block.node.type === node.type &&
      (current.view.list ||
        current.view.statement ||
        current.view.callout ||
        node.type === "latexDisplayMath") &&
      changedOnlyWords(current, next)
    ) {
      return { kind: "move", id, tags: tags.after(next.source) };
    }
  }
  if (
    before.length === after.length &&
    before.every((entry, j) => localPair(entry, after[j]!, context))
  )
    return { kind: "local" };

  const structural = ({ block: { node, source } }: Entry) =>
    node.type === "heading" ||
    node.type === "latexScientific" ||
    node.attrs?.kind === "figure" ||
    node.attrs?.kind === "figureLayout" ||
    node.attrs?.kind === "table" ||
    node.attrs?.kind === "bibliography" ||
    node.type === "latexRawBlock" ||
    node.type === "latexDisplayMath" ||
    node.type === "latexRichPreview" ||
    contributes(source, context);
  const movedDestinations =
    before.length !== after.length &&
    (context.labels.size || context.headings.size || context.bibliography);
  return movedDestinations || before.some(structural) || after.some(structural)
    ? { kind: "recount", citationsChanged }
    : { kind: "local" };
}

/** Return post-splice indices. Finish comparison before replacing any views. */
export function changedProjections(
  previous: InkContext,
  context: InkContext,
  blocks: readonly Entry[],
  citationsChanged: boolean,
): number[] {
  const titleChanged =
    JSON.stringify(previous.title) === JSON.stringify(context.title)
      ? null
      : new Set(
          [previous.title, context.title].flatMap((title) =>
            title ? [title.printId, ...title.declarations] : [],
          ),
        );
  const contentsChanged =
    JSON.stringify(previous.headingsList) !== JSON.stringify(context.headingsList);
  const referencesChanged =
    citationsChanged || previous.bibliography?.block !== context.bibliography?.block;
  const changed: number[] = [];
  for (let j = 0; j < blocks.length; j++) {
    const entry = blocks[j]!;
    const { id } = entry.block;
    const view = entry.view;
    const position = context.headings.get(id);
    const priorTitle = previous.slideTitles.get(id);
    const nextTitle = context.slideTitles.get(id);
    const slideTitleChanged =
      priorTitle?.size !== nextTitle?.size ||
      (priorTitle && [...priorTitle].some(([key, value]) => nextTitle?.get(key) !== value));
    if (
      previous.skipped.has(id) === context.skipped.has(id) &&
      !titleChanged?.has(id) &&
      !(
        contentsChanged &&
        (view.contents ||
          view.slide?.design?.sections ||
          (view.slide && /\\tableofcontents\b/u.test(entry.source)))
      ) &&
      !slideTitleChanged &&
      !(referencesChanged && view.referenceList) &&
      !entry.reads?.changed(previous, context) &&
      (!view.heading ||
        (view.heading.number === (position?.number ?? "") &&
          view.heading.nextLevel === position?.nextLevel &&
          view.heading.startsPage === position?.startsPage)) &&
      view.statement?.label === context.statements.get(id)?.label &&
      previous.captionNumbers.get(id) === context.captionNumbers.get(id) &&
      previous.noteStarts.get(id) === context.noteStarts.get(id) &&
      sameDisplayTags(previous.displayTags.get(id), context.displayTags.get(id)) &&
      previous.slideNumbers.get(id) === context.slideNumbers.get(id)
    )
      continue;
    changed.push(j);
  }
  return changed;
}
