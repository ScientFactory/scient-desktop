import type { JSONContent } from "@tiptap/core";

import { type LatexExamSettings, latexExamSettingsAfter } from "./latexExamSettings";
import {
  type LatexExamListKind,
  type LatexExamListPresentation,
  type LatexExamSetup,
  latexExamItemOpening,
  latexExamListLabels,
} from "./latexExamLists";
import type { LatexOwnText } from "./latexOwnText";
import { latexWithoutComments, maskLatexSource } from "./latexSourceSyntax";

// A whole nonprinting instruction can sit in the margin. Never fold an
// unknown branch, a literal example, or anything with printable material.
const answerSwitch = String.raw`\\(?:noprintanswers|printanswers(?:true|false)?)(?![A-Za-z@])`;
const answerInstruction = new RegExp(
  String.raw`^\s*(?:${answerSwitch}|(?:\\unless\s*)?\\if([A-Za-z@]+)\s*${answerSwitch}\s*(?:\\else\s*${answerSwitch}\s*)?\\fi)\s*$`,
  "u",
);

// Only the switch itself is writable in a recognized exam setting. Keep the
// conditional, flag, spacing and comments byte-for-byte.
export function examAnswerReplacement(before: string, after: string): boolean {
  const switches = new RegExp(answerSwitch, "gu");
  const signature = (raw: string) => {
    const masked = latexWithoutComments(raw);
    if (!answerInstruction.test(masked)) return null;
    const parts: string[] = [];
    let cursor = 0;
    for (const match of masked.matchAll(switches)) {
      parts.push(raw.slice(cursor, match.index));
      cursor = match.index + match[0].length;
    }
    return JSON.stringify([...parts, raw.slice(cursor)]);
  };
  const original = signature(before);
  return original !== null && original === signature(after);
}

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

/** What a list of `kind` draws where `at` holds: its labels, and whether answers print. */
function shown(
  kind: LatexExamListKind,
  at: LatexExamSettings,
): { labels: LatexExamListPresentation; answers: boolean | null } {
  // Inside a branch opened earlier that TeX may not run, what prints is not proved.
  return (at.openBranches ?? []).some((runs) => runs !== true)
    ? { labels: { kind, style: null, prefix: "", suffix: "" }, answers: null }
    : { labels: latexExamListLabels(kind, at.labels), answers: at.answers };
}

/**
 * The blocks with each exam solution, list, item and points drawn by the settings in force where
 * it stands, read in source order. What an unproved setting would change is left out: no solution
 * muted, no choice marked, points as written, no labels. `ownAt` gives the document's own text
 * as a block at `from` sees it, which says which names are conditionals there.
 */
export function latexExamBodySettings<
  Block extends { readonly node: JSONContent; readonly from: number },
>(blocks: readonly Block[], exam: LatexExamSetup, ownAt: (from: number) => LatexOwnText): Block[] {
  let own = ownAt(blocks[0]?.from ?? 0);
  let state: LatexExamSettings = {
    answers: exam.answers,
    pointsAsWritten: !exam.defaultPoints,
    labels: exam.labels,
    answerMacros: exam.answerMacros,
    flags: exam.flags,
  };
  const visit = (node: JSONContent, kind: LatexExamListKind | null): JSONContent => {
    if (!holdsBlocks(node)) {
      const source = leafSource(node);
      if (source)
        state = latexExamSettingsAfter(maskLatexSource(source, { literals: true }), state, own);
      return node;
    }
    let next = node;
    // Items share their list's group; every other environment is a group of its own.
    const group = node.type !== "listItem" && node.attrs?.environment !== "sourceColumns";
    const before = state;
    // What stands before a list's first item runs in the list's group, before that item.
    const lead = node.attrs?.latexListLead;
    if (typeof lead === "string")
      state = latexExamSettingsAfter(maskLatexSource(lead, { literals: true }), state, own);
    const list = node.attrs?.latexExamList as LatexExamListPresentation | undefined;
    // The list draws what holds where it opens; an item after a change draws what holds at
    // its own opener, as the class reads it there.
    const opened = list ? shown(list.kind, state) : null;
    if (list && opened)
      next = withAttribute(next, "latexExamList", {
        ...opened.labels,
        ...(opened.answers === true ? { answers: true } : {}),
      });
    const layout = node.attrs?.layout as { printsWithAnswers?: true; hidden?: true } | undefined;
    if (layout?.printsWithAnswers) {
      const { hidden: _hidden, ...rest } = layout;
      next = withAttribute(next, "layout", {
        ...rest,
        ...(shown("questions", state).answers === false ? { hidden: true } : {}),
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
    const content = node.content!.map((child) => {
      if (list && opened && child.type === "listItem") {
        const here = shown(list.kind, state);
        const labels = JSON.stringify(here.labels) !== JSON.stringify(opened.labels);
        if (labels || here.answers !== opened.answers)
          child = withAttribute(child, "latexExamHere", {
            ...(labels ? { labels: here.labels } : {}),
            ...(here.answers !== opened.answers ? { answers: here.answers } : {}),
          });
      }
      return visit(child, list?.kind ?? kind);
    });
    if (group) {
      // A question format is global: it holds past the end of the group it stands in.
      const globals = (state.globals ?? "").slice((before.globals ?? "").length);
      state = {
        ...before,
        answerMacros: state.answerMacros,
        labels: before.labels === null ? null : before.labels + globals,
        globals: state.globals ?? "",
        // A flag's local value ends with the group; one left unknown stays unknown.
        flags: Object.fromEntries(
          Object.entries(state.flags ?? {}).map(([name, value]) => [
            name,
            value === null ? null : (before.flags?.[name] ?? null),
          ]),
        ),
      };
    }
    return content.some((child, index) => child !== node.content![index])
      ? { ...next, content }
      : next;
  };
  return blocks.map((block) => {
    own = ownAt(block.from);
    const before = state;
    let node = visit(block.node, null);
    if (
      node.type === "latexRawBlock" &&
      state.answers !== null &&
      !before.openBranches?.length &&
      !state.openBranches?.length
    ) {
      const setting = answerInstruction.exec(latexWithoutComments(String(node.attrs?.raw)));
      if (setting && (!setting[1] || typeof before.flags?.[setting[1]] === "boolean"))
        node = withAttribute(node, "examAnswerSetting", true);
    }
    return node === block.node ? block : { ...block, node };
  });
}

function withAttribute(node: JSONContent, key: string, value: unknown): JSONContent {
  return { ...node, attrs: { ...node.attrs, [key]: value } };
}
