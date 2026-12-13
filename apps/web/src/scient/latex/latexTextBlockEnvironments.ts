import type { JSONContent } from "@tiptap/core";
import type { ResolvedPos } from "@tiptap/pm/model";
import { NodeSelection, type EditorState } from "@tiptap/pm/state";
import {
  latexBlockReplacement,
  latexBlockReplacementProof,
  latexBlockTarget,
  latexMemoizedEdit,
  latexSameNodes,
  latexSourceLineEnding,
  latexTopLevelRange,
  latexTrimmedInline,
  type LatexBlockSource,
  type LatexBlockTarget,
} from "./latexBlockConversion";
import type { LatexSourceEdit } from "./latexSourceEditPlan";

/** Text menu environments that format whole paragraphs: alignment and Long quotation. */
export type LatexTextBlockEnvironment = "flushleft" | "flushright" | "quotation";

const WRAPPED = /^\\begin\{(flushleft|flushright|quotation)\}/u;

export function isLatexTextBlockEnvironment(value: unknown): value is LatexTextBlockEnvironment {
  return value === "flushleft" || value === "flushright" || value === "quotation";
}

/** The environment a block's source consists of, when it is exactly one of these. */
export function latexTextBlockEnvironment(blockSource: string): LatexTextBlockEnvironment | null {
  const opening = WRAPPED.exec(blockSource);
  const environment = opening?.[1] as LatexTextBlockEnvironment | undefined;
  return environment && blockSource.endsWith(`\\end{${environment}}`) ? environment : null;
}

/** Wrapped prose is an editable container; a wrapped literal body is a preview. */
function wrappedEnvironment(node: {
  readonly type?: string | { readonly name: string } | undefined;
  readonly attrs?: Record<string, unknown> | undefined;
}): LatexTextBlockEnvironment | null {
  const type = typeof node.type === "object" ? node.type.name : node.type;
  return (type === "latexScientific" ||
    (type === "latexRichPreview" && node.attrs?.kind === "simple")) &&
    isLatexTextBlockEnvironment(node.attrs?.environment)
    ? node.attrs.environment
    : null;
}

/**
 * The top-level blocks Text > Alignment and Long quotation act on: the paragraphs under the
 * selection, or one wrapped block, when it is selected or the selection is in its own
 * paragraphs. A caret in a heading or list inside the wrapper leaves the wrapper alone.
 */
export function latexTextBlockSelection(state: Pick<EditorState, "doc" | "selection">) {
  const { selection, doc } = state;
  if (selection instanceof NodeSelection) {
    if (selection.$from.depth !== 0) return null;
    const environment = wrappedEnvironment(selection.node);
    const index = selection.$from.index(0);
    return environment ? { first: index, last: index, environment } : null;
  }
  const range = latexTopLevelRange(state);
  if (!range) return null;
  if (range.first === range.last) {
    const environment = wrappedEnvironment(doc.child(range.first));
    if (environment) {
      const direct = ($position: ResolvedPos) =>
        $position.depth === 2 && $position.parent.type.name === "paragraph";
      const { $from, $to } = selection;
      return direct($from) && (direct($to) || $to.index(0) > range.last)
        ? { ...range, environment }
        : null;
    }
  }
  for (let index = range.first; index <= range.last; index++)
    if (doc.child(index).type.name !== "paragraph") return null;
  return { ...range, environment: null };
}

/** What a wrapper shows: its blocks, or for a literal preview, its plain text. */
type Body = { readonly blocks: JSONContent[] } | { readonly text: string };

const textblock = (node: JSONContent) =>
  node.type === "paragraph" || node.type === "heading"
    ? { ...node, content: latexTrimmedInline(node.content ?? []) }
    : node;

function bodyOf(node: JSONContent): Body {
  return node.type === "latexRichPreview"
    ? { text: String(node.attrs?.body ?? "") }
    : { blocks: (node.content ?? []).map(textblock) };
}

/** Plain paragraphs as a literal preview shows them, or null when they hold more than text. */
function plainText(blocks: readonly JSONContent[]): string | null {
  const texts: string[] = [];
  for (const block of blocks) {
    if (
      block.type !== "paragraph" ||
      (block.content ?? []).some((child) => child.type !== "text" || child.marks?.length)
    )
      return null;
    texts.push((block.content ?? []).map((child) => child.text ?? "").join(""));
  }
  return texts.join(" ");
}

