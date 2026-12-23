import type { MarkdownPersistenceLease } from "../markdownEditor/persistence/markdownPersistenceRegistry";
import type { Editor } from "@tiptap/core";
import { validWritingValue } from "./latexWritingRules";
import { spacedEquation } from "./latexPrivateSuggestions";
import {
  parseLatexVisualMathSource,
  latexVisualMathSource,
  statementReviewRange,
  latexVisualNodeSourceRange,
  type LatexVisualDocument,
} from "./latexVisualDocument";
import { mapVisualProjectRange, type VisualProjectSource } from "./latexProjectRanges";
import {
  plainReviewText,
  sameVersion,
  type Anchor,
  type Change,
  type ReviewFile,
} from "./latexReview";
import { latexOwnedSourcePatch, type LatexSourceEdit } from "./latexSourceEditPlan";
import type { SourceOwner } from "./sourceSessionHistory";

// Created only on an explicit review action. The stored quote is never authority
// to edit a physical file. Prove the current mapping in both directions.
export function reviewMapping(
  editor: Editor,
  visual: LatexVisualDocument,
  blockAt: (index: number) => LatexVisualDocument["blocks"][number] | undefined,
  id: string,
  project: VisualProjectSource | null,
  single: SourceOwner | undefined,
  leases?: readonly MarkdownPersistenceLease[],
) {
  const doc = editor.state.doc;
  const snapshot = (path: string): ReviewFile | null => {
    if (project) {
      const entry = project.files.get(path);
      if (
        project.editorSnapshot.id !== id ||
        project.document.incomplete ||
        project.document.source !== visual.source ||
        !entry?.owner ||
        entry.truncated
      )
        return null;
      return {
        path,
        source: entry.contents,
        revision: JSON.stringify([id, entry.revision, entry.owner]),
      };
    }
    return single && single.path === path
      ? {
          path,
          source: visual.source,
          revision: JSON.stringify([id, single.documentId, single.editVersion]),
        }
      : null;
  };

  const file = (path: string): ReviewFile | null => {
    const live = snapshot(path);
    if (!live || !leases?.length) return live;
    const owner = project ? project.files.get(path)?.owner : single;
    const matches = leases.filter((lease) => lease.target.relativePath === path);
    const lease = matches[0];
    if (
      !owner ||
      matches.length !== 1 ||
      !lease ||
      lease.documentId !== owner.documentId ||
      lease.getPendingInput()
    )
      return null;
    const state = lease.getSnapshot();
    if (
      state.draftSource !== live.source ||
      state.editVersion !== owner.editVersion ||
      state.conflict ||
      state.currentMissing ||
      state.attention ||
      state.publicationAttention ||
      state.error ||
      state.reading
    )
      return null;
    return { ...live, saved: { source: state.baselineSource, revision: state.baselineRevision } };
  };

  function capture(start: number, end: number) {
    const point = doc.resolve(start);
    const run = point.nodeAfter;
    const insertion = start === end;
    // At a caret prove an adjacent literal character and take its edge.
    const left = insertion && !run?.isText;
    const text = left ? point.nodeBefore : run;
    if (
      !text?.isText ||
      !["paragraph", "heading"].includes(point.parent.type.name) ||
      text.marks.some((m) => m.type.name === "code") ||
      end - start > text.nodeSize
    )
      return null;
    const a = left ? start - 1 : start;
    const b = insertion && !left ? end + 1 : end;
    const literal = doc.textBetween(a, b);
    const block = blockAt(point.index(0));
    if (!block?.editable || !visual.setup || !literal || !plainReviewText(literal)) return null;
    const pos = point.posAtIndex(point.index(0), 0);
    const span =
      latexVisualNodeSourceRange(block, a - pos, b - pos, visual.setup) ??
      statementReviewRange(block, a - pos, b - pos, visual.setup);
    if (!span?.precise || visual.source.slice(span.from, span.to) !== literal) return null;
    const from = left ? span.to : span.from;
    const to = insertion ? from : span.to;
    // A caret is not a range. Require one continuous owner on both sides.
    const pad = insertion ? 1 : 0;
    const physical = project
      ? mapVisualProjectRange(project, {
          snapshotId: id,
          assembled: { from: from - pad, to: to + pad },
        })?.physical
      : single && { path: single.path, from: from - pad, to: to + pad, owner: single };
    if (!physical?.owner || physical.from < 0) return null;
    const live = file(physical.path);
    if (
      !live ||
      physical.to > live.source.length ||
      live.source.slice(physical.from + pad, physical.to - pad) !== doc.textBetween(start, end)
    )
      return null;
    const anchor: Anchor = { ...live, from: physical.from + pad, to: physical.to - pad };
    return { anchor, from, to, start, end };
  }

  function resolve(anchor: Anchor) {
    const live = file(anchor.path);
    if (!live || !sameVersion(live, anchor)) return null;
    const entry = project?.files.get(anchor.path);
    const pad = anchor.from === anchor.to ? 1 : 0;
    const covered =
      project && entry
        ? mapVisualProjectRange(project, {
            snapshotId: id,
            physical: {
              path: anchor.path,
              revision: entry.revision,
              owner: entry.owner,
              from: anchor.from - pad,
              to: anchor.to + pad,
            },
          })?.assembled
        : !project
          ? anchor
          : null;
    if (!covered) return null;
    const range = project ? { from: covered.from + pad, to: covered.to - pad } : covered;
    const quote = live.source.slice(anchor.from, anchor.to);
    const candidates: NonNullable<ReturnType<typeof capture>>[] = [];
    const seen = new Set<number>();
    doc.forEach((node, offset, index) => {
      const block = blockAt(index);
      if (!block || range.from < block.from || range.to > block.to) return;
      node.descendants((child, pos) => {
        if (!child.text) return;
        const needle = quote || live.source[anchor.from] || "";
        const check = (i: number) => {
          const start = offset + 1 + pos + i;
          if (seen.has(start)) return;
          seen.add(start);
          const hit = capture(start, start + quote.length);
          if (
            hit &&
            hit.from === range.from &&
            hit.to === range.to &&
            hit.anchor.path === anchor.path &&
            hit.anchor.from === anchor.from
          )
            candidates.push(hit);
        };
        if (needle) {
          for (let i = child.text.indexOf(needle); i >= 0; i = child.text.indexOf(needle, i + 1))
            check(i);
        }
        if (!quote) check(child.text.length);
      });
    });
    return candidates.length === 1 ? candidates[0] : null;
  }

  function prepare(changes: Change[]): LatexSourceEdit | null {
    const patches = [];
    for (const { anchor, replacement } of changes) {
      const hit = resolve(anchor);
      if (!hit || !plainReviewText(replacement)) return null;
      const { from, to } = hit;
      // Never join a command to following letters at a deletion boundary.
      if (
        /\\[A-Za-z@]*$/u.test(visual.source.slice(0, from)) ||
        (/\\[A-Za-z@]+ +$/u.test(visual.source.slice(0, from)) && !replacement.startsWith(" ")) ||
        (from === to && !replacement)
      )
        return null;
      const patch = latexOwnedSourcePatch(visual.source, from, to, replacement);
      if (!patch) return null;
      patches.push(patch);
    }
    return { source: visual.source, patches };
  }
  // An object must be explicitly selected in its entirety. A caret beside a
  // formula never grants access to it, and a block is never sent as context.
  function inspect(start: number, end: number) {
    if (start < 0 || end <= start || end > doc.content.size) return null;
    const prose = capture(start, end);
    if (prose) return { ...prose, kind: "prose" as const, text: doc.textBetween(start, end) };
    const point = doc.resolve(start);
    const node = point.nodeAfter;
    if (!node || node.isText || node.nodeSize !== end - start) return null;
    const block = blockAt(point.index(0));
    if (!block || !visual.setup) return null;
    const pos = point.posAtIndex(point.index(0), 0);
    const span = node.isInline
      ? (latexVisualNodeSourceRange(block, start - pos, end - pos, visual.setup) ??
        statementReviewRange(block, start - pos, end - pos, visual.setup))
      : start === pos && node.isAtom
        ? { from: block.from, to: block.to, precise: true }
        : null;
    if (!span?.precise) return null;
    const { from, to } = span;
    const owner = project
      ? mapVisualProjectRange(project, { snapshotId: id, assembled: { from, to } })?.physical
      : single && { path: single.path, from, to };
    const live = owner && file(owner.path);
    if (!live || !owner) return null;
    const raw = visual.source.slice(from, to);
    if (!raw || raw !== live.source.slice(owner.from, owner.to)) return null;
    const anchor: Anchor = { ...live, from: owner.from, to: owner.to };
    const hit = { anchor, from, to, start, end };
    if (node.type.name === "latexInlineMath" && block.editable && !node.attrs.locked) {
      const parsed = parseLatexVisualMathSource(raw, false);
      if (
        parsed &&
        parsed.tex === node.attrs.tex &&
        validWritingValue("math", parsed.tex) &&
        latexVisualMathSource(parsed, false) === raw
      )
        return { ...hit, kind: "inline" as const, text: parsed.tex };
    }
    if (
      node.type.name === "latexInlineCommand" &&
      /^\\(?:eqref|ref)\{[\w:.-]+\}$/u.test(raw) &&
      node.attrs.raw === raw
    )
      return { ...hit, kind: "reference" as const, text: raw };
    return { ...hit, kind: "protected" as const, text: "" };
  }

  function proposal(
    hit: NonNullable<ReturnType<typeof inspect>>,
    replacement: string,
  ): LatexSourceEdit | null {
    if (hit.kind === "prose") return prepare([{ anchor: hit.anchor, replacement }]);
    if (hit.kind !== "inline" || spacedEquation(hit.text) !== replacement) return null;
    const raw = visual.source.slice(hit.from, hit.to);
    const parsed = parseLatexVisualMathSource(raw, false);
    if (!parsed || parsed.tex !== hit.text) return null;
    const next = latexVisualMathSource({ ...parsed, tex: replacement }, false);
    if (parseLatexVisualMathSource(next, false)?.tex !== replacement) return null;
    const patch = latexOwnedSourcePatch(visual.source, hit.from, hit.to, next);
    return patch ? { source: visual.source, patches: [patch] } : null;
  }
  return { file, capture, resolve, prepare, inspect, proposal };
}
export type ReviewMapping = ReturnType<typeof reviewMapping>;
