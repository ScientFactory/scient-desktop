import type { JSONContent } from "@tiptap/core";

import { type LatexExamSettings, latexExamSettingsAfter } from "./latexExamSettings";
import {
  type LatexExamListKind,
  type LatexExamListPresentation,
  type LatexExamSetup,
  latexExamItemOpening,
} from "./latexExamLists";
import { maskLatexSource } from "./latexSourceSyntax";

/** The source text a block that draws no other block runs: its own and its inline pieces'. */
function leafSource(node: JSONContent): string {
  const own = typeof node.attrs?.raw === "string" ? node.attrs.raw : "";
  return own || (node.content ?? []).map(leafSource).join("\n");
}

/** A node drawing other blocks, which it opens and closes around them. */
function holdsBlocks(node: JSONContent): boolean {
  return (
    node.type !== "paragraph" &&
    node.type !== "heading" &&
    !!node.content?.some((child) => child.type !== "text")
  );
}

/**
 * The document's blocks with each exam solution, choice list and points drawn the way the
 * settings in force where it stands say: a setting in the body holds for what follows it, to
 * the end of the environment it stands in. What an unproved setting would change is left out:
 * a solution is not muted, a correct choice not marked, points stay as written and labels go.
 */
export function latexExamBodySettings<Block extends { readonly node: JSONContent }>(
  blocks: readonly Block[],
  exam: LatexExamSetup,
): Block[] {
  let state: LatexExamSettings = {
    answers: exam.answers,
    pointsAsWritten: !exam.defaultPoints,
    labelsKnown: true,
    answerMacros: exam.answerMacros,
  };
  const visit = (node: JSONContent, kind: LatexExamListKind | null): JSONContent => {
    if (!holdsBlocks(node)) {
      const source = leafSource(node);
      if (source)
        state = latexExamSettingsAfter(maskLatexSource(source, { literals: true }), state);
      return node;
    }
    let next = node;
    const list = node.attrs?.latexExamList as LatexExamListPresentation | undefined;
    if (list) {
      const { answers: _answers, ...rest } = list;
      next = withAttribute(next, "latexExamList", {
        ...(state.labelsKnown
          ? rest
          : { ...rest, style: null, prefix: "", suffix: "", emphasis: false, titles: undefined }),
        ...(state.answers === true ? { answers: true } : {}),
      });
    }
    const layout = node.attrs?.layout as { printsWithAnswers?: true; hidden?: true } | undefined;
    if (layout?.printsWithAnswers) {
      const { hidden: _hidden, ...rest } = layout;
      next = withAttribute(next, "layout", {
        ...rest,
        ...(state.answers === false ? { hidden: true } : {}),
      });
    }
    const item = node.attrs?.latexExamItem as { points?: string } | undefined;
    const opening = (node.attrs?.sourceMeta as { source?: unknown } | undefined)?.source;
    if (kind && item?.points !== undefined && typeof opening === "string") {
      const read = latexExamItemOpening(opening, kind, {
        ...exam,
        defaultPoints: !state.pointsAsWritten,
      });
      if (read && read !== "refused" && read.item?.points !== item.points)
        next = withAttribute(next, "latexExamItem", { ...item, points: read.item?.points });
    }
    // Items share their list's group; every other environment is a group of its own.
    const group = node.type !== "listItem" && node.attrs?.environment !== "sourceColumns";
    const before = state;
    const content = node.content!.map((child) => visit(child, list?.kind ?? kind));
    if (group) state = { ...before, answerMacros: state.answerMacros };
    return content.some((child, index) => child !== node.content![index])
      ? { ...next, content }
      : next;
  };
  return blocks.map((block) => {
    const node = visit(block.node, null);
    return node === block.node ? block : { ...block, node };
  });
}

function withAttribute(node: JSONContent, key: string, value: unknown): JSONContent {
  return { ...node, attrs: { ...node.attrs, [key]: value } };
}