function sameBody(left: Body, right: Body) {
  if ("blocks" in left && "blocks" in right) return latexSameNodes(left.blocks, right.blocks);
  const text = (body: Body) => ("text" in body ? body.text : plainText(body.blocks));
  const value = text(left);
  return value !== null && value === text(right);
}

/**
 * Wraps whole blocks in `target`, renames their wrapper, or removes it when `target` is null, as
 * one replacement that changes only the wrapper. Removal keeps a wrapper's line break where
 * dropping it would join the text to a neighbour, leaving that line empty. Each candidate must
 * project to the expected blocks with unchanged neighbours; otherwise there is no edit.
 */
export function latexTextBlockEnvironmentEdit(
  context: LatexBlockSource,
  target: LatexBlockTarget,
  environment: LatexTextBlockEnvironment | null,
): LatexSourceEdit | null {
  return latexMemoizedEdit(
    context.projection,
    `${target.index}:${target.count}:environment:${environment ?? ""}`,
    () => textBlockEnvironmentEdit(context, target, environment),
  );
}

function textBlockEnvironmentEdit(
  context: LatexBlockSource,
  target: LatexBlockTarget,
  environment: LatexTextBlockEnvironment | null,
): LatexSourceEdit | null {
  const { source, blocks } = context.projection;
  const first = blocks[target.index]!;
  const last = blocks[target.index + target.count - 1]!;
  if (context.owns && !context.owns(first.from, last.to)) return null;
  const block = source.slice(first.from, last.to);
  const current = target.count === 1 ? latexTextBlockEnvironment(block) : null;
  if (current === environment) return null;
  const candidates: string[] = [];
  if (current === null) {
    const eol = latexSourceLineEnding(source);
    candidates.push(`\\begin{${environment}}${eol}${block}${eol}\\end{${environment}}`);
  } else {
    const inner = block.slice(
      `\\begin{${current}}`.length,
      block.length - `\\end{${current}}`.length,
    );
    if (environment !== null)
      candidates.push(`\\begin{${environment}}${inner}\\end{${environment}}`);
    else {
      // One line break on each side belongs to the wrapper; anything further is the text's own.
      const lead = /^\r?\n/u.exec(inner)?.[0].length ?? 0;
      const trail = /\r?\n$/u.exec(inner.slice(lead))?.[0].length ?? 0;
      for (const [keepLead, keepTrail] of [
        [false, false],
        [true, false],
        [false, true],
        [true, true],
      ] as const)
        candidates.push(inner.slice(keepLead ? 0 : lead, inner.length - (keepTrail ? 0 : trail)));
    }
  }
  for (const replacement of candidates) {
    const proof = latexBlockReplacementProof(context, target, first.from, last.to, replacement);
    if (!proof) continue;
    const { targets, result } = proof;
    let proved: boolean;
    if (current === null)
      proved =
        targets.every((node) => node.type === "paragraph") &&
        result.length === 1 &&
        wrappedEnvironment(result[0]!) === environment &&
        sameBody(bodyOf(result[0]!), { blocks: targets.map(textblock) });
    else if (environment !== null)
      proved =
        targets.length === 1 &&
        wrappedEnvironment(targets[0]!) === current &&
        result.length === 1 &&
        wrappedEnvironment(result[0]!) === environment &&
        sameBody(bodyOf(result[0]!), bodyOf(targets[0]!));
    else
      proved =
        targets.length === 1 &&
        wrappedEnvironment(targets[0]!) === current &&
        result.length > 0 &&
        sameBody({ blocks: result.map(textblock) }, bodyOf(targets[0]!));
    if (proved) return latexBlockReplacement(source, first.from, last.to, replacement);
  }
  return null;
}

/** For the menus: the current wrapper, and which choices can be made from this selection. */
export function latexTextBlockChoices(
  state: Pick<EditorState, "doc" | "selection">,
  source: () => LatexBlockSource | null,
) {
  const selection = latexTextBlockSelection(state);
  const context = selection && source();
  const target =
    selection && context
      ? latexBlockTarget(state.doc, context.projection, selection.first, selection.last)
      : null;
  const available = (environment: LatexTextBlockEnvironment | null) =>
    Boolean(context && target && latexTextBlockEnvironmentEdit(context, target, environment));
  const environment = selection?.environment ?? null;
  return {
    environment,
    remove: environment !== null && available(null),
    flushleft: environment !== "flushleft" && available("flushleft"),
    flushright: environment !== "flushright" && available("flushright"),
    quotation: environment !== "quotation" && available("quotation"),
  };
}
